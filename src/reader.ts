import { readFile } from "node:fs/promises";
import type { CatalogEntry } from "./catalog.ts";
import { parseFrontmatter, type FrontmatterResult } from "./frontmatter.ts";
import { isHtmlPath, parseHtmlMeta } from "./htmlmeta.ts";

export interface ReadResult {
  text: string;
  truncated: boolean;
  totalChars: number;
  /**
   * Character length of the whole file as read, before any block is stripped
   * or markup converted: what a native read of the path puts in context.
   */
  rawChars: number;
  /** The parse of a markdown file's leading block; absent for `.html` entries. */
  frontmatter?: FrontmatterResult;
}

export const DEFAULT_MAX_CHARS = 20000;

/**
 * Read a catalog resource, truncating to `maxChars` characters. Truncated
 * text ends with an explicit marker line telling the model where to read the
 * rest from.
 *
 * A markdown file's leading frontmatter block is stripped when it parses and
 * returned as `frontmatter` (one read, one parse: the caller builds the
 * summary header from it, so the block is not sent twice). `maxChars`, the
 * marker and `totalChars` all count that stripped body. A block that does not
 * parse — none, unclosed, invalid YAML, non-map root — is returned as read.
 *
 * OKF-HTML v0.1: `.html` entries return extracted readable text instead of
 * raw markup — doctype/head/script/style content is dropped along with UI
 * chrome elements (button/select/option/template/svg), block-level tags
 * become newlines (h1–h6 and li land on their own lines), and runs of
 * blank lines collapse. `maxChars` and the truncation marker then apply to
 * the extracted text.
 *
 * `rawChars` is the whole file's length, from the same read, while `totalChars`
 * counts what was returned as `text`: the stripped body or the readable text.
 */
export async function readResource(
  entry: CatalogEntry,
  maxChars: number = DEFAULT_MAX_CHARS,
): Promise<ReadResult> {
  const raw = await readFile(entry.path, "utf8");
  let frontmatter: FrontmatterResult | undefined;
  let text: string;
  if (isHtmlPath(entry.path)) {
    text = htmlToReadableText(raw);
  } else {
    // The catalog scan decides what is a block with this same call, so the
    // reader strips exactly what was indexed as frontmatter.
    frontmatter = parseFrontmatter(raw);
    text = frontmatter.ok ? frontmatter.body : raw;
  }
  const totalChars = text.length;
  const bounded =
    Number.isFinite(maxChars) && maxChars > 0 ? Math.floor(maxChars) : DEFAULT_MAX_CHARS;

  const result: ReadResult = { text, truncated: false, totalChars, rawChars: raw.length };
  if (totalChars > bounded) {
    const marker =
      `\n\n[... truncated ${totalChars - bounded} of ${totalChars} characters. ` +
      `The full file is at ${entry.path} — read it from there for the rest.]\n`;
    result.text = text.slice(0, bounded) + marker;
    result.truncated = true;
  }
  if (frontmatter) result.frontmatter = frontmatter;
  return result;
}

/** Tags whose boundaries become newlines in readable text (block-level + br). */
const BLOCK_TAG =
  /<\/?(?:address|article|aside|blockquote|details|dialog|dd|div|dl|dt|fieldset|figcaption|figure|footer|form|h[1-6]|header|hgroup|hr|li|main|nav|ol|p|pre|section|summary|table|tbody|td|tfoot|th|thead|tr|ul|br)\b[^>]*>/gi;

/**
 * Hand-rolled HTML-to-text (no new dependencies; OKF-HTML v0.1 reader
 * contract): drop doctype/head/script/style with their content, block tags
 * become newlines, inline tags vanish, runs of blank lines collapse.
 * Entities are kept exactly as written (no decoding in v0.1).
 */
function htmlToReadableText(raw: string): string {
  let text = raw;
  if (text.startsWith("\uFEFF")) text = text.slice(1);

  // Readable region: reuse the htmlmeta body extraction (body…/body, else
  // after </head>, else the whole input) — one spelling of the concept.
  const parsed = parseHtmlMeta(text);
  let region = parsed.ok ? parsed.body : text;

  region = region
    .replace(/<!--[\s\S]*?-->/g, " ") // comments
    .replace(/<head\b[^>]*>[\s\S]*?<\/head>/gi, " ") // defensive: head inside a no-body region
    .replace(
      // prose-never content: code/style plus UI chrome (toggle buttons,
      // palette selects, inline icons) whose labels would pollute the text
      /<(script|style|button|select|option|template|svg)\b[^>]*>[\s\S]*?<\/\1>/gi,
      " ",
    );

  region = region.replace(BLOCK_TAG, "\n").replace(/<[^>]*>/g, "");

  return region
    .replace(/[ \t]+\n/g, "\n") // trailing indentation before line ends
    .replace(/\n{3,}/g, "\n\n") // collapse runs of blank lines
    .trim();
}
