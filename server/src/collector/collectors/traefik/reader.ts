import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { open } from "node:fs/promises";
import { createGunzip } from "node:zlib";

/** One physical line of a log file and the byte range it occupies (offsets are in the
 * uncompressed stream, so a position in `access.log.1` still means the same bytes once
 * logrotate has gzipped it). */
export interface RawLine {
  text: string;
  start: number;
  end: number;
  /** False only for the last bytes of a file that does not end in a newline. */
  terminated: boolean;
}

/** A line longer than this is not an access-log line; stop rather than buffer a file. */
const MAX_LINE_BYTES = 8 * 1024 * 1024;
const HIGH_WATER = 1024 * 1024;

/** pipe() does not forward a read error, and an unreadable file must fail the run. */
function gunzipFile(path: string) {
  const src = createReadStream(path, { highWaterMark: HIGH_WATER });
  const out = createGunzip();
  src.on("error", (e) => out.destroy(e));
  out.on("close", () => src.destroy());
  return src.pipe(out);
}

/** How much of the start of a file identifies it across a rename and a gzip. */
export const HEAD_BYTES = 256;

/**
 * Streams complete lines from byte `start`. Memory is one chunk plus a partial line, never
 * the file. A plain file is read only up to `limit` (the size when the run began, so a file
 * that is growing cannot move the goalposts); a gzip is read to its end.
 */
export async function* readLines(
  path: string,
  gz: boolean,
  start: number,
  limit: number,
): AsyncGenerator<RawLine> {
  if (!gz && limit <= start) return;
  const stream = gz
    ? gunzipFile(path)
    : createReadStream(path, { start, end: limit - 1, highWaterMark: HIGH_WATER });
  let skip = gz ? start : 0;
  let carry: Buffer = Buffer.alloc(0);
  let carryStart = start;
  try {
    for await (const chunk of stream as AsyncIterable<Buffer>) {
      let data = chunk;
      if (skip > 0) {
        if (data.length <= skip) {
          skip -= data.length;
          continue;
        }
        data = data.subarray(skip);
        skip = 0;
      }
      const buf = carry.length > 0 ? Buffer.concat([carry, data]) : data;
      let from = 0;
      for (let nl = buf.indexOf(10, from); nl >= 0; nl = buf.indexOf(10, from)) {
        yield {
          text: buf.toString("utf8", from, nl),
          start: carryStart + from,
          end: carryStart + nl + 1,
          terminated: true,
        };
        from = nl + 1;
      }
      carry = buf.subarray(from);
      carryStart += from;
      if (carry.length > MAX_LINE_BYTES) throw new Error("access log line exceeds 8 MiB");
    }
  } finally {
    stream.destroy();
  }
  if (carry.length > 0) {
    yield {
      text: carry.toString("utf8"),
      start: carryStart,
      end: carryStart + carry.length,
      terminated: false,
    };
  }
}

/** The first bytes of a file (decompressed, for a gzip). Shorter when the file is. */
export async function readHead(path: string, gz: boolean): Promise<Buffer> {
  if (!gz) {
    const fh = await open(path, "r");
    try {
      const buf = Buffer.alloc(HEAD_BYTES);
      const { bytesRead } = await fh.read(buf, 0, HEAD_BYTES, 0);
      return buf.subarray(0, bytesRead);
    } finally {
      await fh.close();
    }
  }
  const stream = gunzipFile(path);
  const parts: Buffer[] = [];
  let have = 0;
  try {
    for await (const chunk of stream as AsyncIterable<Buffer>) {
      parts.push(chunk);
      have += chunk.length;
      if (have >= HEAD_BYTES) break;
    }
  } finally {
    stream.destroy();
  }
  return Buffer.concat(parts).subarray(0, HEAD_BYTES);
}

export const sha1 = (b: Buffer): string => createHash("sha1").update(b).digest("hex");
