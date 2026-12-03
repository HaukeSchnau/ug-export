import * as Option from "effect/Option";

export const formats = ["gp3", "gp4", "gp5", "gpx", "gp", "ptb", "mscz", "xtz"] as const;

/** A score file's format, named by its usual file extension. */
export type Format = (typeof formats)[number];

const ascii = (bytes: Uint8Array, start: number, end: number) =>
  String.fromCharCode(...bytes.subarray(start, end));

const contains = (bytes: Uint8Array, text: string) =>
  Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).includes(text, 0, "latin1");

/** Recognizes a score file by its first bytes, never by what a server claims. */
export const sniff = (bytes: Uint8Array): Option.Option<Format> => {
  // Guitar Pro 3 to 5 start with a length byte and then the version string.
  const legacy = /^FICHIER GUITAR PRO v(?<version>[345])\./u.exec(ascii(bytes, 1, 32));
  const magic = ascii(bytes, 0, 4);

  if (legacy?.groups?.version === "3") return Option.some("gp3");

  if (legacy?.groups?.version === "4") return Option.some("gp4");

  if (legacy?.groups?.version === "5") return Option.some("gp5");

  if (magic === "XTZ\0" && bytes.length > 20) return Option.some("xtz");

  if (magic === "BCFS" || magic === "BCFZ") return Option.some("gpx");

  if (magic === "ptab") return Option.some("ptb");

  if (magic === "PK\x03\x04") {
    if (contains(bytes, "Content/score.gpif")) return Option.some("gp");

    if (contains(bytes, ".mscx")) return Option.some("mscz");
  }

  return Option.none();
};

export * as Score from "./Score.ts";
