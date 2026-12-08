import type { ResumeDraft, VerifiedFact } from "../domain/models.js";

const escapeHtml = (text: string): string => text.replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;", "'": "&#39;" })[char] as string);

/** One-column, US Letter résumé with selectable text. Every bullet carries its claim id for traceability. */
export function renderResumeHtml(draft: ResumeDraft, facts: VerifiedFact[]): string {
  const factById = new Map(facts.map((fact) => [fact.id, fact]));
  const factFor = (claimId: string) => {
    const claim = draft.claims.find((item) => item.id === claimId);
    return claim ? factById.get(claim.factIds[0]) : undefined;
  };
  const body: string[] = [];
  for (const section of draft.sections) {
    if (section.heading === "Header") {
      const byId = (id: string) => section.entries.find((entry) => factFor(entry.claimId)?.id === id)?.text;
      const name = byId("contact.name") ?? "";
      const details = section.entries.filter((entry) => factFor(entry.claimId)?.id !== "contact.name").map((entry) => escapeHtml(entry.text));
      body.push(`<header><h1>${escapeHtml(name)}</h1><p>${details.join(" &nbsp;|&nbsp; ")}</p></header>`);
      continue;
    }
    body.push(`<section><h2>${escapeHtml(section.heading)}</h2>`);
    if (section.heading === "Technical Skills") {
      body.push("<ul class=\"skills\">");
      for (const entry of section.entries) body.push(`<li data-claim="${entry.claimId}"><strong>${escapeHtml(entry.title ?? "")}:</strong> ${escapeHtml(entry.text)}</li>`);
      body.push("</ul>");
    } else if (section.heading === "Education") {
      for (const entry of section.entries) {
        const fact = factFor(entry.claimId);
        if (fact?.title) {
          const [school, degree, dates] = fact.title.split(" | ");
          body.push(`<div class="row" data-claim="${entry.claimId}"><span><strong>${escapeHtml(school ?? "")}</strong> — ${escapeHtml(degree ?? "")}</span><span>${escapeHtml(dates ?? "")}</span></div>`);
        } else body.push(`<p class="note" data-claim="${entry.claimId}">${escapeHtml(entry.text)}</p>`);
      }
    } else {
      // Group bullets under their role/project heading, keeping the draft's order.
      const groups: Array<{ title: string; bullets: typeof section.entries }> = [];
      for (const entry of section.entries) {
        const title = entry.title ?? "";
        const group = groups.find((item) => item.title === title) ?? (groups.push({ title, bullets: [] }), groups[groups.length - 1]);
        group.bullets.push(entry);
      }
      for (const group of groups) {
        const parts = group.title.split(" | ");
        const dates = parts.length > 1 ? parts.pop() : "";
        body.push(`<div class="row"><span><strong>${escapeHtml(parts[0] ?? "")}</strong>${parts.length > 1 ? ` — ${escapeHtml(parts.slice(1).join(" | "))}` : ""}</span><span>${escapeHtml(dates ?? "")}</span></div><ul>`);
        for (const bullet of group.bullets) body.push(`<li data-claim="${bullet.claimId}">${escapeHtml(bullet.text)}</li>`);
        body.push("</ul>");
      }
    }
    body.push("</section>");
  }
  return `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><title>${escapeHtml(draft.title)}</title>
<style>
  @page { size: Letter; margin: 0; }
  html, body { margin: 0; padding: 0; }
  body { font-family: "Helvetica Neue", Arial, sans-serif; color: #111; }
  .page { box-sizing: border-box; width: 816px; padding: 40px 52px; font-size: 13px; line-height: 1.35; }
  header { text-align: center; margin-bottom: 8px; }
  h1 { font-size: 24px; margin: 0 0 2px; letter-spacing: 0.5px; }
  header p { margin: 0; font-size: 12px; }
  h2 { font-size: 13.5px; text-transform: uppercase; letter-spacing: 0.8px; border-bottom: 1px solid #333; margin: 10px 0 4px; padding-bottom: 1px; }
  .row { display: flex; justify-content: space-between; gap: 12px; margin-top: 4px; }
  ul { margin: 2px 0 0; padding-left: 18px; }
  ul.skills { list-style: none; padding-left: 0; }
  li { margin: 1px 0; }
  .note { margin: 2px 0 0; }
</style></head>
<body><main class="page" id="resume">${body.join("\n")}</main></body></html>
`;
}
