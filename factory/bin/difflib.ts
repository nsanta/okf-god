/**
 * difflib, ported: SequenceMatcher and get_close_matches.
 * Pure string similarity for the model-id suggestions of `job check` and
 * `job models set`; no process or filesystem work here.
 */

/** Python's difflib.SequenceMatcher without autojunk (the inputs are short ids), enough for ratio(). */
export class SequenceMatcher {
  private a: string;
  private b: string;
  private b2j: Map<string, number[]>;

  constructor(a: string, b: string) {
    this.a = a;
    this.b = b;
    this.b2j = new Map();
    for (const [j, ch] of [...b].entries()) {
      const list = this.b2j.get(ch);
      if (list) list.push(j);
      else this.b2j.set(ch, [j]);
    }
  }

  findLongestMatch(alo: number, ahi: number, blo: number, bhi: number): [number, number, number] {
    let bestI = alo,
      bestJ = blo,
      bestSize = 0;
    let j2len = new Map<number, number>();
    for (let i = alo; i < ahi; i++) {
      const newj2len = new Map<number, number>();
      for (const j of this.b2j.get([...this.a][i] ?? "") ?? []) {
        if (j < blo) continue;
        if (j >= bhi) break;
        const k = (j2len.get(j - 1) ?? 0) + 1;
        newj2len.set(j, k);
        if (k > bestSize) {
          bestI = i - k + 1;
          bestJ = j - k + 1;
          bestSize = k;
        }
      }
      j2len = newj2len;
    }
    return [bestI, bestJ, bestSize];
  }

  matchingBlocks(): Array<[number, number, number]> {
    const queue: Array<[number, number, number, number]> = [[0, this.a.length, 0, this.b.length]];
    const blocks: Array<[number, number, number]> = [];
    while (queue.length) {
      const [alo, ahi, blo, bhi] = queue.pop()!;
      const [i, j, k] = this.findLongestMatch(alo, ahi, blo, bhi);
      if (k) {
        blocks.push([i, j, k]);
        if (alo < i && blo < j) queue.push([alo, i, blo, j]);
        if (i + k < ahi && j + k < bhi) queue.push([i + k, ahi, j + k, bhi]);
      }
    }
    blocks.sort((x, y) => x[0] - y[0] || x[1] - y[1]);
    blocks.push([this.a.length, this.b.length, 0]);
    return blocks;
  }

  ratio(): number {
    const [la, lb] = [[...this.a].length, [...this.b].length];
    const matches = this.matchingBlocks().reduce((sum, [, , k]) => sum + k, 0);
    return (2 * matches) / (la + lb);
  }
}

/** difflib.get_close_matches: through the three ratios with cutoff, best `n` first; ties keep the larger id first (heapq.nlargest). */
export function getCloseMatches(
  word: string,
  possibilities: string[],
  n = 3,
  cutoff = 0.5,
): string[] {
  const scored: Array<[number, string]> = [];
  for (const s of possibilities) {
    const sm = new SequenceMatcher(word, s);
    if (sm.ratio() >= cutoff) scored.push([sm.ratio(), s]);
  }
  return scored
    .sort((x, y) => y[0] - x[0] || (x[1] < y[1] ? 1 : x[1] > y[1] ? -1 : 0))
    .slice(0, n)
    .map(([, s]) => s);
}

/** Up to n ids from `available` that look most like `value`, best first (always one when available isn't empty). */
export function closest(value: string, available: string[], n = 3): string[] {
  let matches = getCloseMatches(value, available, n, 0.5);
  if (!matches.length && available.length) {
    matches = [
      available.reduce((best, a) =>
        new SequenceMatcher(value, a).ratio() > new SequenceMatcher(value, best).ratio() ? a : best,
      ),
    ];
  }
  return matches;
}
