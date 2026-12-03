# Ultimate Guitar exporter

Pass one or more exact Ultimate Guitar tab URLs to `ug-export.mjs`. Each URL gets an export directory named after its tab ID, with a `manifest.json` that lists the files, SHA-256 hashes, and any failures. Repeating a run creates a new directory.

Requires Node.js 22 or later.

## Repository contents

- `ug-export.mjs` is the command-line entry point. Keep the adjacent `.mjs` files with it. They handle web requests, Guitar Pro recovery, browser capture, and structured score exports.
- `package.json` and `package-lock.json` pin the dependencies installed by `npm ci`.
- `test/` contains synthetic fixtures. Run `npm test` with Chrome installed, or set `UG_TEST_BROWSER` to an installed Chromium executable.

Keep downloaded scores, generated exports, browser profiles, and login cookies outside the tracked files.

## Raw exports in Node

The default export runs in Node. It writes the original Guitar Pro file from an interactive score, or `tab.txt` from a regular tab or chord URL, along with a manifest. Scripts can also pass `--raw` explicitly.

```sh
npm ci
node ug-export.mjs 'https://tabs.ultimate-guitar.com/tab/radiohead/creep-chords-4169'
node ug-export.mjs --from-score ./score.xtz
```

For a URL that requires an account, pass `--cookie-file` with the one-line Cookie header containing your Ultimate Guitar login cookies. Keep the file private. A single `SESSIONUG` value was insufficient in the signed-in test.

When the page confirms the sign-in and enables the community Guitar Pro download, the CLI submits the site's Download form. A live download of Radiohead's 15 Step produced a byte-identical `.gp5` in Node. Ordinary tab and chord URLs also passed live checks.

For Official scores, the CLI uses the player response. Ultimate Guitar served the signed-in Official page, then Cloudflare challenged the score request from Node. Two saved Official XTZ files decoded to byte-identical `.gp` files with `--from-score`.

To open an XTZ, the raw path runs Ultimate Guitar's stock WebAssembly decoder in Node. The first run downloads and hash-checks its public assets. Later runs use the local cache and can convert a saved XTZ offline. Use `--engine-cache DIR` to choose the cache location.

## Browser exports

Use `--full` to open Chrome or Chromium for URL exports and write the additional files described below. Passing `--cdp`, `--browser` or `--player-url` also selects full export mode unless you specify `--raw`.

```sh
npm ci
node ug-export.mjs --full --output ./exports 'https://tabs.ultimate-guitar.com/tab/radiohead/creep-chords-4169'
```

## Use a signed-in session

For live Official scores, use a signed-in Chrome session. Cloudflare challenged the score request in both Node and a fresh signed-in headless Chromium session. The browser only needs to fetch the XTZ. Once you have that file, `--from-score` recovers the original Guitar Pro file in Node.

Launch a dedicated Chrome profile with debugging enabled on localhost. Then sign in to Ultimate Guitar in that Chrome window. The exporter uses that Chrome session for the requests and downloads.

On macOS, run the following in a separate terminal. [Chrome remote debugging documentation](https://developer.chrome.com/blog/remote-debugging-port)

```sh
"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" \
  --user-data-dir="$HOME/.ug-export-chrome" \
  --remote-debugging-port=9222
```

```sh
node ug-export.mjs --cdp http://127.0.0.1:9222 --output ./exports 'TAB_URL_1' 'TAB_URL_2'
```

## Output

- The original Guitar Pro, Power Tab, or MuseScore file when a download or the browser's ordinary playback request returns a complete, recognized score. The exporter saves those bytes directly, so the file keeps its tracks and notation details.
- `score.json` and `score.mid` for Guitar Pro GP3–GP8 files. The JSON has a small `summary` for track names, tuning, tempo and measure count. The `score` field contains alphaTab's full model, including staves, measures, voices, beats, notes and articulations. MIDI is a multitrack playback rendition. Keep the original score for source-specific details. [alphaTab score model and JSON](https://www2.alphatab.net/docs/features/export/score-to-json)
- `score.xtz` when the authenticated player receives an Ultimate Guitar playback file. The archive retains the original bytes.
- `score.gp` and `score.gpif` when the player decodes an embedded Guitar Pro score from the XTZ. The `.gp` file is the original archive, including its settings and layout files. The `.gpif` is the original score XML with written notes, voices, ties, articulations, and repeats. The exporter also creates the usual `score.json` and `score.mid` from the recovered Guitar Pro source.
- `score-notes.json` for XTZ files the player opens. It records each instrument's note positions in seconds, MIDI pitches, guitar strings and frets, percussion hits, and any section markers and timed chord symbols the player supplies.
- `score-notation.json` for XTZ files the player's Guitar Pro reader opens. It preserves the reader's full response, including measures, written durations, rests, dots, tuplets, voices, exact tuning pitches, chord shapes, lyrics, and the strumming and chord tracks. The `sourceMetadata` and `player` fields preserve the metadata reader's response and the metadata the player returns after loading.
- `score-playback.json` for XTZ files that initialize the player's synthesizer. It preserves all channel events, note-on and note-off ticks, velocities, program and bank assignments, the tempo map, and the metronome's bar and beat grid.
- `score-style.mss` when the player returns its MuseScore engraving style. The exporter saves the XML bytes directly.
- `tracks.json` and `track-*.png` when an Official score renders in Chrome. The index gives each instrument's name, any tuning, key and capo shown in the player, and whether capture reached the end. `startY` and `endY` record the overlapping ranges of each image in CSS pixels. The PNGs preserve the rendered notation at Chrome's device resolution.
- `tab.txt` and `tab.json` for text tablature, chord sheets, and Official chord charts that load. JSON retains the source text blocks and chord positions as UTF-16 offsets into each block.
- `tab.pdf` when the site's print view opens. Chrome renders that view to PDF.

Use `manifest.json` as the entry point for a script or local agent. `metadata.scoreModels` lists the JSON files and their track summaries, including note counts, so callers can inspect a score before loading the full model. You can convert an existing Guitar Pro file without opening Chrome.

```sh
node ug-export.mjs --full --from-score --output ./exports './arrangement.gp5'
```

The CLI exits with code `1` if any tab is incomplete. It still writes the files it received, and reports an Official chord chart without a score as partial. Ultimate Guitar offers an Official score player and a website Print command. [Ultimate Guitar score download guide](https://help.ultimate-guitar.com/en/articles/6749046-website-how-to-download-guitar-pro-and-power-tabs) · [Ultimate Guitar print guide](https://help.ultimate-guitar.com/en/articles/6735529-website-how-to-download-and-print-tabs)

## Read an Official score

The URL export reads the captured XTZ file through the player. To read an existing archive, keep its `manifest.json` next to it and use `--from-score`. Chrome opens the manifest's Ultimate Guitar player page and passes the saved bytes directly to the player. Use `--player-url TAB_URL` if the archive has no manifest, and `--cdp` if the page needs your signed-in Chrome session.

```sh
node ug-export.mjs --cdp http://127.0.0.1:9222 --from-score \
  --output ./exports ./exports/ultimate-guitar-1911339/score.xtz
```

The manifest's `metadata.officialNotes` lists the original source files and the player exports. Open `score.gp` in a Guitar Pro editor. For code, use `score.json` for the parsed score model and `score.gpif` for Guitar Pro fields in their original XML. The exporter compares the decoded archive bytes from both player readers before saving the source.

In `score-notes.json`, read `tracks[].positions[]` for fret prompts and pitch checks. Each position gives `timeSeconds` and a `notes` array. Use `notes[].midi` for the MIDI pitch or percussion number. Pitched notes also carry the player's `fretboard.string`, numbered from 1 on the highest string, and `fretboard.fret`, where 0 is open. The player can supply guitar fingerings for parts such as piano and vocals. Each pitch and fingering appears once at a given cursor position even if the player displays it on multiple staves.

Use `timeSeconds` to align parts. The player can condense empty measures, so the JSON records positions where it highlighted notes. A tie can show the same pitch at successive positions.

```sh
jq '.score.tracks[] | select(.name == "Lead Guitar 1 (Clean)") | .staves[0].bars[0]' \
  ./exports/score-score/score.json
```

Use `score.tracks[].measures[].beats[].voices[]` in `score-notation.json` for written rhythm. Subtract `firstBeatTick` from `beat.start` to get a tick offset at `ticksPerQuarter`. A voice's `duration` uses a signed Guitar Pro byte, so 254 is a whole note, 255 a half note, 0 a quarter note, and 1 an eighth note. Read `dotted` and `tuplet` along with the base duration. `restvoice` marks a rest and `empty` marks a placeholder voice. When a measure omits meter or tempo, carry the previous setting forward. The original chord names, fret arrays, marker information, lyrics, and player metadata retain their native field names.

Use `score-playback.json` for release timing and the order the song plays in. `partIds[i]` links `sequence.tracks[i]` to its instrument in the player metadata. Ticks use `sequence.division` ticks per quarter note. Each `tempomap` entry contains a tick and microseconds per quarter note. Each `metronome.timesig` entry contains a bar's starting tick, meter numerator, and ticks per denominator unit. In a channel event, the first value is the tick and the third is the event code. For event code 2 the fourth value is the MIDI pitch and the fifth is velocity, where 0 indicates a note-off. The full sequence retains the other event codes and values as emitted by the player. The playback grid follows repeats in playback order.

A part's `complete` flag in the cursor export means the cursor reached the last position the player offered. The manifest reports a partial export if the player yields no complete embedded source or any requested capture fails. The archive and any successful captures are still saved.

Both verified Official archives yielded their complete embedded scores. "Creep" has 9 written tracks and 90 measures. "Stern Über Bethlehem" has 16 written tracks and 42 measures. Both include the chord and strumming tracks. A control score verified byte-for-byte recovery and retained written ties, repeats, staccato, let-ring, slides, triplets, meter, and tempo changes.

Ultimate Guitar's terms restrict sharing files obtained through the service with third parties. Use local processing or material you have permission to share when sending exports to an external AI service. [Ultimate Guitar terms, section 6.2](https://www.ultimate-guitar.com/about/tos.htm)
