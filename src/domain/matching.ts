import type { JobPosting, VerifiedFact } from "./models.js";
import { recommendLane } from "./lane-recommendation.js";
import { extractMentionedTechnologies, normalizeTechnology, technologySet } from "./technology.js";

/**
 * The candidate's search preferences and eligibility facts. The real values live in the
 * git-ignored `data/local/preferences.json`; `config/preferences.example.json` is the template.
 * A field set to `null` means "not provided yet": the matcher flags it instead of guessing.
 */
export interface CandidatePreferences {
  /** Terms the candidate is available for, e.g. ["Winter 2027", "Summer 2027"]. */
  targetTerms: string[];
  /** Earliest and latest availability as YYYY-MM, used when a posting gives dates instead of a term. */
  availability: { earliestStart: string; latestEnd: string };
  /** Countries the candidate will work in. */
  countries: string[];
  acceptRemote: boolean;
  /** null = not stated; the matcher flags on-site roles outside preferred cities instead of assuming. */
  willingToRelocate: boolean | null;
  preferredCities: string[];
  requirePaid: boolean;
  /** Role keywords, in priority order. */
  priorityRoles: string[];
  secondaryRoles: string[];
  /** Title words that make a posting a poor fit (seniority, degree level). */
  excludeTitleWords: string[];
  education: {
    degreeLevel: "bachelor" | "master" | "phd";
    field: string;
    institutionCountry: string;
    /** YYYY-MM */
    expectedGraduation: string;
    currentlyEnrolled: boolean;
  };
  /** Work authorization by country code. null = not provided; never inferred. */
  workAuthorization: Record<string, "citizen" | "permanent-resident" | "authorized" | "requires-sponsorship" | null>;
}

export type FlagSeverity = "blocker" | "check" | "gap";

export interface MatchFlag {
  severity: FlagSeverity;
  text: string;
}

export interface MatchReport {
  postingId: string;
  score: number;
  verdict: "strong" | "possible" | "stretch" | "skip";
  lane: string;
  reasons: string[];
  flags: MatchFlag[];
  breakdown: { role: number; skills: number; term: number; location: number };
  verifiedTechnologies: string[];
  missingTechnologies: string[];
}

const MONTHS: Record<string, number> = {
  january: 1, february: 2, march: 3, april: 4, may: 5, june: 6, july: 7, august: 8, september: 9, october: 10, november: 11, december: 12,
  jan: 1, feb: 2, mar: 3, apr: 4, jun: 6, jul: 7, aug: 8, sep: 9, sept: 9, oct: 10, nov: 11, dec: 12,
};
/** Season → [first month, last month]. Co-op terms in Canada: Winter Jan–Apr, Summer May–Aug, Fall Sep–Dec. */
const SEASONS: Record<string, [number, number]> = { winter: [1, 4], spring: [5, 8], summer: [5, 8], fall: [9, 12], autumn: [9, 12] };

function monthIndex(year: number, month: number): number { return year * 12 + (month - 1); }
function parseYearMonth(value: string): number {
  const [year, month] = value.split("-").map(Number);
  return monthIndex(year, month);
}

/** Parses "December 2027", "Dec 2027", "Summer 2028" into a [start, end] month range. */
function parseDateWord(word: string, year: number): [number, number] | undefined {
  const key = word.toLowerCase();
  if (MONTHS[key]) return [monthIndex(year, MONTHS[key]), monthIndex(year, MONTHS[key])];
  if (SEASONS[key]) return [monthIndex(year, SEASONS[key][0]), monthIndex(year, SEASONS[key][1])];
  return undefined;
}

export function extractTerms(text: string): string[] {
  const terms = new Set<string>();
  for (const match of text.matchAll(/\b(Winter|Spring|Summer|Fall|Autumn)\s*(?:term\s*)?[,'-]?\s*(20\d\d)\b/gi)) {
    const season = match[1][0].toUpperCase() + match[1].slice(1).toLowerCase();
    terms.add(`${season === "Autumn" ? "Fall" : season} ${match[2]}`);
  }
  return [...terms];
}

/** Terms a posting is for: the title's terms if it names any, else the description's, ignoring sentences about graduation dates. */
export function postingTerms(title: string, description: string): string[] {
  const fromTitle = extractTerms(title);
  if (fromTitle.length > 0) return fromTitle;
  const sentences = description.split(/(?<=[.!?\n])\s+/).filter((sentence) => !/graduat/i.test(sentence));
  return extractTerms(sentences.join(" "));
}

function graduationWindow(text: string): [number, number] | undefined {
  const pattern = /graduat\w*[^.]{0,40}?between\s+([A-Za-z]+)\s+(20\d\d)\s+and\s+([A-Za-z]+)\s+(20\d\d)/i;
  const match = pattern.exec(text);
  if (!match) return undefined;
  const start = parseDateWord(match[1], Number(match[2]));
  const end = parseDateWord(match[3], Number(match[4]));
  return start && end ? [start[0], end[1]] : undefined;
}

function includesWord(text: string, word: string): boolean {
  return new RegExp(`(?<![A-Za-z0-9])${word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![A-Za-z0-9])`, "i").test(text);
}

/**
 * Deterministic fit scoring. It is the floor, not the ceiling: Claude reads the posting and adds
 * judgement in the shortlist write-up, but never removes a flag this function raises.
 */
export function matchPosting(posting: JobPosting, facts: VerifiedFact[], prefs: CandidatePreferences): MatchReport {
  const text = `${posting.role}\n${posting.location}\n${posting.term}\n${posting.description}`;
  const reasons: string[] = [];
  const flags: MatchFlag[] = [];

  // Role fit (0–35)
  let role = 5;
  const priority = prefs.priorityRoles.find((keyword) => includesWord(posting.role, keyword));
  const secondary = prefs.secondaryRoles.find((keyword) => includesWord(posting.role, keyword));
  if (priority) { role = 35; reasons.push(`Title matches a priority role ("${priority}").`); }
  else if (secondary) { role = 20; reasons.push(`Title matches a secondary role ("${secondary}").`); }
  else flags.push({ severity: "check", text: "Title does not match any listed target role." });
  if (!/\b(intern|internship|co-?op)\b/i.test(posting.role)) flags.push({ severity: "check", text: "Title does not say intern or co-op; confirm it is a student role." });
  const excluded = prefs.excludeTitleWords.find((word) => includesWord(posting.role, word));
  if (excluded) { role = 0; flags.push({ severity: "blocker", text: `Title contains "${excluded}", which is on your exclusion list.` }); }

  // Skills fit (0–30): share of the technologies the posting names that the fact bank verifies.
  const verified = technologySet(facts.filter((fact) => fact.eligibleForResume).flatMap((fact) => fact.technologies));
  const mentioned = extractMentionedTechnologies(posting.description);
  const verifiedTechnologies = mentioned.filter((tech) => verified.has(normalizeTechnology(tech)));
  const missingTechnologies = mentioned.filter((tech) => !verified.has(normalizeTechnology(tech)));
  const lane = recommendLane(posting, facts);
  const skills = mentioned.length === 0 ? 15 : Math.round(30 * verifiedTechnologies.length / mentioned.length);
  if (verifiedTechnologies.length > 0) reasons.push(`Verified experience covers ${verifiedTechnologies.join(", ")}.`);
  if (missingTechnologies.length > 0) flags.push({ severity: "gap", text: `No verified experience with ${missingTechnologies.join(", ")}; these stay out of the résumé.` });

  // Term / availability fit (0–15)
  let term = 7;
  const terms = postingTerms(posting.role, `${posting.term}\n${posting.description}`);
  if (terms.length === 0) flags.push({ severity: "check", text: "Posting does not name a term; confirm dates fit your availability." });
  else {
    const fits = terms.filter((item) => prefs.targetTerms.some((target) => target.toLowerCase() === item.toLowerCase()));
    if (fits.length > 0) { term = 15; reasons.push(`Term ${fits.join(", ")} is one you are available for.`); }
    else { term = 0; flags.push({ severity: "blocker", text: `Posting is for ${terms.join(", ")}; you listed ${prefs.targetTerms.join(", ")}.` }); }
  }
  const lengthMatch = /\b(4|8|12|16)[\s-]*(?:month|months)\b/i.exec(text);
  if (lengthMatch) {
    const months = Number(lengthMatch[1]);
    const available = parseYearMonth(prefs.availability.latestEnd) - parseYearMonth(prefs.availability.earliestStart) + 1;
    if (months > available) flags.push({ severity: "check", text: `Posting mentions ${months} months; your stated availability spans ${available}.` });
  }

  // Location fit (0–10)
  let location = 0;
  const remote = /\bremote\b/i.test(posting.location);
  const inCountry = prefs.countries.some((country) => includesWord(posting.location, country)) || /\b(AB|BC|ON|QC|MB|SK|NS|NB|NL|PE)\b/.test(posting.location) || /\b(Toronto|Vancouver|Montreal|Montréal|Ottawa|Calgary|Edmonton|Waterloo|Winnipeg|Halifax)\b/i.test(posting.location);
  if (inCountry && remote && prefs.acceptRemote) { location = 10; reasons.push(`Remote in ${prefs.countries.join("/")}.`); }
  else if (inCountry) {
    location = 8;
    const preferredCity = prefs.preferredCities.find((city) => includesWord(posting.location, city));
    if (preferredCity) { location = 10; reasons.push(`Located in ${preferredCity}, a preferred city.`); }
    else {
      reasons.push(`Located in ${posting.location}.`);
      if (prefs.willingToRelocate === null) flags.push({ severity: "check", text: `On-site in ${posting.location}; you have not said whether you will relocate.` });
      else if (!prefs.willingToRelocate) { location = 2; flags.push({ severity: "blocker", text: `On-site in ${posting.location} and you are not relocating.` }); }
    }
  } else flags.push({ severity: "blocker", text: `Location "${posting.location}" is outside ${prefs.countries.join(", ")}.` });

  // Eligibility signals. These never change the score silently: they become flags for you to confirm.
  const window = graduationWindow(posting.description);
  if (window) {
    const graduation = parseYearMonth(prefs.education.expectedGraduation);
    if (graduation >= window[0] && graduation <= window[1]) reasons.push(`Your expected graduation (${prefs.education.expectedGraduation}) is inside the required window.`);
    else flags.push({ severity: "blocker", text: `Required graduation window does not include your expected graduation (${prefs.education.expectedGraduation}).` });
  }
  if (/\b(PhD|Ph\.D|doctoral)\b/i.test(posting.role) && prefs.education.degreeLevel !== "phd") flags.push({ severity: "blocker", text: "Role is for PhD students." });
  else if (/\b(Master'?s|MSc|M\.Sc)\b/i.test(posting.role) && prefs.education.degreeLevel === "bachelor") flags.push({ severity: "blocker", text: "Role is for Master's students." });
  if (/university in canada|canadian (post-?secondary|university)/i.test(posting.description)) {
    if (prefs.education.institutionCountry.toLowerCase() === "canada" && prefs.education.currentlyEnrolled) reasons.push("Requires enrolment at a Canadian university, which you meet.");
    else flags.push({ severity: "blocker", text: "Requires current enrolment at a Canadian university." });
  }
  if (/\b(returning to (school|studies)|return to (school|studies|an academic))/i.test(posting.description)) flags.push({ severity: "check", text: "Requires returning to school after the term; confirm that is true for you." });
  if (/\b(citizen(ship)?|permanent resident)\b[^.]{0,60}\b(required|must)\b|\b(must|required)\b[^.]{0,60}\b(citizen(ship)?|permanent resident)\b/i.test(posting.description)) flags.push({ severity: "check", text: "Posting restricts citizenship or residency; confirm your status." });
  if (/security clearance|reliability status|secret clearance/i.test(posting.description)) flags.push({ severity: "check", text: "Posting mentions a security clearance." });
  const countryCode = /canada/i.test(posting.location) || inCountry ? "CA" : /\b(US|USA|United States)\b/.test(posting.location) ? "US" : undefined;
  if (countryCode && prefs.workAuthorization[countryCode] === null) flags.push({ severity: "check", text: `Your ${countryCode} work authorization is not recorded yet; the application will ask for it.` });
  if (/\bunpaid\b|\bvolunteer (position|role|opportunity|internship)\b|\b(is|are) (a )?volunteer\b/i.test(text) && prefs.requirePaid) flags.push({ severity: "blocker", text: "Posting appears to be unpaid." });

  const score = role + skills + term + location;
  const blockers = flags.filter((flag) => flag.severity === "blocker").length;
  const verdict = blockers > 0 ? "skip" : score >= 70 ? "strong" : score >= 50 ? "possible" : "stretch";
  return { postingId: posting.id, score, verdict, lane: lane.lane, reasons, flags, breakdown: { role, skills, term, location }, verifiedTechnologies, missingTechnologies };
}

export function rankPostings(postings: JobPosting[], facts: VerifiedFact[], prefs: CandidatePreferences): MatchReport[] {
  const order = { strong: 0, possible: 1, stretch: 2, skip: 3 } as const;
  return postings.map((posting) => matchPosting(posting, facts, prefs))
    // Ties: more stated reasons first, then fewer flags to check.
    .sort((a, b) => order[a.verdict] - order[b.verdict] || b.score - a.score || b.reasons.length - a.reasons.length || a.flags.length - b.flags.length);
}
