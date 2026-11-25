# Changelog

All notable changes to this project are documented in this file. The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Changed

- OKF v0.3 §5.3: trust tiers count only verification events at or after `generated.at`; every `verified` entry needs `by` and `at` (§5.2). Tiers can only go down.
- OKF v0.3 §5.4: only `stable` and `draft` are current; any other status is kept as written and marked `(not current)`; `okf_search` gains `current: true`.
- OKF v0.3 §5.5: a `stale_after` that cannot be parsed is treated as not fresh and reported as malformed.
- Link extraction is CommonMark-shaped (§6.1): inline, reference-style (full, collapsed, shortcut) links; `<angle>` destinations and percent-escapes decoded; fenced code, inline code and images hold no links.

### Added

- `superseded_by` (§5.4): recorded on entries, surfaced as `Replaced by:` in `okf_read`, and resolvable without a graph build (`replacementFor`).
- Path fields that resolve to concepts are graph edges (§6.4): `superseded_by`, `resource`, `computation`, `executor.resource`, `attester.resource`, `sources[].resource`, each with its predicate; `okf_links` shows predicates and structured `details.edges`.
- Bundle metadata (§8.1): a root `index.md` frontmatter (`okf_version`, `title`, `description`, `license`) is read without indexing the file; `okf_version` gates the v0.2 bundle-root fallback for path fields (§6.2, §12.1).
- Unresolved links are classified as `(broken)` (missing) or `(not a concept)` (exists but not indexed).


## [0.1.1] - 2026-11-24

### Fixed

- Reader: drop UI-chrome element content (nav, buttons, controls) from the readable text extracted for `.html` OKF-HTML sources.

## [0.1.0] - 2026-11-24

### Added

- OKF-format knowledge catalog as a pi extension: index skills, docs, and agents (OKF v0.2), with `okf_search`, `okf_read`, `okf_links`, and `okf_list` tools.
- Requirement-based lazy loading: resources load on demand with usage display instead of being preloaded into context.
- Trust and lifecycle surfaced: `type`, `resource`, `status`, `stale_after`, `generated.at`, and derived trust tiers (`unverified` / `machine-confirmed` / `human-reviewed`).
- OKF-HTML v0.1: index `.html` documents alongside markdown, with metadata parsing and UI-chrome-free readable text.
- Link-graph navigation (`okf_links`, both directions) and ASCII link-graph overlay rendered in `/okf-graph`.
- Usage tracking: docs read natively and catalog files touched via bash are surfaced in usage display.
- Permissive conformance (OKF §11): unknown fields, unknown types, missing frontmatter, and broken links are tolerated — never rejected.
