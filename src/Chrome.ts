import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import { chromium } from "playwright-core";
import { Tab } from "./Tab.ts";
import { UltimateGuitar } from "./UltimateGuitar.ts";

export const defaultPort = 9222;
export const defaultEndpoint = `http://127.0.0.1:${defaultPort}`;

export interface Options {
  /** Chrome's DevTools endpoint, such as `http://127.0.0.1:9222`. */
  readonly endpoint: string;
  readonly timeout: Duration.Duration;
}

export class Unreachable extends Schema.TaggedError<
  Unreachable,
  { readonly brand: unique symbol }
>()("Chrome.Unreachable", {
  endpoint: Schema.String,
  reason: Schema.String,
}) {
  override get message() {
    return `No usable Chrome at ${this.endpoint} (${this.reason}). Start one with \`ug-export chrome\` and sign in to Ultimate Guitar there.`;
  }
}

export class NotFound extends Schema.TaggedError<NotFound, { readonly brand: unique symbol }>()(
  "Chrome.NotFound",
  {
    tried: Schema.Array(Schema.String),
  },
) {
  override get message() {
    return `Found no Chrome or Chromium (tried ${this.tried.join(", ")}). Pass its path with --executable.`;
  }
}

const firstLine = (cause: unknown) =>
  (cause instanceof Error ? cause.message : String(cause)).split("\n")[0] ?? "";

const InPage = Schema.Struct({
  status: Schema.Int,
  challenged: Schema.Boolean,
  partial: Schema.Boolean,
  base64: Schema.NullOr(Schema.String),
});

const decodeInPage = Schema.decodeUnknownEffect(InPage);

// Playwright serializes this function into the tab page, so it may only use browser globals.
const fetchInPage = async (path: string) => {
  const response = await fetch(path, { credentials: "same-origin" });
  const status = response.status;
  const challenged = response.headers.get("cf-mitigated") === "challenge";
  const partial = status === 206 || response.headers.has("content-range");

  if (status !== 200 || challenged || partial) return { status, challenged, partial, base64: null };

  const bytes = new Uint8Array(await response.arrayBuffer());
  let binary = "";

  for (let start = 0; start < bytes.length; start += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(start, start + 0x8000));
  }

  return { status, challenged, partial, base64: btoa(binary) };
};

/** Reaches Ultimate Guitar through a running Chrome, with its cookies and Cloudflare clearance. */
export const layer = (options: Options) =>
  Layer.effect(UltimateGuitar.Site)(
    Effect.gen(function* () {
      const timeout = Duration.toMillis(options.timeout);

      const unreachable = (reason: string) =>
        Unreachable.make({ endpoint: options.endpoint, reason });

      const browser = yield* Effect.acquireRelease(
        Effect.tryPromise({
          try: () => chromium.connectOverCDP(options.endpoint, { timeout }),
          catch: (cause) => unreachable(firstLine(cause)),
        }),
        // For a browser it attached to, Playwright closes only what it opened and disconnects.
        (browser) => Effect.promise(() => browser.close()),
      );

      const context = browser.contexts()[0];

      if (context === undefined) return yield* unreachable("it has no browser window");

      const failed = (url: string, reason: string) =>
        UltimateGuitar.RequestFailed.make({ url, reason });

      const visit = Effect.fn("Chrome.visit")(function* (ref: Tab.Ref) {
        const page = yield* Effect.acquireRelease(
          Effect.tryPromise({
            try: () => context.newPage(),
            catch: (cause) => failed(ref.href, firstLine(cause)),
          }),
          (page) => Effect.promise(() => page.close()),
        );

        const response = yield* Effect.tryPromise({
          try: () => page.goto(ref.href, { waitUntil: "domcontentloaded", timeout }),
          catch: (cause) => failed(ref.href, firstLine(cause)),
        });

        if (response === null) return yield* failed(ref.href, "Chrome opened no page");

        if (response.headers()["cf-mitigated"] === "challenge") {
          return yield* UltimateGuitar.Challenged.make({
            url: ref.href,
            status: response.status(),
            transport: "chrome",
          });
        }

        const landed = new URL(page.url());

        if (Option.getOrUndefined(Tab.idOf(landed)) !== ref.id) {
          return yield* UltimateGuitar.SignInRequired.make({
            url: ref.href,
            location: landed.href,
          });
        }

        if (!response.ok()) {
          return yield* failed(ref.href, `Ultimate Guitar answered HTTP ${response.status()}`);
        }

        const html = yield* Effect.tryPromise({
          try: () => response.text(),
          catch: (cause) => failed(ref.href, firstLine(cause)),
        });

        const download = Effect.fn("Chrome.download")(function* (path: string) {
          const url = new URL(path, UltimateGuitar.origin).href;

          const result = yield* Effect.tryPromise({
            try: () => page.evaluate(fetchInPage, path),
            catch: (cause) => failed(url, firstLine(cause)),
          }).pipe(
            Effect.timeoutOrElse({
              duration: options.timeout,
              orElse: () =>
                Effect.fail(failed(url, `no answer within ${Duration.format(options.timeout)}`)),
            }),
          );

          const { status, challenged, partial, base64 } = yield* decodeInPage(result).pipe(
            Effect.mapError(() => failed(url, "the page returned no file")),
          );

          if (challenged) {
            return yield* UltimateGuitar.Challenged.make({ url, status, transport: "chrome" });
          }

          if (partial) return yield* failed(url, "Ultimate Guitar sent part of the file");

          if (base64 === null) return yield* failed(url, `Ultimate Guitar answered HTTP ${status}`);

          return Uint8Array.fromBase64(base64);
        });

        return { html, download } satisfies UltimateGuitar.Visit;
      });

      return UltimateGuitar.Site.of({ transport: "chrome", visit });
    }),
  );

export interface StartOptions {
  readonly port: number;
  /** The profile directory, which keeps the Ultimate Guitar sign-in between runs. */
  readonly profile: string;
  readonly executable: Option.Option<string>;
}

const installed =
  process.platform === "darwin"
    ? [
        "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
        "/Applications/Chromium.app/Contents/MacOS/Chromium",
      ]
    : ["google-chrome-stable", "google-chrome", "chromium", "chromium-browser"];

/**
 * Runs Chrome with its own profile and DevTools on localhost until the window closes. Chrome
 * accepts a debugging port only together with a profile directory other than the default one.
 */
export const start = Effect.fn("Chrome.start")(function* (options: StartOptions) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;

  const candidates = Option.match(options.executable, {
    onNone: () => installed,
    onSome: (path) => [path],
  });

  const args = [
    `--user-data-dir=${options.profile}`,
    `--remote-debugging-port=${options.port}`,
    "--remote-debugging-address=127.0.0.1",
    "--no-first-run",
    "--no-default-browser-check",
    UltimateGuitar.origin,
  ];

  for (const executable of candidates) {
    const handle = yield* spawner
      .spawn(
        ChildProcess.make(executable, args, {
          stdin: "ignore",
          stdout: "ignore",
          stderr: "ignore",
        }),
      )
      .pipe(Effect.option);

    if (Option.isSome(handle)) {
      return yield* handle.value.exitCode.pipe(Effect.orElseSucceed(() => 0));
    }
  }

  return yield* NotFound.make({ tried: candidates });
});

export * as Chrome from "./Chrome.ts";
