export const KNOWN_TECHNOLOGIES = [
  "Apache ECharts", "scikit-learn", "TypeScript", "JavaScript", "Python", "Java", "Bash", "HTML", "CSS",
  "Pandas", "NumPy", "XGBoost", "LightGBM", "TF-IDF", "Salesforce", "GitHub", "Git", "Linux", "Jira", "Confluence",
  "Rust", "Kubernetes", "Terraform", "Docker", "PostgreSQL", "React", "Node.js", "GraphQL", "Playwright", "Cypress",
  "PyTorch", "TensorFlow", "SQL", "AWS", "Azure", "GCP", "Go",
  "C++", "C#", "Kotlin", "Swift", "Scala", "Ruby", "Rails", "Django", "Flask", "Angular", "Vue", "Next.js",
  "Jest", "Webpack", "Babel", "Sass", "Selenium", "WebDriver", "Spark", "Kafka", "Airflow", "Snowflake",
  "Redis", "MongoDB", "MySQL", "Tableau", "Power BI", "Excel", "R"
] as const;

/** Names that are also ordinary English words ("everyone can excel") only count with exact casing. */
const CASE_SENSITIVE = new Set(["Excel", "Spark", "Swift", "Rails", "Ruby", "Go", "R"]);

const ESCAPE = /[.*+?^${}()|[\]\\]/g;

// Short or symbol-heavy names ("Go", "R", "C#") are also everyday words or letters, so they only
// count when written with exact casing and in a list-like context ("Python, Go, or Rust").
function termPattern(term: string): RegExp {
  const escaped = term.replace(ESCAPE, "\\$&");
  if (term.length <= 2) {
    const delimiter = String.raw`(?:,|/|\(|\)|;|:|\band\b|\bor\b)`;
    return new RegExp(String.raw`(?:${delimiter}\s*${escaped}(?![A-Za-z0-9#+])|(?<![A-Za-z0-9])${escaped}(?![A-Za-z0-9#+])\s*${delimiter})`);
  }
  return new RegExp(String.raw`(?<![A-Za-z0-9])${escaped}(?![A-Za-z0-9+#])`, CASE_SENSITIVE.has(term) ? "" : "i");
}

export function normalizeTechnology(value: string): string {
  return value.trim().toLowerCase().replace(/[.\-\s]+/g, "");
}

export function extractMentionedTechnologies(text: string): string[] {
  return KNOWN_TECHNOLOGIES.filter((term) => termPattern(term).test(text));
}

export function technologySet(values: string[]): Set<string> {
  return new Set(values.map(normalizeTechnology));
}
