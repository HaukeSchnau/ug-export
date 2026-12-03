import { createHash } from "node:crypto";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import { Page } from "./Page.ts";
import { Score } from "./Score.ts";
import type { Tab } from "./Tab.ts";
import { UltimateGuitar } from "./UltimateGuitar.ts";
import { Xtz } from "./Xtz.ts";

export const Status = Schema.Literals(["complete", "partial"]);

export const Manifest = Schema.Struct({
  version: Schema.Literal(2),
  exportedAt: Schema.String,
  transport: UltimateGuitar.Transport,
  tab: Schema.Struct({
    id: Schema.String,
    url: Schema.String,
    artist: Schema.String,
    title: Schema.String,
    type: Schema.String,
  }),
  status: Status,
  files: Schema.Array(
    Schema.Struct({
      name: Schema.String,
      bytes: Schema.Int,
      sha256: Schema.String,
      /** The file this one was decoded from, or null for what Ultimate Guitar sent. */
      from: Schema.NullOr(Schema.String),
    }),
  ),
  /** Why the export is partial. */
  issues: Schema.Array(Schema.String),
});

export interface Manifest extends Schema.Schema.Type<typeof Manifest> {}

export interface Outcome {
  /** `kept`: the export was incomplete and an earlier, fuller one stays in place. */
  readonly status: typeof Status.Type | "kept";
  readonly path: string;
  readonly issues: ReadonlyArray<string>;
}

export class Exists extends Schema.TaggedError<Exists, { readonly brand: unique symbol }>()(
  "Export.Exists",
  { path: Schema.String },
) {
  override get message() {
    return `${this.path} already exists`;
  }
}

interface File {
  readonly name: string;
  readonly bytes: Uint8Array;
  readonly from: string | null;
}

interface ScoreFiles {
  readonly files: ReadonlyArray<File>;
  readonly issues: ReadonlyArray<string>;
}

const encoder = new TextEncoder();
const json = (value: Schema.Json) => encoder.encode(`${JSON.stringify(value, null, 2)}\n`);
const sha256 = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

// Ultimate Guitar's binary ids are already percent-encoded for its download path.
const binaryIdPattern = /^(?:[\w.~+-]|%[\da-f]{2})+$/iu;

/** The export's folder name: the tab address's artist and slug, which end in the tab id. */
const folderName = (page: Page.Data) => {
  const segments = new URL(page.href).pathname.split("/").filter((part) => part !== "");
  const named = segments.length === 3 ? `${segments[1]}-${segments[2]}` : `tab-${page.id}`;

  return named.toLowerCase().replace(/[^a-z0-9_-]+/gu, "-");
};

const issue = (message: string): ScoreFiles => ({ files: [], issues: [message] });

/** The score files of a tab: the download itself, and the Guitar Pro file inside an XTZ. */
const scoreFiles = Effect.fn("Export.scoreFiles")(function* (
  page: Page.Data,
  visit: UltimateGuitar.Visit,
) {
  if (Option.isNone(page.binaryId)) return { files: [], issues: [] } satisfies ScoreFiles;

  if (!page.scoreAccess) return issue("Ultimate Guitar does not let this session open the score.");

  if (!binaryIdPattern.test(page.binaryId.value)) {
    return issue("The page links its score in an unexpected form.");
  }

  const downloaded = yield* visit
    .download(`/download/public/${page.binaryId.value}`)
    .pipe(Effect.result);

  if (downloaded._tag === "Failure") return issue(downloaded.failure.message);

  const bytes = downloaded.success;
  const format = Score.sniff(bytes);

  if (Option.isNone(format))
    return issue("Ultimate Guitar sent something other than a score file.");

  const score: File = { name: `score.${format.value}`, bytes, from: null };

  if (format.value !== "xtz") return { files: [score], issues: [] } satisfies ScoreFiles;

  const decoder = yield* Xtz.Decoder;
  const decoded = yield* decoder.decode(bytes).pipe(Effect.result);

  return decoded._tag === "Success"
    ? ({
        files: [score, { name: "score.gp", bytes: decoded.success, from: score.name }],
        issues: [],
      } satisfies ScoreFiles)
    : ({ files: [score], issues: [decoded.failure.message] } satisfies ScoreFiles);
});

/**
 * Moves a finished export into place. An incomplete export replaces an earlier one only when it
 * holds every file the earlier one had, so a blocked download never costs a saved score.
 */
const publish = Effect.fn("Export.publish")(function* (
  staging: string,
  target: string,
  status: typeof Status.Type,
) {
  const fs = yield* FileSystem.FileSystem;

  if (!(yield* fs.exists(target))) {
    yield* fs.rename(staging, target);

    return status;
  }

  const earlier = yield* fs.readDirectory(target);
  const current = new Set(yield* fs.readDirectory(staging));

  if (status === "partial" && !earlier.every((name) => current.has(name))) return "kept";

  const previous = `${staging}.previous`;

  yield* fs.rename(target, previous);
  yield* fs.rename(staging, target);
  yield* fs.remove(previous, { recursive: true });

  return status;
});

/**
 * Saves what Ultimate Guitar serves for one tab into `<output>/<artist>-<slug>`: the page's own tab
 * data, the score file as downloaded, and the Guitar Pro file inside an XTZ score.
 */
export const tab = Effect.fn("Export.tab")(function* (ref: Tab.Ref, output: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const site = yield* UltimateGuitar.Site;

  return yield* Effect.scoped(
    Effect.gen(function* () {
      const visit = yield* site.visit(ref);
      const page = yield* Page.fromHtml(ref, visit.html);
      const score = yield* scoreFiles(page, visit);

      const files: ReadonlyArray<File> = [
        { name: "page.json", bytes: json(page.record), from: null },
        ...score.files,
      ];

      const status = score.issues.length === 0 ? "complete" : "partial";

      const manifest: Manifest = {
        version: 2,
        exportedAt: DateTime.formatIso(yield* DateTime.now),
        transport: site.transport,
        tab: {
          id: page.id,
          url: page.href,
          artist: page.artist,
          title: page.title,
          type: page.type,
        },
        status,
        files: files.map((file) => ({
          name: file.name,
          bytes: file.bytes.length,
          sha256: sha256(file.bytes),
          from: file.from,
        })),
        issues: score.issues,
      };

      yield* fs.makeDirectory(output, { recursive: true });

      const staging = yield* fs.makeTempDirectory({ directory: output, prefix: ".ug-export-" });

      yield* Effect.addFinalizer(() => fs.remove(staging, { recursive: true }).pipe(Effect.ignore));

      for (const file of [...files, { name: "manifest.json", bytes: json(manifest), from: null }]) {
        yield* fs.writeFile(path.join(staging, file.name), file.bytes);
      }

      const target = path.join(output, folderName(page));
      const published = yield* publish(staging, target, status);

      return {
        status: published,
        path: target,
        issues:
          published === "kept"
            ? [
                ...score.issues,
                "The earlier export in this folder has files this one lacks, so it stays in place.",
              ]
            : score.issues,
      } satisfies Outcome;
    }),
  );
});

/** Writes the Guitar Pro file inside a saved XTZ archive next to it, as `<name>.gp`. */
export const decodeFile = Effect.fn("Export.decodeFile")(function* (file: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const decoder = yield* Xtz.Decoder;
  const bytes = yield* fs.readFile(file);

  if (Option.getOrUndefined(Score.sniff(bytes)) !== "xtz") {
    return yield* Xtz.DecodeFailed.make({ reason: `${file} is not an XTZ archive` });
  }

  const target = path.join(path.dirname(file), `${path.basename(file, path.extname(file))}.gp`);

  if (yield* fs.exists(target)) return yield* Exists.make({ path: target });

  const decoded = yield* decoder.decode(bytes);

  yield* fs.writeFile(target, decoded, { flag: "wx" });

  return target;
});

export * as Export from "./Export.ts";
