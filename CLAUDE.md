# Career Application Assistant — instructions for Claude

This repo is a job application assistant run from Claude Code. The candidate is a University of
Alberta Computing Science student looking for paid Winter/Summer 2027 internships and co-ops in Canada.

**Start every session by reading `docs/HANDOFF.md`** (current state, open decisions, next steps), then
`npm run assist -- status`. Update `docs/HANDOFF.md` before you finish any session that changed something.

For the apply workflow itself (find → rank → tailor → prepare → approve → submit), use the
`apply` skill in `.claude/skills/apply/SKILL.md`.

## Hard rules

1. **Never invent experience, skills, metrics, dates, or eligibility.** Résumé content comes only from
   `src/fixtures/profile.ts` (the verified fact bank) through the claim ledger. A requirement without a
   verified fact is an *honest gap*: report it, never add it. Application answers come only from
   `data/local/profile.json`, `data/local/preferences.json`, or a per-job `answers.override.json` the
   candidate wrote or explicitly dictated. Work authorization, sponsorship, legal certifications,
   relocation and voluntary self-identification are always the candidate's call.
2. **No submission without explicit approval of the exact package.** Run `approve` only after the
   candidate, in their own words in this conversation, approves the package shown in `review.md`
   (quote their words in `--statement`, pass the full hash). Approval of one job never carries to another.
   A tap on **Approve** in the review dashboard (the "Application desk" artifact) also counts, but only
   through `dashboard apply`, which approves only if the tapped hash equals the package on disk now.
   `submit` only after approval, once. `.claude/settings.json` makes approve/submit/resolve prompt.
3. **Never retry an unclear submission.** `needs-review` / `submitting` entries are settled by the
   candidate with `resolve` after they check their email or the employer portal.
4. **Intern Insider: no automated access.** Its Terms of Service forbid scrapers, bots and automated
   tools, and it has no API or integration (verified 2026-12-08; see `docs/intern-insider.md`). Do not
   fetch, browse or script `interninsider.me`. Jobs come in through the candidate's Intern Insider alert
   emails (Gmail connector) or listings they name, resolved to the employer's posting with `assist -- find`.
5. **Never solve or bypass CAPTCHAs or site protections**, never store passwords, never create accounts.
6. **Personal data stays out of Git.** Everything under `data/` is ignored. Do not commit résumés,
   answers, the ledger, screenshots, or `.env` files. `config/*.example.json` hold placeholders only.

## Commands

```bash
npm install                  # once
npm test                     # build + unit tests + local mock submit-flow test (needs Playwright)
npm run lint && npm run typecheck
npm run assist -- help       # job assistant CLI (see README)
```

Network: Node `fetch` needs `NODE_USE_ENV_PROXY=1` behind a proxy; the `assist` script sets it.
Playwright is optional (not a dependency); on a laptop run `npm install --no-save playwright && npx playwright install chromium`.

## Layout

- `src/domain/` — pure logic shared with the Chrome extension (no Node imports; lint enforces):
  `matching.ts` (ranking), `resume-engine.ts` + `claim-ledger.ts` (résumé), `resume-diff.ts`,
  `answers.ts` (answer planning), `application-ledger.ts` (approval/submission/dedupe rules).
- `src/cli/` — Node CLI: `main.ts` (commands), `ats.ts` (public job-board APIs — the only network code
  besides the Sheets client), `browser.ts` (Playwright PDF + form fill/submit), `source-policy.ts`.
- `src/extension/`, `src/mock/`, `apps/web/`, `packages/database/` — earlier extension, dashboard shell
  and Prisma schema; preserved, not used by the CLI yet.
- `tests/` — `node:test` suites run against `dist/`.
