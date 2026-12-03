import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { pageHtml } from "#/internal/fixtures.ts";
import { Page } from "./Page.ts";
import { Tab } from "./Tab.ts";

const creep = Tab.parse("https://tabs.ultimate-guitar.com/tab/radiohead/creep-chords-4169");

describe("Page.fromHtml", () => {
  it.effect("keeps the tab's own data as sent, without analytics or account details", () =>
    Effect.gen(function* () {
      const page = yield* Page.fromHtml(yield* creep, pageHtml());

      expect(page).toMatchObject({
        id: "4169",
        artist: "Radiohead",
        title: "Creep",
        type: "Chords",
        binaryId: Option.none(),
        scoreAccess: true,
      });
      expect(page.record.tab_view["wiki_tab"]).toEqual({
        content: "[ch]G[/ch] When you were here & before",
      });
      expect(page.record.tab_view["lyrics_lines"]).toBeDefined();
      expect(Object.keys(page.record)).toEqual(["tab", "tab_view"]);
      expect(page.record.tab_view["tracking"]).toBeUndefined();
    }),
  );

  it.effect("reads the score reference and the session's access to it", () =>
    Effect.gen(function* () {
      const page = yield* Page.fromHtml(
        yield* creep,
        pageHtml({ type: "Official", binaryId: "a%2Fb", hasAccess: false }),
      );

      expect(page.binaryId).toEqual(Option.some("a%2Fb"));
      expect(page.scoreAccess).toBe(false);
    }),
  );

  it.effect.each([
    {
      name: "a page without tab data",
      html: "<html><body>Just a moment...</body></html>",
      tag: "Page.Unreadable",
    },
    { name: "another tab's page", html: pageHtml({ id: 99 }), tag: "Page.Unreadable" },
    { name: "a blocked tab", html: pageHtml({ view: { blocked: true } }), tag: "Page.Blocked" },
  ])("rejects $name", ({ html, tag }) =>
    Effect.gen(function* () {
      const error = yield* Effect.flip(Page.fromHtml(yield* creep, html));

      expect(error._tag).toBe(tag);
    }),
  );
});
