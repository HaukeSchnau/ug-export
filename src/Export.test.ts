import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import { pageHtml } from "#/internal/fixtures.ts";
import { Export } from "./Export.ts";
import { Tab } from "./Tab.ts";
import { UltimateGuitar } from "./UltimateGuitar.ts";
import { Xtz } from "./Xtz.ts";

const official = "https://tabs.ultimate-guitar.com/tab/radiohead/creep-official-4169";
const encoder = new TextEncoder();
const guitarPro = encoder.encode("PK\x03\x04 Content/score.gpif");
const xtz = new Uint8Array([...encoder.encode("XTZ\0"), ...new Uint8Array(16), ...guitarPro]);

type Download = UltimateGuitar.Visit["download"];

const served = (html: string, download: Download) =>
  Layer.succeed(
    UltimateGuitar.Site,
    UltimateGuitar.Site.of({
      transport: "chrome",
      visit: () => Effect.succeed({ html, download }),
    }),
  );

const decoder = Layer.succeed(
  Xtz.Decoder,
  Xtz.Decoder.of({ decode: (archive) => Effect.succeed(archive.subarray(20)) }),
);

const challenged: Download = (path) =>
  Effect.fail(
    UltimateGuitar.Challenged.make({
      url: `${UltimateGuitar.origin}${path}`,
      status: 403,
      transport: "chrome",
    }),
  );

const decodeManifest = Schema.decodeUnknownEffect(Schema.fromJsonString(Export.Manifest));

const exportTab = Effect.fn("Test.exportTab")(function* (
  output: string,
  html: string,
  download: Download,
) {
  return yield* Export.tab(yield* Tab.parse(official), output).pipe(
    Effect.provide(Layer.merge(served(html, download), decoder)),
  );
});

const folder = Effect.fn("Test.folder")(function* (outcome: Export.Outcome) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;

  const manifest = yield* decodeManifest(
    yield* fs.readFileString(path.join(outcome.path, "manifest.json")),
  );

  return { files: (yield* fs.readDirectory(outcome.path)).toSorted(), manifest };
});

describe("Export.tab", () => {
  it.effect("saves a text tab's page data with a manifest", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const output = yield* fs.makeTempDirectoryScoped();
      const outcome = yield* exportTab(output, pageHtml(), () => Effect.die("no score to fetch"));
      const { files, manifest } = yield* folder(outcome);

      expect(outcome.status).toBe("complete");
      expect(outcome.path.endsWith("/radiohead-creep-chords-4169")).toBe(true);
      expect(files).toEqual(["manifest.json", "page.json"]);
      expect(manifest).toMatchObject({
        status: "complete",
        transport: "chrome",
        tab: { id: "4169", artist: "Radiohead", title: "Creep", type: "Chords" },
        issues: [],
      });
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("saves an XTZ score as downloaded and the Guitar Pro file inside it", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const output = yield* fs.makeTempDirectoryScoped();
      const requested: Array<string> = [];

      const outcome = yield* exportTab(
        output,
        pageHtml({ type: "Official", binaryId: "a%2Fb%3D" }),
        (route) => {
          requested.push(route);

          return Effect.succeed(xtz);
        },
      );

      const { files, manifest } = yield* folder(outcome);

      expect(requested).toEqual(["/download/public/a%2Fb%3D"]);
      expect(files).toEqual(["manifest.json", "page.json", "score.gp", "score.xtz"]);
      expect(new Uint8Array(yield* fs.readFile(path.join(outcome.path, "score.gp")))).toEqual(
        guitarPro,
      );
      expect(manifest.files.map((file) => [file.name, file.from])).toEqual([
        ["page.json", null],
        ["score.xtz", null],
        ["score.gp", "score.xtz"],
      ]);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("never lets a blocked download replace a saved score", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const output = yield* fs.makeTempDirectoryScoped();
      const html = pageHtml({ type: "Official", binaryId: "score" });

      const first = yield* exportTab(output, html, challenged);

      expect(first.status).toBe("partial");
      expect((yield* folder(first)).files).toEqual(["manifest.json", "page.json"]);

      const second = yield* exportTab(output, html, () => Effect.succeed(xtz));

      expect(second.status).toBe("complete");

      const third = yield* exportTab(output, html, challenged);

      expect(third.status).toBe("kept");
      expect(yield* folder(third)).toMatchObject({
        files: ["manifest.json", "page.json", "score.gp", "score.xtz"],
        manifest: { status: "complete" },
      });
      expect((yield* fs.readDirectory(output)).length).toBe(1);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );
});
