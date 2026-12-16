/**
 * Read caps: the largest document okf-god will read from a bundle.
 *
 * A bundle is untrusted input: a clone may hold a multi-gigabyte `.md` file.
 * The catalog scan skips files over the cap and every read path (the reader,
 * the section index and the draft check) reads at most the cap plus one byte,
 * so a single document can never pull more than the cap into memory.
 */
import { open } from "node:fs/promises";

/** Documents larger than this many bytes are skipped at scan time and bounded at read time. */
export const MAX_DOC_BYTES = 2 * 1024 * 1024;

export interface BoundedRead {
  /** The decoded text: the whole file, or its first `maxBytes` bytes when truncated. */
  text: string;
  /** True when the file is larger than the cap and only its head was read. */
  truncated: boolean;
}

/**
 * Read at most `maxBytes` bytes of a UTF-8 text file. Allocates one buffer of
 * `maxBytes + 1` bytes and stops once it knows whether the file fits, so the
 * file's size on disk never decides the memory used.
 */
export async function readTextBounded(
  path: string,
  maxBytes: number = MAX_DOC_BYTES,
): Promise<BoundedRead> {
  const handle = await open(path, "r");
  try {
    const buffer = Buffer.allocUnsafe(maxBytes + 1);
    let total = 0;
    while (total < buffer.length) {
      const { bytesRead } = await handle.read(buffer, total, buffer.length - total, total);
      if (bytesRead === 0) break;
      total += bytesRead;
    }
    const truncated = total > maxBytes;
    const length = truncated ? maxBytes : total;
    return { text: buffer.subarray(0, length).toString("utf8"), truncated };
  } finally {
    await handle.close();
  }
}
