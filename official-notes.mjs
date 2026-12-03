import { inflateRawSync } from 'node:zlib';
import { matchDecodedScore, scanDecodedScores } from './embedded-score.mjs';

function readyPlayer() {
  const chunks = globalThis.webpackChunkug_react_i18n_es6;
  if (!chunks || chunks.push === Array.prototype.push) return null;

  let requireModule;
  chunks.push([[`ug-export-${Math.random()}`], {}, require => { requireModule = require; }]);
  chunks.pop();
  // This is the module used by the website's player controls.
  const player = requireModule?.m?.[36462] && requireModule(36462).w?.api;
  if (!player?._surfaceReady || !player._config?.listeners) return null;
  return player;
}

function readPlayerScore({ player, base64, timeout }, scanDecodedScores, matchDecodedScore) {
  const listeners = player._config.listeners;
  const audio = player._xtzAudioModule;
  const sendToSynth = audio?.rpcSend;
  let playbackMessage;
  let notation;
  let sourceMetadata;
  let styleBase64;
  let metadataArchives;
  let notationArchives;
  let loaded;
  let playhead;
  let cursor;
  let noteInfo;
  const observers = {
    onScoreLoaded: (status, score) => { loaded = { status, score }; },
    onScoreMetaInfoRead: data => {
      sourceMetadata = data;
      metadataArchives = decodedArchives();
    },
    onGPFileMetaRead: data => {
      notation = data;
      notationArchives = decodedArchives();
    },
    onScoreStyleBase64: data => { styleBase64 = data; },
    onPlayHeadPositionSet: (ok, seconds) => { playhead = { ok, seconds }; },
    onPlaybackPositionChanged: (seconds, _x, _page, _measure, positionIndex) => {
      cursor = { seconds, positionIndex };
    },
    onPlayingNotesInfo: info => { noteInfo = info; },
  };
  const saved = Object.keys(observers).map(name => [name, listeners[name]]);
  const issues = [];

  const decodedArchives = () => scanDecodedScores(player._xtzMainWasmModule?.HEAPU8, bytes => bytes.toBase64());

  function readExtra(method, label, ...args) {
    try {
      player[method](...args);
    } catch {
      issues.push(`The player could not read the ${label}.`);
    }
  }

  function readPosition(move) {
    playhead = cursor = noteInfo = undefined;
    move();
    // The player dispatches note and cursor updates on its next frame.
    player._wasmCallSafe('Update', '', [], []);
    return { playhead, cursor, noteInfo };
  }

  function readPart(part, duration, deadline) {
    const positions = [];
    player.selectSinglePart(part.num);
    player.setPlayableParts([part.num]);
    const preview = readPosition(() => player.setPlayPositionByTime(duration * 0.75));
    let current = readPosition(() => player.setPlayPositionByTime(0));
    if (!current.cursor && preview.cursor?.seconds === 0) {
      current = { ...preview, playhead: current.playhead };
    }
    let previousSeconds = -1;
    let previousPosition;
    let sawCursor = false;
    while (Date.now() < deadline) {
      const { playhead, cursor, noteInfo } = current;
      if (!playhead?.ok || !Number.isFinite(playhead.seconds) || playhead.seconds < previousSeconds) break;
      if (playhead.seconds === previousSeconds && !(cursor?.positionIndex > (previousPosition ?? -1))) {
        return { positions, complete: sawCursor };
      }
      sawCursor ||= Number.isInteger(cursor?.positionIndex) && cursor.positionIndex >= 0;
      const rows = noteInfo?.fretboardInformation ?? [];
      if (!Array.isArray(rows) || rows.length % 7 !== 0) break;
      const activeRows = [];
      for (let offset = 0; offset < rows.length; offset += 7) {
        if (rows[offset + 6]) activeRows.push(rows.slice(offset, offset + 7));
      }
      if (activeRows.length) positions.push({ timeSeconds: playhead.seconds, activeRows });
      previousSeconds = playhead.seconds;
      previousPosition = cursor?.positionIndex;
      current = readPosition(() => player.movePlaybackPositionToNextBit());
    }
    return { positions, complete: false };
  }

  function capturePart(part, duration, deadline) {
    try {
      return readPart(part, duration, deadline);
    } catch {
      return { positions: [], complete: false };
    }
  }

  Object.assign(listeners, observers);
  if (typeof sendToSynth === 'function') {
    audio.rpcSend = function (method, args) {
      // This message initializes the audio worker with the full score sequence.
      if (method === 10) playbackMessage = args;
      return Reflect.apply(sendToSynth, this, arguments);
    };
  }
  try {
    const archive = Uint8Array.fromBase64(base64);
    const before = decodedArchives();
    readExtra('readScoreMetaInfo', 'source metadata', archive);
    readExtra('readGPFileMeta', 'written notation', archive);
    const embedded = matchDecodedScore(before, metadataArchives, notationArchives, archive.byteLength);
    const result = player.load(archive, { lazyLoadSF: true });
    const score = loaded?.score;
    if (result !== 1 || loaded?.status !== 0 || !Array.isArray(score?.parts) || !score.parts.length || !Number.isFinite(score.duration)) {
      throw new Error('the Ultimate Guitar player could not open this XTZ archive');
    }
    readExtra('requestScoreStyleBase64', 'engraving style');
    player.setAutoscrollEnabled(false);
    const deadline = Date.now() + timeout;
    const tracks = score.parts.map(part => ({
      id: part.num,
      name: part.partName,
      instrument: part.formatedPartName,
      playerInstrumentId: part.instrumentId,
      percussion: Boolean(part.isPercussion),
      tuning: part.isPercussion ? [] : (part.tuningString ?? '').trim().split(/\s+/).filter(Boolean),
      capo: part.isPercussion ? null : part.capo,
      ...capturePart(part, score.duration, deadline),
    }));
    const cursorData = {
      playerVersion: player.version,
      title: score.title,
      artist: score.subtitle,
      initialTempoBpm: score.startTempoBpm,
      playerDurationSeconds: score.duration,
      measureCount: score.nmeasures,
      sections: (score.marks ?? []).map(mark => ({
        name: mark.name,
        timeSeconds: mark.time,
        startMeasureIndex: mark.startIndex,
        endMeasureIndex: mark.endIndex,
      })),
      chords: (score.chords ?? []).map(chord => ({ symbol: chord.name, timeSeconds: chord.time / 1000 })),
      tracks,
    };
    return { cursorData, notation, sourceMetadata, playbackMessage, styleBase64, embedded, playerMetadata: score, issues };
  } finally {
    if (typeof sendToSynth === 'function') audio.rpcSend = sendToSynth;
    for (const [name, listener] of saved) listeners[name] = listener;
  }
}

// Playwright serializes one function for the tab, including these shared helpers.
const readPlayerScoreInPage = new Function('args',
  `return (${readPlayerScore})(args, ${scanDecodedScores}, ${matchDecodedScore});`);

function notesAtPosition(rows, percussion) {
  const notes = new Map();
  for (const row of rows) {
    const [, , pitch, fret, stringIndex] = row;
    const key = percussion ? String(pitch) : [pitch, fret, stringIndex].join(',');
    if (notes.has(key)) continue;
    const note = { midi: pitch };
    if (!percussion) note.fretboard = { string: stringIndex + 1, fret };
    notes.set(key, note);
  }
  return [...notes.values()];
}

function playbackSequence(message) {
  try {
    const [, json] = JSON.parse(message);
    const sequence = JSON.parse(json);
    if (Number.isInteger(sequence.division) && sequence.division > 0 &&
        Array.isArray(sequence.tempomap) && Array.isArray(sequence.tracks) && sequence.tracks.every(track =>
          Array.isArray(track.channels) && track.channels.every(channel => Array.isArray(channel.events)))) {
      return sequence;
    }
  } catch {
    return null;
  }
  return null;
}

function jsonFile(name, data) {
  return { name, bytes: Buffer.from(JSON.stringify(data) + '\n') };
}

function readGpif(bytes, entry) {
  const compressed = bytes.subarray(entry.offset, entry.offset + entry.compressedSize);
  let xml;
  if (entry.compression === 0) xml = compressed;
  if (entry.compression === 8) xml = inflateRawSync(compressed, { maxOutputLength: entry.size });
  if (!xml || xml.length !== entry.size || !xml.subarray(0, 512).includes(Buffer.from('<GPIF'))) {
    throw new Error('Invalid Guitar Pro score XML');
  }
  return xml;
}

export async function captureOfficialNotes(page, source, timeout) {
  const player = await page.waitForFunction(readyPlayer, undefined, { timeout });
  try {
    const {
      cursorData, notation, sourceMetadata, playbackMessage, styleBase64, embedded, playerMetadata, issues,
    } = await page.evaluate(readPlayerScoreInPage, {
      player,
      base64: source.bytes.toString('base64'),
      timeout,
    });
    const { tracks, ...metadata } = cursorData;
    const names = [];
    const normalized = tracks.map(({ positions, ...track }) => {
      if (!track.complete) names.push(track.name);
      return {
        ...track,
        positions: positions.map(({ activeRows, ...position }) => ({
          ...position,
          notes: notesAtPosition(activeRows, track.percussion),
        })),
      };
    });
    const header = {
      version: 1,
      source: source.name,
      playerVersion: metadata.playerVersion,
    };
    const stem = source.name.replace(/\.xtz$/i, '');
    const files = [jsonFile(`${stem}-notes.json`, {
      ...header, model: 'ultimate-guitar-player-cursor', ...metadata, tracks: normalized,
    })];
    const summary = {
      file: files[0].name,
      ...header,
      measureCount: metadata.measureCount,
      tracks: normalized.map(track => ({
        id: track.id,
        name: track.name,
        percussion: track.percussion,
        complete: track.complete,
        positionCount: track.positions.length,
        noteCount: track.positions.reduce((count, position) => count + position.notes.length, 0),
      })),
    };
    if (names.length) issues.push(`The player cursor could not reach the end of these parts: ${names.join(', ')}.`);

    if (embedded) {
      const bytes = Buffer.from(embedded.base64, 'base64');
      summary.originalScoreFile = `${stem}.gp`;
      files.push({ name: summary.originalScoreFile, bytes });
      try {
        const xml = readGpif(bytes, embedded.gpif);
        summary.originalNotationFile = `${stem}.gpif`;
        files.push({ name: summary.originalNotationFile, bytes: xml });
      } catch {
        issues.push('Could not read the original notation XML from the embedded Guitar Pro score.');
      }
    } else {
      issues.push('The player did not expose a complete embedded Guitar Pro score.');
    }

    if (notation?.tracks?.length && Array.isArray(notation.tracks) &&
        notation.tracks.every(track => Array.isArray(track.measures))) {
      summary.notationFile = `${stem}-notation.json`;
      summary.notationTrackCount = notation.tracks.length;
      files.push(jsonFile(summary.notationFile, {
        ...header,
        model: 'ultimate-guitar-notation',
        ticksPerQuarter: 960,
        firstBeatTick: 960,
        score: notation,
        sourceMetadata,
        player: playerMetadata,
      }));
    } else {
      issues.push('The player returned no written notation model.');
      summary.metadataFile = `${stem}-metadata.json`;
      files.push(jsonFile(summary.metadataFile, { ...header, sourceMetadata, player: playerMetadata }));
    }

    const sequence = playbackSequence(playbackMessage);
    if (sequence) {
      summary.playbackFile = `${stem}-playback.json`;
      const partIds = playerMetadata.parts.map(part => part.num);
      const partsMatch = partIds.length === sequence.tracks.length;
      if (!partsMatch) issues.push('The playback track count differs from the player instrument count.');
      files.push(jsonFile(summary.playbackFile, {
        ...header,
        model: 'ultimate-guitar-synth',
        partIds: partsMatch ? partIds : null,
        sequence,
      }));
    } else {
      issues.push('The player returned no synthesizer sequence.');
    }

    const style = typeof styleBase64 === 'string' && Buffer.from(styleBase64, 'base64');
    if (style && /<museScore\b/.test(style.subarray(0, 256).toString('utf8'))) {
      summary.styleFile = `${stem}-style.mss`;
      files.push({ name: summary.styleFile, bytes: style });
    } else {
      issues.push('The player returned no engraving style.');
    }

    return { files, summary, issues };
  } finally {
    await player.dispose();
  }
}

export async function withOfficialNotes(page, exported, timeout) {
  const archives = exported.files.filter(file => /\.xtz$/i.test(file.name));
  if (!archives.length) return exported;
  const files = [...exported.files];
  const issues = [...exported.issues];
  const officialNotes = [];
  for (const archive of archives) {
    try {
      const { files: captured, summary, issues: captureIssues } = await captureOfficialNotes(page, archive, timeout);
      files.push(...captured);
      officialNotes.push(summary);
      issues.push(...captureIssues);
    } catch (error) {
      const detail = error.name === 'TimeoutError'
        ? 'the player did not initialize in Chrome'
        : error.message.replace(/^page\.evaluate: (?:Error: )?/, '').split('\n')[0];
      issues.push(`Could not read note positions from ${archive.name}: ${detail}.`);
    }
  }
  const metadata = officialNotes.length ? { ...exported.metadata, officialNotes } : exported.metadata;
  return { ...exported, files, issues, metadata };
}
