export function scanDecodedScores(heap, encode) {
  const archives = new Map();
  if (!heap?.byteLength) return archives;

  const view = new DataView(heap.buffer, heap.byteOffset, heap.byteLength);
  const member = new TextEncoder().encode('Content/score.gpif');
  for (let end = heap.indexOf(0x50); end >= 0 && end + 22 <= heap.length; end = heap.indexOf(0x50, end + 1)) {
    if (view.getUint32(end, true) !== 0x06054b50 || view.getUint32(end + 4, true) !== 0) continue;
    const directory = end - view.getUint32(end + 12, true);
    const start = directory - view.getUint32(end + 16, true);
    const finish = end + 22 + view.getUint16(end + 20, true);
    const entryCount = view.getUint16(end + 10, true);
    if (start < 0 || directory < start + 30 || finish > heap.length || !entryCount ||
        entryCount !== view.getUint16(end + 8, true) ||
        view.getUint32(start, true) !== 0x04034b50) continue;

    let entry = directory;
    let count = 0;
    let gpif;
    for (; count < entryCount && entry + 46 <= end; count += 1) {
      if (view.getUint32(entry, true) !== 0x02014b50) break;
      const nameLength = view.getUint16(entry + 28, true);
      const next = entry + 46 + nameLength + view.getUint16(entry + 30, true) + view.getUint16(entry + 32, true);
      if (next > end) break;
      if (nameLength === member.length && member.every((byte, index) => heap[entry + 46 + index] === byte)) {
        const local = start + view.getUint32(entry + 42, true);
        if (local + 30 > directory || view.getUint32(local, true) !== 0x04034b50) break;
        const offset = local + 30 + view.getUint16(local + 26, true) + view.getUint16(local + 28, true);
        const compressedSize = view.getUint32(entry + 20, true);
        if (offset + compressedSize > directory) break;
        gpif = {
          offset: offset - start,
          compressedSize,
          size: view.getUint32(entry + 24, true),
          compression: view.getUint16(entry + 10, true),
        };
      }
      entry = next;
    }
    if (gpif && count === entryCount && entry === end) {
      const bytes = heap.subarray(start, finish);
      const base64 = encode(bytes);
      const previous = archives.get(base64);
      if (previous) previous.offsets.push(start);
      else archives.set(base64, { byteLength: bytes.length, gpif, offsets: [start] });
    }
  }
  return archives;
}

export function matchDecodedScore(before, metadataArchives, notationArchives, inputSize) {
  if (!metadataArchives || !notationArchives) return null;
  // Both stock readers expose the same decoded archive before releasing its buffer.
  const matchingReaders = [...metadataArchives].filter(([bytes, entry]) => {
    const other = notationArchives.get(bytes);
    if (!other) return false;
    const existing = before.get(bytes)?.offsets ?? [];
    return entry.offsets.some(offset => !existing.includes(offset)) &&
      other.offsets.some(offset => !existing.includes(offset));
  });
  const matching = matchingReaders.length <= 1 ? matchingReaders :
    matchingReaders.filter(([, entry]) => entry.byteLength + 20 === inputSize);
  if (matching.length !== 1) return null;
  const [[base64, entry]] = matching;
  return { base64, gpif: entry.gpif };
}
