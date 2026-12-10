import test from "node:test";
import assert from "node:assert/strict";
import { FACT_BANK } from "../dist/fixtures/profile.js";
import { MOCK_POSTINGS } from "../dist/fixtures/jobs.js";
import {
  canSubmit, createApplication, diffResumes, emptyLedger, extractMentionedTechnologies, generateDraft, markSubmitting, matchPosting, planAnswers,
  postingTerms, rankPostings, recommendLane, recordApproval, recordAttempt, recordPrepared, resolveReview, stableStringify, transitionApplicationStatus,
} from "../dist/domain/index.js";
import { classifyJobUrl } from "../dist/cli/source-policy.js";

const PREFS = {
  targetTerms: ["Winter 2027", "Summer 2027"], availability: { earliestStart: "2027-01", latestEnd: "2027-08" }, countries: ["Canada"], acceptRemote: true,
  willingToRelocate: null, preferredCities: ["Edmonton"], requirePaid: true,
  priorityRoles: ["Software Engineer", "Software Engineering", "Backend", "Fullstack", "Machine Learning"], secondaryRoles: ["QA", "Test Automation", "Data"],
  excludeTitleWords: ["Senior", "Staff", "PhD", "Master's"],
  education: { degreeLevel: "bachelor", field: "Computer Science", institutionCountry: "Canada", expectedGraduation: "2028-04", currentlyEnrolled: true },
  workAuthorization: { CA: null, US: null },
};
const posting = (overrides) => ({ id: "p", company: "Acme", role: "Software Engineer Intern (Summer 2027)", location: "Toronto, Canada", term: "", deadline: "", posted: "", url: "https://example.com/jobs/1", description: "", source: "manual", ...overrides });

// ------------------------------------------------------------ technology + terms
test("short technology names need list context and exact casing", () => {
  assert.deepEqual(extractMentionedTechnologies("Go home knowing your work matters."), []);
  assert.deepEqual(extractMentionedTechnologies("We want everyone to excel."), []);
  assert.ok(extractMentionedTechnologies("Python, Go, or Rust").includes("Go"));
  assert.ok(extractMentionedTechnologies("Java or C++").includes("C++"));
  assert.ok(!extractMentionedTechnologies("JavaScript frameworks").includes("Java"));
});

test("posting terms prefer the title and ignore graduation sentences", () => {
  assert.deepEqual(postingTerms("Intern (Summer 2027)", "Graduate between December 2027 and Summer 2028."), ["Summer 2027"]);
  assert.deepEqual(postingTerms("Intern", "You must graduate between December 2027 and Summer 2028. Available for Fall 2027."), ["Fall 2027"]);
});

// ------------------------------------------------------------ matching
test("a well-fitting posting is strong, explains why, and flags unverified tech as gaps", () => {
  const report = matchPosting(posting({ description: "Use TypeScript, JavaScript and React. Graduation date between December 2027 and Summer 2028 (required). Currently pursuing a degree from a university in Canada." }), FACT_BANK, PREFS);
  assert.equal(report.verdict, "strong");
  assert.ok(report.reasons.some((reason) => /priority role/.test(reason)));
  assert.ok(report.reasons.some((reason) => /graduation/.test(reason)));
  assert.ok(report.flags.some((flag) => flag.severity === "gap" && /React/.test(flag.text)));
  assert.ok(report.flags.some((flag) => /work authorization/.test(flag.text)), "unknown work authorization must be flagged, not assumed");
});

test("term mismatch, out-of-country location, PhD roles and graduation windows are blockers", () => {
  assert.equal(matchPosting(posting({ role: "Software Engineer Intern (Fall 2027)" }), FACT_BANK, PREFS).verdict, "skip");
  assert.equal(matchPosting(posting({ location: "Seattle, WA, United States" }), FACT_BANK, PREFS).verdict, "skip");
  assert.equal(matchPosting(posting({ role: "PhD Machine Learning Engineer, Intern (Summer 2027)" }), FACT_BANK, PREFS).verdict, "skip");
  const late = matchPosting(posting({ description: "Graduation date between December 2026 and Summer 2027 (required)." }), FACT_BANK, PREFS);
  assert.ok(late.flags.some((flag) => flag.severity === "blocker" && /graduation/.test(flag.text)));
});

test("ranking orders by verdict then score", () => {
  const ranked = rankPostings([posting({ id: "fall", role: "Software Engineer Intern (Fall 2027)" }), posting({ id: "good", description: "TypeScript and JavaScript." })], FACT_BANK, PREFS);
  assert.deepEqual(ranked.map((report) => report.postingId), ["good", "fall"]);
});

// ------------------------------------------------------------ resume diff
test("the résumé diff reports changes against the lane's base résumé, keyed by fact", () => {
  const job = MOCK_POSTINGS.find((item) => item.id === "qa-automation");
  const recommendation = recommendLane(job, FACT_BANK);
  const tailored = generateDraft(job, recommendation, FACT_BANK, new Date(0));
  const base = generateDraft({ ...job, role: "", description: "" }, recommendation, FACT_BANK, new Date(0));
  const same = diffResumes(base, base);
  assert.equal(same.changes.length, 0);
  const diff = diffResumes(base, tailored);
  assert.equal(diff.tailoredLane, "qa");
  for (const change of diff.changes) assert.ok(FACT_BANK.some((fact) => fact.text === change.text), "every change is verbatim fact text");
});

// ------------------------------------------------------------ answers
const PROFILE = {
  contact: { firstName: "Ada", lastName: "Lovelace", email: "ada@example.com", phone: null, city: "Edmonton", province: "AB", country: "Canada", postalCode: null, linkedin: null, github: "https://github.com/ada", website: null },
  education: { school: "U", expectedGraduation: "2028-04", currentlyEnrolled: true, country: "Canada" },
  savedAnswers: [{ match: "^May we contact", answer: "No" }],
};
const q = (name, label, kind = "text", options = [], required = true) => ({ name, label, kind, required, options: options.map((label) => ({ label, value: label })) });

test("answers come only from saved data; everything else needs input", () => {
  const plan = planAnswers([
    q("first_name", "First Name"), q("phone", "Phone"), q("resume", "Resume/CV", "file"),
    q("q1", "Are you currently attending a university in Canada?", "single-select", ["Yes", "No"]),
    q("q2", "What is your anticipated graduation month and year?", "single-select", ["December 2027", "Spring/Summer 2028", "Other"]),
    q("q3", "May we contact your current employer?", "single-select", ["Yes", "No"]),
    q("q4", "Work Authorization", "single-select", ["I am authorized", "I require sponsorship"]),
    q("q5", "I certify that the facts set forth in this application are true and complete"),
    q("q6", "Please share your gender pronouns.", "multi-select", ["she/her", "he/him"], false),
    q("q7", "Gender", "single-select", ["Female", "Male", "Decline"], true),
    q("lat", "Latitude", "hidden"),
  ], PROFILE, "/tmp/r.pdf");
  const by = Object.fromEntries(plan.map((answer) => [answer.name, answer]));
  assert.equal(by.first_name.value, "Ada");
  assert.equal(by.phone.status, "needs-input");
  assert.equal(by.resume.value, "/tmp/r.pdf");
  assert.equal(by.q1.value, "Yes");
  assert.equal(by.q2.status, "needs-input", "April 2028 is not guessed into 'Spring/Summer 2028'");
  assert.equal(by.q3.value, "No");
  assert.equal(by.q4.status, "needs-input", "work authorization is never inferred");
  assert.equal(by.q5.status, "needs-input", "legal certifications are never filled from defaults");
  assert.equal(by.q6.status, "skipped-optional");
  assert.equal(by.q7.status, "needs-input", "required voluntary questions are left to the candidate");
  assert.equal(by.lat.status, "set-by-form");
});

test("per-job overrides answer questions, including certifications", () => {
  const plan = planAnswers([q("q5", "I certify that the facts are true and complete"), q("q2", "Graduation", "single-select", ["December 2027", "Spring/Summer 2028"])], PROFILE, "/r.pdf", { q5: "Ada Lovelace 2026-12-08", q2: "Spring/Summer 2028" });
  assert.deepEqual(plan.map((answer) => [answer.status, answer.value]), [["answered", "Ada Lovelace 2026-12-08"], ["answered", "Spring/Summer 2028"]]);
});

// ------------------------------------------------------------ ledger
const JOB = { jobKey: "gh-acme-1", company: "Acme", role: "SWE Intern", url: "https://boards.greenhouse.io/acme/jobs/1?utm_source=x" };

test("submission needs an approval of the exact package", () => {
  let ledger = recordPrepared(emptyLedger(), JOB, "hash-a");
  assert.equal(canSubmit(ledger, JOB.jobKey, "hash-a").allowed, false);
  assert.throws(() => recordApproval(ledger, JOB.jobKey, "hash-b", "yes"), /does not match/);
  assert.throws(() => recordApproval(ledger, JOB.jobKey, "hash-a", "  "), /approval statement/);
  ledger = recordApproval(ledger, JOB.jobKey, "hash-a", "I approve this package");
  assert.deepEqual(canSubmit(ledger, JOB.jobKey, "hash-a"), { allowed: true });
  assert.equal(canSubmit(ledger, JOB.jobKey, "hash-changed").allowed, false, "a changed package needs re-approval");
  // Re-preparing a different package drops the approval.
  assert.equal(recordPrepared(ledger, JOB, "hash-new").entries[0].status, "prepared");
});

test("confirmed submissions and unclear outcomes block any retry", () => {
  let ledger = recordApproval(recordPrepared(emptyLedger(), JOB, "h"), JOB.jobKey, "h", "approve");
  ledger = markSubmitting(ledger, JOB.jobKey);
  assert.match(canSubmit(ledger, JOB.jobKey, "h").reason, /unclear/, "a crash mid-submit stays locked");
  const unclear = recordAttempt(ledger, JOB.jobKey, { at: "t", outcome: "unclear", detail: "no confirmation" });
  assert.equal(unclear.entries[0].status, "needs-review");
  assert.equal(canSubmit(unclear, JOB.jobKey, "h").allowed, false);
  const resolved = resolveReview(unclear, JOB.jobKey, "not-submitted", "Checked email: nothing received");
  assert.equal(resolved.entries[0].status, "prepared", "a retry needs a fresh approval");
  const confirmed = recordAttempt(ledger, JOB.jobKey, { at: "t", outcome: "confirmed", detail: "ok" }, { text: "Thank you for applying", url: "u" });
  assert.equal(confirmed.entries[0].status, "submitted");
  assert.match(canSubmit(confirmed, JOB.jobKey, "h").reason, /Already submitted/);
  assert.throws(() => recordPrepared(confirmed, JOB, "h2"), /cannot be prepared again/);
});

test("failures before the submit click keep the approval", () => {
  const ledger = recordApproval(recordPrepared(emptyLedger(), JOB, "h"), JOB.jobKey, "h", "approve");
  const after = recordAttempt(ledger, JOB.jobKey, { at: "t", outcome: "failed-before-submit", detail: "field missing" });
  assert.equal(after.entries[0].status, "approved");
});

test("duplicates are caught across jobs by normalized URL and by company + role", () => {
  let ledger = recordApproval(recordPrepared(emptyLedger(), JOB, "h"), JOB.jobKey, "h", "approve");
  ledger = recordAttempt(markSubmitting(ledger, JOB.jobKey), JOB.jobKey, { at: "t", outcome: "confirmed", detail: "ok" });
  const sameUrl = { ...JOB, jobKey: "other-key", company: "Acme Inc", role: "Different", url: "https://www.boards.greenhouse.io/acme/jobs/1" };
  let other = recordApproval(recordPrepared(ledger, sameUrl, "x"), "other-key", "x", "approve");
  assert.match(canSubmit(other, "other-key", "x").reason, /duplicate/);
  const sameRole = { ...JOB, jobKey: "third", url: "https://jobs.lever.co/acme/abc" };
  other = recordApproval(recordPrepared(ledger, sameRole, "y"), "third", "y", "approve");
  assert.match(canSubmit(other, "third", "y").reason, /duplicate/);
});

test("stable stringify is key-order independent", () => {
  assert.equal(stableStringify({ b: 1, a: [{ d: 2, c: 3 }] }), stableStringify({ a: [{ c: 3, d: 2 }], b: 1 }));
});

// ------------------------------------------------------------ tracker
test("application status transitions follow the allowed graph", () => {
  const record = createApplication(MOCK_POSTINGS[0], new Date(0));
  const preparing = transitionApplicationStatus(record, "preparing");
  const applied = transitionApplicationStatus(preparing, "applied", new Date(1000));
  assert.equal(applied.status, "applied"); assert.equal(applied.appliedAt, new Date(1000).toISOString()); assert.equal(applied.id, record.id);
  assert.throws(() => transitionApplicationStatus(record, "offer"), /Cannot move/);
});

// ------------------------------------------------------------ source policy
test("Intern Insider links are refused; employer job-board links are recognized", () => {
  assert.equal(classifyJobUrl("https://interninsider.me/internships/acme/swe-1").kind, "intern-insider");
  assert.equal(classifyJobUrl("https://www.interninsider.me/companies/acme").kind, "intern-insider");
  assert.deepEqual(classifyJobUrl("https://job-boards.greenhouse.io/lyft/jobs/123"), { kind: "greenhouse", board: "lyft", jobId: "123" });
  assert.deepEqual(classifyJobUrl("https://job-boards.greenhouse.io/embed/job_app?for=lyft&token=9"), { kind: "greenhouse", board: "lyft", jobId: "9" });
  assert.deepEqual(classifyJobUrl("https://app.careerpuck.com/job-board/lyft/job/8?gh_jid=8"), { kind: "greenhouse", board: "lyft", jobId: "8" });
  assert.deepEqual(classifyJobUrl("https://stripe.com/jobs/search?gh_jid=7"), { kind: "greenhouse", board: undefined, jobId: "7" });
  assert.deepEqual(classifyJobUrl("https://jobs.lever.co/acme/abc-123"), { kind: "lever", site: "acme", postingId: "abc-123" });
  assert.equal(classifyJobUrl("https://example.com/careers/1").kind, "unsupported");
});

// ------------------------------------------------------------ finding the employer posting
import { boardSlugs, titleScore } from "../dist/cli/ats.js";

test("board slugs drop legal suffixes and try joined and hyphenated forms", () => {
  assert.deepEqual(boardSlugs("Lyft, Inc."), ["lyft"]);
  assert.deepEqual(boardSlugs("Wealth Simple Technologies"), ["wealthsimple", "wealth-simple", "wealth"]);
});

test("title matching prefers the asked-for title and city, and expands abbreviations", () => {
  const toronto = titleScore("Software Engineering Intern", "Software Engineer, Intern (Summer)", "Toronto", "Toronto");
  const london = titleScore("Software Engineering Intern", "Software Engineer, Intern", "Toronto", "London");
  assert.ok(toronto > london + 0.15, `${toronto} vs ${london}`);
  assert.ok(titleScore("ML Engineer Intern", "Software Engineer Intern, Machine Learning") > titleScore("ML Engineer Intern", "Data Engineer Intern"));
  assert.ok(titleScore("Software Engineer Intern", "Senior Software Engineer") < titleScore("Software Engineer Intern", "Software Engineer Intern, Backend"), "intern vs non-intern is penalised");
});

test("'volunteer work' as past experience does not mark a role unpaid", () => {
  const paid = matchPosting(posting({ description: "Experience through coursework, volunteer work, or internships." }), FACT_BANK, PREFS);
  assert.ok(!paid.flags.some((flag) => /unpaid/.test(flag.text)));
  const unpaid = matchPosting(posting({ description: "This is an unpaid internship." }), FACT_BANK, PREFS);
  assert.ok(unpaid.flags.some((flag) => flag.severity === "blocker" && /unpaid/.test(flag.text)));
});

test("a saved Yes maps to the single affirmative statement option, never a hedge", () => {
  const profile = { ...PROFILE, savedAnswers: [{ match: "relocat", answer: "Yes" }, { match: "work authori", answer: "Yes" }] };
  const [relocate, auth, unclear] = planAnswers([
    q("r", "Will you relocate to Toronto?", "single-select", ["I am willing to relocate before starting employment.", "I am not willing to relocate before starting employment.", "I already reside within commutable distance to Toronto."]),
    q("w", "Work Authorization", "single-select", ["I am authorized to work for any employer in the country.", "I require/will require sponsorship.", "My status to work is unknown."]),
    q("u", "Relocation preference", "single-select", ["I prefer Toronto", "I prefer Vancouver"]),
  ], profile, "r.pdf");
  assert.equal(relocate.value, "I am willing to relocate before starting employment.");
  assert.equal(auth.value, "I am authorized to work for any employer in the country.");
  assert.equal(unclear.status, "needs-input");
});

test("course enrolment is not answered from university enrolment", () => {
  const [course, school] = planAnswers([
    q("c", "Have you completed or are you currently enrolled in the course: Data Structures & Algorithms?", "single-select", ["Yes", "Currently taking", "Not yet"]),
    q("s", "Are you currently enrolled in a degree program at a registered college or university?", "single-select", ["Yes", "No"]),
  ], PROFILE, "r.pdf");
  assert.equal(course.status, "needs-input");
  assert.equal(school.value, "Yes");
});

test("without a personal website, optional link boxes stay empty instead of repeating GitHub", () => {
  const profile = { ...PROFILE, contact: { ...PROFILE.contact, website: null, github: "https://github.com/x" } };
  const [optional, required] = planAnswers([q("p", "Portfolio URL", "text", [], false), q("w", "Website", "text", [], true)], profile, "r.pdf");
  assert.equal(optional.status, "skipped-optional");
  assert.equal(required.value, "https://github.com/x");
});

test("a saved answer falls back to the closest listed option when the exact one is missing", () => {
  const profile = { ...PROFILE, savedAnswers: [{ match: "hear about", answer: "Intern Insider", fallbacks: ["Other Job Board", "Other"] }] };
  const [listed, missing, free] = planAnswers([
    q("a", "Where did you hear about us?", "single-select", ["LinkedIn", "Intern Insider", "Other"]),
    q("b", "Where did you hear about us?", "single-select", ["LinkedIn", "Other Job Board", "Other"]),
    q("c", "How did you hear about us?"),
  ], profile, "r.pdf");
  assert.equal(listed.value, "Intern Insider");
  assert.equal(missing.value, "Other Job Board");
  assert.equal(free.value, "Intern Insider");
});
