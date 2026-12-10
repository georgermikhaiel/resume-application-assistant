# Career Application Assistant

A full-stack application-copilot foundation for finding, evaluating, tracking, and preparing Canadian internship and co-op applications. The original Chrome Manifest V3 extension remains in place as the browser-side assistant while the new dashboard and database workspaces become the system of record.

## Workspace layout

- `src/` — current extension, mock page, and proven domain prototype. It remains runnable while migration is incremental.
- `src/cli/` — **job application assistant** run from Claude Code (see below). Shares `src/domain/` with the extension.
- `apps/web/` — Next.js dashboard shell for profile facts, jobs, applications, and generated artifacts.
- `packages/database/` — PostgreSQL/Prisma data contract for the full-stack product.

The first delivery is intentionally additive: no working extension code is removed until equivalent workspace packages and automated checks exist.

The MVP is for a University of Alberta Computer Science student seeking paid Winter 2027 or Summer 2027 internships and co-ops in Canada, including remote roles. It prioritizes software development, backend, full-stack, AI/ML, and applied AI, while also considering QA/test automation, developer tooling, data engineering, cloud, cybersecurity, and technical data roles.

## Requirements

- Node.js 20 or newer
- Chrome 114 or newer for the Side Panel API
- npm 10 or newer

## Install and verify

```bash
npm install
npm run typecheck
npm run lint
npm test
npm run build
```

Run the dashboard with `npm run dev:web` after setting `DATABASE_URL` for the database work.

`npm test` builds first and then runs the tests: lane recommendations, unsupported technologies, unapproved claims, one-page validation, URL normalization, tracker duplicate matching, job matching and flags, résumé diffs, answer planning, the application ledger (approval, duplicates, unclear outcomes), the Intern Insider source policy, and an end-to-end submit flow against a local mock form (skipped if Playwright is not installed).

## Job application assistant (Claude Code)

Open the repo in Claude Code and talk to it: share job links, ask what to apply to, ask for a tailored résumé or an application. Claude follows `CLAUDE.md` and the `apply` skill (`.claude/skills/apply/SKILL.md`) and drives this CLI:

```bash
npm run assist -- init                       # creates data/local/preferences.json and profile.json from config/*.example.json
npm run assist -- intake <employer job URL>  # Greenhouse, Lever, Ashby (add --board <company> for career pages with gh_jid)
npm run assist -- intake --text posting.txt --company "Acme" --role "SWE Intern" --url <link> --location "Toronto, ON"
npm run assist -- tracker sync --file tracker.xlsx   # your tracker sheet (.xlsx export): import open Job Leads, skip anything already applied to, rank
npm run assist -- tracker export             # → data/local/tracker/paste-*.tsv: new applications + new leads, in the sheet's column order
npm run assist -- discover                   # scan employers' public boards (config/boards.json) for internships in Canada, save, rank
npm run assist -- find --company "Lyft" --role "Software Engineer Intern, Backend" --location Toronto   # listing/alert → employer posting
npm run assist -- rank                       # → data/local/shortlist.md: score, why it matches, flags
npm run assist -- tailor <jobKey>            # → tailored one-page PDF + tailoring.md (changes, honest gaps, input needed)
npm run assist -- prepare <jobKey> --fill    # → review.md: every answer + package hash; fills the live form, never submits
npm run assist -- approve <jobKey> --hash <hash> --statement "<your approval>"
npm run assist -- submit <jobKey>            # once, only if approved and unchanged; records confirmation or needs-review
npm run assist -- resolve <jobKey> --submitted|--not-submitted --note "…"
npm run assist -- status
```

How the three steps work:

1. **Your tracker sheet.** Claude exports your Google Sheet tracker through the Google Drive connector (read-only) and `tracker sync` reads it: open Job Leads (New / Apply Soon / Maybe) on Greenhouse, Lever or Ashby are fetched (closed ones are reported), others are looked up by company + role, and the rest (Workday, company career sites) are listed to apply by hand. Anything in Applications, or a lead marked Applied / Skip / Closed, is never ranked or applied to again. The connector cannot edit the sheet, so `tracker export` writes rows to paste.
2. **Find and rank.** `discover` scans the public job boards of the employers in `config/boards.json` (95 companies with Canadian openings as of December 2026, about 60 of them Canadian startups and smaller companies) and keeps intern/co-op roles in your countries; no account or connector is needed. Intern Insider has no API or integration and its Terms of Service forbid automated access (details: `docs/intern-insider.md`), so the assistant never opens the site. Instead it reads Intern Insider's job-alert emails in your inbox (connect the Gmail connector in Claude), takes the company, title and location from each, and `find` locates the employer's own posting on Greenhouse, Lever or Ashby. You can also name a listing ("Lyft backend intern, Toronto") or paste a link or posting text. Ranking uses `data/local/preferences.json` and the verified fact bank; every flag (unmet requirement, unknown eligibility, unverified technology) is shown, never hidden.
2. **Tailor.** Résumés are built only from verified facts in `src/fixtures/profile.ts` through the claim ledger, rendered to a one-page PDF, measured, and compared with the base résumé for the same lane. Requirements without a verified fact are listed as honest gaps.
3. **Prepare and submit.** Answers come only from your saved profile or answers you give for that job; work authorization, certifications, relocation and voluntary self-identification are never filled by default. Nothing is submitted until you approve the exact package (résumé bytes + every answer, identified by a hash). Each job is submitted at most once; if the result is unclear it becomes `needs-review` and is never retried automatically. Approve/submit/resolve also prompt for permission in Claude Code (`.claude/settings.json`).

Personal data lives in `data/local/` (git-ignored): preferences, profile answers, postings, résumés, screenshots and the ledger. Playwright is used for the PDF and the form; it is not a dependency, so on a laptop run `npm install --no-save playwright && npx playwright install chromium` (set `ASSIST_HEADED=1` to watch the browser). Current status and open decisions: `docs/HANDOFF.md`.

## Review dashboard ("Application desk")

A private claude.ai page (artifact `93e26d30-6bde-4736-b3b4-7ecbca1356dd`, source in `apps/review-dashboard/index.html`)
lists every ranked job and prepared package: why it fits, résumé changes, skills left out, and every answer.
The candidate taps **Approve**, **Skip**, **Prepare this one**, or types missing answers and taps **Save my answers**.
Nothing is sent from the page.

- Load jobs: `npm run assist -- dashboard export` writes `data/local/dashboard/jobs.json`; Claude writes each record to the
  artifact's `jobs/<jobKey>` document (db_write).
- Read decisions: Claude reads the `decisions` collection (db_list), saves it as `{jobKey: decision}` JSON, and runs
  `npm run assist -- dashboard apply <file>`. Approvals count only when the tapped hash matches the package on disk;
  typed answers go to `answers.override.json` and need a fresh approval; skips hide the job from later exports.
  Then delete the applied decision documents and export again.

## Submit from your own computer (needed for Greenhouse)

Greenhouse ends every cloud-browser submission at a human check (reCAPTCHA, then an emailed security code).
On your computer the assistant opens a visible browser, fills the form, clicks Submit, and waits up to 10
minutes while you type the code or tick the CAPTCHA; then it records the confirmation.

```bash
git clone -b claude/job-application-assistant https://github.com/georgermikhaiel/resume-application-assistant.git
cd resume-application-assistant && npm install && npm install --no-save playwright && npx playwright install chromium
npm run assist -- bundle import ~/Downloads/assistant-data-YYYY-MM-DD.tar.gz   # profile, jobs, approvals from the cloud session
ASSIST_HEADED=1 npm run assist -- submit <jobKey>   # after prepare + approve
```

Easiest: open this folder in Claude Code on your computer and say "apply to the top jobs"; it reads
`docs/HANDOFF.md` and runs the same workflow there.

## Run the local mock application page

```bash
npm run build
python3 -m http.server 4173 --directory dist
```

Open <http://127.0.0.1:4173/mock/> in Chrome. The mock page contains four selectable postings:

- Software development
- Data and machine learning
- QA and test automation
- A posting that requests unsupported technologies

## Load the unpacked extension

1. Open `chrome://extensions`.
2. Enable **Developer mode**.
3. Click **Load unpacked**.
4. Select:

   ```text
   /Users/george/Desktop/Personal projects/resume-application-assistant/dist/extension
   ```

5. Keep the extension loaded while `dist` is served.
6. Open <http://127.0.0.1:4173/mock/>.
7. Click the extension toolbar action to open the side panel.
8. Run the résumé flow in order: **Scan page**, **Generate draft**, review the ledger, **Approve claims**, then **Validate résumé**.

The résumé preview is a Phase 1 review artifact inside the Phase 2 extension. It is not a production résumé generator and is not uploaded anywhere.

## Optional Google Sheets tracker check

The tracker integration is read-only and targets the spreadsheet configured in `src/extension/sheets-client.ts`. It reads only the visible `Applications` and `Job Leads` tabs after discovering their metadata and bounded ranges.

To connect it:

1. In Google Cloud, enable the Google Sheets API for a project.
2. Configure an OAuth consent screen and add the Google account used for testing as a test user if required.
3. Load the unpacked extension once from `dist/extension` and copy its extension ID from `chrome://extensions`.
4. Create an OAuth client with application type **Chrome Extension** and enter that extension ID as the Item ID.
5. Replace the placeholder `oauth2.client_id` in `src/extension/manifest.json` with the generated client ID, run `npm run build`, and reload the unpacked extension.
6. Click **Connect & read tracker** in the side panel. Chrome will request the manifest’s read-only Sheets scope.
7. After the read succeeds, scan a mock posting and click **Check tracker for posting**.

The tracker check reports either no match or the matching tab, row number, and reason:

- normalized direct link match first, with common tracking parameters removed;
- normalized company + role match as the fallback.

No row is created or edited. A future write phase must show an exact cell-change preview and receive explicit approval before making any spreadsheet change.

## MVP roadmap

1. **Posting intake** — manually paste or import a direct posting URL, then normalize company, role, Canadian or remote location, term, deadline, description, and source. Search integrations come later.
2. **Application tracker** — keep persistent application records and statuses: saved, preparing, applied, interviewing, offer, rejected, or withdrawn. The existing Sheets duplicate check remains useful as an optional import/export path.
3. **Fit matching** — score a posting against the student’s preferences and verified background, then explain the evidence, uncertainties, and honest gaps.
4. **Replaceable decision models** — use a small interface for structured tasks such as relevance ranking and requirement classification. Development starts with a deterministic fallback; later adapters may use Laya locally or Jev through an API. Decision models do not draft answers or drive a browser.
5. **Facts-only application drafts** — draft answers from user-provided, approved facts only. A separate text-generation adapter must flag missing information instead of inventing it.
6. **Form assistance and approved submission** — fill reviewed answers on supported sites (Greenhouse today), never store passwords or bypass CAPTCHAs or site protections, and submit only an application package the user explicitly approved, once, recording the outcome.

## Safety boundaries

- All résumé claims come from `src/fixtures/profile.ts` and must reference fact IDs.
- The canonical claim ledger model and validation live in `src/domain/claim-ledger.ts`.
- Unsupported posting technologies are shown as honest gaps and cannot appear as résumé claims without verified fact support.
- Unapproved or source-less claims fail résumé validation.
- GPA, work authorization, legal information, demographics, and other unapproved sensitive details are not in the mock résumé.
- The research visualization, Kemicard, and Bot or Not ownership boundaries are represented in the fact bank notes.
- Browser assistance must pause for user review; the CLI submits only a package whose exact hash the user approved, and never retries an unclear submission.
- Intern Insider is never accessed automatically (its Terms of Service forbid it); lint and Claude Code permissions enforce this.
- Personal application data stays in git-ignored `data/local/`.
- Application passwords are never stored, and CAPTCHAs or other site protections are never bypassed.

## Current limitations

- The CLI keeps its own application ledger (`data/local/ledger.json`); Google Sheets tracker writes are not implemented.
- Google Drive résumé upload and file selection are not implemented.
- Free-text answers (e.g. "Why this company?") are not drafted; résumé generation remains deterministic and source-backed.
- Application forms: Greenhouse, Lever and Ashby are read and filled (text, files, Yes/No buttons, radios, checkboxes, dropdowns, search boxes). Ashby date pickers are answered as text and may need a check. Workday and company career sites are not filled.
- Submitting from the cloud ends at the employers' human checks (reCAPTCHA, hCaptcha, emailed security codes). Submit from your own computer with `ASSIST_HEADED=1` and complete the check yourself.
- Ashby saves each answer as it is typed; dry runs block those saves so nothing is sent before an approved submit.
