import { readFile } from 'node:fs/promises';
import { withOfficialNotes } from './official-notes.mjs';
import { captureRenderedScore } from './rendered-score.mjs';

const tabHost = 'tabs.ultimate-guitar.com';
const interactiveTypes = /(?:^|-)(?:official|tab-pro|guitar-pro|power-tab|musescore)$/;

export function tabFromUrl(value) {
  const tab = parseTabUrl(value);
  if (!tab) throw new Error('Expected a full https://tabs.ultimate-guitar.com/tab/ URL');
  return tab;
}

function parseTabUrl(value) {
  const url = new URL(value);
  const match = /^\/tab\/(?:[^/]+\/([^/]+)-)?(\d+)\/?$/.exec(url.pathname);
  if (!match || url.protocol !== 'https:' || url.hostname !== tabHost || url.port || url.username || url.password) {
    return null;
  }
  const [, slug, id] = match;
  return {
    id,
    url: `${url.origin}${url.pathname}`,
    type: slug?.match(/(?:^|-)(official|tab-pro|guitar-pro|power-tab|bass-tabs|drum-tabs|ukulele-chords|chord-pro|musescore|chords|tabs|vocal|video)$/)?.[1] ?? 'unknown',
    interactive: interactiveTypes.test(slug ?? ''),
  };
}

export function scoreExtension(bytes) {
  const header = bytes.subarray(0, 32).toString('ascii');
  const legacy = /^FICHIER GUITAR PRO v([345])\./.exec(header.slice(1));
  if (legacy) return `gp${legacy[1]}`;
  if (bytes.length > 4 && header.startsWith('XTZ\0')) return 'xtz';
  if (header.startsWith('BCFS') || header.startsWith('BCFZ')) return 'gpx';
  if (header.startsWith('ptab')) return 'ptb';
  if (bytes.subarray(0, 4).equals(Buffer.from([0x50, 0x4b, 0x03, 0x04]))) {
    if (bytes.includes(Buffer.from('Content/score.gpif'))) return 'gp';
    if (bytes.includes(Buffer.from('.mscx'))) return 'mscz';
  }
  return null;
}

async function readDocument(page) {
  return page.evaluate(() => {
    const main = document.querySelector('main');
    const recorded = [...document.querySelectorAll('script[type="application/ld+json"]')]
      .map(script => {
        try {
          return JSON.parse(script.textContent);
        } catch {
          return null;
        }
      })
      .find(item => item?.byArtist?.name);
    const labels = {};
    for (const node of main.querySelectorAll('span')) {
      if (node.children.length) continue;
      const label = /^(Tuning|Key|Capo|Difficulty):?$/.exec(node.textContent.trim());
      if (label) labels[label[1].toLowerCase()] = node.parentElement.innerText.trim().replace(/^\w+:?\s*/, '');
    }
    const blocks = [...main.querySelectorAll('pre')].filter(pre => pre.getClientRects().length > 0).map(pre => {
      const range = document.createRange();
      range.selectNodeContents(pre);
      const chords = [...pre.querySelectorAll('span[data-name]')].map(span => {
        range.setEndBefore(span);
        return { offset: range.toString().length, symbol: span.dataset.name, text: span.textContent };
      });
      return { text: pre.textContent, chords };
    });
    return {
      title: recorded?.name ?? main.querySelector('h1').innerText.trim(),
      artist: recorded?.byArtist.name ?? null,
      heading: main.querySelector('h1').innerText.trim(),
      ...labels,
      blocks,
    };
  });
}

function playerResponseError(response) {
  const status = response.status();
  if (response.headers()['cf-mitigated'] === 'challenge') {
    return `Cloudflare challenged the score request (HTTP ${status}).`;
  }
  if (!response.ok()) return `The player score request returned HTTP ${status}.`;
  if (status === 206 || response.headers()['content-range']) return 'The player returned only part of the score file.';
  if (/\b(?:html|json)\b/i.test(response.headers()['content-type'] ?? '')) {
    return 'The player returned a document instead of a score file.';
  }
  return null;
}

async function captureScore(page, response, requestUrl, timeout) {
  const error = playerResponseError(response);
  if (error) return { error };
  try {
    let bytes = await response.body().catch(() => Buffer.alloc(0));
    if (bytes.length === 0) {
      const base64 = await page.evaluate(async ({ url, timeout }) => {
        if (new URL(url).origin !== location.origin) return null;
        const result = await fetch(url, { signal: AbortSignal.timeout(timeout) });
        if (result.status !== 200 || new URL(result.url).origin !== location.origin || result.headers.has('content-range')) return null;
        return new Uint8Array(await result.arrayBuffer()).toBase64();
      }, { url: requestUrl, timeout });
      if (base64) bytes = Buffer.from(base64, 'base64');
    }
    if (bytes.length === 0) return { error: 'The browser could not read the player score response.' };
    const extension = scoreExtension(bytes);
    return extension ? { bytes, extension } : { error: 'The player did not return a recognized score file.' };
  } catch {
    return { error: 'The browser could not read the player score response.' };
  }
}

function playerScoreUrl(response) {
  if (response.status() >= 300 && response.status() < 400) return null;
  if (new URL(response.url()).origin !== `https://${tabHost}`) return null;
  let request = response.request();
  while (request.redirectedFrom()) request = request.redirectedFrom();
  const url = new URL(request.url());
  return url.origin === `https://${tabHost}` && url.pathname.startsWith('/download/public/') ? url.href : null;
}

async function downloadScore(page, button, timeout) {
  const pending = page.waitForEvent('download', { timeout }).catch(() => null);
  try {
    await button.click({ timeout });
    const download = await pending;
    if (!download) return null;
    try {
      const bytes = await readFile(await download.path());
      const extension = scoreExtension(bytes);
      if (extension) return { bytes, extension };
    } finally {
      await download.delete().catch(() => {});
    }
  } catch {
    return null;
  }
  return null;
}

async function printPdf(page, button, timeout) {
  const pending = page.waitForEvent('popup', { timeout }).catch(() => null);
  let popup;
  try {
    await button.click({ timeout });
    popup = await pending;
    if (!popup) return null;
    await popup.waitForURL(url => url.origin === `https://${tabHost}` && url.pathname === '/tab/print', { timeout, waitUntil: 'domcontentloaded' });
    await popup.locator('pre').first().waitFor({ timeout });
    return await popup.pdf({ printBackground: true, preferCSSPageSize: true, timeout });
  } catch {
    return null;
  } finally {
    await popup?.close();
  }
}

function saveDocument(files, document) {
  const { blocks, ...metadata } = document;
  if (blocks.some(block => block.text.trim())) {
    files.push({ name: 'tab.txt', bytes: Buffer.from(blocks.map(block => block.text).join('\n')) });
    files.push({ name: 'tab.json', bytes: Buffer.from(JSON.stringify(document, null, 2) + '\n') });
  }
  return metadata;
}

export async function exportUltimateGuitar(page, tab, timeout) {
  let files = [];
  let issues = [];
  const playerScores = [];
  const observePlayer = response => {
    const url = playerScoreUrl(response);
    if (url) playerScores.push(captureScore(page, response, url, timeout));
  };
  page.on('response', observePlayer);
  try {
    const navigation = await page.goto(tab.url, { waitUntil: 'domcontentloaded', timeout });
    const loadedTab = parseTabUrl(page.url());
    if (!navigation?.ok() || loadedTab?.id !== tab.id) {
      const message = navigation?.headers()['cf-mitigated'] === 'challenge'
        ? 'Cloudflare challenged the tab page.'
        : `Ultimate Guitar did not open the requested tab${navigation ? ` (HTTP ${navigation.status()})` : ''}. Check the link and browser sign-in.`;
      return { files, issues: [message] };
    }
    await page.locator('main h1').waitFor({ timeout });
    const consent = page.getByRole('button', { name: 'DISAGREE', exact: true });
    if (await consent.isVisible()) await consent.click({ timeout });
    await page.addLocatorHandler(consent, button => button.click({ timeout }));

    const document = await readDocument(page);
    const { blocks, ...header } = document;
    const urlType = loadedTab.type === 'unknown' ? tab.type : loadedTab.type;
    const type = urlType === 'unknown' && /^Official\b/i.test(header.heading) ? 'official' : urlType;
    const official = type === 'official';
    let metadata = header;
    if (!official) saveDocument(files, { ...header, blocks });

    const nativeScore = page.getByRole('button', { name: /^Download \(\.?(?:gp[345x]?|ptb|mscz)\)$/i });
    const hasDownloadButton = (await nativeScore.count()) > 0;
    const interactive = interactiveTypes.test(type) || hasDownloadButton || (await page.locator('#xtz_canvas').count()) > 0;
    if (interactive) {
      const waiting = playerScores.length ? null : page.waitForResponse(response => Boolean(playerScoreUrl(response)), { timeout }).catch(() => null);
      const download = hasDownloadButton ? await downloadScore(page, nativeScore.first(), timeout) : null;
      if (!download) await waiting;
      const observed = await Promise.all(playerScores);
      const scores = download ? [download, ...observed] : observed;
      let savedScores = 0;
      for (const score of scores) {
        if (!score.bytes || files.some(file => file.bytes.equals(score.bytes))) continue;
        savedScores += 1;
        const stem = savedScores === 1 ? 'score' : `score-${savedScores}`;
        files.push({ name: `${stem}.${score.extension}`, bytes: score.bytes });
      }
      if (!savedScores) {
        const blocked = [...new Set(observed.flatMap(score => score.error ?? []))];
        if (hasDownloadButton) issues.push('The download button did not return a recognized score file.');
        if (official && !hasDownloadButton) issues.push('Ultimate Guitar provides Official scores in its player without a native download.');
        if (blocked.length) issues.push(...blocked);
        else if (!official && !hasDownloadButton) issues.push('The player did not provide a downloadable score file.');
      }
    } else if (!files.length) {
      issues.push('The page did not contain a text tab or a score download.');
    }

    if (official && files.some(file => file.name.endsWith('.xtz')) && await page.locator('#xtz_canvas').count()) {
      const rendered = await captureRenderedScore(page, timeout);
      files.push(...rendered.files);
      issues.push(...rendered.issues);
    }

    const withNotes = await withOfficialNotes(page, { files, issues }, timeout);
    files = withNotes.files;
    issues = withNotes.issues;
    const chords = page.getByRole('button', { name: 'Chords', exact: true });
    if (official && await chords.count()) {
      try {
        await chords.first().click({ timeout });
        await page.locator('main pre span[data-name]').first().waitFor({ timeout });
        metadata = saveDocument(files, await readDocument(page));
      } catch {
        issues.push('The Official chord chart did not load.');
      }
    }

    const pdf = page.getByRole('button', { name: 'Download PDF', exact: true });
    if (await pdf.count()) {
      const bytes = await printPdf(page, pdf.first(), timeout);
      if (bytes) files.push({ name: 'tab.pdf', bytes });
      else issues.push('The PDF button did not return a PDF.');
    }

    return {
      tab: { ...tab, type, interactive },
      metadata: { ...metadata, ...withNotes.metadata },
      files,
      issues,
    };
  } finally {
    page.off('response', observePlayer);
  }
}
