/**
 * Builds the answer plan for an application form from the candidate's own saved data.
 * Anything not backed by that data becomes `needs-input`; nothing is guessed. Voluntary
 * self-identification is never filled from defaults, and legal certifications always need
 * the candidate's explicit answer for that specific job.
 */

export type QuestionKind = "text" | "textarea" | "file" | "single-select" | "multi-select" | "hidden" | "checkbox";

export interface FormQuestion {
  name: string;
  label: string;
  required: boolean;
  kind: QuestionKind;
  options: Array<{ label: string; value: string }>;
  description?: string;
  /**
   * How to reach the control on the employer's form when it is not an element whose id is `name`
   * (Greenhouse). `selector` is a CSS selector; `widget` says how to operate what it finds.
   */
  selector?: string;
  widget?: FormWidget;
}

/** input: type into it; file: attach; radio/checkbox: click the option whose value or label matches;
 *  select: native <select>; combobox: type, then pick from the listbox; yes-no-buttons: click "Yes"/"No";
 *  choice: a container that holds radios, checkboxes or a combobox (Ashby renders either). */
export type FormWidget = "input" | "file" | "radio" | "checkbox" | "select" | "combobox" | "yes-no-buttons" | "choice";

export interface SavedAnswer {
  /** Case-insensitive regular expression tested against the question label. */
  match: string;
  answer: string;
  /** Options to try, in order, when a select has no option matching `answer` (e.g. "Other Job Board"). */
  fallbacks?: string[];
  note?: string;
}

/** Shape of the git-ignored `data/local/profile.json`. `null` means "not provided". */
export interface ApplicantProfile {
  contact: {
    firstName: string; lastName: string; email: string; phone: string | null;
    city: string; province: string; country: string; postalCode: string | null;
    linkedin: string | null; github: string | null; website: string | null;
  };
  education: { school: string; expectedGraduation: string; currentlyEnrolled: boolean; country: string };
  savedAnswers: SavedAnswer[];
}

export type AnswerStatus = "answered" | "needs-input" | "skipped-optional" | "set-by-form";

export interface PlannedAnswer {
  name: string;
  label: string;
  required: boolean;
  kind: QuestionKind;
  status: AnswerStatus;
  /** For selects, the option label to choose. For files, a path. */
  value?: string;
  source?: string;
  note?: string;
  options?: string[];
  selector?: string;
  widget?: FormWidget;
}

const VOLUNTARY = /gender|pronoun|\brace\b|ethnic|veteran|disabilit|indigenous|aboriginal|visible minority|sexual orientation|lgbt|self[- ]identif/i;
const CERTIFICATION = /\bcertify\b|\battest\b|true and complete|electronic signature|\bsignature\b/i;
const MONTH_NAMES = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

function chooseOption(question: FormQuestion, answer: string): string | undefined {
  const wanted = answer.trim().toLowerCase();
  const exact = question.options.find((option) => option.label.trim().toLowerCase() === wanted);
  if (exact) return exact.label;
  const prefix = question.options.filter((option) => option.label.trim().toLowerCase().startsWith(wanted));
  return prefix.length === 1 ? prefix[0].label : undefined;
}

function graduationCandidates(yearMonth: string): string[] {
  const [year, month] = yearMonth.split("-").map(Number);
  const name = MONTH_NAMES[month - 1];
  return [`${name} ${year}`, `${name.slice(0, 3)} ${year}`, `${String(month).padStart(2, "0")}/${year}`, `${year}-${String(month).padStart(2, "0")}`, String(year)];
}

interface Resolution { value: string; source: string; note?: string; candidates?: string[] }

function builtIn(question: FormQuestion, profile: ApplicantProfile, resumePath: string): Resolution | "needs-input" | "certification" | undefined {
  const label = question.label;
  const name = question.name;
  const contact = profile.contact;
  if (question.kind === "file" && /resume|cv/i.test(`${name} ${label}`)) return { value: resumePath, source: "tailored résumé PDF" };
  if (name === "resume_text" || name === "cover_letter_text") return undefined;
  if (CERTIFICATION.test(label)) return "certification";
  if (/^(full |legal )?name\s*$/i.test(label.replace(/[✱*]/g, "").trim()) && question.kind === "text") return { value: `${contact.firstName} ${contact.lastName}`, source: "profile.contact.firstName + lastName" };
  if (name === "first_name" || /^first name/i.test(label)) return { value: contact.firstName, source: "profile.contact.firstName" };
  if (name === "last_name" || /^last name/i.test(label)) return { value: contact.lastName, source: "profile.contact.lastName" };
  if (name === "email" || /^e-?mail/i.test(label)) return { value: contact.email, source: "profile.contact.email" };
  if (name === "phone" || /^phone|mobile/i.test(label)) return contact.phone ? { value: contact.phone, source: "profile.contact.phone" } : "needs-input";
  if (/linkedin/i.test(label)) return contact.linkedin ? { value: contact.linkedin, source: "profile.contact.linkedin" } : "needs-input";
  if (/github/i.test(label)) return contact.github ? { value: contact.github, source: "profile.contact.github" } : "needs-input";
  if (/website|portfolio/i.test(label)) {
    if (contact.website) return { value: contact.website, source: "profile.contact.website" };
    // No personal site: offer GitHub only where the form insists, rather than repeating it in every optional link box.
    return question.required && contact.github ? { value: contact.github, source: "profile.contact.github (no personal website on file)" } : question.required ? "needs-input" : undefined;
  }
  if (name === "location" || /^(location|city|current location)\b/i.test(label)) return { value: `${contact.city}, ${contact.province}`, source: "profile.contact.city/province" };
  if (name === "country" || /^country\b/i.test(label)) return { value: contact.country, source: "profile.contact.country" };
  if (/zip|postal/i.test(label)) return contact.postalCode ? { value: contact.postalCode, source: "profile.contact.postalCode" } : "needs-input";
  if (/graduat/i.test(label)) return { value: profile.education.expectedGraduation, source: "profile.education.expectedGraduation", candidates: graduationCandidates(profile.education.expectedGraduation) };
  if ((/^(current |name of )?(university|school|college|institution)\b/i.test(label) || /which (university|college|school)|university\/college|school (are you|you are) (currently )?attending|name of the school/i.test(label)) && (question.kind === "text" || question.kind === "textarea")) return { value: profile.education.school, source: "profile.education.school" };
  if (/currently (attending|enrolled)|attending a (university|college)/i.test(label) && /universit|college|school|degree|program/i.test(label) && !/\bcourse\b/i.test(label)) {
    const country = /canada/i.test(label) ? "canada" : undefined;
    const yes = profile.education.currentlyEnrolled && (!country || profile.education.country.toLowerCase() === country);
    return { value: yes ? "Yes" : "No", source: "profile.education" };
  }
  return undefined;
}

/**
 * A saved Yes/No against options written as statements ("I am willing to relocate…" / "I am not willing…" /
 * "I already reside…"): Yes picks the one first-person statement with no negation or hedge, No the one
 * negated statement. Anything less clear-cut stays needs-input.
 */
function yesNoStatement(question: FormQuestion, value: string): string | undefined {
  const answer = value.trim().toLowerCase();
  if (answer !== "yes" && answer !== "no") return undefined;
  const statements = question.options.map((option) => option.label).filter((label) => /^i\b/i.test(label.trim()));
  if (statements.length < 2) return undefined;
  const negative = /\b(not|n't|no longer|require|will require|unknown|unsure|decline)\b/i;
  const alreadyThere = /\balready\b/i;
  const picks = answer === "yes"
    ? statements.filter((label) => !negative.test(label) && !alreadyThere.test(label))
    : statements.filter((label) => /\b(not|n't)\b/i.test(label));
  return picks.length === 1 ? picks[0] : undefined;
}

export function planAnswers(questions: FormQuestion[], profile: ApplicantProfile, resumePath: string, overrides: Record<string, string> = {}): PlannedAnswer[] {
  return questions.map((question): PlannedAnswer => {
    const base: PlannedAnswer = { name: question.name, label: question.label, required: question.required, kind: question.kind, status: "needs-input", options: question.options.length ? question.options.map((option) => option.label) : undefined, ...(question.selector ? { selector: question.selector, widget: question.widget } : {}) };
    if (question.kind === "hidden") return { ...base, status: "set-by-form", note: "Hidden field; the page sets it." };

    const finish = (resolution: Resolution): PlannedAnswer => {
      if (question.kind === "single-select" || question.kind === "multi-select") {
        for (const candidate of resolution.candidates ?? [resolution.value]) {
          const option = chooseOption(question, candidate);
          if (option) return { ...base, status: "answered", value: option, source: resolution.source, note: resolution.note };
        }
        const statement = yesNoStatement(question, resolution.value);
        if (statement) return { ...base, status: "answered", value: statement, source: resolution.source, note: `${resolution.note ? `${resolution.note}. ` : ""}"${resolution.value}" mapped to the only matching statement.` };
        return { ...base, status: "needs-input", note: `Saved value "${resolution.value}" does not match any option.` };
      }
      return { ...base, status: "answered", value: resolution.value, source: resolution.source, note: resolution.note };
    };

    if (overrides[question.name] !== undefined) return finish({ value: overrides[question.name], source: "answers for this job (answers.override.json)" });

    const voluntary = VOLUNTARY.test(question.label);
    if (voluntary) {
      return question.required
        ? { ...base, note: "Voluntary self-identification. Not filled automatically; choose your answer (including 'decline to answer' if offered)." }
        : { ...base, status: "skipped-optional", note: "Voluntary self-identification. Left blank unless you ask otherwise." };
    }

    const resolved = builtIn(question, profile, resumePath);
    if (resolved === "certification") return { ...base, note: "Legal certification. Needs your explicit answer for this job; never filled from defaults." };
    if (resolved && resolved !== "needs-input") return finish(resolved);

    const saved = profile.savedAnswers.find((entry) => new RegExp(entry.match, "i").test(question.label));
    if (saved) return finish({ value: saved.answer, source: `profile.savedAnswers /${saved.match}/`, note: saved.note, candidates: [saved.answer, ...(saved.fallbacks ?? [])] });

    if (resolved === "needs-input") return { ...base, note: "Your profile does not have this value yet." };
    if (!question.required) return { ...base, status: "skipped-optional" };
    return { ...base, note: "No saved answer matches this question." };
  });
}
