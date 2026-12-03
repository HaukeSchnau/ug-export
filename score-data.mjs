import { importer, midi, model } from '@coderline/alphatab';

const guitarProFile = /\.(?:gp|gp[345x])$/i;

function staffSummary(staff) {
  let noteCount = 0;
  for (const bar of staff.bars) {
    for (const voice of bar.voices) {
      for (const beat of voice.beats) noteCount += beat.notes.length;
    }
  }
  return {
    tuning: staff.tuning,
    capo: staff.capo,
    percussion: staff.isPercussion,
    measureCount: staff.bars.length,
    noteCount,
  };
}

function scoreSummary(score) {
  return {
    title: score.title,
    artist: score.artist,
    album: score.album,
    initialTempo: score.tempo,
    measureCount: score.masterBars.length,
    tracks: score.tracks.map((track, index) => ({
      index,
      name: track.name,
      midiProgram: track.playbackInfo.program,
      staves: track.staves.map(staffSummary),
    })),
  };
}

export function withScoreData(exported) {
  const files = [...exported.files];
  const issues = [...exported.issues];
  const scoreModels = [];
  for (const file of exported.files) {
    if (!guitarProFile.test(file.name)) continue;
    const stem = file.name.replace(guitarProFile, '');
    let score;
    try {
      score = importer.ScoreLoader.loadScoreFromBytes(file.bytes);
      const json = {
        version: 1,
        model: 'alphaTab',
        source: file.name,
        summary: scoreSummary(score),
        score: JSON.parse(model.JsonConverter.scoreToJson(score)),
      };
      const name = `${stem}.json`;
      files.push({ name, bytes: Buffer.from(JSON.stringify(json) + '\n') });
      scoreModels.push({ file: name, source: file.name, summary: json.summary });
    } catch (error) {
      issues.push(`Could not read ${file.name} into a score model: ${error.message}`);
      continue;
    }
    try {
      const midiFile = new midi.MidiFile();
      midiFile.format = midi.MidiFileFormat.MultiTrack;
      const handler = new midi.AlphaSynthMidiFileHandler(midiFile, true);
      const generator = new midi.MidiFileGenerator(score, null, handler);
      generator.generate();
      files.push({ name: `${stem}.mid`, bytes: Buffer.from(midiFile.toBinary()) });
    } catch (error) {
      issues.push(`Could not render ${file.name} to MIDI: ${error.message}`);
    }
  }
  const metadata = scoreModels.length ? { ...exported.metadata, scoreModels } : exported.metadata;
  return { ...exported, files, issues, metadata };
}
