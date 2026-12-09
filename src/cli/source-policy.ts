/**
 * Decides which job links the assistant may read automatically.
 *
 * Intern Insider (checked 2026-12-08): no public API or integration; its Terms of Service forbid
 * "automated queries including scrapers, spiders, robots, crawlers ... for the purposes of obtaining
 * information from the Platform in an automated manner", and robots.txt disallows /dashboard, /api,
 * /profile and the /apply paths. So the assistant never fetches interninsider.me. The candidate uses
 * Intern Insider by hand and gives the assistant the employer's own posting link or the posting text.
 *
 * This file must not perform network access; tools/lint.mjs enforces that and keeps every other
 * source file from mentioning the platform's domain.
 */

export type SourceRef =
  | { kind: "greenhouse"; board: string | undefined; jobId: string }
  | { kind: "lever"; site: string; postingId: string }
  | { kind: "ashby"; org: string; postingId: string }
  | { kind: "intern-insider" }
  | { kind: "unsupported"; host: string };

export const INTERN_INSIDER_REFUSAL = [
  "This is an Intern Insider link. Its Terms of Service prohibit automated access, so the assistant does not open it.",
  "On the Intern Insider listing, click through to the employer's posting and give me that link instead,",
  "or save the posting text to a file and run: npm run assist -- intake --text <file> --company <name> --role <title> --url <link> --location <place>.",
].join(" ");

export const BLOCKED_SOURCE_REFERENCE_NOTE = "Note: --url is an Intern Insider link; it is stored as a reference only and never opened.";

export function classifyJobUrl(raw: string): SourceRef {
  const url = new URL(raw);
  const host = url.hostname.toLowerCase().replace(/^www\./, "");
  if (host === "interninsider.me" || host.endsWith(".interninsider.me")) return { kind: "intern-insider" };
  const parts = url.pathname.split("/").filter(Boolean);

  if (host === "boards.greenhouse.io" || host === "job-boards.greenhouse.io") {
    if (parts[0] === "embed") return { kind: "greenhouse", board: url.searchParams.get("for") ?? undefined, jobId: url.searchParams.get("token") ?? "" };
    const jobsIndex = parts.indexOf("jobs");
    if (jobsIndex > 0) return { kind: "greenhouse", board: parts[jobsIndex - 1], jobId: parts[jobsIndex + 1] };
  }
  if (host === "jobs.lever.co" && parts.length >= 2) return { kind: "lever", site: parts[0], postingId: parts[1] };
  if (host === "jobs.ashbyhq.com" && parts.length >= 2) return { kind: "ashby", org: parts[0], postingId: parts[1] };

  // Employer career sites that embed Greenhouse carry the job id as gh_jid; the board is then needed
  // separately (--board), except on CareerPuck links, which include it in the path.
  const ghJid = url.searchParams.get("gh_jid");
  if (ghJid) {
    const careerPuck = host === "app.careerpuck.com" && parts[0] === "job-board" ? parts[1] : undefined;
    return { kind: "greenhouse", board: careerPuck, jobId: ghJid };
  }
  return { kind: "unsupported", host };
}

/** For a tracker row whose only link is an Intern Insider listing. */
export const BLOCKED_SOURCE_LEAD_NOTE = "Intern Insider link only; open it yourself, or put the employer's link in the sheet";
