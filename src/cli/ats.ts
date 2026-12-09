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

// ---------------------------------------------------------------- Lever application form
const LEVER_KINDS: Record<string, { kind: QuestionKind; widget: FormQuestion["widget"] }> = {
  text: { kind: "text", widget: "input" }, textarea: { kind: "textarea", widget: "input" },
  "multiple-choice": { kind: "single-select", widget: "radio" }, checkboxes: { kind: "multi-select", widget: "checkbox" },
  dropdown: { kind: "single-select", widget: "select" },
};
const LEVER_SKIP = /^(resumeStorageId|selectedLocation|accountId|linkedInData|origin|referer|socialReferralKey|socialSource|source|timezone|h-captcha-response)$/;

/** Reads Lever's public apply page: the standard fields, then the custom "cards" and the voluntary survey. */
export function leverQuestions(html: string): FormQuestion[] {
  const questions: FormQuestion[] = [];
  for (const block of html.matchAll(/<li class="application-question[^"]*"[^>]*>([\s\S]*?)<\/li>/g)) {
    const body = block[1];
    const control = /<(input|textarea|select)\b[^>]*\bname="([^"]+)"[^>]*>/.exec(body);
    if (!control || LEVER_SKIP.test(control[2]) || control[2].startsWith("cards[") || control[2].startsWith("surveysResponses[")) continue;
    const rawLabel = htmlToText(/application-label[^>]*>([\s\S]*?)<\/div>/.exec(body)?.[1] ?? control[2]);
    const required = /✱|class="required"/.test(body);
    const type = /type="([^"]+)"/.exec(control[0])?.[1] ?? control[1];
    const kind: QuestionKind = type === "file" ? "file" : control[1] === "textarea" ? "textarea" : control[1] === "select" ? "single-select" : "text";
    const options = control[1] === "select" ? [...body.matchAll(/<option[^>]*>([^<]*)<\/option>/g)].map((option) => decodeEntities(option[1]).trim()).filter((label) => label && !/^select/i.test(label)).map((label) => ({ label, value: label })) : [];
    questions.push({ name: control[2], label: rawLabel.replace(/✱/g, "").trim(), required, kind, options, selector: `[name="${control[2]}"]`, widget: kind === "file" ? "file" : control[1] === "select" ? "select" : "input" });
  }
  for (const template of html.matchAll(/<input type="hidden" value="([^"]*)" name="(cards|surveysResponses)\[([^\]]+)\]\[baseTemplate\]">/g)) {
    const card = JSON.parse(decodeEntities(template[1])) as { text?: string; fields: Array<{ type: string; text: string; required?: boolean; description?: string; options?: Array<{ text: string }> }> };
    const survey = template[2] === "surveysResponses";
    card.fields.forEach((field, index) => {
      const name = survey ? `surveysResponses[${template[3]}][responses][field${index}]` : `cards[${template[3]}][field${index}]`;
      const shape = LEVER_KINDS[field.type] ?? { kind: "text" as QuestionKind, widget: "input" as const };
      questions.push({
        name, label: `${survey ? "Voluntary self-identification: " : ""}${field.text}`.trim(), required: survey ? false : Boolean(field.required), kind: shape.kind,
        options: (field.options ?? []).map((option) => ({ label: option.text, value: option.text })),
        description: field.description || undefined, selector: `[name="${name}"]`, widget: shape.widget,
      });
    });
  }
  return questions;
}

// ---------------------------------------------------------------- Ashby application form
interface AshbyField { path: string; title: string; humanReadablePath?: string; type: string; selectableValues?: Array<{ label: string; value: string; isArchived?: boolean }> }
interface AshbyEntry { field: AshbyField; isRequired: boolean; isHidden?: boolean | null; descriptionHtml?: string | null }

const ASHBY_QUERY = "query ApiJobPosting($organizationHostedJobsPageName: String!, $jobPostingId: String!) { jobPosting(organizationHostedJobsPageName: $organizationHostedJobsPageName, jobPostingId: $jobPostingId) { applicationForm { sections { fieldEntries { ... on FormFieldEntry { field isRequired isHidden descriptionHtml } } } } surveyForms { sections { fieldEntries { ... on FormFieldEntry { field isRequired } } } } } }";

/** Reads an Ashby posting's application form from the same endpoint its public job page uses. */
export async function ashbyQuestions(org: string, postingId: string): Promise<FormQuestion[]> {
  const response = await fetch("https://jobs.ashbyhq.com/api/non-user-graphql?op=ApiJobPosting", {
    method: "POST", headers: { "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify({ operationName: "ApiJobPosting", variables: { organizationHostedJobsPageName: org, jobPostingId: postingId }, query: ASHBY_QUERY }),
  });
  if (!response.ok) throw new Error(`Ashby form for ${org}/${postingId} returned HTTP ${response.status}.`);
  const data = (await response.json()) as { data?: { jobPosting?: { applicationForm?: { sections: Array<{ fieldEntries: AshbyEntry[] }> }; surveyForms?: Array<{ sections: Array<{ fieldEntries: AshbyEntry[] }> }> } } };
  const posting = data.data?.jobPosting;
  if (!posting?.applicationForm) throw new Error(`Ashby returned no application form for ${org}/${postingId}.`);
  const toQuestion = (entry: AshbyEntry, survey: boolean): FormQuestion | undefined => {
    const field = entry.field;
    if (!field || entry.isHidden) return undefined;
    const selector = `[data-field-path="${field.path}"]`;
    const options = (field.selectableValues ?? []).filter((value) => !value.isArchived).map((value) => ({ label: value.label.trim(), value: value.value }));
    const consent = /consent/i.test(field.path);
    const label = `${survey && !consent ? "Voluntary self-identification: " : ""}${field.title || field.humanReadablePath || field.path}`.trim();
    const base = { name: field.path, label, required: survey ? false : entry.isRequired, options, description: entry.descriptionHtml ? htmlToText(entry.descriptionHtml) : undefined, selector };
    switch (field.type) {
      case "File": return { ...base, kind: "file", widget: "file" };
      case "LongText": return { ...base, kind: "textarea", widget: "input" };
      case "Boolean": return { ...base, kind: "single-select", widget: "yes-no-buttons", options: [{ label: "Yes", value: "true" }, { label: "No", value: "false" }] };
      case "ValueSelect": return { ...base, kind: "single-select", widget: "choice" };
      case "MultiValueSelect": return { ...base, kind: "multi-select", widget: "choice" };
      case "Location": case "EducationHistory": return { ...base, kind: "text", widget: "combobox" };
      case "Date": return { ...base, kind: "text", widget: "input", description: [base.description, "Date picker: answer as MM/DD/YYYY."].filter(Boolean).join(" ") };
      default: return { ...base, kind: "text", widget: "input" };
    }
  };
  const questions: FormQuestion[] = [];
  for (const section of posting.applicationForm.sections) for (const entry of section.fieldEntries) { const question = toQuestion(entry, false); if (question) questions.push(question); }
  for (const form of posting.surveyForms ?? []) for (const section of form.sections) for (const entry of section.fieldEntries) { const question = toQuestion(entry, true); if (question) questions.push(question); }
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
      id: `lever-${ref.site}-${job.id}`, company: companyName(ref.site), role: job.text, location: job.categories.location ?? "", term: postingTerms(job.text, description).join(", "),
      deadline: "", posted: new Date(job.createdAt).toISOString().slice(0, 10), url: job.hostedUrl, description, source: "lever",
      ats: { kind: "lever", board: ref.site, jobId: job.id, applyUrl: job.applyUrl },
    };
    // Lever's public API does not publish application questions; they are on the public apply page.
    const form = await fetch(job.applyUrl, { headers: { accept: "text/html" } });
    const questions = form.ok ? leverQuestions(await form.text()) : [];
    return { posting, questions, raw: job };
  }
  if (ref.kind === "ashby") {
    const board = await getJson<{ jobs: Array<{ id: string; title: string; location: string; descriptionPlain?: string; descriptionHtml?: string; jobUrl: string; applyUrl: string; publishedAt: string; isRemote?: boolean }> }>(`https://api.ashbyhq.com/posting-api/job-board/${encodeURIComponent(ref.org)}?includeCompensation=true`);
    const job = board.jobs.find((item) => item.id === ref.postingId);
    if (!job) throw new Error(`Ashby posting ${ref.postingId} is not on ${ref.org}'s public board; it may have closed.`);
    const description = job.descriptionPlain ?? htmlToText(job.descriptionHtml ?? "");
    const posting: JobPosting = {
      id: `ashby-${ref.org}-${job.id}`, company: companyName(ref.org), role: job.title, location: `${job.location}${job.isRemote ? " (Remote)" : ""}`, term: postingTerms(job.title, description).join(", "),
      deadline: "", posted: job.publishedAt.slice(0, 10), url: job.jobUrl, description, source: "ashby",
      ats: { kind: "ashby", board: ref.org, jobId: job.id, applyUrl: job.applyUrl },
    };
    return { posting, questions: await ashbyQuestions(ref.org, job.id), raw: job };
  }
  throw new Error(`No automatic reader for ${ref.kind === "unsupported" ? ref.host : ref.kind}.`);
}

/** Display names for Lever/Ashby boards, whose APIs give only the board's slug (filled from config/boards.json). */
export const COMPANY_NAMES: Record<string, string> = {};
export function companyName(slug: string): string {
  return COMPANY_NAMES[slug] ?? slug.replace(/\.(com|tech|io|ai)$/, "").split(/[-_.]+/).map((word) => word.charAt(0).toUpperCase() + word.slice(1)).join(" ");
}

// ---------------------------------------------------------------- find an employer posting by company + title
export interface FoundPosting { url: string; ref: SourceRef; title: string; location: string; score: number; via: string }

/** Board-name guesses for a company: "Lyft, Inc." → lyft; "Wealth Simple" → wealthsimple, wealth-simple. */
export function boardSlugs(company: string): string[] {
  const base = company.toLowerCase().normalize("NFKD").replace(/[̀-ͯ]/g, "")
    .replace(/\b(inc|incorporated|ltd|limited|llc|corp|corporation|co|company|technologies|technology|labs|group|canada)\b\.?/g, " ")
    .replace(/[^a-z0-9 ]+/g, " ").trim().replace(/\s+/g, " ");
  const words = base.split(" ").filter(Boolean);
  return [...new Set([words.join(""), words.join("-"), words[0] ?? ""].filter(Boolean))];
}

const STOP = new Set(["intern", "internship", "co", "op", "coop", "student", "the", "and", "of", "for", "a", "summer", "winter", "fall", "spring", "2026", "2027", "2028", "term", "4", "8", "months", "month"]);
function words(text: string): Set<string> {
  return new Set(text.toLowerCase().replace(/full[- ]?stack/g, "fullstack")
    .replace(/\bml\b/g, "machine learning").replace(/\bai\b/g, "artificial intelligence").replace(/\bswe\b/g, "software engineer")
    .replace(/\bsde\b/g, "software development engineer").replace(/\bqa\b/g, "quality assurance").replace(/[^a-z0-9]+/g, " ").split(" ")
    .filter((word) => word && !STOP.has(word)).map((word) => word.replace(/ing$/, "").replace(/er$/, "").replace(/s$/, "")));
}

/** 0..1 similarity between a wanted title and a posting title, with a bonus for matching location and term. */
export function titleScore(wanted: string, title: string, wantedLocation = "", location = ""): number {
  const a = words(wanted), b = words(title);
  if (a.size === 0 || b.size === 0) return 0;
  const shared = [...a].filter((word) => b.has(word)).length;
  // Mostly "does the posting cover every word asked for", partly "is it the same title, not a longer one".
  let score = 0.7 * (shared / a.size) + 0.3 * (shared / b.size);
  const internish = /\b(intern|internship|co-?op)\b/i;
  if (internish.test(wanted) !== internish.test(title)) score *= 0.5;
  const term = /(winter|summer|fall|spring)\s*20\d\d/i.exec(wanted)?.[0]?.toLowerCase();
  if (term && title.toLowerCase().includes(term)) score += 0.1;
  const city = wantedLocation.split(",")[0].trim().toLowerCase();
  if (city) score += location.toLowerCase().includes(city) ? 0.1 : -0.2;
  return Math.min(1, score);
}

async function tryJson<T>(url: string): Promise<T | undefined> {
  try { const response = await fetch(url, { headers: { accept: "application/json" } }); return response.ok ? (await response.json()) as T : undefined; } catch { return undefined; }
}

/**
 * Looks for the employer's own posting on public Greenhouse, Lever and Ashby boards, using the company's
 * name to guess its board. Returns candidates sorted by similarity to the wanted title.
 */
export async function findPostings(company: string, title: string, location = "", boards: string[] = []): Promise<FoundPosting[]> {
  const slugs = boards.length ? boards : boardSlugs(company);
  const found: FoundPosting[] = [];
  await Promise.all(slugs.flatMap((slug) => [
    tryJson<{ jobs: Array<{ id: number; title: string; location?: { name: string }; absolute_url: string }> }>(`https://boards-api.greenhouse.io/v1/boards/${slug}/jobs`).then((data) => {
      for (const job of data?.jobs ?? []) found.push({ url: `https://job-boards.greenhouse.io/${slug}/jobs/${job.id}`, ref: { kind: "greenhouse", board: slug, jobId: String(job.id) }, title: job.title, location: job.location?.name ?? "", score: titleScore(title, job.title, location, job.location?.name), via: `greenhouse:${slug}` });
    }),
    tryJson<Array<{ id: string; text: string; hostedUrl: string; categories?: { location?: string } }>>(`https://api.lever.co/v0/postings/${slug}?mode=json`).then((data) => {
      for (const job of Array.isArray(data) ? data : []) found.push({ url: job.hostedUrl, ref: { kind: "lever", site: slug, postingId: job.id }, title: job.text, location: job.categories?.location ?? "", score: titleScore(title, job.text, location, job.categories?.location), via: `lever:${slug}` });
    }),
    tryJson<{ jobs: Array<{ id: string; title: string; location: string; jobUrl: string }> }>(`https://api.ashbyhq.com/posting-api/job-board/${slug}`).then((data) => {
      for (const job of data?.jobs ?? []) found.push({ url: job.jobUrl, ref: { kind: "ashby", org: slug, postingId: job.id }, title: job.title, location: job.location, score: titleScore(title, job.title, location, job.location), via: `ashby:${slug}` });
    }),
  ]));
  return found.filter((item) => item.score > 0.3).sort((a, b) => b.score - a.score).slice(0, 5);
}

// ---------------------------------------------------------------- scan employers' boards for openings
export interface BoardListing { url: string; ref: SourceRef; company: string; title: string; location: string }

/** Lists every open posting on one public board (title + location only; details are fetched on intake). */
export async function listBoard(kind: "greenhouse" | "lever" | "ashby", slug: string): Promise<BoardListing[]> {
  if (kind === "greenhouse") {
    const data = await tryJson<{ jobs: Array<{ id: number; title: string; location?: { name: string }; company_name?: string }> }>(`https://boards-api.greenhouse.io/v1/boards/${slug}/jobs`);
    return (data?.jobs ?? []).map((job) => ({ url: `https://job-boards.greenhouse.io/${slug}/jobs/${job.id}`, ref: { kind, board: slug, jobId: String(job.id) }, company: job.company_name ?? slug, title: job.title, location: job.location?.name ?? "" }));
  }
  if (kind === "lever") {
    const data = await tryJson<Array<{ id: string; text: string; hostedUrl: string; categories?: { location?: string } }>>(`https://api.lever.co/v0/postings/${slug}?mode=json`);
    return (Array.isArray(data) ? data : []).map((job) => ({ url: job.hostedUrl, ref: { kind, site: slug, postingId: job.id }, company: companyName(slug), title: job.text, location: job.categories?.location ?? "" }));
  }
  const data = await tryJson<{ jobs: Array<{ id: string; title: string; location: string; jobUrl: string; isRemote?: boolean }> }>(`https://api.ashbyhq.com/posting-api/job-board/${slug}`);
  return (data?.jobs ?? []).map((job) => ({ url: job.jobUrl, ref: { kind, org: slug, postingId: job.id }, company: companyName(slug), title: job.title, location: `${job.location}${job.isRemote ? " (Remote)" : ""}` }));
}
