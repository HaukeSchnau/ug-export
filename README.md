# ug-export

`ug-export` saves Ultimate Guitar tabs as the data Ultimate Guitar serves. For each tab it keeps the page's own record of the tab, the score file as downloaded, and for an XTZ score the Guitar Pro file inside it. It saves nothing you could compute from those files, such as MIDI, a JSON score model or rendered notation.

```sh
nix run git+https://knot.schnau.dev/schnau.dev/ug-export -- \
  https://tabs.ultimate-guitar.com/tab/radiohead/creep-chords-4169
```

## Commands

```sh
ug-export [-o DIR] [--cookie FILE | --chrome[=ENDPOINT]] TAB_URL...
ug-export decode FILE.xtz...
ug-export chrome [--port 9222] [--profile DIR] [--executable PATH]
```

A tab URL is the address the site links, `https://tabs.ultimate-guitar.com/tab/<artist>/<slug>-<id>`. Ultimate Guitar no longer answers a bare `/tab/<id>`.

`decode` writes `FILE.gp` next to each saved XTZ archive and never overwrites a file. `chrome` starts the browser that `--chrome` uses, described below.

The exit code is 0 when every tab exported completely and 1 otherwise.

## What a tab folder holds

Each tab gets `<output>/<artist>-<slug>-<id>`, such as `radiohead-15-step-official-2645895`.

| File            | Contents                                                                                                                                                                                                   |
| --------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `page.json`     | The `tab` and `tab_view` objects of the page's `.js-store` state, as Ultimate Guitar sent them. `tab_view.tracking`, which holds analytics, is left out, and so is the account data the page also carries. |
| `score.<ext>`   | The score as downloaded, recognized by its first bytes: `gp3`, `gp4`, `gp5`, `gpx`, `gp`, `ptb`, `mscz` or `xtz`.                                                                                          |
| `score.gp`      | For an XTZ score, the Guitar Pro 7 file inside it, byte for byte.                                                                                                                                          |
| `manifest.json` | The tab, the transport, every file's size and SHA-256, which file each decoded file came `from`, the status and any issues. `Export.Manifest` in `src/Export.ts` is its schema.                            |

`page.json` is where a text tab lives: `tab_view.wiki_tab.content` holds the chords or tablature with Ultimate Guitar's `[ch]` and `[tab]` markup. It also holds what no score file has, such as the chord diagrams (`applicature`), strumming patterns, the time-synced lyrics of Official tabs (`lyrics_lines`), tuning, capo and key (`meta`), other versions, ratings and the latest comments.

A run that can't fetch the score still saves `page.json` and reports the folder as `partial`. A later run replaces a folder when it is complete, or when it holds every file the folder had. A blocked download never replaces a saved score; the run reports `kept` instead.

## Which session each tab needs

| Tab                         | Default                                    | `--cookie` | `--chrome`                 |
| --------------------------- | ------------------------------------------ | ---------- | -------------------------- |
| Chords, tabs, bass, ukulele | works                                      | works      | works                      |
| Guitar Pro score            | page only, Cloudflare challenges the score | page only  | works                      |
| Official score              | redirected to the sign-in                  | page only  | works, with a subscription |

That table is what a run on Dec 3, 2026 found, when `ug-export` still ran on Node. Cloudflare challenged every score download from Node, whether from a server or a home connection, and from headless Chromium too. A normal Chromium window at home with the same cookies passed.

`--cookie FILE` reads one line, the Cookie header of a signed-in tab page request as Chrome's DevTools shows it. Without the flag, `~/.config/ug-export/cookie` is used when it exists. The cookie goes only to `tabs.ultimate-guitar.com`, and a redirect elsewhere stops the request.

`ug-export chrome` starts Chrome, or Chromium on Linux, with its own profile in `~/.local/share/ug-export/chrome` and DevTools on `127.0.0.1:9222`. Sign in to Ultimate Guitar there once and keep the window open. `--chrome` then opens each tab in a new tab of that window, reads the page Chrome received and fetches the score from inside the page, so the request carries the window's cookies and Cloudflare clearance. `--chrome=http://127.0.0.1:9333` attaches to another DevTools endpoint, such as an SSH tunnel to a Chrome on another machine.

## XTZ decoding

Official scores come as XTZ archives: a 20-byte header and an encrypted Guitar Pro 7 file of the same length. `ug-export` runs Ultimate Guitar's own decoder from player build `4.2.2-notation.stable.37446584713`, a webpack chunk and a WebAssembly module. The first decode downloads both into `~/.cache/ug-export` and checks them against pinned SHA-256 hashes. The chunk runs in a `node:vm` context, and `ug-export` reads the decoded archive from the decoder's memory.

When Ultimate Guitar removes those files from its servers, decoding fails with "decoder is unavailable" on machines without the cache, and `src/Xtz.ts` needs the new build's URLs, hashes and module id.

## Development

```sh
nix develop
bun install
bun run check   # vp check: format, lint, type check
bun run test    # vp test run
bun src/main.ts --help
```

Bun installs the dependencies and runs the CLI. It also runs `vp` and the tests, because the dev shell's `node` is Bun. Vite+ bundles Vite and Vitest, so the `vite` and `vitest` versions in `package.json` follow its release, and `@effect/vitest` and `vp` resolve the same copies.

| Module                                      | Role                                                     |
| ------------------------------------------- | -------------------------------------------------------- |
| `src/main.ts`                               | The CLI                                                  |
| `src/Tab.ts`                                | Tab URLs                                                 |
| `src/Page.ts`                               | Reads the `.js-store` state of a tab page                |
| `src/UltimateGuitar.ts`                     | The `Site` service a transport provides, and its errors  |
| `src/Http.ts`, `src/Chrome.ts`              | The two transports. `Chrome.ts` also starts the browser. |
| `src/Score.ts`                              | Recognizes score formats                                 |
| `src/Xtz.ts`, `src/internal/archiveScan.ts` | The XTZ decoder                                          |
| `src/Export.ts`                             | Writes a tab folder and its manifest                     |

## Terms

Section 6.2 of Ultimate Guitar's [terms](https://www.ultimate-guitar.com/about/tos.htm) restricts sharing files obtained through the service with third parties. Keep exports private, and process them locally or with services you are allowed to share them with.
