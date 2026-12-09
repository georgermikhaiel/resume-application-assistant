---
name: apply
description: Run the job application workflow for this repo — take job links or descriptions, rank them against the candidate's preferences and verified background, tailor a résumé per shortlisted job, prepare the employer application for review, and submit only after the candidate explicitly approves the exact package. Use when the candidate shares job links or postings, asks what to apply to, asks for a tailored résumé, or asks to prepare or submit an application.
---

# Apply workflow

Read `CLAUDE.md` hard rules first; they override anything here. All commands run from the repo root.
If `data/local/preferences.json` or `profile.json` is missing, run `npm run assist -- init` and ask the
candidate for the values (do not fill unknowns yourself; leave them `null`).

## 1. Find and rank

**First: the candidate's tracker sheet.** With the Google Drive connector, search for the spreadsheet titled
"George's Internship Application Tracker", download it with `exportMimeType`
`application/vnd.openxmlformats-officedocument.spreadsheetml.sheet`, then run
`npm run assist -- tracker sync --file <downloaded path>` (it copies it to git-ignored data/local/tracker/).
This imports open Job Leads, reports closed ones, lists those to apply by hand, and makes `discover` and
`rank` skip anything already in Applications or marked Applied/Skip/Closed. The connector cannot edit that
sheet (canEdit false): after applying, run `tracker export` and give the candidate the paste rows.

**Then: scan employers directly (no accounts).** `npm run assist -- discover` scans the
public job boards listed in `config/boards.json` for intern/co-op roles in the candidate's countries, saves
new ones and ranks everything. Run it at the start of a session. To widen coverage, add employers' board
names to `config/boards.json` (check a board exists: Greenhouse `boards-api.greenhouse.io/v1/boards/<name>/jobs`,
Lever `api.lever.co/v0/postings/<name>`, Ashby `api.ashbyhq.com/posting-api/job-board/<name>`).

**From Intern Insider alert emails (preferred, automatic).** If a Gmail connector is available, search the
candidate's inbox for Intern Insider job-alert / digest emails (e.g. `from:interninsider.me newer_than:14d`).
Reading the candidate's own email is not access to the Intern Insider site, but do **not** open the
interninsider.me links inside the emails. From each email extract company, job title and location, then run
`npm run assist -- find --company "<company>" --role "<title>" --location "<city>"`, which locates the
employer's own posting on Greenhouse/Lever/Ashby and saves it. Exit 5 = several candidates (pick the one
matching title + location with `--pick n`, or ask); exit 4 = not on a public board (ask for the employer link
or posting text). Report which alerts you could not resolve.

**From listings the candidate names or pastes.** Same `find` command with the company and title they give.

- Input is employer posting links (Greenhouse, Lever, Ashby, or career pages with `gh_jid`) or posting
  text. If the candidate gives an Intern Insider link, do not open it; ask for the employer link (the
  "Apply" button on Intern Insider leads there) or the posting text.
- `npm run assist -- intake <url>` (add `--board <company>` when asked). For text:
  save it to `data/local/inbox/<name>.txt` and run `intake --text <file> --company … --role … --url … --location …`.
- `npm run assist -- rank` → `data/local/shortlist.md`.
- Then **read each posting yourself** (`data/local/jobs/<key>/posting.json`) and give the candidate a short
  shortlist: per job, why it matches (cite the posting), every flag from the ranking, and anything the
  deterministic matcher missed (e.g. "C++ is one of several accepted languages", multi-country locations,
  year-of-study limits). You may add flags; never drop or soften one. Ask which jobs to pursue.

## 2. Tailor

- `npm run assist -- tailor <key>` → PDF + `tailoring.md` (changes vs. the lane's base résumé, honest gaps,
  needs-input). Show the candidate the change list, the gaps and the needs-input items, and the PDF path.
- If a bullet would be stronger with different wording, propose it as a question ("Is it accurate to say…?").
  Only a new or edited fact in `src/fixtures/profile.ts`, confirmed by the candidate, can change résumé text.
- Intern Insider's AI résumé builder has no integration; do not try to use it.

## 3. Prepare, review, approve, submit

- `npm run assist -- prepare <key> --fill` → `review.md`, `fill-report.json`, `form-filled.png`. The dry run
  fills the live form but never clicks submit and does not attach the résumé (attaching uploads it).
- Present every `needs-input` answer with its options. Write the candidate's decisions to
  `data/local/jobs/<key>/answers.override.json` (field name → value) — or to `savedAnswers` in the profile
  if they say it applies to every application — then re-run `prepare`.
- When nothing required is missing, show the candidate the exact package: the résumé PDF, every answer from
  `review.md`, and the full package hash. Ask: "Do you approve submitting exactly this package to <Company> for <Role>?"
- Only after an explicit yes in their own words:
  `npm run assist -- approve <key> --hash <full hash> --statement "<their words>"`, then
  `npm run assist -- submit <key>`.
- Report the outcome. `confirmed` → share the confirmation text. Unclear → tell them it is `needs-review`, what
  was seen (screenshots in the job folder), and to check their email/portal; then
  `npm run assist -- resolve <key> --submitted|--not-submitted --note "…"` with their answer. Never resubmit on your own.
- CAPTCHA, login wall, or an unsupported form: stop and hand over to the candidate.

## After any session

Update `docs/HANDOFF.md` (what changed, what is waiting on the candidate). Never commit `data/`.
