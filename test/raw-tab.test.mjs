import assert from 'node:assert/strict';
import { test } from 'node:test';
import { exportRawTab } from '../raw-tab.mjs';
import { tabFromUrl } from '../ultimate-guitar.mjs';

function tabPage(tab, tabView, userId = 0) {
  const state = {
    config: { xtz: { hasAccess: true } },
    store: { user: { id: userId }, page: { data: { tab: { id: 1, song_name: 'Test & Song', ...tab }, tab_view: tabView } } },
  };
  const value = JSON.stringify(state).replaceAll('&', '&amp;').replaceAll('"', '&quot;');
  return new Response(`<div class="x js-store" data-content="${value}"></div>`);
}

test('exports regular chords as aligned text and preserves section labels', async () => {
  const tab = tabFromUrl('https://tabs.ultimate-guitar.com/tab/example/song-chords-1');
  const fetcher = async () => tabPage({ type: 'Chords' }, {
    wiki_tab: { content: '[tab][Intro]\r\n  [ch]C[/ch]   [ch]G[/ch]\r\nWords & music[/tab]' },
  });
  const result = await exportRawTab(tab, { fetcher });
  assert.equal(result.metadata.title, 'Test & Song');
  assert.deepEqual(result.files.map(file => file.name), ['tab.txt']);
  assert.equal(result.files[0].bytes.toString(), '[Intro]\r\n  C   G\r\nWords & music\n');
});

test('preserves a raw Guitar Pro file from the tab’s own player request', async () => {
  const tab = tabFromUrl('https://tabs.ultimate-guitar.com/tab/1');
  const bytes = Buffer.from('\x18FICHIER GUITAR PRO v5.00\0\x01\xff');
  const seen = [];
  const fetcher = async (url, request) => {
    seen.push(url.pathname);
    assert.equal(request.headers.Cookie, 'SESSIONUG=fixture');
    if (seen.length === 1) return tabPage({ type: 'Pro', tab_access_type: 'public' }, { binary_id: 'record%2Fencoded' });
    assert.equal(request.headers.Referer, tab.url);
    return new Response(bytes);
  };
  const { files } = await exportRawTab(tab, { cookie: 'SESSIONUG=fixture', fetcher });
  assert.deepEqual(seen, ['/tab/1', '/download/public/record%2Fencoded']);
  assert.deepEqual(files, [{ name: 'score.gp5', bytes }]);
});

test('uses the signed-in community download form without forwarding the Cookie header', async () => {
  const tab = tabFromUrl('https://tabs.ultimate-guitar.com/tab/example/song-guitar-pro-1');
  const bytes = Buffer.from('\x18FICHIER GUITAR PRO v5.00\0\x01\xff');
  const cookie = 'SESSIONUG=fixture%2Btoken; preference=fixture';
  let requests = 0;
  const fetcher = async (url, request) => {
    requests += 1;
    if (requests === 1) {
      assert.equal(request.headers.Cookie, cookie);
      return tabPage({ type: 'Pro', tab_access_type: 'public' }, { binary_id: 'record%2Fencoded' }, 42);
    }
    assert.equal(url.origin + url.pathname, 'https://www.ultimate-guitar.com/tab/download');
    assert.equal(url.searchParams.get('id'), 'record%2Fencoded');
    assert.equal(url.searchParams.get('session_id'), 'fixture+token');
    assert.equal(request.headers.Cookie, undefined);
    assert.equal(request.headers.Referer, tab.url);
    return new Response(bytes);
  };
  const { files } = await exportRawTab(tab, { cookie, fetcher });
  assert.equal(requests, 2);
  assert.deepEqual(files, [{ name: 'score.gp5', bytes }]);
});

test('stops when the tab page disables the community download', async () => {
  const tab = tabFromUrl('https://tabs.ultimate-guitar.com/tab/example/song-guitar-pro-1');
  let requests = 0;
  const fetcher = async () => {
    requests += 1;
    return tabPage({ type: 'Pro', tab_access_type: 'public' }, { binary_id: 'record', adsupp_binary_blocked: true }, 42);
  };
  await assert.rejects(exportRawTab(tab, { cookie: 'SESSIONUG=fixture', fetcher }), /did not grant access/);
  assert.equal(requests, 1);
});

test('stops when a score request is challenged', async () => {
  const tab = tabFromUrl('https://tabs.ultimate-guitar.com/tab/example/song-official-1');
  let requests = 0;
  const fetcher = async () => {
    requests += 1;
    if (requests === 1) return tabPage({ type: 'Official', tab_access_type: 'public' }, { binary_id: 'record' });
    return new Response('<title>Just a moment</title>', { status: 403, headers: { 'cf-mitigated': 'challenge' } });
  };
  await assert.rejects(exportRawTab(tab, { fetcher }), /Cloudflare challenged the score request/);
  assert.equal(requests, 2);
});

test('does not forward a session to a redirected host', async () => {
  const tab = tabFromUrl('https://tabs.ultimate-guitar.com/tab/1');
  let requests = 0;
  const fetcher = async () => {
    requests += 1;
    return new Response(null, { status: 302, headers: { Location: 'https://www.ultimate-guitar.com/landing' } });
  };
  await assert.rejects(exportRawTab(tab, { cookie: 'SESSIONUG=fixture', fetcher }), /redirected away from the tab host/);
  assert.equal(requests, 1);
});
