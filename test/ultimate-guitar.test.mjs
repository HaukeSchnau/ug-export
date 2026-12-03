import assert from 'node:assert/strict';
import { test } from 'node:test';
import { exporter, importer } from '@coderline/alphatab';
import { chromium } from 'playwright-core';
import { exportUltimateGuitar, scoreExtension, tabFromUrl } from '../ultimate-guitar.mjs';
import { withScoreData } from '../score-data.mjs';

const officialPlayer = `
  const listeners = {};
  const parts = [
    { num: 0, partName: 'Guitar', tuningString: 'E A D G B E ', capo: 0 },
    { num: 1, partName: 'Drums', isPercussion: 1 },
  ];
  const written = {
    tracks: [
      { name: 'Guitar', measures: [{
        numerator: 4, denominator: 4, tempo: 120,
        beats: [
          { start: 960, rest: 0, voices: [{ duration: 0, notes: [{ string: 6, fret: 3 }] }] },
          { start: 1920, rest: 1, voices: [{ duration: 0, restvoice: 1 }] },
        ],
      }] },
      { name: 'Drums', measures: [] },
      { name: 'Chord diagrams', measures: [] },
    ],
  };
  const playback = {
    division: 480, tempomap: [[0, 500000]],
    tracks: [
      { channels: [{ events: [[0, 0, 2, 43, 96], [479, 0, 2, 43, 0]] }] },
      { channels: [{ events: [[0, 0, 2, 36, 96]] }] },
    ],
  };
  function decodedHeap(archive, offset) {
    const heap = new Uint8Array(archive.length + 64);
    heap.set(archive.subarray(20), offset);
    return heap;
  }
  let part;
  let seconds;
  let moved = false;
  function seek(next) {
    moved = seconds !== next;
    seconds = next;
    listeners.onPlayHeadPositionSet(1, seconds);
  }
  const api = {
    version: 'test-player',
    _surfaceReady: true,
    _config: { listeners },
    _xtzAudioModule: { rpcSend() {} },
    _xtzMainWasmModule: { HEAPU8: decodedHeap(previousArchive, 8) },
    readScoreMetaInfo(archive) {
      if (!previousArchive.length) this._xtzMainWasmModule.HEAPU8 = decodedHeap(archive, 8);
      listeners.onScoreMetaInfoRead({ title: 'Song', composer: 'Test' });
    },
    readGPFileMeta(archive) {
      if (!previousArchive.length) this._xtzMainWasmModule.HEAPU8 = decodedHeap(archive, 32);
      listeners.onGPFileMetaRead(written);
    },
    requestScoreStyleBase64() {
      listeners.onScoreStyleBase64(btoa('<?xml version="1.0"?><museScore><Style/></museScore>'));
    },
    load() {
      listeners.onScoreLoaded(0, { title: 'Song', duration: 1, nmeasures: 1, parts, key: 3 });
      this._xtzAudioModule.rpcSend(10, JSON.stringify(['2', JSON.stringify(playback), '1']));
      return 1;
    },
    selectSinglePart(id) { part = id; seconds = -1; },
    setPlayableParts() {},
    setAutoscrollEnabled() {},
    setPlayPositionByTime: seek,
    movePlaybackPositionToNextBit() { seek(0.5); },
    _wasmCallSafe() {
      if (!moved || (seconds !== 0 && seconds !== 0.5)) return;
      listeners.onPlaybackPositionChanged(seconds, 0, 0, 0, seconds * 2);
      if (seconds !== 0) return;
      const fretboardInformation = part === 0
        ? [0, 0, 43, 3, 5, 0, 1, 0, 1, 43, 3, 5, 0, 1, 0, 0, 50, 5, 4, 0, 0]
        : [0, 0, 36, 36, 0, 0, 1, 0, 0, 42, 42, 0, 0, 1];
      listeners.onPlayingNotesInfo({ measureIndex: 0, fretboardInformation });
    },
  };
  const requireModule = () => ({ w: { api } });
  requireModule.m = { 36462: true };
  window.webpackChunkug_react_i18n_es6 = [];
  window.webpackChunkug_react_i18n_es6.push = ([, , ready]) => ready(requireModule);
`;

test('identifies Guitar Pro files without accepting a challenge document', () => {
  assert.equal(scoreExtension(Buffer.from('\x18FICHIER GUITAR PRO v5.00')), 'gp5');
  assert.equal(scoreExtension(Buffer.from('BCFZ')), 'gpx');
  assert.equal(scoreExtension(Buffer.from('<!DOCTYPE html><title>Just a moment...</title>')), null);
});

test('exports the Official chart and saves complete score responses', async t => {
  const executablePath = process.env.UG_TEST_BROWSER;
  const browser = await chromium.launch(executablePath ? { executablePath } : { channel: 'chrome' });
  const scoreBytes = Buffer.from('\x18FICHIER GUITAR PRO v5.00\0\x01\xff');
  const source = importer.ScoreLoader.loadAlphaTex(String.raw`\title "Written source" .
\track "Guitar" \staff {score tabs}
\ro :4 3.6 (-.6) r 5.6{sl} | \rc 2 :4 7.6 8.6 9.6 10.6`);
  const firstVoice = source.tracks[0].staves[0].bars[0].voices[0];
  firstVoice.beats[0].notes[0].isLetRing = true;
  firstVoice.beats[3].notes[0].isStaccato = true;
  const embeddedScore = Buffer.from(new exporter.Gp7Exporter().export(source));
  const header = Buffer.alloc(20);
  header.write('XTZ\0');
  const xtzBytes = Buffer.concat([header, embeddedScore]);
  const unmatched = Buffer.concat([header, Buffer.alloc(embeddedScore.length)]);
  const noNativeDownload = 'Ultimate Guitar provides Official scores in its player without a native download.';
  const fixtures = [
    {
      name: 'complete score',
      response: { status: 200, contentType: 'application/octet-stream', body: scoreBytes },
      issues: [],
      score: { name: 'score.gp5', bytes: scoreBytes },
    },
    {
      name: 'short URL and XTZ response',
      shortUrl: true,
      response: { status: 200, contentType: 'application/octet-stream', body: xtzBytes },
      issues: [],
      score: { name: 'score.xtz', bytes: xtzBytes },
    },
    {
      name: 'XTZ with only an unrelated file left in the player',
      shortUrl: true,
      previousArchive: xtzBytes.toString('base64'),
      response: { status: 200, contentType: 'application/octet-stream', body: unmatched },
      issues: ['The player did not expose a complete embedded Guitar Pro score.'],
      score: { name: 'score.xtz', bytes: unmatched },
    },
    {
      name: 'Cloudflare challenge',
      response: { status: 403, contentType: 'text/html', headers: { 'cf-mitigated': 'challenge' }, body: '<title>Just a moment...</title>' },
      issues: [noNativeDownload, 'Cloudflare challenged the score request (HTTP 403).'],
    },
    {
      name: 'incomplete score',
      response: { status: 206, contentType: 'application/octet-stream', body: scoreBytes },
      issues: [noNativeDownload, 'The player returned only part of the score file.'],
    },
  ];
  try {
    for (const fixture of fixtures) {
      await t.test(fixture.name, async () => {
        const page = await browser.newPage();
        try {
          const tab = tabFromUrl(fixture.shortUrl
            ? 'https://tabs.ultimate-guitar.com/tab/1'
            : 'https://tabs.ultimate-guitar.com/tab/example/song-official-1');
          await page.route(tab.url, route => route.fulfill({ contentType: 'text/html', body: `
            <main>
              <h1>Official Song Tab</h1>
              <button onclick="document.querySelector('pre').innerHTML = '  <span data-name=C>C</span>'">Chords</button>
              <pre> X</pre>
            </main>
            <script>
              const previousArchive = Uint8Array.fromBase64(${JSON.stringify(fixture.previousArchive ?? '')});
              ${fixture.shortUrl ? officialPlayer : ''}
              fetch('/download/public/score');
            </script>
          ` }));
          await page.route('**/download/public/score', route => route.fulfill(fixture.response));

          const result = await exportUltimateGuitar(page, tab, 5000);
          const files = Object.fromEntries(result.files.map(file => [file.name, file.bytes]));
          assert.deepEqual(result.issues, fixture.issues);
          assert.equal(files['tab.txt'].toString(), '  C');
          assert.deepEqual(JSON.parse(files['tab.json']).blocks[0].chords, [{ offset: 2, symbol: 'C', text: 'C' }]);
          assert.equal(result.tab.type, 'official');
          const score = result.files.find(file => file.name.startsWith('score.'));
          assert.deepEqual(score, fixture.score);
          if (fixture.shortUrl) {
            const { tracks } = JSON.parse(files['score-notes.json']);
            assert.deepEqual(tracks.map(track => track.complete), [true, true]);
            assert.deepEqual(tracks[0].positions.map(position => [position.timeSeconds, position.notes.length]), [[0, 1]]);
            const [guitar] = tracks[0].positions[0].notes;
            assert.equal(guitar.midi, 43);
            assert.deepEqual(guitar.fretboard, { string: 6, fret: 3 });
            assert.deepEqual(tracks[1].positions[0].notes.map(note => note.midi), [36, 42]);
            assert.ok(tracks[1].positions[0].notes.every(note => !note.fretboard));
            const [summary] = result.metadata.officialNotes;
            assert.equal(summary.file, 'score-notes.json');
            assert.equal(summary.notationTrackCount, 3);
            const notation = JSON.parse(files[summary.notationFile]);
            assert.equal(notation.player.key, 3);
            assert.equal(notation.sourceMetadata.composer, 'Test');
            assert.equal(notation.score.tracks[0].measures[0].beats[1].voices[0].restvoice, 1);
            assert.equal(notation.score.tracks[2].name, 'Chord diagrams');
            const playback = JSON.parse(files[summary.playbackFile]);
            assert.deepEqual(playback.partIds, [0, 1]);
            assert.deepEqual(playback.sequence.tracks[0].channels[0].events[1], [479, 0, 2, 43, 0]);
            assert.match(files[summary.styleFile].toString(), /<museScore>/);
            if (fixture.response.body === xtzBytes) {
              assert.equal(summary.originalScoreFile, 'score.gp');
              assert.deepEqual(files['score.gp'], embeddedScore);
              assert.equal(summary.originalNotationFile, 'score.gpif');
              const xml = files['score.gpif'].toString();
              for (const marking of [/<Tie\b/, /<Repeat\b/, /<LetRing\b/, /<Accent>1<\/Accent>/, /name="Slide"/]) {
                assert.match(xml, marking);
              }
              const converted = withScoreData(result);
              assert.deepEqual(converted.issues, []);
              assert.equal(converted.metadata.scoreModels[0].file, 'score.json');
              assert.ok(converted.files.some(file => file.name === 'score.mid'));
            } else {
              assert.equal(summary.originalScoreFile, undefined);
              assert.equal(files['score.gp'], undefined);
            }
          }
        } finally {
          await page.close();
        }
      });
    }
  } finally {
    await browser.close();
  }
});
