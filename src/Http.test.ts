import { describe, expect, it } from "@effect/vitest";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import { Http } from "./Http.ts";
import { Tab } from "./Tab.ts";
import { UltimateGuitar } from "./UltimateGuitar.ts";

interface Seen {
  readonly url: string;
  readonly cookie: string | undefined;
  readonly referer: string | undefined;
}

/** Ultimate Guitar as a table of responses by URL, recording what each request carried. */
const site = (routes: Readonly<Record<string, () => Response>>) => {
  const seen: Array<Seen> = [];

  const client = HttpClient.make((request, url) => {
    seen.push({
      url: url.href,
      cookie: request.headers["cookie"],
      referer: request.headers["referer"],
    });
    const route = routes[url.href];

    return Effect.succeed(
      HttpClientResponse.fromWeb(
        request,
        route === undefined ? new Response("not found", { status: 404 }) : route(),
      ),
    );
  });

  const layer = Http.layer({
    cookie: Option.some(Redacted.make("SESSION=secret")),
    timeout: Duration.seconds(5),
  }).pipe(Layer.provide(Layer.succeed(HttpClient.HttpClient, client)));

  return { seen, layer };
};

const tab = "https://tabs.ultimate-guitar.com/tab/radiohead/15-step-official-2645895";

const visit = Effect.fn("Test.visit")(function* (path: Option.Option<string>) {
  const ug = yield* UltimateGuitar.Site;
  const page = yield* ug.visit(yield* Tab.parse(tab));

  return Option.isSome(path) ? yield* page.download(path.value) : page.html;
});

describe("Http", () => {
  it.effect("sends the cookie only to the tab site and the tab page as referer", () => {
    const { seen, layer } = site({
      [tab]: () => new Response("<html>tab</html>"),
      "https://tabs.ultimate-guitar.com/download/public/score": () =>
        new Response(null, { status: 302, headers: { location: "/download/public/score.v2" } }),
      "https://tabs.ultimate-guitar.com/download/public/score.v2": () =>
        new Response(new Uint8Array([1, 2, 3])),
    });

    return Effect.gen(function* () {
      const bytes = yield* Option.some("/download/public/score").pipe(visit, Effect.scoped);

      expect(bytes).toEqual(new Uint8Array([1, 2, 3]));
      expect(seen).toEqual([
        { url: tab, cookie: "SESSION=secret", referer: undefined },
        {
          url: "https://tabs.ultimate-guitar.com/download/public/score",
          cookie: "SESSION=secret",
          referer: tab,
        },
        {
          url: "https://tabs.ultimate-guitar.com/download/public/score.v2",
          cookie: "SESSION=secret",
          referer: tab,
        },
      ]);
    }).pipe(Effect.provide(layer));
  });

  it.effect("stops at a redirect away from the tab site instead of following it", () => {
    const { seen, layer } = site({
      [tab]: () =>
        new Response(null, {
          status: 302,
          headers: { location: "https://www.ultimate-guitar.com/pro/?tab_id=2645895" },
        }),
    });

    return Effect.gen(function* () {
      const error = yield* Option.none<string>().pipe(visit, Effect.scoped, Effect.flip);

      expect(error._tag).toBe("UltimateGuitar.SignInRequired");
      expect(seen.map((request) => request.url)).toEqual([tab]);
    }).pipe(Effect.provide(layer));
  });

  it.effect("reports a Cloudflare challenge rather than saving its page", () => {
    const { layer } = site({
      [tab]: () => new Response("<html>tab</html>"),
      "https://tabs.ultimate-guitar.com/download/public/score": () =>
        new Response("<title>Just a moment...</title>", {
          status: 403,
          headers: { "cf-mitigated": "challenge" },
        }),
    });

    return Effect.gen(function* () {
      const error = yield* Effect.flip(
        Option.some("/download/public/score").pipe(visit, Effect.scoped),
      );

      expect(error).toEqual(
        UltimateGuitar.Challenged.make({
          url: "https://tabs.ultimate-guitar.com/download/public/score",
          status: 403,
          transport: "http",
        }),
      );
    }).pipe(Effect.provide(layer));
  });
});
