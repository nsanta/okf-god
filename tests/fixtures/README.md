# Vendored OKF v0.3 spec

The text `tests/conformance.test.ts` measures okf-god against, kept byte for byte: `SPEC.md` of
`open-knowledge-format/open-knowledge-format` at commit
`527e81aff55992be21507e97004286789126f88c` (authored 2026-11-18T17:00:25Z, "Update SPEC.md"), with that
repository's license. The two files were fetched on 2026-12-07 from the `raw.githubusercontent.com`
URLs below. They are never retyped, never taken from `main`, and never edited here.

| File | Bytes | Lines | SHA-256 | Git blob id |
| :--- | ---: | ---: | :--- | :--- |
| `okf-v0.3-SPEC.md` | 53,835 | 943 | `a1fcc51be23fce5c1e4e198f0a71af6046a5286503959caa4009311f74fac3f1` | `0dc3f7aa0fc710e588ba918eb115935d41eb2943` |
| `okf-v0.3-SPEC.LICENSE` | 11,359 | 203 | `8c6db340475136df3c1201d458fa5755698eace76e510471ecc9d857d6083dac` | `6b0b1270ff0ca8f03867efcd09ba6ddb6392b1e1` |

Source of `okf-v0.3-SPEC.md`, the OKF v0.3 specification:

https://raw.githubusercontent.com/open-knowledge-format/open-knowledge-format/527e81aff55992be21507e97004286789126f88c/SPEC.md

Source of `okf-v0.3-SPEC.LICENSE`, the Apache License 2.0 under which `SPEC.md` is published:

https://raw.githubusercontent.com/open-knowledge-format/open-knowledge-format/527e81aff55992be21507e97004286789126f88c/LICENSE.md

Both files use LF line endings, carry no BOM and end with a newline. The sentences
`docs/okf-v0.3-conformance.md` quotes from `SPEC.md` are reproduced under that license, and that
document's header names it and links the upstream text. `tests/` is not in the npm package, so neither
file ships.

To verify a copy: `sha256sum tests/fixtures/okf-v0.3-SPEC.md tests/fixtures/okf-v0.3-SPEC.LICENSE`
prints the two SHA-256 values above, and `git hash-object tests/fixtures/okf-v0.3-SPEC.md` prints its
blob id. `tests/conformance.test.ts` checks the two digests on every run.

**Re-pinning.** Fetch both files at the new commit from the same raw URLs with the new SHA in place of
the old one, check them with `sha256sum` and `git hash-object`, write the new URLs, sizes and digests
here and the two SHA-256 values in `tests/conformance.test.ts` (`DIGESTS`), then run
`npx vitest run tests/conformance.test.ts`: it names every sentence the new text added, moved or
reworded and every matrix row that no longer matches, so add, move or delete rows in
`docs/okf-v0.3-conformance.md` until it passes.
