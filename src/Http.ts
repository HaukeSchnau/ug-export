import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import type * as HttpClientResponse from "effect/http/HttpClientResponse";
import type { Tab } from "./Tab.ts";
import { UltimateGuitar } from "./UltimateGuitar.ts";

export interface Options {
  /** The `Cookie` header of a signed-in browser session. It only goes to the tab site. */
  readonly cookie: Option.Option<Redacted.Redacted>;
  readonly timeout: Duration.Duration;
}

export class InvalidCookie extends Schema.TaggedError<
  InvalidCookie,
  { readonly brand: unique symbol }
>()("Http.InvalidCookie", { file: Schema.String }) {
  override get message() {
    return `${this.file} should hold one line: the Cookie header of a signed-in Ultimate Guitar page request`;
  }
}

/** Reads a Cookie header as Chrome's DevTools shows it, with or without the `Cookie:` name. */
export const readCookie = Effect.fn("Http.readCookie")(function* (file: string) {
  const fs = yield* FileSystem.FileSystem;
  const header = (yield* fs.readFileString(file)).trim().replace(/^cookie:\s*/iu, "");

  if (header === "" || /[\n\r]/u.test(header)) return yield* InvalidCookie.make({ file });

  return Redacted.make(header);
});

const maxRedirects = 5;

/** Reaches Ultimate Guitar with Node's fetch. Cloudflare challenges its score downloads from most networks. */
export const layer = (options: Options) =>
  Layer.effect(UltimateGuitar.Site)(
    Effect.gen(function* () {
      const client = yield* HttpClient.HttpClient;

      const failed = (url: URL, reason: string) =>
        UltimateGuitar.RequestFailed.make({ url: url.href, reason });

      const send = (url: URL, referer: Option.Option<string>) => {
        const headers: Record<string, string> = {};

        if (url.origin === UltimateGuitar.origin && Option.isSome(options.cookie)) {
          headers["cookie"] = Redacted.value(options.cookie.value);
        }

        if (Option.isSome(referer)) headers["referer"] = referer.value;

        return client
          .get(url, { headers })
          .pipe(Effect.mapError((error) => failed(url, error.message)));
      };

      // Redirects are followed here rather than by fetch, so the cookie never leaves the tab site.
      const get = Effect.fn("Http.get")(function* (start: URL, referer: Option.Option<string>) {
        let url = start;

        for (let hop = 0; hop <= maxRedirects; hop++) {
          const response: HttpClientResponse.HttpClientResponse = yield* send(url, referer);
          const location = response.headers.location;

          if (response.headers["cf-mitigated"] === "challenge") {
            return yield* UltimateGuitar.Challenged.make({
              url: url.href,
              status: response.status,
              transport: "http",
            });
          }

          if (response.status >= 300 && response.status < 400 && location !== undefined) {
            const next = new URL(location, url);

            if (next.origin !== UltimateGuitar.origin) {
              return yield* UltimateGuitar.SignInRequired.make({
                url: start.href,
                location: next.href,
              });
            }

            url = next;
            continue;
          }

          if (response.status !== 200 || response.headers["content-range"] !== undefined) {
            return yield* failed(url, `Ultimate Guitar answered HTTP ${response.status}`);
          }

          return { response, url };
        }

        return yield* failed(start, `more than ${maxRedirects} redirects`);
      });

      const timed = <A, E, R>(url: URL, effect: Effect.Effect<A, E, R>) =>
        effect.pipe(
          Effect.timeoutOrElse({
            duration: options.timeout,
            orElse: () =>
              Effect.fail(failed(url, `no answer within ${Duration.format(options.timeout)}`)),
          }),
        );

      const visit = Effect.fn("Http.visit")(function* (ref: Tab.Ref) {
        const start = new URL(ref.href);
        const { response, url } = yield* timed(start, get(start, Option.none()));

        const html = yield* timed(
          url,
          response.text.pipe(Effect.mapError((error) => failed(url, error.message))),
        );

        const download = Effect.fn("Http.download")(function* (path: string) {
          const target = new URL(path, UltimateGuitar.origin);
          const { response: file } = yield* get(target, Option.some(url.href));

          const buffer = yield* file.arrayBuffer.pipe(
            Effect.mapError((error) => failed(target, error.message)),
          );

          return new Uint8Array(buffer);
        });

        return {
          html,
          download: (path: string) => timed(new URL(path, UltimateGuitar.origin), download(path)),
        } satisfies UltimateGuitar.Visit;
      });

      return UltimateGuitar.Site.of({ transport: "http", visit });
    }),
  );

/** `layer` on Node's fetch, with redirects left to `layer`. */
export const live = (options: Options) =>
  layer(options).pipe(
    Layer.provide(FetchHttpClient.layer),
    Layer.provide(Layer.succeed(FetchHttpClient.RequestInit, { redirect: "manual" })),
  );

export * as Http from "./Http.ts";
