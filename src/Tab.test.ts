import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { Tab } from "./Tab.ts";

describe("Tab.parse", () => {
  it.effect("keeps the tab address without query, fragment or trailing slash", () =>
    Effect.gen(function* () {
      const ref = yield* Tab.parse(
        " https://tabs.ultimate-guitar.com/tab/radiohead/creep-chords-4169/?app=1#top ",
      );

      expect(ref).toEqual({
        id: "4169",
        href: "https://tabs.ultimate-guitar.com/tab/radiohead/creep-chords-4169",
      });
    }),
  );

  it.effect.each([
    "4169",
    "http://tabs.ultimate-guitar.com/tab/radiohead/creep-chords-4169",
    "https://www.ultimate-guitar.com/tab/radiohead/creep-chords-4169",
    "https://tabs.ultimate-guitar.com.evil.test/tab/radiohead/creep-chords-4169",
    "https://user@tabs.ultimate-guitar.com/tab/radiohead/creep-chords-4169",
    "https://tabs.ultimate-guitar.com/tab/radiohead/creep-chords",
  ])("rejects %s", (input) =>
    Effect.gen(function* () {
      const error = yield* Effect.flip(Tab.parse(input));

      expect(error._tag).toBe("Tab.InvalidUrl");
    }),
  );
});
