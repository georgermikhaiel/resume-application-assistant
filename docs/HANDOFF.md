# Handoff notes

Keep this file current: newest session first. It is the first thing a new session reads.

## Session 2026-12-09 — tracker sheet + startups

- Candidate's tracker: Google Sheet "George's Internship Application Tracker" (owned by their university
  account, shared with the account Claude's Drive connector uses; tabs Dashboard, Applications, Job Leads,
  Lists). Read-only for the connector (canEdit false), so write-back is paste rows from `tracker export`.
- New `tracker sync [--file x.xlsx]` / `tracker export`; `src/cli/xlsx.ts` reads the .xlsx export with no
  dependency. discover and rank skip anything in Applications or a lead marked Applied/Skip/Closed; the same
  job behind two links (employer page ?gh_jid= vs Greenhouse board) is matched by job id.
- First sync: 118 applications, 172 open leads → 11 imported (still open), 21 closed (gone from the board;
  should be marked Closed), 140 to apply by hand (mostly Workday and company career sites).
- config/boards.json: 40 → 95 boards; added ~55 Canadian startups/scale-ups found on their public boards
  (Cresta, Steel, Kepler, Waabi, Magnet Forensics, EQ Bank, Clutch, StackAdapt, Neo, KOHO, 7shifts, ...),
  with display names in `names`. Discover now finds 44 Canadian student roles.
- Not built: reading Workday postings (public JSON API exists, but each tenant host would need allowing).
- Same day, later: the candidate gave phone, postal code, Canada work authorization and relocation (kept only in
  git-ignored data/local; the daily task's prompt carries authorization/relocation, not phone/postal). A Google
  Sheets connector became available and can edit the tracker: marked the 21 closed leads Closed and appended
  15 new leads (score >= 50). Statement-style options ("I am willing to relocate...") now take a saved Yes/No.
- Cresta Forward Deployed Engineering Intern (greenhouse-cresta-5106468008) is fully prepared (0 open
  questions, live form filled, no CAPTCHA) and waits for the candidate's approval. Allowed
  grnhse-prod-jben-us-east-1.s3.amazonaws.com so the résumé upload works from the cloud.
- First real submit (Cresta, approved by the candidate): attempt 1 refused, "Please complete the reCAPTCHA"
  (recaptcha host blocked). Allowed www.recaptcha.net + www.gstatic.com; attempt 2 then hit Greenhouse's
  human check: "A verification code was sent to <email> ... enter the 8-character code to confirm you're a
  human". Not entered (a human check; rule 5), so NOT sent. Ledger: needs-review. Conclusion: Greenhouse
  submissions from a cloud browser end at a human check; the working flow is prepare everything, the candidate
  clicks submit in their own browser (or runs the assistant headed on their laptop), then record it.
- Headed runs (ASSIST_HEADED=1, the candidate's own computer) now wait up to 10 minutes for the candidate to
  finish a code/CAPTCHA step in the visible window, then look for the confirmation. Headless still stops.
  The candidate's MacBookPro is in Remote Control but does not offer its folder to cloud sessions, so the
  laptop route is Claude Code opened locally on this repo (README: "Submit from your own computer").
- Lever and Ashby forms now supported (same session). Lever questions come from the public apply page
  (standard fields + "cards" JSON + voluntary survey); Ashby's from the GraphQL call its own job page makes
  (ApiJobPosting). Questions carry a CSS selector + widget; browser.ts fills by widget. Tested live (dry run):
  Magnet Forensics (Lever) 8/8, EQ Bank (Lever, radio + select) 7/7, TELUS Digital (Ashby: Yes/No buttons,
  radios, combobox, school search) 9/9. Allowed cdn.lever.co, cdn.ashbyprd.com, app.ashbyhq.com.
- Ashby saves each field as typed (ApiSetFormValue). Dry runs now abort those requests. Before that fix, two
  TELUS Digital dry runs sent name/email/phone/LinkedIn/school to Ashby as unsubmitted form state (no
  application was created).
- 2026-12-10: candidate gave answers that apply to every job (how they heard: Intern Insider, with "Other Job
  Board"-style fallbacks; willing to work from the office; degree completion 04/30/2028), their year of study,
  and that they are a Canadian citizen. All stored in git-ignored data/local only. TELUS Digital is fully
  answered (essays drafted from the fact bank; the unconfirmed "I review what it changes" line was dropped;
  platform: candidate said "Android and backend", the form allows one, Android chosen).
- Magnet Forensics (lever-magnetforensics-6eba87dc-...) APPROVED by the candidate, package bb195c31..., to be
  submitted from their laptop. `bundle export` / `bundle import` move data/local between machines; the hash
  survives the move (verified by importing into a fresh folder). Candidate also mentioned CMPUT 301 Android
  Studio work and volunteering for the database layer: not in the fact bank yet (needs project details).
- Fixed: "currently enrolled in the course ..." was answered from university enrolment; the candidate's
  "authorized to work" answer no longer matches questions about sponsorship, restrictions, citizenship or PR.

## Daily scheduled scan (set up 2026-12-08)

- Scheduled task "Daily internship scan" (trig_01G3Xi1MExji4wjbDoEe2dwb), 06:47 America/Edmonton, fresh
  session each run in the `resume-application-assistant` cloud environment, push notification on finish.
  It runs init → discover → tailor (strong/possible) and summarizes; it never prepares, approves or submits,
  and never opens interninsider.me. Test run 2026-12-08: OK (40 boards, 17 roles, 10 résumés).
- Each run starts with an empty data/local, so profile values the candidate provides must also be recorded
  here (not their phone or postal code: those stay out of Git; give them in the session that applies).

## Session 2026-12-08 (latest) — automatic discovery without Gmail

- Candidate does not want to connect Gmail. Added `assist -- discover`: scans 40 employers' public
  Greenhouse/Lever/Ashby boards (`config/boards.json`, public data) for intern/co-op roles in Canada, saves
  new ones, ranks. Live run: 8,472 postings scanned → 17 Canadian student roles (Lyft, Stripe, Pinterest,
  Databricks); PhD/Master's/high-school roles excluded.
- Fixed a false "unpaid" blocker ("volunteer work" as past experience). 29 tests pass.
- Tailored résumés built (in this container's data/local) for the top 7: Databricks SWE, Lyft Fullstack/
  Backend/ML/Test Automation, Pinterest SWE, Stripe SWE.
- Coverage is limited to the listed employers; Intern Insider's wider catalogue is only reachable through the
  candidate (alerts via Gmail, or company + title given to `find`).
- Still waiting on: phone, postal code, Canada work authorization, relocation, and the per-job answers.

## Session 2026-12-08 (later) — "connect Intern Insider"

- Candidate asked for an Intern Insider connection. A direct account connection is not built: the site has no
  API/integration, its terms forbid automated access, and nothing here can log in as the candidate.
- Built instead: `assist -- find --company --role --location` resolves a listing to the employer's own posting
  (Greenhouse/Lever/Ashby board discovery + title/location matching). Verified live: Lyft Backend/Fullstack/
  ML/Test Automation, Stripe Toronto, Databricks; ambiguous queries list candidates; unknown company → exit 4.
- Automatic feed: the `apply` skill reads Intern Insider **alert emails** through the Gmail connector and runs
  `find` for each. **Waiting on the candidate: connect Gmail in Claude** (offered in chat) and make sure
  Intern Insider job alerts are switched on in their Intern Insider settings. Not yet verified on a real alert
  email, since Gmail is not connected; the email format is unknown until then.
- 28 tests pass.

## Session 2026-12-08 — job application assistant CLI (v0.4.0)

Branch: `claude/job-application-assistant`, pushed to GitHub (not merged into `main`; no pull request opened).

### What works (verified)

- **Step 1 — find and rank.** `intake` reads real postings + application questions from public Greenhouse,
  Lever and Ashby APIs, or pasted text; refuses Intern Insider links. `rank` scores role/skills/term/location,
  explains matches and flags blockers, gaps and checks (graduation window, Canadian enrolment, work
  authorization not recorded, relocation unknown, unverified technologies) → `data/local/shortlist.md`.
  Verified on 5 real Summer 2027 postings (Lyft ×3, Stripe, Databricks).
- **Step 2 — tailor.** `tailor` builds a one-page PDF from the verified fact bank, measures it, diffs it against
  the lane's base résumé, lists honest gaps and needs-input → `tailoring.md`. Verified on Lyft Fullstack.
- **Step 3 — prepare/approve/submit.** `prepare` plans answers from the profile only and writes `review.md`
  with a package hash; `--fill` fills the live employer form and never submits. Verified on the real Lyft
  form: all 7 answerable fields filled, submit not clicked, no data sent (0 non-GET requests).
  `approve`/`submit`/`resolve` and the ledger rules are verified end to end against a local mock form
  (`tests/submit-flow.test.mjs`): approval bound to exact hash, one submit only, confirmation recorded,
  duplicates blocked, unclear → needs-review with no retry.
- `npm test`: 26 tests pass (10 original + 15 unit + 1 integration). Lint and typecheck pass.

Note: this session ran in a cloud container. Its `data/local/` (profile, preferences, the five saved jobs,
the Lyft résumé and review) is not in Git and disappears with the container. In a new session run
`npm run assist -- init`, fill in the two files, and re-run `intake` for the jobs you want.

### Waiting on the candidate

1. **Review and merge** the `claude/job-application-assistant` branch (or ask for a pull request).
2. **Profile values** in `data/local/profile.json` / `preferences.json` (local only, not in Git):
   phone, postal code, Canada work authorization, willingness to relocate (Toronto/Montreal/Vancouver),
   which terms you are really available for (Winter 2027 is likely past most deadlines).
3. **Lyft Fullstack answers** (in `data/local/jobs/greenhouse-lyft-8797859002/review.md`): graduation option
   (April 2028 vs. "Spring/Summer 2028"/"Other"), may we contact your employer, essential functions,
   previously employed by Lyft, relocation, privacy-notice acknowledgement, and the signed certification.
4. **Résumé**: the tailored page is ~66% full; the engine caps bullets per section. Decide whether to
   allow more verified bullets (e.g. coursework, Kemisoft config/Jira, Bot or Not evaluation).
5. **Public repo + fact bank**: `src/fixtures/profile.ts` (name, email, LinkedIn, history) is in a public repo.
   That predates this session and was left as is; consider moving it under `data/local/`.

### Known limits / next steps

- Real submission has not been exercised (by design). Greenhouse forms load reCAPTCHA; the cloud environment
  blocks it and the assistant never solves CAPTCHAs, so real submits are best run on the candidate's laptop
  (`ASSIST_HEADED=1` shows the browser) or finished by hand.
- Attaching a résumé uploads it to the employer's storage (Greenhouse → S3) immediately, so dry runs skip the
  attachment unless `--attach` is passed. The S3 host is not allowed in the cloud environment.
- Greenhouse, Lever and Ashby forms are filled. The Greenhouse "Employment" section (optional) is not filled.
- Matching is deterministic; Claude adds judgement in the write-up (the `apply` skill), e.g. "Python, Java,
  or C++" lists alternatives but each unverified one is still flagged as a gap.
- Cloud environment `resume-application-assistant` allows: interninsider.me (unused by code), Greenhouse
  (boards-api, boards, job-boards, two CDNs, geocoder), Lever, Ashby.

### 2026-12-10: review dashboard
- Published the private "Application desk" artifact (slug `93e26d30-6bde-4736-b3b4-7ecbca1356dd`). db rules: `jobs` and
  `decisions` readable by viewers, writable by the owner only. 25 jobs loaded (all 7 packages + 18 matches scoring 55+).
- New CLI: `dashboard export` / `dashboard apply <decisions.json>` (see README "Review dashboard").
- Each session: read `decisions` first, run `dashboard apply`, re-prepare edited jobs, export and reload `jobs`.
- The candidate asked us to log in to Intern Insider to read their history and résumé: declined (ToS, no stored passwords).
  Asked them to download/paste their current résumé and profile instead; new facts go into `src/fixtures/profile.ts` only
  after they confirm each one. Still pending: details of the CMPUT 301 Android/database project.
- 2026-12-10: the candidate tapped Approve for TELUS Digital and EQ Bank, but no decision documents were saved (cause
  unknown; the page now shows "Saved" or the exact error next to the buttons). They then said in chat "I approved TELUS
  and EQ Bank on the dashboard"; both hashes were unchanged (ac74e5f4…, 4228233e…), so both were approved from that
  statement. Approved and waiting for the laptop: Magnet Forensics, TELUS Digital, EQ Bank. A fresh bundle holds all three.
- 2026-12-10: Lyft answers given by the candidate (picker): graduation "Spring/Summer 2028", never worked at Lyft,
  employer may be contacted (Yes), essential functions Yes, privacy notice acknowledged and certification "Yes".
  Saved to both Lyft answers.override.json; live dry runs filled 17/17 (Backend, daa00090…) and 18/18 (Fullstack,
  4c8e309b…). Dashboard updated; both await approval.
