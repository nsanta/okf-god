import { stat } from "node:fs/promises";
import { MAX_DOC_BYTES, readTextBounded } from "./limits.ts";
import type { CatalogCacheStat, CatalogEntry } from "./catalog.ts";
import { parseFrontmatter, type FrontmatterResult } from "./frontmatter.ts";
import { extractHtmlHeadings, isHtmlPath, parseHtmlMeta } from "./htmlmeta.ts";
import { htmlSections, parseSections, type Section, type SectionIndex } from "./sections.ts";

/** A text bounded by `maxChars`: what `limitText` returns for every text okf_read sends. */
export interface BoundedText {
  text: string;
  truncated: boolean;
  totalChars: number;
}

export interface ReadResult extends BoundedText {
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
  const { text: raw, truncated: sizeCapped } = await readTextBounded(entry.path);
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
  const limited = limitText(text, entry.path, maxChars);
  const result: ReadResult = sizeCapped
    ? {
        text:
          limited.text +
          `\n\n[... file exceeds the ${MAX_DOC_BYTES}-byte read limit; only its first ${raw.length} characters were read.]\n`,
        truncated: true,
        totalChars: limited.totalChars,
        rawChars: raw.length,
      }
    : { ...limited, rawChars: raw.length };
  if (frontmatter) result.frontmatter = frontmatter;
  return result;
}

/**
 * Bound `text` to `maxChars` characters with the marker that names `path`:
 * the full view's cut, the only one that points at the file. The other views'
 * cuts name what they left out and the `okf_read` call that gets it.
 */
export function limitText(
  text: string,
  path: string,
  maxChars: number = DEFAULT_MAX_CHARS,
): BoundedText {
  const totalChars = text.length;
  const bounded =
    Number.isFinite(maxChars) && maxChars > 0 ? Math.floor(maxChars) : DEFAULT_MAX_CHARS;

  if (totalChars <= bounded) {
    return { text, truncated: false, totalChars };
  }

  const head = text.slice(0, bounded);
  const marker =
    `\n\n[... truncated ${totalChars - bounded} of ${totalChars} characters. ` +
    `The full file is at ${path} — read it from there for the rest.]\n`;
  return { text: head + marker, truncated: true, totalChars };
}

/** The views of `okf_read`. */
export type ReadView = "auto" | "full" | "outline" | "skeleton" | "section";

/** Each view's cap in characters when a call passes no valid `maxChars` or `maxTokens`. */
export const VIEW_MAX_CHARS: Readonly<Record<ReadView, number>> = {
  auto: 6000,
  full: DEFAULT_MAX_CHARS,
  outline: DEFAULT_MAX_CHARS,
  skeleton: DEFAULT_MAX_CHARS,
  section: 12000,
};

/**
 * The cap of `okf { operation: "find" }`, which is not a read view: one answer-sized
 * budget (about 1500 tokens) shared by the sections it returns.
 */
export const FIND_MAX_CHARS = 6000;

/** A usable bound: a finite number > 0. The rule `resolveCap` and `okf_map`'s budget share (`mapCap` in `src/map.ts`). */
export function isBound(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value > 0;
}

/**
 * The one cap in characters of an `okf_read` call. A valid `maxChars` gives its
 * floor, a valid `maxTokens` (tokens counted as characters ÷ 4) its tokens × 4,
 * and with both the smaller applies; an invalid value is ignored, and with
 * neither the view's default stands.
 */
export function resolveCap(view: ReadView | "find", maxChars: unknown, maxTokens: unknown): number {
  const caps = [
    isBound(maxChars) ? Math.floor(maxChars) : undefined,
    isBound(maxTokens) ? Math.floor(maxTokens * 4) : undefined,
  ].filter((cap): cap is number => cap !== undefined);
  return caps.length > 0
    ? Math.min(...caps)
    : view === "find"
      ? FIND_MAX_CHARS
      : VIEW_MAX_CHARS[view];
}

/**
 * The line cut of the views that keep whole lines (`outline`, `skeleton`,
 * `auto`): the longest prefix of `lines` whose join with newlines fits `cap`.
 * The rest is dropped; a first line longer than the cap keeps nothing.
 */
export function cutLines(lines: readonly string[], cap: number): string[] {
  const kept: string[] = [];
  let length = -1; // the join has one newline fewer than lines
  for (const line of lines) {
    if (length + 1 + line.length > cap) break;
    length += 1 + line.length;
    kept.push(line);
  }
  return kept;
}

/**
 * The `section` view's cut. A slice that fits `cap` is returned whole; else a
 * head of `cap` characters ends with a tail naming how much of the section is
 * left, after its last line the head reaches (wholly or partly), and the calls
 * that get the rest. One spelling, like the full view's marker.
 */
export function cutSection(slice: string, section: Section, cap: number): BoundedText {
  const totalChars = slice.length;
  if (totalChars <= cap) {
    return { text: slice, truncated: false, totalChars };
  }
  let reached = section.firstLine;
  let left = cap;
  for (const line of slice.split("\n")) {
    if (left <= line.length) break;
    left -= line.length + 1;
    reached += 1;
  }
  const tail =
    `\n\n[... ${totalChars - cap} of ${totalChars} characters of this section are left after L${reached}. ` +
    `Call again with a larger maxTokens or maxChars, or with view: "full".]\n`;
  return { text: slice.slice(0, cap) + tail, truncated: true, totalChars };
}

/**
 * A catalog entry's section index: the sections, the text they address, the
 * frontmatter the full view summarizes, and the file's length for the ledger.
 */
export interface EntryIndex extends SectionIndex {
  /** Frontmatter as the full view reads it (its summary counts `sources`); `{}` when there is no block. */
  data: Record<string, unknown>;
  /**
   * Character length of the whole file as read (the usage ledger's counterfactual
   * for every view but `full`); absent for an empty index, which books nothing.
   */
  rawChars?: number;
}

/**
 * Per-entry section index memo keyed by entry path, following the
 * `{mtimeMs, size}` fingerprints of CatalogCache and LinkGraph: an entry is
 * reused only while the file is unchanged. The index is built from one read
 * of the untruncated file — the same read yields the frontmatter, the body
 * lines and the sections — and only when a caller asks (every okf_read view
 * but `full`), never at scan time. Markdown sections are numbered
 * from the file line the body starts at, so they match pi's `read`; an
 * unreadable or vanished file yields an empty index and caches nothing.
 */
export class SectionIndexCache {
  private readonly entries = new Map<string, { stat: CatalogCacheStat; index: EntryIndex }>();

  async get(entry: CatalogEntry): Promise<EntryIndex> {
    let current: CatalogCacheStat;
    try {
      const info = await stat(entry.path);
      current = { mtimeMs: info.mtimeMs, size: info.size };
    } catch {
      return EMPTY_INDEX;
    }

    const cached = this.entries.get(entry.path);
    if (cached && cached.stat.mtimeMs === current.mtimeMs && cached.stat.size === current.size) {
      return cached.index;
    }

    if (current.size > MAX_DOC_BYTES) return EMPTY_INDEX; // oversize: never indexed
    let raw: string;
    try {
      raw = await readTextBounded(entry.path).then((read) => read.text);
    } catch {
      return EMPTY_INDEX;
    }
    const index = indexEntry(entry.path, raw);
    this.entries.set(entry.path, { stat: current, index });
    return index;
  }

  /** Drop every index; the next call reads again. */
  clear(): void {
    this.entries.clear();
  }
}

const EMPTY_INDEX: EntryIndex = { text: "", firstLine: 1, sections: [], data: {} };

/** The section index of one file, from its raw text. */
function indexEntry(path: string, raw: string): EntryIndex {
  if (isHtmlPath(path)) {
    // Headings come from the catalog's own extractor over the body region of
    // the file just read: the list the catalog carries for an unchanged file,
    // never stale after an edit. Lines count the extracted text, from line 1.
    const text = htmlToReadableText(raw);
    const meta = parseHtmlMeta(raw);
    const headings = extractHtmlHeadings(meta.ok ? meta.body : "");
    // As in the full view: the reader returns no frontmatter block for .html, so the summary reads none.
    return {
      text,
      firstLine: 1,
      sections: htmlSections(text, headings),
      data: {},
      rawChars: raw.length,
    };
  }
  // Markdown: the parsed block's body, numbered where it starts in the file
  // (the lines before it, plus one); a block that does not parse leaves the
  // whole file from line 1.
  const parsed = parseFrontmatter(raw);
  if (!parsed.ok)
    return {
      text: raw,
      firstLine: 1,
      sections: parseSections(raw, 1),
      data: {},
      rawChars: raw.length,
    };
  const head = raw.length - parsed.body.length;
  let firstLine = 1;
  for (let i = 0; i < head; i++) {
    if (raw.charCodeAt(i) === 10) firstLine += 1;
  }
  return {
    text: parsed.body,
    firstLine,
    sections: parseSections(parsed.body, firstLine),
    data: parsed.data,
    rawChars: raw.length,
  };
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
