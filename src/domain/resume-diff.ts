import type { ResumeDraft } from "./models.js";

export interface ResumeChange {
  kind: "added" | "removed" | "moved";
  section: string;
  text: string;
  detail?: string;
}

export interface ResumeDiff {
  baseLane: string;
  tailoredLane: string;
  changes: ResumeChange[];
  unchangedCount: number;
}

function entries(draft: ResumeDraft): Array<{ key: string; section: string; text: string; position: number }> {
  const result: Array<{ key: string; section: string; text: string; position: number }> = [];
  for (const section of draft.sections) {
    section.entries.forEach((entry, position) => {
      const claim = draft.claims.find((item) => item.id === entry.claimId);
      result.push({ key: claim?.factIds.join("+") ?? entry.text, section: section.heading, text: entry.text, position });
    });
  }
  return result;
}

/**
 * Compares the tailored draft with the base résumé for its lane. Entries are keyed by the
 * fact IDs behind them, so a change always maps back to a verified fact.
 */
export function diffResumes(base: ResumeDraft, tailored: ResumeDraft): ResumeDiff {
  const before = entries(base);
  const after = entries(tailored);
  const beforeByKey = new Map(before.map((entry) => [entry.key, entry]));
  const afterKeys = new Set(after.map((entry) => entry.key));
  const changes: ResumeChange[] = [];
  let unchangedCount = 0;
  for (const entry of after) {
    const previous = beforeByKey.get(entry.key);
    if (!previous) changes.push({ kind: "added", section: entry.section, text: entry.text });
    else if (previous.section !== entry.section || previous.position !== entry.position) {
      changes.push({ kind: "moved", section: entry.section, text: entry.text, detail: `position ${previous.position + 1} → ${entry.position + 1}` });
    } else unchangedCount += 1;
  }
  for (const entry of before) if (!afterKeys.has(entry.key)) changes.push({ kind: "removed", section: entry.section, text: entry.text });
  return { baseLane: base.baseLane, tailoredLane: tailored.baseLane, changes, unchangedCount };
}
