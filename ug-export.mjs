#!/usr/bin/env node
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { basename, dirname, extname, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { withOfficialNotes } from './official-notes.mjs';
import { exportUltimateGuitar, scoreExtension, tabFromUrl } from './ultimate-guitar.mjs';

const usage = `Usage: node ug-export.mjs [options] TAB_URL [TAB_URL ...]
       node ug-export.mjs --from-score [options] SCORE_FILE [SCORE_FILE ...]

  --output DIR      Export directory (default: ./exports)
  --raw             Export only the Guitar Pro file or tab text in Node (default)
  --full            Include structured conversions and browser captures
  --cookie-file FILE Ultimate Guitar Cookie header for signed-in requests in raw mode
  --engine-cache DIR Cache directory for the stock XTZ decoder in raw mode
  --cdp ENDPOINT    Attach to a signed-in Chrome session on localhost (or set UG_CDP_URL)
  --browser PATH    Chromium executable (default: installed Chrome)
  --player-url URL  Ultimate Guitar player page for XTZ archives without a manifest
  --timeout SECONDS Time limit for each request or browser operation (default: 15)
  --help            Show this message`;

function cdpEndpoint(value) {
  if (!value) return null;
  const url = new URL(value);
  if (!['http:', 'ws:'].includes(url.protocol) || !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) || url.username || url.password) {
    throw new Error('Use a localhost Chrome debugging endpoint');
  }
  return value;
}

async function saveExport(root, directory, source, exported) {
  const base = join(root, directory);
  const temporary = await mkdtemp(join(root, '.ug-export-'));
  const { files, issues, metadata } = exported;
  const status = issues.length ? (files.length ? 'partial' : 'failed') : 'complete';
  try {
    const artifacts = [];
    for (const { name, bytes } of files) {
      await writeFile(join(temporary, name), bytes, { mode: 0o600, flag: 'wx' });
      artifacts.push({ name, bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') });
    }
    const manifest = { version: 1, ...source, status, metadata, files: artifacts, issues };
    await writeFile(join(temporary, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n', { mode: 0o600 });
    for (let attempt = 1; ; attempt += 1) {
      const path = attempt === 1 ? base : `${base}-${attempt}`;
      try {
        await rename(temporary, path);
        return { path, status };
      } catch (error) {
        if (error.code !== 'ENOTEMPTY' && error.code !== 'EEXIST') throw error;
      }
    }
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
}

async function writeResult(root, directory, source, exported, { raw = false } = {}) {
  const result = raw ? exported : (await import('./score-data.mjs')).withScoreData(exported);
  const { path, status } = await saveExport(root, directory, source, result);
  console.log(`${status}\t${path}`);
  for (const issue of result.issues) console.error(`  ${issue}`);
  if (status !== 'complete') process.exitCode = 1;
}

async function openBrowser(values, timeout) {
  const { chromium } = await import('playwright-core');
  const endpoint = cdpEndpoint(values.cdp ?? process.env.UG_CDP_URL);
  const browser = endpoint
    ? await chromium.connectOverCDP(endpoint, { timeout })
    : await chromium.launch(values.browser ? { executablePath: values.browser } : { channel: 'chrome' });
  try {
    const context = endpoint ? browser.contexts()[0] : await browser.newContext();
    if (!context) throw new Error('Chrome has no default browser context to attach to');
    return { browser, context };
  } catch (error) {
    await browser.close();
    throw error;
  }
}

async function rawCookie(path) {
  if (!path) return undefined;
  const value = (await readFile(path, 'utf8')).trim().replace(/^Cookie:\s*/i, '');
  if (!value || /[\x00-\x1f\x7f]/.test(value)) throw new Error('Expected a one-line Ultimate Guitar Cookie header');
  return value;
}

async function exportRawScores(output, inputs, values, timeout) {
  const cache = values['engine-cache'] && resolve(values['engine-cache']);
  if (values['from-score']) {
    const { recoverGuitarPro } = await import('./xtz-node.mjs');
    for (const input of inputs) {
      try {
        const bytes = await readFile(input);
        const format = scoreExtension(bytes);
        if (!/^(?:gp(?:[345x])?|xtz)$/.test(format ?? '')) throw new Error('Expected a Guitar Pro score or an Ultimate Guitar XTZ archive');
        const stem = basename(input, extname(input)).replace(/[^\p{L}\p{N}_-]+/gu, '-');
        const file = format === 'xtz'
          ? { name: 'score.gp', bytes: await recoverGuitarPro(bytes, { cache, timeout }) }
          : { name: `score.${format}`, bytes };
        await writeResult(output, `score-${stem}`, { source: 'local-file', name: basename(input) },
          { files: [file], issues: [] }, { raw: true });
      } catch (error) {
        console.error(`${input}: ${error.message}`);
        process.exitCode = 1;
      }
    }
    return;
  }

  const { exportRawTab } = await import('./raw-tab.mjs');
  const cookie = await rawCookie(values['cookie-file'] ?? process.env.UG_COOKIE_FILE);
  for (const tab of uniqueTabs(inputs)) {
    try {
      const exported = await exportRawTab(tab, { cookie, cache, timeout }).catch(error => ({
        files: [], issues: [error.message],
      }));
      await writeResult(output, `ultimate-guitar-${tab.id}`, { source: 'ultimate-guitar', ...tab }, exported, { raw: true });
    } catch (error) {
      console.error(`${tab.id}: ${error.message}`);
      process.exitCode = 1;
    }
  }
}

function uniqueTabs(inputs) {
  return [...new Map(inputs.map(value => {
    const tab = tabFromUrl(value);
    return [tab.id, tab];
  })).values()];
}

async function localPlayerUrl(input, value) {
  if (!value) {
    const manifest = await readFile(join(dirname(input), 'manifest.json'), 'utf8').catch(() => null);
    if (manifest) value = JSON.parse(manifest).url;
  }
  if (!value) throw new Error('Use --player-url with an Ultimate Guitar interactive tab URL to open this XTZ archive');
  return tabFromUrl(value).url;
}

async function exportLocalScores(output, inputs, values, timeout) {
  let session;
  try {
    for (const input of inputs) {
      try {
        const bytes = await readFile(input);
        const format = scoreExtension(bytes);
        if (!format || !/^(?:gp(?:[345x])?|xtz)$/.test(format)) throw new Error('Expected a Guitar Pro GP3–GP8 score or an Ultimate Guitar XTZ archive');
        const stem = basename(input, extname(input)).replace(/[^\p{L}\p{N}_-]+/gu, '-');
        const source = { source: 'local-file', name: basename(input) };
        let exported = { files: [{ name: `score.${format}`, bytes }], issues: [] };
        if (format === 'xtz') {
          let page;
          try {
            source.url = await localPlayerUrl(input, values['player-url']);
            session ??= await openBrowser(values, timeout);
            page = await session.context.newPage();
            const response = await page.goto(source.url, { waitUntil: 'domcontentloaded', timeout });
            if (!response?.ok()) throw new Error(`The player page returned HTTP ${response?.status() ?? 'unknown'}`);
            exported = await withOfficialNotes(page, exported, timeout);
          } catch (error) {
            exported.issues.push(error.message.split('\n')[0]);
          } finally {
            await page?.close();
          }
        }
        await writeResult(output, `score-${stem}`, source, exported);
      } catch (error) {
        console.error(`${input}: ${error.message}`);
        process.exitCode = 1;
      }
    }
  } finally {
    await session?.browser.close();
  }
}

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      output: { type: 'string', default: './exports' },
      raw: { type: 'boolean' },
      full: { type: 'boolean' },
      'cookie-file': { type: 'string' },
      'engine-cache': { type: 'string' },
      cdp: { type: 'string' },
      browser: { type: 'string' },
      'from-score': { type: 'boolean' },
      'player-url': { type: 'string' },
      timeout: { type: 'string', default: '15' },
      help: { type: 'boolean', short: 'h' },
    },
  });
  if (values.help) {
    console.log(usage);
    return;
  }
  if (!positionals.length) throw new Error(usage);
  if (values.raw && values.full) throw new Error('Choose either --raw or --full');
  const full = !values.raw && Boolean(values.full || values.cdp || values.browser || values['player-url']);
  const output = resolve(values.output);
  const timeout = Number(values.timeout) * 1000;
  if (!Number.isFinite(timeout) || timeout < 1000 || timeout > 120000) {
    throw new Error('--timeout must be between 1 and 120 seconds');
  }
  await mkdir(output, { recursive: true, mode: 0o700 });
  if (!full) {
    await exportRawScores(output, positionals, values, timeout);
    return;
  }
  if (values['from-score']) {
    await exportLocalScores(output, positionals, values, timeout);
    return;
  }
  const tabs = uniqueTabs(positionals);
  const { browser, context } = await openBrowser(values, timeout);
  try {
    for (const tab of tabs) {
      const page = await context.newPage();
      try {
        const exported = await exportUltimateGuitar(page, tab, timeout).catch(error => ({
          files: [], issues: [error.name === 'TimeoutError' ? 'Timed out waiting for the tab page.' : 'The browser could not read the tab page.'],
        }));
        await writeResult(output, `ultimate-guitar-${tab.id}`, { source: 'ultimate-guitar', ...(exported.tab ?? tab) }, exported);
      } catch (error) {
        console.error(`${tab.id}: ${error.message}`);
        process.exitCode = 1;
      } finally {
        await page.close();
      }
    }
  } finally {
    await browser.close();
  }
}

main().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
