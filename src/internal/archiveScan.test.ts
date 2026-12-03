import { describe, expect, it } from "@effect/vitest";
import { findDecoded, scanArchives } from "./archiveScan.ts";

const encoder = new TextEncoder();

/** A stored (uncompressed) zip, enough for the scanner, which reads only the zip's structure. */
const zip = (entries: ReadonlyArray<readonly [string, string]>) => {
  const locals: Array<Uint8Array> = [];
  const centrals: Array<Uint8Array> = [];
  let offset = 0;

  for (const [name, text] of entries) {
    const nameBytes = encoder.encode(name);
    const data = encoder.encode(text);
    const local = new Uint8Array(30 + nameBytes.length + data.length);
    const localView = new DataView(local.buffer);

    localView.setUint32(0, 0x04034b50, true);
    localView.setUint32(18, data.length, true);
    localView.setUint32(22, data.length, true);
    localView.setUint16(26, nameBytes.length, true);
    local.set(nameBytes, 30);
    local.set(data, 30 + nameBytes.length);

    const central = new Uint8Array(46 + nameBytes.length);
    const centralView = new DataView(central.buffer);

    centralView.setUint32(0, 0x02014b50, true);
    centralView.setUint32(20, data.length, true);
    centralView.setUint32(24, data.length, true);
    centralView.setUint16(28, nameBytes.length, true);
    centralView.setUint32(42, offset, true);
    central.set(nameBytes, 46);

    locals.push(local);
    centrals.push(central);
    offset += local.length;
  }

  const directorySize = centrals.reduce((size, central) => size + central.length, 0);
  const end = new Uint8Array(22);
  const endView = new DataView(end.buffer);

  endView.setUint32(0, 0x06054b50, true);
  endView.setUint16(8, entries.length, true);
  endView.setUint16(10, entries.length, true);
  endView.setUint32(12, directorySize, true);
  endView.setUint32(16, offset, true);

  const parts = [...locals, ...centrals, end];
  const bytes = new Uint8Array(parts.reduce((size, part) => size + part.length, 0));
  let at = 0;

  for (const part of parts) {
    bytes.set(part, at);
    at += part.length;
  }

  return bytes;
};

const heapWith = (archives: ReadonlyArray<readonly [number, Uint8Array]>) => {
  const heap = new Uint8Array(4096);

  for (const [offset, archive] of archives) heap.set(archive, offset);

  return heap;
};

const leftover = zip([["Content/score.gpif", "<GPIF>an earlier score</GPIF>"]]);

const decoded = zip([
  ["VERSION", "7.0"],
  ["Content/score.gpif", "<GPIF>the score</GPIF>"],
]);

describe("scanArchives", () => {
  it("finds Guitar Pro archives in memory and skips other zips", () => {
    const other = zip([["word/document.xml", "<w/>"]]);

    const found = [
      ...scanArchives(
        heapWith([
          [16, decoded],
          [1024, other],
        ]),
      ).values(),
    ];

    expect(found).toEqual([{ bytes: decoded, offsets: [16] }]);
  });
});

describe("findDecoded", () => {
  it("picks the archive both readers exposed where none was before", () => {
    const before = scanArchives(heapWith([[16, leftover]]));

    const after = scanArchives(
      heapWith([
        [16, leftover],
        [1024, decoded],
      ]),
    );

    expect(findDecoded(before, after, after, decoded.length + 20)).toEqual(decoded);
  });

  it("does not mistake a leftover archive for the decoded one", () => {
    const before = scanArchives(heapWith([[16, leftover]]));

    expect(findDecoded(before, before, before, leftover.length + 20)).toBeUndefined();
  });

  it("uses the XTZ size to choose between several new archives", () => {
    const after = scanArchives(
      heapWith([
        [16, leftover],
        [1024, decoded],
      ]),
    );

    expect(findDecoded(new Map(), after, after, decoded.length + 20)).toEqual(decoded);
  });
});
