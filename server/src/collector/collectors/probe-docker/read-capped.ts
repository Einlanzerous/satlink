/**
 * Read a response body up to `maxBytes`, or return null if it is longer. A health
 * endpoint or Docker proxy that streams without end must not grow the process; "too
 * big" is reported to the caller as an unreadable source, never truncated and parsed.
 */
export async function readCapped(res: Response, maxBytes: number): Promise<string | null> {
  if (!res.body) return "";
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
  return Buffer.concat(chunks).toString("utf8");
}
