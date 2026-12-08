# Intern Insider — what it supports (checked 2026-12-08)

Checked directly against `https://interninsider.me` (terms, privacy policy, `robots.txt`, `llms.txt`) and the
Claude connector registry. Re-check before changing how the assistant connects.

| Question | Finding |
|---|---|
| Public API / developer docs | None found. `/developers` → 404; `/api` is disallowed in `robots.txt`. |
| MCP / Claude connector | None in the connector registry. |
| Data export | Only a contact-finder export "through features we expressly provide". No job or tracker export. |
| Integrations | Inbound only: you can connect third-party services to *import* profile data into Intern Insider. |
| AI résumé builder | Exists inside the product (AI résumé + cover-letter builders). No external integration. |
| Browser extension / autofiller | Its own extension and application autofiller; you review and submit. |
| Automated access | **Prohibited.** Terms, "Use of Platform": users agree not to "access or attempt to access the Platform through automated queries including scrapers, spiders, robots, crawlers, indexing tools, or other automated tools for the purposes of obtaining information from the Platform in an automated manner". Paid "unlimited" access "remains subject to the Use of Platform restrictions, including those against scraping, unauthorized automation". |
| `robots.txt` | Public pages allowed for crawlers, but `/dashboard/`, `/api`, `/profile`, `/signin`, `/internships/*/apply`, `/companies/*/apply` disallowed. |
| Where you apply | On the employer's site. Terms: "Opening an external application link or recording a job in your tracker is not confirmation that an application was submitted or received." Reading postings is free; applying needs a free account. |

## Decision

The assistant does not access Intern Insider in any automated way: no fetching, no browser automation,
not even of public listing pages. The candidate uses Intern Insider by hand (search, alerts, its tracker)
and hands the assistant either the employer posting link behind the listing's "Apply" button or the
posting text. The assistant reads employer postings from the employers' public job-board APIs
(Greenhouse, Lever, Ashby), which are published for third-party display.

Enforcement: `src/cli/source-policy.ts` refuses Intern Insider URLs; `tools/lint.mjs` allows no other
source file to reference the domain and forbids network or browser code in the policy module;
`.claude/settings.json` denies Claude's own WebFetch on the domain.

If Intern Insider later publishes an API, export or connector, revisit this file first.
