#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { basename, join, relative, resolve as resolvePath } from "node:path";
import { planAnswers, type FormQuestion, type PlannedAnswer } from "../domain/answers.js";
import { canSubmit, findDuplicates, findEntry, markSubmitting, recordApproval, recordAttempt, recordPrepared, resolveReview, stableStringify } from "../domain/application-ledger.js";
import { recommendLane } from "../domain/lane-recommendation.js";
import { matchPosting, rankPostings, type MatchReport } from "../domain/matching.js";
import type { JobPosting, ResumeDraft } from "../domain/models.js";
import { validateResumeDraft, type PreviewMetrics } from "../domain/one-page-validation.js";
import { approveAllClaims, generateDraft } from "../domain/resume-engine.js";
import { diffResumes } from "../domain/resume-diff.js";
import { findInTracker, LANE_SHEET_NAMES, openLeads, rowsAsTsv, trackerSheetFromValues, type TrackerSnapshot } from "../domain/tracker.js";
import { FACT_BANK } from "../fixtures/profile.js";
import { COMPANY_NAMES, fetchPosting, findPostings, listBoard, type BoardListing } from "./ats.js";
import { fillApplication, renderPdf, SubmitNotAttempted } from "./browser.js";
import { renderResumeHtml } from "./resume-html.js";
import { readXlsx } from "./xlsx.js";
import { BLOCKED_SOURCE_LEAD_NOTE, BLOCKED_SOURCE_REFERENCE_NOTE, classifyJobUrl, INTERN_INSIDER_REFUSAL } from "./source-policy.js";
import { DATA, ROOT, jobDir, listJobKeys, loadLedger, loadPreferences, loadProfile, readJson, saveLedger, sha256, writeJson, writeText } from "./store.js";

type Flags = Record<string, string | boolean>;
function parseArgs(argv: string[]): { positional: string[]; flags: Flags } {
  const positional: string[] = []; const flags: Flags = {};
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg.startsWith("--")) {
      const key = arg.slice(2);
      const next = argv[index + 1];
      if (next !== undefined && !next.startsWith("--")) { flags[key] = next; index += 1; } else flags[key] = true;
    } else positional.push(arg);
  }
  return { positional, flags };
}
const str = (flags: Flags, key: string): string | undefined => (typeof flags[key] === "string" ? flags[key] as string : undefined);
const rel = (path: string) => relative(process.cwd(), path) || path;

function loadPosting(jobKey: string): JobPosting {
  const path = join(jobDir(jobKey), "posting.json");
  if (!existsSync(path)) throw new Error(`Unknown job ${jobKey}. Run \`npm run assist -- status\` to list jobs.`);
  return readJson<JobPosting>(path);
}

// ---------------------------------------------------------------- intake
async function intake(positional: string[], flags: Flags): Promise<void> {
  let posting: JobPosting; let questions: FormQuestion[] = [];
  const textFile = str(flags, "text");
  if (textFile) {
    const company = str(flags, "company"), role = str(flags, "role");
    if (!company || !role) throw new Error("--text needs --company and --role (and ideally --url, --location, --term).");
    const url = str(flags, "url") ?? "";
    if (url && classifyJobUrl(url).kind === "intern-insider") console.log(BLOCKED_SOURCE_REFERENCE_NOTE);
    const slug = `${company}-${role}`.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 60);
    posting = { id: `manual-${slug}`, company, role, location: str(flags, "location") ?? "", term: str(flags, "term") ?? "", deadline: str(flags, "deadline") ?? "", posted: new Date().toISOString().slice(0, 10), url, description: readFileSync(textFile, "utf8").trim(), source: "manual" };
  } else {
    const url = positional[0];
    if (!url) throw new Error("Usage: intake <employer posting URL> [--board <greenhouse board>]  |  intake --text <file> --company <c> --role <r> [--url --location --term]");
    const ref = classifyJobUrl(url);
    if (ref.kind === "intern-insider") { console.log(INTERN_INSIDER_REFUSAL); process.exitCode = 2; return; }
    if (ref.kind === "unsupported") throw new Error(`No automatic reader for ${ref.host} yet. Save the posting text to a file and use --text (see README).`);
    const result = await fetchPosting(ref, { board: str(flags, "board") });
    posting = result.posting; questions = result.questions;
  }
  const dir = jobDir(posting.id);
  writeJson(join(dir, "posting.json"), posting);
  if (questions.length) writeJson(join(dir, "questions.json"), questions);
  console.log(`Saved ${posting.id}\n  ${posting.company} — ${posting.role}\n  ${posting.location} | ${posting.term || "term not stated"} | ${questions.length} application questions`);
  const duplicates = findDuplicates(loadLedger(), posting, posting.id);
  if (duplicates.length) console.log(`  ⚠ Possible duplicate of: ${duplicates.map((entry) => `${entry.jobKey} (${entry.status})`).join(", ")}`);
}

// ---------------------------------------------------------------- find
/** Company + title (as shown on a job-board listing or alert email) → the employer's own posting. */
async function find(flags: Flags): Promise<void> {
  const company = str(flags, "company"), role = str(flags, "role");
  if (!company || !role) throw new Error("Usage: find --company <name> --role <title> [--location <city>] [--board <slug>] [--pick <n>]");
  const candidates = await findPostings(company, role, str(flags, "location") ?? "", str(flags, "board") ? [str(flags, "board") as string] : []);
  if (candidates.length === 0) {
    console.log(`No matching posting found on ${company}'s public Greenhouse/Lever/Ashby boards. Try --board <their board name>, or save the posting text and use intake --text.`);
    process.exitCode = 4; return;
  }
  const pick = str(flags, "pick");
  const [best, second] = candidates;
  const clear = best.score >= 0.75 && (!second || best.score - second.score >= 0.15 || second.title === best.title && second.location === best.location);
  const chosen = pick ? candidates[Number(pick) - 1] : clear ? best : undefined;
  if (!chosen) {
    console.log(`Several possible matches for "${role}" at ${company}; re-run with --pick <n>:`);
    candidates.forEach((candidate, index) => console.log(`  ${index + 1}. [${candidate.score.toFixed(2)}] ${candidate.title} — ${candidate.location} (${candidate.via})\n     ${candidate.url}`));
    process.exitCode = 5; return;
  }
  console.log(`Matched [${chosen.score.toFixed(2)}] ${chosen.title} — ${chosen.location} (${chosen.via})`);
  await intake([chosen.url], chosen.ref.kind === "greenhouse" ? { board: chosen.ref.board ?? "" } : {});
}

// ---------------------------------------------------------------- discover
const CANADA = /canada|toronto|vancouver|montr[eé]al|ottawa|waterloo|calgary|edmonton|kitchener|winnipeg|halifax|victoria|\b(ON|BC|QC|AB|MB|SK|NS|NB)\b/i;
const STUDENT_ROLE = /\b(intern|internship|co-?op)\b/i;

/** Scans the employer boards in config/boards.json for student roles in your countries, saves new ones, then ranks. */
async function discover(flags: Flags): Promise<void> {
  const prefs = loadPreferences();
  const boards = readJson<Record<string, unknown>>(str(flags, "boards") ?? join(ROOT, "config/boards.json"));
  const lists = await Promise.all((["greenhouse", "lever", "ashby"] as const).flatMap((kind) => ((boards[kind] as string[] | undefined) ?? []).map((slug) => listBoard(kind, slug))));
  const inCountry = (location: string) => prefs.countries.some((country) => location.toLowerCase().includes(country.toLowerCase())) || (prefs.countries.includes("Canada") && CANADA.test(location));
  const excluded = (title: string) => prefs.excludeTitleWords.some((word) => new RegExp(`(?<![A-Za-z])${word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![A-Za-z])`, "i").test(title));
  const matches: BoardListing[] = lists.flat().filter((job) => STUDENT_ROLE.test(job.title) && inCountry(job.location) && !excluded(job.title) && !/high school/i.test(job.title));
  const known = new Set(listJobKeys());
  const tracker = loadTracker();
  let added = 0, alreadyApplied = 0;
  for (const job of matches) {
    if (tracker && alreadyHandled(tracker, { company: job.company, role: job.title, url: job.url })) { alreadyApplied += 1; continue; }
    const key = job.ref.kind === "greenhouse" ? `greenhouse-${job.ref.board}-${job.ref.jobId}` : job.ref.kind === "lever" ? `lever-${job.ref.site}-${job.ref.postingId}` : job.ref.kind === "ashby" ? `ashby-${job.ref.org}-${job.ref.postingId}` : "";
    if (known.has(key)) continue;
    try {
      const result = await fetchPosting(job.ref);
      writeJson(join(jobDir(result.posting.id), "posting.json"), result.posting);
      if (result.questions.length) writeJson(join(jobDir(result.posting.id), "questions.json"), result.questions);
      added += 1;
    } catch (error) { console.log(`  skipped ${job.company} — ${job.title}: ${error instanceof Error ? error.message : error}`); }
  }
  const scanned = lists.reduce((total, list) => total + list.length, 0);
  console.log(`Scanned ${lists.length} employer boards (${scanned} open postings): ${matches.length} student roles in ${prefs.countries.join("/")}, ${added} new${tracker ? `, ${alreadyApplied} already applied to or skipped in your tracker` : ""}.\n`);
  rank([]);
}

// ---------------------------------------------------------------- rank
function flagIcon(severity: string): string { return severity === "blocker" ? "⛔" : severity === "gap" ? "◻" : "⚠"; }

function rank(positional: string[]): void {
  const prefs = loadPreferences();
  const tracker = loadTracker();
  const all = (positional.length ? positional : listJobKeys()).map(loadPosting);
  const applied = tracker && !positional.length ? all.filter((posting) => alreadyHandled(tracker, posting)) : [];
  const postings = all.filter((posting) => !applied.includes(posting));
  const reports = rankPostings(postings, FACT_BANK, prefs);
  const lines = [`# Shortlist — ${new Date().toISOString().slice(0, 10)}`, "", "Deterministic ranking from `npm run assist -- rank`. Score = role (35) + verified skills (30) + term (15) + location (10). Any ⛔ blocker sets the verdict to skip.", "", "| # | Verdict | Score | Job | Posted | Key |", "|---|---|---|---|---|---|"];
  const recentCutoff = new Date(Date.now() - 2 * 86400000).toISOString().slice(0, 10);
  reports.forEach((report, index) => {
    const posting = postings.find((item) => item.id === report.postingId) as JobPosting;
    const fresh = posting.posted && posting.posted >= recentCutoff ? " 🆕" : "";
    lines.push(`| ${index + 1} | ${report.verdict} | ${report.score} | ${posting.company} — ${posting.role} (${posting.location}) | ${posting.posted || "?"}${fresh} | \`${posting.id}\` |`);
  });
  for (const report of reports) {
    const posting = postings.find((item) => item.id === report.postingId) as JobPosting;
    writeJson(join(jobDir(posting.id), "match.json"), report);
    lines.push("", `## ${posting.company} — ${posting.role}`, `\`${posting.id}\` · ${report.verdict} · ${report.score}/90 · résumé lane: ${report.lane} · [posting](${posting.url})`, "", "**Why it matches**", ...report.reasons.map((reason) => `- ${reason}`), "", "**Flags**", ...(report.flags.length ? report.flags.map((flag) => `- ${flagIcon(flag.severity)} ${flag.severity}: ${flag.text}`) : ["- none"]));
  }
  const path = join(DATA, "shortlist.md");
  writeText(path, `${lines.join("\n")}\n`);
  console.log(lines.slice(4, 6 + reports.length).join("\n"));
  if (applied.length) console.log(`\n${applied.length} saved posting(s) left out: already applied to or skipped in your tracker (${applied.map((posting) => posting.company).join(", ")}).`);
  console.log(`\nFull write-up: ${rel(path)}`);
}

// ---------------------------------------------------------------- tailor
async function tailor(positional: string[]): Promise<void> {
  const jobKey = positional[0];
  if (!jobKey) throw new Error("Usage: tailor <jobKey>");
  const posting = loadPosting(jobKey);
  const dir = jobDir(jobKey);
  const match: MatchReport = matchPosting(posting, FACT_BANK, loadPreferences());
  const recommendation = recommendLane(posting, FACT_BANK);
  const now = new Date();
  const draft = generateDraft(posting, recommendation, FACT_BANK, now);
  const base = generateDraft({ ...posting, role: "", description: "" }, recommendation, FACT_BANK, now);
  const diff = diffResumes(base, draft);
  const html = renderResumeHtml(draft, FACT_BANK);
  const profile = loadProfile();
  const pdfPath = join(dir, `${profile.contact.firstName}-${profile.contact.lastName}-Resume.pdf`);
  writeText(join(dir, "resume.html"), html);
  const { metrics, pdfPages } = await renderPdf(html, pdfPath);
  // Structure is checked as if the claims were approved; claim approval itself happens at `approve`.
  const structural = validateResumeDraft(approveAllClaims(draft), FACT_BANK, metrics);
  writeJson(join(dir, "draft.json"), { draft, metrics, pdfPages, pdf: basename(pdfPath) });

  const needsInput: string[] = [];
  if (!structural.valid) needsInput.push(`Résumé checks failing: ${structural.checks.filter((check) => !check.passed).map((check) => `${check.label} (${check.details})`).join("; ")}`);
  if (pdfPages !== 1) needsInput.push(`The PDF has ${pdfPages} pages; it must be 1.`);
  needsInput.push(`Approve the ${draft.claims.length} claims below (all are verbatim verified facts; approval happens with the package approval in step 3).`);
  for (const flag of match.flags.filter((item) => item.severity !== "gap")) needsInput.push(`${flag.severity}: ${flag.text}`);

  const lines = [
    `# Tailored résumé — ${posting.company}, ${posting.role}`, "",
    `- PDF: \`${basename(pdfPath)}\` (${pdfPages} page${pdfPages === 1 ? "" : "s"}; ${Math.round(metrics.contentHeightPx)}px of ${metrics.pageHeightPx}px; min font ${metrics.minFontSizePx.toFixed(1)}px)`,
    `- Lane: **${recommendation.lane}** — ${recommendation.explanation}`,
    `- Base for comparison: the ${diff.baseLane} résumé assembled from the fact bank without this posting.`, "",
    "## What changed vs. the base résumé", "",
    ...(diff.changes.length ? diff.changes.map((change) => `- **${change.kind}** (${change.section}${change.detail ? `, ${change.detail}` : ""}): ${change.text}`) : ["- No changes: the base résumé is already the best fit."]),
    `- ${diff.unchangedCount} entries unchanged.`, "",
    "## Requirements left out (honest gaps)", "",
    ...(draft.honestGaps.length ? draft.honestGaps.map((gap) => `- ${gap}`) : ["- None detected."]), "",
    "## Needs your input", "", ...needsInput.map((item) => `- [ ] ${item}`), "",
    "## Claim ledger", "", "| Claim | Fact | Text |", "|---|---|---|",
    ...draft.claims.map((claim) => `| ${claim.id.split("-")[1]} | \`${claim.factIds.join(", ")}\` | ${claim.claimText.replace(/\|/g, "\\|")} |`), "",
  ];
  writeText(join(dir, "tailoring.md"), lines.join("\n"));
  console.log(`Résumé: ${rel(pdfPath)} (${pdfPages} page(s), structural checks ${structural.valid ? "pass" : "FAIL"})`);
  console.log(`${diff.changes.length} change(s) vs. base, ${draft.honestGaps.length} honest gap(s). Review: ${rel(join(dir, "tailoring.md"))}`);
}

// ---------------------------------------------------------------- prepare
interface ApplicationPackage { jobKey: string; applyUrl: string; resume: { file: string; sha256: string }; answers: PlannedAnswer[]; extra: PlannedAnswer[]; hash: string; preparedAt: string }

function packageHash(pkg: Omit<ApplicationPackage, "hash" | "preparedAt">): string {
  const answers = [...pkg.extra, ...pkg.answers].map((answer) => ({ name: answer.name, status: answer.status, value: answer.kind === "file" && answer.value ? basename(answer.value) : answer.value ?? null }));
  return sha256(stableStringify({ jobKey: pkg.jobKey, applyUrl: pkg.applyUrl, resume: pkg.resume.sha256, answers }));
}

function buildPackage(jobKey: string): ApplicationPackage {
  const posting = loadPosting(jobKey);
  const dir = jobDir(jobKey);
  if (!posting.ats?.applyUrl) throw new Error("This job has no employer application URL. Manual-text jobs are prepared by hand for now.");
  if (!existsSync(join(dir, "draft.json"))) throw new Error(`Run \`npm run assist -- tailor ${jobKey}\` first.`);
  const { pdf } = readJson<{ pdf: string }>(join(dir, "draft.json"));
  const resumePath = join(dir, pdf);
  if (!existsSync(join(dir, "questions.json"))) throw new Error(`No application questions saved for ${jobKey}. Run \`npm run assist -- intake ${posting.url}\` again to read the form.`);
  const questions = readJson<FormQuestion[]>(join(dir, "questions.json"));
  const overridesPath = join(dir, "answers.override.json");
  const overrides = existsSync(overridesPath) ? readJson<Record<string, string>>(overridesPath) : {};
  const profile = loadProfile();
  const answers = planAnswers(questions, profile, resumePath, overrides);
  // The Greenhouse form has a Country picker that the public API does not list.
  const extra = posting.ats.kind === "greenhouse" ? planAnswers([{ name: "country", label: "Country", required: true, kind: "single-select", options: [{ label: profile.contact.country, value: profile.contact.country }] }], profile, resumePath, overrides) : [];
  const partial = { jobKey, applyUrl: posting.ats.applyUrl, resume: { file: pdf, sha256: sha256(readFileSync(resumePath)) }, answers, extra };
  return { ...partial, hash: packageHash(partial), preparedAt: new Date().toISOString() };
}

function reviewMarkdown(posting: JobPosting, pkg: ApplicationPackage, fill?: Awaited<ReturnType<typeof fillApplication>>): string {
  const all = [...pkg.extra, ...pkg.answers];
  const blocking = all.filter((answer) => answer.required && answer.status === "needs-input");
  const fillByName = new Map((fill?.fields ?? []).map((field) => [field.name, field]));
  const lines = [
    `# Application review — ${posting.company}, ${posting.role}`, "",
    `- Apply URL: ${pkg.applyUrl}`, `- Posting: ${posting.url}`,
    `- Résumé to upload: \`${pkg.resume.file}\` (sha256 ${pkg.resume.sha256.slice(0, 16)}…)`,
    `- **Package hash: \`${pkg.hash}\`**`, "",
    blocking.length ? `**Not ready: ${blocking.length} required answer(s) need your input.** Add them to \`answers.override.json\` in this folder (keyed by field name) or to \`savedAnswers\` in your profile, then run prepare again.` : "**All required answers are filled.** To submit, tell Claude explicitly that you approve this exact package (quote the hash).", "",
    "| Field | Required | Status | Answer | Source / note |" + (fill ? " Form fill |" : ""), "|---|---|---|---|---|" + (fill ? "---|" : ""),
  ];
  for (const answer of all) {
    const field = fillByName.get(answer.name);
    const value = answer.kind === "file" && answer.value ? basename(answer.value) : answer.value ?? "";
    const note = [answer.source, answer.note, answer.status === "needs-input" && answer.options ? `options: ${answer.options.join(" / ")}` : ""].filter(Boolean).join(" — ");
    lines.push(`| ${answer.label.slice(0, 90).replace(/\|/g, "/")} \`${answer.name}\` | ${answer.required ? "yes" : ""} | ${answer.status} | ${value.replace(/\|/g, "/")} | ${note.replace(/\|/g, "/")} |` + (fill ? ` ${field ? `${field.status}${field.detail && field.status !== "filled" ? `: ${field.detail}` : ""}` : ""} |` : ""));
  }
  if (fill) {
    lines.push("", "## Browser dry run", "", `- Opened ${fill.url} and filled the fields above. **The submit button was not clicked.**`, `- Screenshot: \`${basename(fill.screenshot)}\``, `- CAPTCHA widget visible before submit: ${fill.captchaDetected ? "yes — submission would need you to finish in your own browser" : "no"}`, `- Submit button found: ${fill.submitButtonFound ? "yes" : "no"}`, `- Data the page sent while filling (non-GET requests): ${fill.outgoingRequests.length ? fill.outgoingRequests.map((request) => `\`${request}\``).join(", ") : "none"}`);
  }
  return `${lines.join("\n")}\n`;
}

async function prepare(positional: string[], flags: Flags): Promise<void> {
  const jobKey = positional[0];
  if (!jobKey) throw new Error("Usage: prepare <jobKey> [--fill]");
  const posting = loadPosting(jobKey);
  const dir = jobDir(jobKey);
  if (posting.ats && posting.ats.kind !== "greenhouse" && !existsSync(join(dir, "questions.json"))) {
    // Saved before Lever/Ashby forms were read: read the application form now.
    const { questions } = await fetchPosting(posting.ats.kind === "lever" ? { kind: "lever", site: posting.ats.board, postingId: posting.ats.jobId } : { kind: "ashby", org: posting.ats.board, postingId: posting.ats.jobId });
    writeJson(join(dir, "questions.json"), questions);
  }
  const ledger = loadLedger();
  const existing = findEntry(ledger, jobKey);
  if (existing && ["submitting", "submitted", "needs-review"].includes(existing.status)) throw new Error(`${jobKey} is ${existing.status}; not preparing it again.`);
  const pkg = buildPackage(jobKey);
  writeJson(join(dir, "package.json"), pkg);
  saveLedger(recordPrepared(ledger, { jobKey, company: posting.company, role: posting.role, url: posting.url }, pkg.hash));
  let fill: Awaited<ReturnType<typeof fillApplication>> | undefined;
  if (flags.fill) {
    fill = await fillApplication({ url: pkg.applyUrl, answers: pkg.answers, extra: pkg.extra, screenshotPath: join(dir, "form-filled.png"), submit: false, attachFiles: Boolean(flags.attach) });
    writeJson(join(dir, "fill-report.json"), fill);
  }
  writeText(join(dir, "review.md"), reviewMarkdown(posting, pkg, fill));
  const all = [...pkg.extra, ...pkg.answers];
  const count = (status: string) => all.filter((answer) => answer.status === status).length;
  console.log(`Package ${pkg.hash.slice(0, 12)}… — answered ${count("answered")}, needs input ${count("needs-input")} (required: ${all.filter((answer) => answer.required && answer.status === "needs-input").length}), optional skipped ${count("skipped-optional")}`);
  if (fill) console.log(`Form fill: ${fill.fields.filter((field) => field.status === "filled").length} filled, ${fill.fields.filter((field) => field.status === "failed" || field.status === "not-found").length} problems. Submit NOT clicked. Screenshot: ${rel(fill.screenshot)}`);
  console.log(`Review: ${rel(join(dir, "review.md"))}`);
}

// ---------------------------------------------------------------- approve / submit / resolve / status
function approve(positional: string[], flags: Flags): void {
  const jobKey = positional[0], hash = str(flags, "hash"), statement = str(flags, "statement");
  if (!jobKey || !hash || !statement) throw new Error("Usage: approve <jobKey> --hash <full package hash> --statement \"<the candidate's own approval words>\"");
  const pkg = buildPackage(jobKey);
  if (pkg.hash !== hash) throw new Error(`The package on disk is now ${pkg.hash.slice(0, 12)}…, not ${hash.slice(0, 12)}…. Something changed since review; run prepare and review again.`);
  const missing = [...pkg.extra, ...pkg.answers].filter((answer) => answer.required && answer.status === "needs-input");
  if (missing.length) throw new Error(`Cannot approve: required answers missing: ${missing.map((answer) => answer.label.slice(0, 60)).join("; ")}`);
  const dir = jobDir(jobKey);
  const saved = readJson<{ draft: ResumeDraft; metrics: PreviewMetrics; pdfPages: number; pdf: string }>(join(dir, "draft.json"));
  const approvedDraft = approveAllClaims(saved.draft);
  const validation = validateResumeDraft(approvedDraft, FACT_BANK, saved.metrics);
  if (!validation.valid || saved.pdfPages !== 1) throw new Error("The résumé does not pass validation; re-run tailor and review.");
  writeJson(join(dir, "draft.approved.json"), { ...saved, draft: approvedDraft });
  saveLedger(recordApproval(loadLedger(), jobKey, hash, statement));
  console.log(`Approved ${jobKey} package ${hash.slice(0, 12)}…. Recorded statement: "${statement}"`);
}

async function submit(positional: string[]): Promise<void> {
  const jobKey = positional[0];
  if (!jobKey) throw new Error("Usage: submit <jobKey>");
  const pkg = buildPackage(jobKey);
  let ledger = loadLedger();
  const decision = canSubmit(ledger, jobKey, pkg.hash);
  if (!decision.allowed) { console.log(`Not submitting ${jobKey}: ${decision.reason}`); process.exitCode = 3; return; }
  const dir = jobDir(jobKey);
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  try {
    const report = await fillApplication({
      url: pkg.applyUrl, answers: pkg.answers, extra: pkg.extra, screenshotPath: join(dir, `submit-${stamp}.png`), submit: true,
      onBeforeSubmitClick: () => { ledger = markSubmitting(ledger, jobKey); saveLedger(ledger); },
    });
    writeJson(join(dir, `submit-${stamp}.json`), report);
    const result = report.submitted!;
    ledger = recordAttempt(ledger, jobKey, { at: new Date().toISOString(), outcome: result.outcome, detail: result.detail, evidence: [report.screenshot, result.screenshot].map((path) => basename(path)) }, { text: result.confirmationText ?? "", url: report.finalUrl });
    saveLedger(ledger);
    console.log(result.outcome === "confirmed" ? `Submitted ${jobKey}. Confirmation: ${result.confirmationText?.slice(0, 200)}` : `Outcome unclear for ${jobKey}: ${result.detail}\nMarked needs-review. Do not retry until you check your email/the employer portal and run resolve.`);
  } catch (error) {
    if (error instanceof SubmitNotAttempted) {
      saveLedger(recordAttempt(ledger, jobKey, { at: new Date().toISOString(), outcome: "failed-before-submit", detail: error.message, evidence: [basename(error.report.screenshot)] }));
      console.log(`Submit was not clicked: ${error.message}`); process.exitCode = 3; return;
    }
    // Anything else after the "submitting" mark is unclear by definition; the ledger keeps it locked.
    throw error;
  }
}

function resolve(positional: string[], flags: Flags): void {
  const jobKey = positional[0], note = str(flags, "note");
  const status = flags.submitted ? "submitted" : flags["not-submitted"] ? "not-submitted" : undefined;
  if (!jobKey || !status || !note) throw new Error("Usage: resolve <jobKey> --submitted|--not-submitted --note \"what you checked\"");
  saveLedger(resolveReview(loadLedger(), jobKey, status, note));
  console.log(`${jobKey} resolved as ${status}.`);
}

// ---------------------------------------------------------------- the candidate's tracker spreadsheet
const TRACKER_DIR = join(DATA, "tracker");
const TRACKER_FILE = join(TRACKER_DIR, "tracker.xlsx");

/** Stable id for a job link on a supported job board, so two links to the same job match. */
function atsKey(url: string): string | undefined {
  try {
    const ref = classifyJobUrl(url);
    if (ref.kind === "greenhouse" && ref.jobId) return `greenhouse:${ref.jobId}`;
    if (ref.kind === "lever") return `lever:${ref.postingId}`;
    if (ref.kind === "ashby") return `ashby:${ref.postingId}`;
  } catch { /* not a URL */ }
  return undefined;
}

let trackerCache: { snapshot: TrackerSnapshot; headers: Record<string, string[]> } | null | undefined;
function readTracker(): { snapshot: TrackerSnapshot; headers: Record<string, string[]> } | undefined {
  if (trackerCache === undefined) {
    if (!existsSync(TRACKER_FILE)) { trackerCache = null; return undefined; }
    const sheets = readXlsx(TRACKER_FILE);
    const applications = trackerSheetFromValues("Applications", sheets.Applications ?? []);
    const leads = trackerSheetFromValues("Job Leads", sheets["Job Leads"] ?? []);
    trackerCache = { snapshot: { spreadsheetId: "local-export", spreadsheetTitle: "tracker.xlsx", sheets: [applications, leads], readAt: new Date().toISOString() }, headers: { Applications: applications.headers, "Job Leads": leads.headers } };
  }
  return trackerCache ?? undefined;
}
function loadTracker(): TrackerSnapshot | undefined { return readTracker()?.snapshot; }

/** In Applications (any status), or a Job Leads row the candidate marked Applied, Skip or Closed. */
function alreadyHandled(tracker: TrackerSnapshot, posting: { company: string; role: string; url: string }): boolean {
  if (findInTracker(tracker, posting, atsKey, ["Applications"])) return true;
  const lead = findInTracker(tracker, posting, atsKey, ["Job Leads"]);
  if (lead && ["Applied", "Skip", "Closed"].includes(lead.row.values.Status ?? "")) return true;
  return false;
}

async function inBatches<T>(items: T[], size: number, work: (item: T) => Promise<void>): Promise<void> {
  for (let index = 0; index < items.length; index += size) await Promise.all(items.slice(index, index + size).map(work));
}

/**
 * tracker sync: reads the candidate's tracker (an .xlsx export of their Google Sheet), then brings in every
 * open Job Leads row that isn't already in Applications. Rows on Greenhouse/Lever/Ashby are fetched (which
 * also shows whether they are still open); other rows are looked up by company + role on those boards;
 * the rest (Workday, company career sites) are listed for applying by hand.
 */
async function trackerSync(flags: Flags): Promise<void> {
  const file = str(flags, "file");
  if (file) { writeText(TRACKER_FILE, ""); copyFileSync(file, TRACKER_FILE); trackerCache = undefined; }
  const snapshot = loadTracker();
  if (!snapshot) throw new Error(`No tracker at ${rel(TRACKER_FILE)}. Export the Google Sheet as .xlsx and pass --file <path> (Claude does this with the Google Drive connector).`);
  const [applications, leadsSheet] = snapshot.sheets;
  const leads = openLeads(snapshot, atsKey);
  const imported: string[] = [], closed: string[] = [], manual: string[] = [];
  const known = new Set(listJobKeys());
  const line = (row: Record<string, string>) => `${row.Company} — ${row.Role}${row.Priority ? ` · ${row.Priority}` : ""}${row.Deadline ? ` · deadline ${row.Deadline}` : ""}`;
  await inBatches(leads, 6, async ({ values: row }) => {
    let ref: ReturnType<typeof classifyJobUrl> | undefined;
    try { ref = row.Link ? classifyJobUrl(row.Link) : undefined; } catch { ref = undefined; }
    try {
      if (ref && (ref.kind === "greenhouse" || ref.kind === "lever" || ref.kind === "ashby") && (ref.kind !== "greenhouse" || ref.board)) {
        const result = await fetchPosting(ref);
        if (row.Company) result.posting.company = row.Company;
        save(result.posting, result.questions);
        imported.push(`${line(row)} → \`${result.posting.id}\``);
        return;
      }
      if (ref?.kind === "intern-insider") { manual.push(`${line(row)} — ${BLOCKED_SOURCE_LEAD_NOTE}`); return; }
      if (row.Company && row.Role) {
        const [best, second] = await findPostings(row.Company, row.Role, row.Location ?? "");
        if (best && best.score >= 0.75 && (!second || best.score - second.score >= 0.15)) {
          const result = await fetchPosting(best.ref);
          if (row.Company) result.posting.company = row.Company;
          save(result.posting, result.questions);
          imported.push(`${line(row)} → \`${result.posting.id}\` (found on ${best.via})`);
          return;
        }
      }
      manual.push(`${line(row)} — ${row.Link || "no link"}`);
    } catch (error) {
      closed.push(`${line(row)} — ${error instanceof Error ? error.message.slice(0, 80) : "unreadable"} — ${row.Link}`);
    }
  });
  function save(posting: JobPosting, questions: FormQuestion[]): void {
    writeJson(join(jobDir(posting.id), "posting.json"), posting);
    if (questions.length) writeJson(join(jobDir(posting.id), "questions.json"), questions);
  }
  const fresh = imported.filter((item) => !known.has(/`([^`]+)`/.exec(item)?.[1] ?? "")).length;
  const report = [
    `# Tracker sync — ${new Date().toISOString().slice(0, 10)}`, "",
    `Read ${applications.rows.length} Applications rows and ${leadsSheet.rows.length} Job Leads rows. ${leads.length} leads are open (New / Apply Soon / Maybe) and not yet in Applications.`, "",
    `## Imported — can be ranked, tailored and prepared here (${imported.length})`, ...imported.sort().map((item) => `- ${item}`), "",
    `## Closed or unreadable — posting no longer on the employer's board (${closed.length})`, "Mark these Closed in the sheet.", ...closed.sort().map((item) => `- ${item}`), "",
    `## Apply by hand — employer site the assistant can't fill (Workday, company career pages) (${manual.length})`, "The assistant can still tailor a résumé for these: save the posting text and run `intake --text`.", ...manual.sort().map((item) => `- ${item}`), "",
  ].join("\n");
  const path = join(TRACKER_DIR, "sync-report.md");
  writeText(path, report);
  console.log(`Tracker: ${applications.rows.length} applications, ${leads.length} open leads → ${imported.length} imported (${fresh} new), ${closed.length} closed, ${manual.length} to apply by hand.\nReport: ${rel(path)}\n`);
  rank([]);
}

/**
 * tracker export: rows to paste into the tracker. Applications rows for applications the assistant submitted
 * (or that await review), Job Leads rows for ranked postings the sheet doesn't have yet.
 */
function trackerExport(): void {
  const tracker = readTracker();
  if (!tracker) throw new Error(`No tracker at ${rel(TRACKER_FILE)}. Run tracker sync --file <export.xlsx> first.`);
  const today = new Date().toISOString().slice(0, 10);
  const ledger = loadLedger();
  const appRows: Array<Record<string, string>> = [];
  for (const entry of ledger.entries.filter((item) => ["submitting", "submitted", "needs-review"].includes(item.status))) {
    if (findInTracker(tracker.snapshot, entry, atsKey, ["Applications"])) continue;
    const posting = loadPosting(entry.jobKey);
    const attempt = entry.attempts[entry.attempts.length - 1];
    appRows.push({
      Company: posting.company, Role: posting.role, Status: "Applied", "Applied Date": (attempt?.at ?? today).slice(0, 10),
      Location: posting.location, Term: posting.term, "Résumé Used": LANE_SHEET_NAMES[readJsonIf<MatchReport>(join(jobDir(entry.jobKey), "match.json"))?.lane ?? ""] ?? "",
      Link: posting.url, "Last Update": today,
      "Next Action": entry.status === "submitted" ? "Wait for response" : "Check email/portal: submission outcome unclear",
      Notes: entry.confirmation ? `Submitted by the assistant. Confirmation: ${entry.confirmation.text.slice(0, 200)}` : `Submitted by the assistant; outcome ${entry.status}.`,
      Source: "Assistant",
    });
  }
  const leadRows: Array<Record<string, string>> = [];
  for (const key of listJobKeys()) {
    const match = readJsonIf<MatchReport>(join(jobDir(key), "match.json"));
    if (!match || match.verdict === "skip") continue;
    const posting = loadPosting(key);
    if (findInTracker(tracker.snapshot, posting, atsKey)) continue;
    leadRows.push({
      Company: posting.company, Role: posting.role, Fit: `${match.score}/90. ${match.reasons.slice(0, 2).join(" ")}`,
      Priority: match.score >= 75 ? "Very High" : match.score >= 68 ? "High" : match.score >= 60 ? "Medium-High" : "Medium",
      Location: posting.location, Term: posting.term, Deadline: posting.deadline, Posted: posting.posted, "Date Found": today,
      "Résumé": LANE_SHEET_NAMES[match.lane] ?? "", Link: posting.url, Status: "New",
      Notes: match.flags.length ? `Check: ${match.flags.map((flag) => flag.text).join("; ").slice(0, 300)}` : "Found by the assistant.",
    });
  }
  writeText(join(TRACKER_DIR, "paste-applications.tsv"), rowsAsTsv(tracker.headers.Applications, appRows));
  writeText(join(TRACKER_DIR, "paste-job-leads.tsv"), rowsAsTsv(tracker.headers["Job Leads"], leadRows));
  console.log(`${appRows.length} Applications row(s) → ${rel(join(TRACKER_DIR, "paste-applications.tsv"))}\n${leadRows.length} Job Leads row(s) → ${rel(join(TRACKER_DIR, "paste-job-leads.tsv"))}\nPaste each into the first empty row of that tab (columns are in the sheet's order).`);
}

function readJsonIf<T>(path: string): T | undefined { return existsSync(path) ? readJson<T>(path) : undefined; }

// ---------------------------------------------------------------- move local data between machines
/**
 * bundle export: packs data/local (profile, preferences, jobs, résumés, ledger, tracker export) into one
 * .tar.gz for the candidate's own computer. It holds personal data: hand it to the candidate only, never commit it.
 * bundle import <file>: unpacks it into data/local, so prepared packages and approvals carry over unchanged
 * (the package hash covers the résumé bytes, which travel as they are).
 */
function bundle(positional: string[], flags: Flags): void {
  const [action, file] = positional;
  if (action === "export") {
    const out = resolvePath(file ?? join(DATA, "..", `assistant-data-${new Date().toISOString().slice(0, 10)}.tar.gz`));
    execFileSync("tar", ["-czf", out, "-C", DATA, "--exclude", "./**/*-after-submit.png", "."]);
    console.log(`Wrote ${rel(out)} (personal data: keep it out of Git and share it with no one else).\nOn your computer: npm run assist -- bundle import <path to this file>`);
    return;
  }
  if (action === "import" && file) {
    if (existsSync(join(DATA, "profile.json")) && !flags.force) throw new Error(`${rel(DATA)} already has data. Re-run with --force to replace matching files.`);
    mkdirSync(DATA, { recursive: true });
    execFileSync("tar", ["-xzf", resolvePath(file), "-C", DATA]);
    console.log(`Imported into ${rel(DATA)}. Run: npm run assist -- status`);
    return;
  }
  console.log("Usage: bundle export [file.tar.gz] | bundle import <file.tar.gz> [--force]");
}

// ---------------------------------------------------------------- review dashboard (claude.ai artifact)
/** One record per job for the dashboard: the posting, the match, the résumé changes and gaps, and every answer. No file paths. */
function dashboardExport(): void {
  const ledger = loadLedger();
  const skipped = new Set(readJsonIf<string[]>(join(DATA, "dashboard", "skipped.json")) ?? []);
  const jobs: Record<string, unknown>[] = [];
  for (const jobKey of listJobKeys()) {
    if (skipped.has(jobKey)) continue;
    const dir = jobDir(jobKey);
    const match = readJsonIf<MatchReport>(join(dir, "match.json"));
    if (!match || match.verdict === "skip") continue;
    const posting = loadPosting(jobKey);
    const tailoring = existsSync(join(dir, "tailoring.md")) ? readFileSync(join(dir, "tailoring.md"), "utf8") : "";
    const section = (title: string) => (tailoring.split(`## ${title}`)[1] ?? "").split("\n## ")[0].split("\n").filter((line) => line.startsWith("- ")).map((line) => line.slice(2).replace(/\*\*/g, "").replace(/`/g, ""));
    let pkg: ApplicationPackage | undefined;
    try { pkg = existsSync(join(dir, "package.json")) ? buildPackage(jobKey) : undefined; } catch { pkg = undefined; }
    const entry = findEntry(ledger, jobKey);
    const answers = pkg ? [...pkg.extra, ...pkg.answers].map((answer) => ({
      name: answer.name, label: answer.label, required: answer.required, status: answer.status,
      value: answer.kind === "file" && answer.value ? basename(answer.value) : answer.value ?? "",
      options: (answer.options ?? []).slice(0, 12),
    })) : [];
    jobs.push({
      id: jobKey, company: posting.company, role: posting.role, location: posting.location, term: posting.term ?? "", posted: posting.posted ?? "",
      url: posting.url, applyUrl: posting.ats?.applyUrl ?? posting.url, site: posting.ats?.kind ?? "other",
      score: match.score, verdict: match.verdict, reasons: match.reasons, flags: match.flags.map((flag) => ({ severity: flag.severity, text: flag.text })),
      changes: section("What changed vs. the base résumé"), gaps: section("Requirements left out (honest gaps)").filter((gap) => !/^None detected/i.test(gap)),
      answers, hash: pkg?.hash ?? "", status: entry?.status ?? (pkg ? "prepared" : "matched"),
      approvedHash: entry?.approval?.packageHash ?? "", exportedAt: new Date().toISOString(),
    });
  }
  jobs.sort((a, b) => (b.score as number) - (a.score as number));
  const out = join(DATA, "dashboard", "jobs.json");
  writeJson(out, jobs);
  console.log(`Wrote ${jobs.length} job(s) to ${relative(ROOT, out)}. Load them into the dashboard's jobs collection (one document per job, id = jobKey).`);
}

interface DashboardDecision { decision: "approve" | "skip" | "edit" | "prepare"; hash?: string; edits?: Record<string, string>; at?: string }

/**
 * dashboard apply <decisions.json>: the decisions collection read back from the dashboard ({jobKey: decision}).
 * Approve counts only if the tapped hash equals the package on disk now; edits are the candidate's own typed
 * answers, saved to answers.override.json (which changes the hash, so the job needs a fresh approval).
 */
function dashboardApply(positional: string[]): void {
  const file = positional[1];
  if (!file) throw new Error("Usage: dashboard apply <decisions.json>");
  const decisions = readJson<Record<string, DashboardDecision>>(resolvePath(file));
  const skippedPath = join(DATA, "dashboard", "skipped.json");
  const skipped = new Set(readJsonIf<string[]>(skippedPath) ?? []);
  for (const [jobKey, decision] of Object.entries(decisions)) {
    if (!listJobKeys().includes(jobKey)) { console.log(`${jobKey}: unknown job, ignored.`); continue; }
    if (decision.decision === "skip") { skipped.add(jobKey); console.log(`${jobKey}: skipped.`); continue; }
    if (decision.decision === "prepare") { console.log(`${jobKey}: you asked for this one to be prepared. Run tailor, then prepare --fill.`); continue; }
    if (decision.decision === "edit") {
      const path = join(jobDir(jobKey), "answers.override.json");
      const current = readJsonIf<Record<string, string>>(path) ?? {};
      const edits = Object.fromEntries(Object.entries(decision.edits ?? {}).filter(([, value]) => typeof value === "string" && value.trim()));
      writeJson(path, { ...current, ...edits });
      console.log(`${jobKey}: saved ${Object.keys(edits).length} answer(s) you typed. Run prepare again; the new package needs a fresh approval.`);
      continue;
    }
    const entry = findEntry(loadLedger(), jobKey);
    if (entry && ["approved", "submitting", "submitted", "needs-review"].includes(entry.status)) { console.log(`${jobKey}: already ${entry.status}, nothing to do.`); continue; }
    const pkg = buildPackage(jobKey);
    if (!decision.hash || decision.hash !== pkg.hash) { console.log(`${jobKey}: NOT approved. You tapped Approve on ${String(decision.hash).slice(0, 12)}…, but the package is now ${pkg.hash.slice(0, 12)}…. Review it again.`); continue; }
    try {
      approve([jobKey], { hash: pkg.hash, statement: `Tapped Approve in the review dashboard${decision.at ? ` at ${decision.at}` : ""} on package ${pkg.hash}, after it showed this exact résumé and these answers.` });
    } catch (error) { console.log(`${jobKey}: NOT approved: ${(error as Error).message}`); }
  }
  writeJson(skippedPath, [...skipped].sort());
}

function status(): void {
  const ledger = loadLedger();
  const keys = listJobKeys();
  if (!keys.length) { console.log(`No jobs yet. Data folder: ${rel(DATA)}`); return; }
  for (const key of keys) {
    const posting = loadPosting(key);
    const entry = findEntry(ledger, key);
    const dir = jobDir(key);
    const stage = entry?.status ?? (existsSync(join(dir, "draft.json")) ? "tailored" : existsSync(join(dir, "match.json")) ? "ranked" : "saved");
    console.log(`${stage.padEnd(13)} ${key}  —  ${posting.company}: ${posting.role}`);
  }
}

const HELP = `Job application assistant (data in ${DATA})
  intake <employer URL> [--board b]       Save a posting from an employer job board (Greenhouse, Lever, Ashby)
  intake --text <file> --company --role   Save a posting from pasted text
  discover                                Scan employer boards in config/boards.json for student roles, save new ones, rank
  find --company C --role R [--location L] Find the employer's own posting for a listing/alert and save it
  rank [jobKey...]                        Rank saved postings → data/local/shortlist.md
  tailor <jobKey>                         Build the tailored résumé PDF + tailoring.md (changes, gaps, input needed)
  prepare <jobKey> [--fill [--attach]]    Plan answers → review.md; --fill also fills the live form (never submits);
                                          --attach also attaches the résumé, which uploads it to the employer's storage
  approve <jobKey> --hash H --statement S Record the candidate's explicit approval of package H
  submit <jobKey>                         Submit an approved, unchanged package once; records the outcome
  resolve <jobKey> --submitted|--not-submitted --note N   Settle an unclear outcome
  status                                  List jobs and their stage
  tracker sync [--file export.xlsx]       Read your tracker sheet: import open Job Leads, skip what's in Applications, rank
  tracker export                          Rows to paste into the tracker (new applications + new leads), as TSV
  bundle export [file] | bundle import <file> [--force]   Move your local data (profile, jobs, approvals) to another computer`;

async function main(): Promise<void> {
  const [command, ...rest] = process.argv.slice(2);
  const { positional, flags } = parseArgs(rest);
  const boardsFile = join(ROOT, "config/boards.json");
  if (existsSync(boardsFile)) Object.assign(COMPANY_NAMES, readJson<{ names?: Record<string, string> }>(boardsFile).names ?? {});
  switch (command) {
    case "intake": return intake(positional, flags);
    case "find": return find(flags);
    case "discover": return discover(flags);
    case "rank": return rank(positional);
    case "tailor": return tailor(positional);
    case "prepare": return prepare(positional, flags);
    case "approve": return approve(positional, flags);
    case "submit": return submit(positional);
    case "resolve": return resolve(positional, flags);
    case "status": return status();
    case "bundle": return bundle(positional, flags);
    case "dashboard": return positional[0] === "export" ? dashboardExport() : positional[0] === "apply" ? dashboardApply(positional) : console.log("Usage: dashboard export | dashboard apply <decisions.json>");
    case "tracker": return positional[0] === "export" ? trackerExport() : positional[0] === "sync" ? trackerSync(flags) : console.log("Usage: tracker sync [--file export.xlsx] | tracker export");
    case "init": {
      for (const name of ["preferences", "profile"]) {
        const target = join(DATA, `${name}.json`);
        if (existsSync(target)) console.log(`exists: ${rel(target)}`);
        else { writeText(target, ""); copyFileSync(join(ROOT, "config", `${name}.example.json`), target); console.log(`created: ${rel(target)} (edit it)`); }
      }
      return;
    }
    default: console.log(HELP);
  }
}

main().catch((error: unknown) => { console.error(`Error: ${error instanceof Error ? error.message : String(error)}`); process.exitCode = 1; });
