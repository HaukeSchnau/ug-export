import { createHash } from "node:crypto";

const endOfDirectory = 0x06054b50;
const directoryEntry = 0x02014b50;
const localHeader = 0x04034b50;
const scoreMember = new TextEncoder().encode("Content/score.gpif");

export interface Archive {
  readonly bytes: Uint8Array;
  /** Where each copy of the same bytes starts in memory. */
  readonly offsets: ReadonlyArray<number>;
}

const namesScore = (heap: Uint8Array, start: number, length: number) =>
  length === scoreMember.length && scoreMember.every((byte, index) => heap[start + index] === byte);

/**
 * Finds every complete Guitar Pro 7+ archive (a zip holding Content/score.gpif) in a WebAssembly
 * heap, keyed by a digest of its bytes.
 */
export const scanArchives = (heap: Uint8Array): Map<string, Archive> => {
  const found = new Map<string, { bytes: Uint8Array; offsets: Array<number> }>();
  const view = new DataView(heap.buffer, heap.byteOffset, heap.byteLength);

  for (
    let end = heap.indexOf(0x50);
    end >= 0 && end + 22 <= heap.length;
    end = heap.indexOf(0x50, end + 1)
  ) {
    if (view.getUint32(end, true) !== endOfDirectory || view.getUint32(end + 4, true) !== 0)
      continue;

    const directory = end - view.getUint32(end + 12, true);
    const start = directory - view.getUint32(end + 16, true);
    const finish = end + 22 + view.getUint16(end + 20, true);
    const entries = view.getUint16(end + 10, true);

    const plausible =
      start >= 0 &&
      directory >= start + 30 &&
      finish <= heap.length &&
      entries > 0 &&
      entries === view.getUint16(end + 8, true) &&
      view.getUint32(start, true) === localHeader;

    if (!plausible) continue;

    let entry = directory;
    let count = 0;
    let hasScore = false;

    for (; count < entries && entry + 46 <= end; count++) {
      if (view.getUint32(entry, true) !== directoryEntry) break;

      const nameLength = view.getUint16(entry + 28, true);

      const next =
        entry +
        46 +
        nameLength +
        view.getUint16(entry + 30, true) +
        view.getUint16(entry + 32, true);

      if (next > end) break;

      hasScore ||= namesScore(heap, entry + 46, nameLength);
      entry = next;
    }

    if (!hasScore || count !== entries || entry !== end) continue;

    // A copy in this realm, which outlives the decoder's memory.
    const bytes = new Uint8Array(heap.subarray(start, finish));
    const key = createHash("sha256").update(bytes).digest("hex");
    const known = found.get(key);

    if (known === undefined) found.set(key, { bytes, offsets: [start] });
    else known.offsets.push(start);
  }

  return found;
};

/**
 * Picks the archive the decoder produced for an XTZ of `inputSize` bytes. Both of the decoder's
 * readers expose the decoded archive in memory before they free it, so the right one appears in
 * both scans at an offset that held no such archive before.
 */
export const findDecoded = (
  before: ReadonlyMap<string, Archive>,
  afterMetadata: ReadonlyMap<string, Archive>,
  afterNotation: ReadonlyMap<string, Archive>,
  inputSize: number,
): Uint8Array | undefined => {
  const fresh = (key: string, archive: Archive) => {
    const known = before.get(key)?.offsets ?? [];

    return archive.offsets.some((offset) => !known.includes(offset));
  };

  const candidates = [...afterMetadata].filter(([key, archive]) => {
    const other = afterNotation.get(key);

    return other !== undefined && fresh(key, archive) && fresh(key, other);
  });

  // An XTZ is a 20-byte header followed by an archive of the same length as the decoded one.
  const matching =
    candidates.length <= 1
      ? candidates
      : candidates.filter(([, archive]) => archive.bytes.length + 20 === inputSize);

  return matching.length === 1 ? matching[0]?.[1].bytes : undefined;
};
