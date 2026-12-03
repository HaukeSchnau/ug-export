import { describe, expect, it } from "@effect/vitest";
import * as Option from "effect/Option";
import { Score } from "./Score.ts";

const bytes = (text: string) => Uint8Array.from(text, (char) => char.charCodeAt(0));

describe("Score.sniff", () => {
  it.each([
    ["\x18FICHIER GUITAR PRO v5.00\0\x01", "gp5"],
    ["\x18FICHIER GUITAR PRO v3.00", "gp3"],
    ["BCFZ\0\0", "gpx"],
    [`XTZ\0${"\0".repeat(40)}`, "xtz"],
    ["PK\x03\x04....Content/score.gpif....", "gp"],
    ["PK\x03\x04....song.mscx....", "mscz"],
    ["ptab\x04", "ptb"],
  ])("recognizes %j as %s", (header, format) => {
    expect(Score.sniff(bytes(header))).toEqual(Option.some(format));
  });

  it("does not take a challenge page for a score", () => {
    expect(Score.sniff(bytes("<!DOCTYPE html><title>Just a moment...</title>"))).toEqual(
      Option.none(),
    );
  });
});
