import { parse } from 'parse5';
import { recoverGuitarPro } from './xtz-node.mjs';
import { scoreExtension, tabFromUrl } from './ultimate-guitar.mjs';

const origin = 'https://tabs.ultimate-guitar.com';
const downloadOrigin = 'https://www.ultimate-guitar.com';

function findStore(node) {
  const classes = node.attrs?.find(attr => attr.name === 'class')?.value.split(/\s+/);
  if (classes?.includes('js-store')) return node.attrs.find(attr => attr.name === 'data-content')?.value;
  for (const child of node.childNodes ?? []) {
    const store = findStore(child);
    if (store) return store;
  }
}

function rawPage(html, requested) {
  const encoded = findStore(parse(html));
  if (!encoded) throw new Error('Ultimate Guitar did not return its tab data');
  const state = JSON.parse(encoded);
  const data = state.store?.page?.data;
  const tab = data?.tab;
  const view = data?.tab_view;
  if (String(tab?.id) !== requested.id || !view) throw new Error('Ultimate Guitar did not return the requested tab');
  if (view.blocked) throw new Error('Ultimate Guitar marked the tab as unavailable');
  const metadata = { title: tab.song_name, artist: tab.artist_name, type: tab.type };
  const interactive = requested.interactive || Boolean(view.binary_id) || /^(Official|Pro|Tab Pro|Guitar Pro|Power Tab|MuseScore)$/i.test(tab.type);
  if (!interactive) {
    const text = view.wiki_tab?.content;
    if (typeof text !== 'string' || !text.trim()) throw new Error('Ultimate Guitar returned no tab or chord text');
    const plain = text.replace(/\[\/?(?:tab|ch)\]/gi, '');
    return { metadata, text: plain.endsWith('\n') ? plain : plain + '\n' };
  }
  if (view.adsupp_binary_blocked || state.config?.xtz?.hasAccess === false) {
    throw new Error('Ultimate Guitar did not grant access to the interactive score');
  }
  if (tab.tab_access_type !== 'public' || typeof view.binary_id !== 'string' ||
      !/^(?:[\w.~+-]|%[\da-f]{2})+$/i.test(view.binary_id)) {
    throw new Error('Ultimate Guitar did not publish a playable score reference on the tab page');
  }
  const scoreUrl = new URL(`/download/public/${view.binary_id}`, origin);
  if (!scoreUrl.pathname.startsWith('/download/public/')) throw new Error('Ultimate Guitar returned an invalid score reference');
  const downloadId = tab.type === 'Pro' && /^[1-9]\d*$/.test(state.store.user?.id) ? view.binary_id : undefined;
  return { metadata, scoreUrl, downloadId };
}

function communityDownloadUrl(id, cookie) {
  const encodedSession = /(?:^|;\s*)SESSIONUG=([^;\s]+)/.exec(cookie ?? '')?.[1];
  if (!encodedSession) return null;
  // The site's signed-in Download form submits the decoded cookie as a field.
  const url = new URL('/tab/download', downloadOrigin);
  url.searchParams.set('id', id);
  url.searchParams.set('session_id', decodeURIComponent(encodedSession));
  return url;
}

async function request(url, { cookie, timeout, fetcher }, referer) {
  let current = new URL(url);
  const signal = AbortSignal.timeout(timeout);
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const headers = {};
    if (cookie && current.origin === origin) headers.Cookie = cookie;
    if (referer) headers.Referer = referer;
    const response = await fetcher(current, { headers, redirect: 'manual', signal });
    if (response.headers.get('cf-mitigated') === 'challenge') {
      throw new Error(`Cloudflare challenged the ${referer ? 'score' : 'tab page'} request (HTTP ${response.status})`);
    }
    const location = response.headers.get('location');
    if (response.status >= 300 && response.status < 400 && location) {
      const next = new URL(location, current);
      if (next.username || next.password || (next.origin !== current.origin && next.origin !== origin)) {
        throw new Error('Ultimate Guitar redirected away from the tab host. Check the signed-in session for this tab');
      }
      current = next;
      continue;
    }
    if (!response.ok || response.status === 206 || response.headers.has('content-range')) {
      throw new Error(`Ultimate Guitar did not return a complete ${referer ? 'score' : 'tab page'} (HTTP ${response.status})`);
    }
    return { response, url: current };
  }
  throw new Error('Ultimate Guitar returned too many redirects');
}

export async function exportRawTab(tab, { cookie, cache, timeout = 15000, fetcher = fetch } = {}) {
  const http = { cookie, timeout, fetcher };
  const { response, url } = await request(tab.url, http);
  const finalTab = tabFromUrl(url.href);
  if (finalTab.id !== tab.id) throw new Error('Ultimate Guitar redirected to a different tab');
  const { metadata, text, scoreUrl, downloadId } = rawPage(await response.text(), finalTab);
  if (!scoreUrl) return { metadata, files: [{ name: 'tab.txt', bytes: Buffer.from(text) }], issues: [] };

  const downloadUrl = downloadId ? communityDownloadUrl(downloadId, cookie) : null;
  const { response: score } = await request(downloadUrl ?? scoreUrl, http, finalTab.url);
  const bytes = Buffer.from(await score.arrayBuffer());
  const format = scoreExtension(bytes);
  if (format === 'xtz') {
    const gp = await recoverGuitarPro(bytes, { cache, timeout });
    return { metadata, files: [{ name: 'score.gp', bytes: gp }], issues: [] };
  }
  if (!/^gp(?:[345x])?$/.test(format ?? '')) throw new Error('Ultimate Guitar did not return a Guitar Pro score');
  return { metadata, files: [{ name: `score.${format}`, bytes }], issues: [] };
}
