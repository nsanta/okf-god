#!/usr/bin/env bash
# The repo's checks. Exit 0 only when the branch is fit to review.
#
# The gate runs this script from the main checkout with the job's worktree as
# the working directory. Keep it fast, deterministic and non-interactive: no
# watch modes, no prompts, nothing that rewrites files.
set -euo pipefail

# A fresh worktree has no node_modules (gitignored): install exactly the lockfile.
# The pi devDependency is large; --prefer-offline reuses the npm cache.
# --ignore-scripts: the gate runs an untrusted branch's checks, so no dependency
# may run an install script with the operator's privileges.
npm ci --prefer-offline --no-audit --no-fund --ignore-scripts

# The extension and its tests (src/, tests/; see vitest.config.ts and tsconfig.json).
npm run typecheck
npm run lint
npm run format:check
npm run test:coverage

# The benchmark harness (bench/) keeps its own vitest config and tsconfig so the
# root project files stay untouched (bench/README.md, "Commands").
npx vitest run --config bench/vitest.config.ts
npx tsc --noEmit -p bench/tsconfig.json
