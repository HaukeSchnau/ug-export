import assert from 'node:assert/strict';
import { test } from 'node:test';
import { exporter, importer, model } from '@coderline/alphatab';
import { withScoreData } from '../score-data.mjs';

test('keeps the native score and exports a round-trippable model and multitrack MIDI', () => {
  const score = importer.ScoreLoader.loadAlphaTex(String.raw`\title "Two-track score" .
\track "Lead" \staff {tabs} :4 3.6 5.6 5.5 7.5 |
\track "Bass" \staff {tabs} :4 3.4 5.4 5.3 7.3 |`);
  const original = { name: 'score.gp', bytes: Buffer.from(new exporter.Gp7Exporter().export(score)) };
  const result = withScoreData({ files: [original], issues: [] });
  assert.deepEqual(result.issues, []);
  assert.equal(result.files[0], original);
  const files = Object.fromEntries(result.files.map(file => [file.name, file.bytes]));
  const json = JSON.parse(files['score.json']);
  assert.equal(json.summary.measureCount, 1);
  assert.deepEqual(json.summary.tracks.map(track => track.name), ['Lead', 'Bass']);
  assert.deepEqual(json.summary.tracks.map(track => track.staves[0].noteCount), [4, 4]);
  assert.deepEqual(result.metadata.scoreModels, [{ file: 'score.json', source: 'score.gp', summary: json.summary }]);
  const restored = model.JsonConverter.jsonToScore(JSON.stringify(json.score));
  assert.deepEqual(restored.tracks.map(track => track.staves[0].bars[0].voices[0].beats[0].notes[0].fret), [3, 3]);
  assert.equal(files['score.mid'].subarray(0, 4).toString(), 'MThd');
  assert.equal(files['score.mid'].readUInt16BE(8), 1);
  assert.equal(files['score.mid'].readUInt16BE(10), 2);
});

test('retains an invalid native file and reports the model error', () => {
  const original = { name: 'score.gp', bytes: Buffer.from('invalid') };
  const result = withScoreData({ files: [original], issues: [] });
  assert.deepEqual(result.files, [original]);
  assert.match(result.issues[0], /Could not read score\.gp/);
});
