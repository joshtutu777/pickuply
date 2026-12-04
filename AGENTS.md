<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

## Development checkout

Before editing this repository, run `npm run preflight` from the checkout root. The command is read-only. It checks the GitHub repository, the working directory, the branch and worktree, the production commit recorded on `origin/main`, whether this checkout contains that commit, migration numbers, the local database port, the Next.js lockfile, and the required regression tests.

If preflight refuses the checkout, stop. Do not reset, switch branches, merge, rebase, discard files, or apply migrations to make the check pass. Report the refusal and wait.

A feature branch is acceptable when it contains the recorded production commit. Production deployment still goes through `node scripts/release-guard.mjs`. That command refuses an outdated checkout, an unverified production baseline, and any request to change the hosted database. The legacy `release/mobile-ux` checkout is not a development or deployment source.
