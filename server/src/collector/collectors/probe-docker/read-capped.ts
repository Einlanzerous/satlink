/**
 * Read a response body up to `maxBytes`, or return null if it is longer. A health
 * endpoint or Docker proxy that streams without end must not grow the process; "too
 * big" is reported to the caller as an unreadable source, never truncated and parsed.
 */
export async function readCappedBytes(res: Response, maxBytes: number): Promise<Buffer | null> {
  if (!res.body) return Buffer.alloc(0);
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks);
}

/** The body as text, invalid UTF-8 replaced by U+FFFD; for readers that store nothing of it. */
export async function readCapped(res: Response, maxBytes: number): Promise<string | null> {
  const bytes = await readCappedBytes(res, maxBytes);
  return bytes === null ? null : bytes.toString("utf8");
}

const STRICT = new TextDecoder("utf-8", { fatal: true });

/**
 * Decode a body without repairing it: `text` is the strict decoding, or null when the bytes are
 * not UTF-8, in which case `lossy` is the replacement-character decoding, good enough to parse
 * but never to store a string from.
 */
export function decodeBody(bytes: Uint8Array): { text: string; lossy: boolean } {
  try {
    return { text: STRICT.decode(bytes), lossy: false };
  } catch {
    return { text: Buffer.from(bytes).toString("utf8"), lossy: true };
  }
}
