import { createHash, webcrypto } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { createContext, Script } from 'node:vm';
import { matchDecodedScore, scanDecodedScores } from './embedded-score.mjs';

const engineVersion = '4.2.2-notation.stable.37446584713';
const origin = 'https://tabs.ultimate-guitar.com';
const glueName = '6996.3103510db08ff6caf453f613281675a6.js';
const wasmName = 'xtzmain.wasm';
const glueUrl = `${origin}/static/public/build/ug_react_i18n_es6/202611/${glueName}`;
const wasmUrl = `${origin}/static/public/ug/player/native/${engineVersion}/wasm/${wasmName}`;

export const defaultEngineCache = join(process.env.XDG_CACHE_HOME || join(homedir(), '.cache'), 'ug-export', engineVersion);

function digest(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

async function engineAsset(cache, name, url, sha256, timeout) {
  const path = join(cache, name);
  const cached = await readFile(path).catch(error => {
    if (error.code === 'ENOENT') return null;
    throw error;
  });
  if (cached && digest(cached) === sha256) return cached;

  const response = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(timeout) });
  if (!response.ok) throw new Error(`Could not fetch the Ultimate Guitar decoder (HTTP ${response.status})`);
  const bytes = Buffer.from(await response.arrayBuffer());
  if (digest(bytes) !== sha256) throw new Error(`The Ultimate Guitar decoder asset changed: ${name}`);

  await mkdir(cache, { recursive: true, mode: 0o700 });
  const tmp = await mkdtemp(join(cache, '.asset-'));
  try {
    const file = join(tmp, name);
    await writeFile(file, bytes, { mode: 0o600 });
    await rename(file, path);
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
  return bytes;
}

function stockFactory(glue) {
  const self = {};
  // The pinned Emscripten glue reads these globals even for its score-only API.
  const context = createContext({
    self, document: {}, window: {}, TextDecoder, performance, crypto: webcrypto,
  }, { codeGeneration: { strings: false, wasm: true } });
  new Script(glue.toString('utf8'), { filename: glueName }).runInContext(context, { timeout: 1000 });
  const exports = {};
  self.webpackChunkug_react_i18n_es6[0][1][46996](undefined, exports, {
    r() {},
    d(target, definitions) {
      for (const [name, get] of Object.entries(definitions)) Object.defineProperty(target, name, { get });
    },
  });
  return exports.default;
}

export async function recoverGuitarPro(archive, { cache = defaultEngineCache, timeout = 15000 } = {}) {
  const [glue, binary] = await Promise.all([
    engineAsset(cache, glueName, glueUrl, '331f82a6388b8f54a64f9d36fa4e93f7c4e9bcfd3fdfca51b8e573e442b59c46', timeout),
    engineAsset(cache, wasmName, wasmUrl, 'b677d8ce577e2376f51ad82c581b3ef4c19ad0bfb5de24a17d0bef00c43e276a', timeout),
  ]);
  const init = stockFactory(glue);
  let engine;
  let metadataArchives;
  let notationArchives;
  const snapshot = () => scanDecodedScores(engine.HEAPU8, bytes => Buffer.from(bytes).toString('base64'));
  engine = await init({
    wasmBinary: binary,
    onLogMessage() {},
    onScoreMetaInfoRead() { metadataArchives = snapshot(); },
    onGPFileMetaRead() { notationArchives = snapshot(); },
  });
  const initialized = engine.ccall('Initialize', 'number',
    ['number', 'number', 'number', 'number', 'number', 'string', 'number'],
    [1, 1, 1, 1, 0, engineVersion, 0]);
  if (initialized !== 1) throw new Error('The Ultimate Guitar decoder did not initialize');

  const before = snapshot();
  const offset = engine._malloc(archive.length);
  if (!offset) throw new Error('The Ultimate Guitar decoder could not allocate memory for this archive');
  try {
    engine.HEAPU8.set(archive, offset);
    for (const method of ['ReadScoreMetaInfo', 'ReadGPFileMeta']) {
      engine.ccall(method, null, ['number', 'number', 'string'], [offset, archive.length, '{}']);
    }
    const result = matchDecodedScore(before, metadataArchives, notationArchives, archive.length);
    if (!result) throw new Error('The decoder did not expose a complete embedded Guitar Pro score');
    return Buffer.from(result.base64, 'base64');
  } finally {
    engine._free(offset);
  }
}
