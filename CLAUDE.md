# Taskpad repo

## Releases and version numbers
- Version = the requirement version being shipped (e.g. `2.4.2` for spec section 2.4.2),
  from `Requirements_Taskpad_{x}.md` in Peter's vault.
- Every PR into `main` bumps `"version"` in BOTH `app/frontend/package.json` and
  `mcp/package.json` (same value) when it changes `app/` or `mcp/`. The `Version check`
  GitHub check fails otherwise; wait for it to go green before merging.
- Shown on: sign-in page footer, avatar menu "About · Taskpad v{version}", About box,
  and the MCP server info. All read those two files; don't hard-code a version elsewhere.
- Build number (git short SHA) and build date are automatic: the deploy webhook passes
  `GIT_SHA` to `docker compose up --build`; `vite.config.js` stamps it and the date.

## Deploy
- Merging into `main` deploys (GitHub Action → VPS webhook → `git pull` + `docker compose up --build`).
- Peter opens and merges PRs himself. Push the branch and give him the steps.
