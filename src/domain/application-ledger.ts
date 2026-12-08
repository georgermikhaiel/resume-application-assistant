import { normalizeCompanyRole, normalizeTrackerUrl } from "./tracker.js";

/**
 * The application ledger is the single source of truth for what has been prepared, approved
 * and submitted. Its rules:
 *
 * 1. Nothing is submitted without an approval that names the exact package hash (résumé bytes +
 *    every answer + the apply URL). Any change to the package after approval invalidates it.
 * 2. A job that was submitted, or whose submission outcome is unclear, can never be submitted
 *    again by the assistant. Unclear outcomes go to `needs-review` until the candidate resolves them.
 * 3. "submitting" is written before the submit click. If the process dies mid-submit, the entry stays
 *    in "submitting", which is treated exactly like an unclear result.
 * 4. Duplicates are detected across jobs by normalized URL and by company + role.
 */

export type LedgerStatus = "prepared" | "approved" | "submitting" | "submitted" | "needs-review" | "not-submitted" | "withdrawn";

export interface LedgerAttempt {
  at: string;
  outcome: "confirmed" | "unclear" | "failed-before-submit";
  detail: string;
  evidence?: string[];
}

export interface LedgerEntry {
  jobKey: string;
  company: string;
  role: string;
  url: string;
  normalizedUrl: string;
  companyRole: string;
  status: LedgerStatus;
  packageHash?: string;
  preparedAt?: string;
  approval?: { at: string; packageHash: string; userStatement: string };
  attempts: LedgerAttempt[];
  confirmation?: { at: string; text: string; url: string; evidence: string[] };
  resolution?: { at: string; status: "submitted" | "not-submitted"; note: string };
}

export interface Ledger {
  version: 1;
  entries: LedgerEntry[];
}

export function emptyLedger(): Ledger { return { version: 1, entries: [] }; }

const LOCKED: LedgerStatus[] = ["submitting", "submitted", "needs-review"];

export function findEntry(ledger: Ledger, jobKey: string): LedgerEntry | undefined {
  return ledger.entries.find((entry) => entry.jobKey === jobKey);
}

export function findDuplicates(ledger: Ledger, posting: { company: string; role: string; url: string }, exceptJobKey?: string): LedgerEntry[] {
  const url = normalizeTrackerUrl(posting.url);
  const companyRole = normalizeCompanyRole(posting.company, posting.role);
  return ledger.entries.filter((entry) => entry.jobKey !== exceptJobKey && (entry.normalizedUrl === url || entry.companyRole === companyRole));
}

function replace(ledger: Ledger, entry: LedgerEntry): Ledger {
  const others = ledger.entries.filter((item) => item.jobKey !== entry.jobKey);
  return { ...ledger, entries: [...others, entry] };
}

/** Records (or refreshes) a prepared package. Refreshing an approved package drops the approval. */
export function recordPrepared(ledger: Ledger, job: { jobKey: string; company: string; role: string; url: string }, packageHash: string, now = new Date()): Ledger {
  const existing = findEntry(ledger, job.jobKey);
  if (existing && LOCKED.includes(existing.status)) throw new Error(`${job.jobKey} is ${existing.status}; it cannot be prepared again.`);
  const keepApproval = existing?.approval?.packageHash === packageHash ? existing.approval : undefined;
  const entry: LedgerEntry = {
    jobKey: job.jobKey, company: job.company, role: job.role, url: job.url,
    normalizedUrl: normalizeTrackerUrl(job.url), companyRole: normalizeCompanyRole(job.company, job.role),
    status: keepApproval ? "approved" : "prepared", packageHash, preparedAt: now.toISOString(),
    approval: keepApproval, attempts: existing?.attempts ?? [],
  };
  return replace(ledger, entry);
}

export function recordApproval(ledger: Ledger, jobKey: string, packageHash: string, userStatement: string, now = new Date()): Ledger {
  const entry = findEntry(ledger, jobKey);
  if (!entry) throw new Error(`${jobKey} has not been prepared.`);
  if (LOCKED.includes(entry.status)) throw new Error(`${jobKey} is ${entry.status}; approval is not possible.`);
  if (entry.packageHash !== packageHash) throw new Error(`The approved hash ${packageHash.slice(0, 12)} does not match the prepared package ${entry.packageHash?.slice(0, 12)}. Review the current package again.`);
  if (!userStatement.trim()) throw new Error("Approval needs the candidate's own approval statement.");
  return replace(ledger, { ...entry, status: "approved", approval: { at: now.toISOString(), packageHash, userStatement } });
}

export type SubmitDecision = { allowed: true } | { allowed: false; reason: string };

export function canSubmit(ledger: Ledger, jobKey: string, currentPackageHash: string): SubmitDecision {
  const entry = findEntry(ledger, jobKey);
  if (!entry) return { allowed: false, reason: "This job has not been prepared." };
  if (entry.status === "submitted") return { allowed: false, reason: `Already submitted${entry.confirmation ? ` (${entry.confirmation.at})` : ""}.` };
  if (entry.status === "submitting" || entry.status === "needs-review") return { allowed: false, reason: `A previous attempt has an unclear outcome (${entry.status}). Check your email and the employer portal, then run \`resolve\` before retrying.` };
  if (entry.status === "withdrawn") return { allowed: false, reason: "This application was withdrawn." };
  if (entry.status !== "approved" || !entry.approval) return { allowed: false, reason: "The package has not been approved." };
  if (entry.approval.packageHash !== currentPackageHash) return { allowed: false, reason: "The package changed after approval. Review and approve it again." };
  const duplicates = findDuplicates(ledger, entry, jobKey).filter((other) => LOCKED.includes(other.status));
  if (duplicates.length > 0) return { allowed: false, reason: `Possible duplicate of ${duplicates.map((other) => `${other.jobKey} (${other.status})`).join(", ")}.` };
  return { allowed: true };
}

export function markSubmitting(ledger: Ledger, jobKey: string): Ledger {
  const entry = findEntry(ledger, jobKey);
  if (!entry) throw new Error(`${jobKey} has not been prepared.`);
  return replace(ledger, { ...entry, status: "submitting" });
}

export function recordAttempt(ledger: Ledger, jobKey: string, attempt: LedgerAttempt, confirmation?: { text: string; url: string }): Ledger {
  const entry = findEntry(ledger, jobKey);
  if (!entry) throw new Error(`${jobKey} has not been prepared.`);
  const attempts = [...entry.attempts, attempt];
  if (attempt.outcome === "confirmed") {
    return replace(ledger, { ...entry, attempts, status: "submitted", confirmation: { at: attempt.at, text: confirmation?.text ?? attempt.detail, url: confirmation?.url ?? "", evidence: attempt.evidence ?? [] } });
  }
  if (attempt.outcome === "unclear") return replace(ledger, { ...entry, attempts, status: "needs-review" });
  // Failed before the submit click: nothing was sent, so the approval still stands.
  return replace(ledger, { ...entry, attempts, status: "approved" });
}

export function resolveReview(ledger: Ledger, jobKey: string, status: "submitted" | "not-submitted", note: string, now = new Date()): Ledger {
  const entry = findEntry(ledger, jobKey);
  if (!entry) throw new Error(`${jobKey} is not in the ledger.`);
  if (entry.status !== "needs-review" && entry.status !== "submitting") throw new Error(`${jobKey} is ${entry.status}; only unclear outcomes are resolved.`);
  const resolution = { at: now.toISOString(), status, note };
  // "not-submitted" clears the approval so a retry needs a fresh review of the package.
  return replace(ledger, status === "submitted" ? { ...entry, status, resolution } : { ...entry, status: "prepared", approval: undefined, resolution });
}

/** Deterministic JSON for hashing: object keys sorted at every level. */
export function stableStringify(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.keys(value as Record<string, unknown>).sort().map((key) => `${JSON.stringify(key)}:${stableStringify((value as Record<string, unknown>)[key])}`).join(",")}}`;
  }
  return JSON.stringify(value);
}
