import { createHash, webcrypto } from "node:crypto";
import { isUint8Array } from "node:util/types";
import { createContext, Script } from "node:vm";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";
import * as HttpClient from "effect/http/HttpClient";
import { type Archive, findDecoded, scanArchives } from "#/internal/archiveScan.ts";
import { UltimateGuitar } from "./UltimateGuitar.ts";

// Ultimate Guitar's own decoder, pinned by hash: a new player build may change how it is called.
export const engineVersion = "4.2.2-notation.stable.37446584713";

const glue = {
  name: "6996.3103510db08ff6caf453f613281675a6.js",
  url: `${UltimateGuitar.origin}/static/public/build/ug_react_i18n_es6/202611/6996.3103510db08ff6caf453f613281675a6.js`,
  sha256: "331f82a6388b8f54a64f9d36fa4e93f7c4e9bcfd3fdfca51b8e573e442b59c46",
};

const wasm = {
  name: "xtzmain.wasm",
  url: `${UltimateGuitar.origin}/static/public/ug/player/native/${engineVersion}/wasm/xtzmain.wasm`,
  sha256: "b677d8ce577e2376f51ad82c581b3ef4c19ad0bfb5de24a17d0bef00c43e276a",
};

// The glue is a webpack chunk; this is the id of the module that exports the decoder's factory.
const factoryModule = "46996";

export class DecoderUnavailable extends Schema.TaggedError<
  DecoderUnavailable,
  { readonly brand: unique symbol }
>()("Xtz.DecoderUnavailable", { reason: Schema.String }) {
  override get message() {
    return `Ultimate Guitar's XTZ decoder is unavailable: ${this.reason}`;
  }
}

export class DecodeFailed extends Schema.TaggedError<
  DecodeFailed,
  { readonly brand: unique symbol }
>()("Xtz.DecodeFailed", { reason: Schema.String }) {
  override get message() {
    return `Could not decode the XTZ archive: ${this.reason}`;
  }
}

export class Decoder extends Context.Service<
  Decoder,
  {
    /** Returns the Guitar Pro file inside an XTZ archive, byte for byte. */
    readonly decode: (
      archive: Uint8Array,
    ) => Effect.Effect<Uint8Array, DecoderUnavailable | DecodeFailed>;
  }
>()("ug-export/Xtz/Decoder") {}

// The decoder is untyped Emscripten and webpack code. These are the calls ug-export makes into it;
// the schemas below check that each one is a function before it is called.
interface Engine {
  readonly ccall: (
    name: string,
    returns: "number" | null,
    types: ReadonlyArray<"number" | "string">,
    args: ReadonlyArray<number | string>,
  ) => number | null;
  readonly _malloc: (size: number) => number;
  readonly _free: (pointer: number) => void;
  /** Emscripten replaces this view when memory grows, so it is read from the module each time. */
  readonly HEAPU8: Uint8Array;
}

interface Hooks {
  readonly wasmBinary: Uint8Array;
  readonly onLogMessage: () => void;
  readonly onScoreMetaInfoRead: () => void;
  readonly onGPFileMetaRead: () => void;
}

type EngineFactory = (hooks: Hooks) => PromiseLike<Engine>;

interface ModuleExports {
  default?: EngineFactory;
}

interface WebpackRequire {
  readonly r: (exports: ModuleExports) => void;
  readonly d: (
    exports: ModuleExports,
    getters: Readonly<Record<string, () => EngineFactory>>,
  ) => void;
}

type WebpackModule = (module: undefined, exports: ModuleExports, require: WebpackRequire) => void;

const callable = <F>() => Schema.declare((u): u is F => Predicate.isFunction(u));

const EngineSchema = Schema.Struct({
  ccall: callable<Engine["ccall"]>(),
  _malloc: callable<Engine["_malloc"]>(),
  _free: callable<Engine["_free"]>(),
  // The heap comes from the decoder's own realm, where `instanceof Uint8Array` is false.
  HEAPU8: Schema.declare((u): u is Uint8Array => isUint8Array(u)),
});

const Sandbox = Schema.Struct({
  webpackChunkug_react_i18n_es6: Schema.Tuple([
    Schema.Tuple([
      Schema.Array(Schema.Finite),
      Schema.Record(Schema.String, callable<WebpackModule>()),
    ]),
  ]),
});

const Exports = Schema.Struct({ default: callable<EngineFactory>() });

const isEngine = Schema.is(EngineSchema);
const decodeSandbox = Schema.decodeUnknownEffect(Sandbox);
const decodeExports = Schema.decodeUnknownEffect(Exports);

const sha256 = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

/** Runs the webpack chunk in a context of its own and returns the decoder's factory. */
const loadFactory = Effect.fn("Xtz.loadFactory")(function* (source: Uint8Array) {
  const unavailable = (reason: string) => DecoderUnavailable.make({ reason });
  const self = {};

  // The glue reads these globals even for its score-only API.
  const context = createContext(
    { self, document: {}, window: {}, TextDecoder, performance, crypto: webcrypto },
    { codeGeneration: { strings: false, wasm: true } },
  );

  yield* Effect.try({
    try: () =>
      new Script(new TextDecoder().decode(source), { filename: glue.name }).runInContext(context, {
        timeout: 1000,
      }),
    catch: () => unavailable("its script failed to run"),
  });

  const sandbox = yield* decodeSandbox(self).pipe(
    Effect.mapError(() => unavailable("its script has an unexpected shape")),
  );

  const [[, modules]] = sandbox.webpackChunkug_react_i18n_es6;
  const module = modules[factoryModule];

  if (module === undefined) return yield* unavailable("its script lacks the decoder module");

  const exports: ModuleExports = {};

  const require: WebpackRequire = {
    r: () => {},
    d: (target, getters) => {
      for (const [name, get] of Object.entries(getters)) {
        Object.defineProperty(target, name, { get, enumerable: true });
      }
    },
  };

  yield* Effect.try({
    try: () => module(undefined, exports, require),
    catch: () => unavailable("its decoder module failed to load"),
  });

  const loaded = yield* decodeExports(exports).pipe(
    Effect.mapError(() => unavailable("its decoder module exports no factory")),
  );

  return loaded.default;
});

const run = Effect.fn("Xtz.run")(function* (
  factory: EngineFactory,
  binary: Uint8Array,
  archive: Uint8Array,
) {
  const failed = (reason: string) => DecodeFailed.make({ reason });
  let heap = (): Uint8Array => new Uint8Array();
  let afterMetadata: ReadonlyMap<string, Archive> = new Map();
  let afterNotation: ReadonlyMap<string, Archive> = new Map();

  const engine = yield* Effect.tryPromise({
    try: async () =>
      factory({
        wasmBinary: binary,
        onLogMessage: () => {},
        onScoreMetaInfoRead: () => {
          afterMetadata = scanArchives(heap());
        },
        onGPFileMetaRead: () => {
          afterNotation = scanArchives(heap());
        },
      }),
    catch: () => DecoderUnavailable.make({ reason: "its WebAssembly failed to start" }),
  });

  if (!isEngine(engine)) {
    return yield* DecoderUnavailable.make({
      reason: "its WebAssembly module has an unexpected shape",
    });
  }

  heap = () => engine.HEAPU8;

  const initialized = engine.ccall(
    "Initialize",
    "number",
    ["number", "number", "number", "number", "number", "string", "number"],
    [1, 1, 1, 1, 0, engineVersion, 0],
  );

  if (initialized !== 1) return yield* failed("the decoder did not initialize");

  const before = scanArchives(heap());
  const pointer = engine._malloc(archive.length);

  if (pointer === 0) return yield* failed("the decoder could not allocate memory for it");

  return yield* Effect.try({
    try: () => {
      heap().set(archive, pointer);

      for (const reader of ["ReadScoreMetaInfo", "ReadGPFileMeta"]) {
        engine.ccall(reader, null, ["number", "number", "string"], [pointer, archive.length, "{}"]);
      }

      return findDecoded(before, afterMetadata, afterNotation, archive.length);
    },
    catch: () => failed("the decoder rejected it"),
  }).pipe(
    Effect.filterOrFail(
      (decoded) => decoded !== undefined,
      () => failed("the decoder exposed no complete Guitar Pro score"),
    ),
    Effect.ensuring(Effect.sync(() => engine._free(pointer))),
  );
});

/** Decodes XTZ archives with Ultimate Guitar's decoder, downloaded once into `cache`. */
export const layer = (cache: string) =>
  Layer.effect(Decoder)(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const client = yield* HttpClient.HttpClient;
      const directory = path.join(cache, engineVersion);

      const fetchAsset = Effect.fn("Xtz.fetchAsset")(
        function* (file: typeof glue) {
          const response = yield* client.get(file.url);

          if (response.status !== 200) {
            return yield* DecoderUnavailable.make({
              reason: `${file.url} answered HTTP ${response.status}`,
            });
          }

          return new Uint8Array(yield* response.arrayBuffer);
        },
        Effect.catchTags({
          HttpClientError: (error) =>
            Effect.fail(DecoderUnavailable.make({ reason: error.message })),
        }),
      );

      const asset = Effect.fn("Xtz.asset")(function* (file: typeof glue) {
        const target = path.join(directory, file.name);
        const cached = yield* fs.readFile(target).pipe(Effect.option);

        if (cached._tag === "Some" && sha256(cached.value) === file.sha256) return cached.value;

        const bytes = yield* fetchAsset(file);

        if (sha256(bytes) !== file.sha256) {
          return yield* DecoderUnavailable.make({
            reason: `Ultimate Guitar changed ${file.name}; ug-export needs an update for the new player`,
          });
        }

        // The file appears under its final name only when complete. A failed write only costs a download.
        yield* Effect.gen(function* () {
          const partial = `${target}.${process.pid}.partial`;

          yield* fs.makeDirectory(directory, { recursive: true, mode: 0o700 });
          yield* fs.writeFile(partial, bytes, { mode: 0o600 });
          yield* fs.rename(partial, target);
        }).pipe(Effect.ignore);

        return bytes;
      });

      const assets = yield* Effect.cached(
        Effect.all([asset(glue), asset(wasm)], { concurrency: 2 }).pipe(
          Effect.flatMap(([script, binary]) =>
            loadFactory(script).pipe(Effect.map((factory) => ({ factory, binary }))),
          ),
        ),
      );

      return Decoder.of({
        decode: (archive) =>
          assets.pipe(Effect.flatMap(({ factory, binary }) => run(factory, binary, archive))),
      });
    }),
  );

export * as Xtz from "./Xtz.ts";
