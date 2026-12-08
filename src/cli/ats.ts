import type { FormQuestion, QuestionKind } from "../domain/answers.js";
import type { JobPosting } from "../domain/models.js";
import type { SourceRef } from "./source-policy.js";
import { postingTerms } from "../domain/matching.js";

/**
 * Read-only clients for employers' public job-board APIs. These endpoints exist so that job
 * postings can be displayed by third parties; no login or key is used.
 */

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: "\"", apos: "'", nbsp: " " };
function decodeEntities(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, code: string) => {
    if (code[0] === "#") return String.fromCodePoint(code[1].toLowerCase() === "x" ? parseInt(code.slice(2), 16) : Number(code.slice(1)));
    return ENTITIES[code.toLowerCase()] ?? whole;
  });
}

export function htmlToText(html: string): string {
  const decoded = /&lt;/.test(html) ? decodeEntities(html) : html;
  return decodeEntities(decoded
    .replace(/<(script|style)[\s\S]*?<\/\1>/gi, " ")
    .replace(/<li[^>]*>/gi, "\n- ")
    .replace(/<\/(p|div|h\d|ul|ol|li)>|<br\s*\/?>/gi, "\n")
    .replace(/<[^>]+>/g, " "))
    .replace(/[ \t ]+/g, " ").replace(/ *\n */g, "\n").replace(/\n{3,}/g, "\n\n").trim();
}

async function getJson<T>(url: string): Promise<T> {
  const response = await fetch(url, { headers: { accept: "application/json" } });
  if (!response.ok) throw new Error(`${url} returned HTTP ${response.status}.`);
  return (await response.json()) as T;
}

interface GreenhouseField { name: string; type: string; values?: Array<{ label: string; value: string | number }> }
interface GreenhouseQuestion { label: string; required: boolean; description?: string | null; fields: GreenhouseField[] }
interface GreenhouseJob {
  id: number; title: string; content: string; absolute_url: string; updated_at: string; first_published?: string;
  location?: { name: string }; company_name?: string; application_deadline?: string | null;
  questions?: GreenhouseQuestion[]; location_questions?: GreenhouseQuestion[];
}

const GREENHOUSE_KINDS: Record<string, QuestionKind> = {
  input_text: "text", textarea: "textarea", input_file: "file", input_hidden: "hidden",
  multi_value_single_select: "single-select", multi_value_multi_select: "multi-select", boolean: "single-select",
};

function greenhouseQuestions(job: GreenhouseJob): FormQuestion[] {
  const questions: FormQuestion[] = [];
  for (const question of [...(job.questions ?? []), ...(job.location_questions ?? [])]) {
    const field = question.fields[0];
    if (!field) continue;
    const options = field.type === "boolean" ? [{ label: "Yes", value: "1" }, { label: "No", value: "0" }] : (field.values ?? []).map((value) => ({ label: value.label, value: String(value.value) }));
    questions.push({
      name: field.name, label: question.label.trim(), required: question.required, kind: GREENHOUSE_KINDS[field.type] ?? "text", options,
      description: question.description ? htmlToText(question.description) : undefined,
    });
  }
  return questions;
}

export interface IntakeResult { posting: JobPosting; questions: FormQuestion[]; raw: unknown }

export async function fetchPosting(ref: SourceRef, options: { board?: string } = {}): Promise<IntakeResult> {
  if (ref.kind === "greenhouse") {
    const board = options.board ?? ref.board;
    if (!board) throw new Error("This link carries a Greenhouse job id but not the company's board name. Re-run with --board <name> (e.g. --board stripe).");
    const job = await getJson<GreenhouseJob>(`https://boards-api.greenhouse.io/v1/boards/${encodeURIComponent(board)}/jobs/${encodeURIComponent(ref.jobId)}?questions=true`);
    const description = htmlToText(job.content);
    const applyUrl = `https://job-boards.greenhouse.io/embed/job_app?for=${encodeURIComponent(board)}&token=${job.id}`;
    const posting: JobPosting = {
      id: `greenhouse-${board}-${job.id}`, company: job.company_name ?? board, role: job.title, location: job.location?.name ?? "",
      term: postingTerms(job.title, description).join(", "), deadline: job.application_deadline ?? "", posted: (job.first_published ?? job.updated_at).slice(0, 10),
      url: job.absolute_url, description, source: "greenhouse", ats: { kind: "greenhouse", board, jobId: String(job.id), applyUrl },
    };
    return { posting, questions: greenhouseQuestions(job), raw: job };
  }
  if (ref.kind === "lever") {
    const job = await getJson<{ id: string; text: string; hostedUrl: string; applyUrl: string; createdAt: number; categories: { location?: string; commitment?: string }; descriptionPlain?: string; lists?: Array<{ text: string; content: string }>; additionalPlain?: string }>(`https://api.lever.co/v0/postings/${encodeURIComponent(ref.site)}/${encodeURIComponent(ref.postingId)}`);
    const description = [job.descriptionPlain ?? "", ...(job.lists ?? []).map((list) => `${list.text}\n${htmlToText(list.content)}`), job.additionalPlain ?? ""].join("\n\n").trim();
    const posting: JobPosting = {
      id: `lever-${ref.site}-${job.id}`, company: ref.site, role: job.text, location: job.categories.location ?? "", term: postingTerms(job.text, description).join(", "),
      deadline: "", posted: new Date(job.createdAt).toISOString().slice(0, 10), url: job.hostedUrl, description, source: "lever",
      ats: { kind: "lever", board: ref.site, jobId: job.id, applyUrl: job.applyUrl },
    };
    // Lever's public API does not publish application questions; prepare reads them from the form.
    return { posting, questions: [], raw: job };
  }
  if (ref.kind === "ashby") {
    const board = await getJson<{ jobs: Array<{ id: string; title: string; location: string; descriptionPlain?: string; descriptionHtml?: string; jobUrl: string; applyUrl: string; publishedAt: string; isRemote?: boolean }> }>(`https://api.ashbyhq.com/posting-api/job-board/${encodeURIComponent(ref.org)}?includeCompensation=true`);
    const job = board.jobs.find((item) => item.id === ref.postingId);
    if (!job) throw new Error(`Ashby posting ${ref.postingId} is not on ${ref.org}'s public board; it may have closed.`);
    const description = job.descriptionPlain ?? htmlToText(job.descriptionHtml ?? "");
    const posting: JobPosting = {
      id: `ashby-${ref.org}-${job.id}`, company: ref.org, role: job.title, location: `${job.location}${job.isRemote ? " (Remote)" : ""}`, term: postingTerms(job.title, description).join(", "),
      deadline: "", posted: job.publishedAt.slice(0, 10), url: job.jobUrl, description, source: "ashby",
      ats: { kind: "ashby", board: ref.org, jobId: job.id, applyUrl: job.applyUrl },
    };
    return { posting, questions: [], raw: job };
  }
  throw new Error(`No automatic reader for ${ref.kind === "unsupported" ? ref.host : ref.kind}.`);
}
