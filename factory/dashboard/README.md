# Dashboard bundle

This directory holds the built dashboard the factory's `bin/dashboard.ts` server serves at `/`:
`index.html` and the hashed `assets/` (JS, CSS, fonts). It is a build artifact, not hand-written
source.

**Source and build.** The React/Vite app lives in the `pi-factory-os` repository under `dashboard/`
(`src/`, `vite.config.ts`, `index.html`). There, `npm run build:dashboard` runs Vite with `root =
dashboard/` and `outDir = templates/factory/dashboard`, and `dist-sync` checks that the committed
bundle matches a fresh build. `/factory-install` copies that directory here.

**Why it is committed.** The dashboard has to work from a checkout with no Node build step; the
server (`factory/bin/dashboard.ts`) only reads these files. Do not edit the hashed files by hand —
change the app in `pi-factory-os/dashboard` and re-copy the build output.

**Security headers** are applied by `factory/bin/dashboard.ts` at serve time: the bundle gets
`Content-Security-Policy: default-src 'self'` (no inline scripts, no remote origins), while
per-job reports are served under a sandbox CSP in an opaque origin.
