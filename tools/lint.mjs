import { readFileSync, readdirSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const sourceRoot = resolve(root, "src");
const files = [];
function walk(directory) { for (const entry of readdirSync(directory, { withFileTypes: true })) { const full = join(directory, entry.name); if (entry.isDirectory()) walk(full); else if (entry.name.endsWith(".ts")) files.push(full); } }
walk(sourceRoot);

// Files allowed to make network requests, and why.
const NETWORK_ALLOWED = new Set([
  "src/extension/sheets-client.ts", // read-only Google Sheets tracker
  "src/cli/ats.ts", // employers' public job-board APIs (Greenhouse, Lever, Ashby)
]);
// Intern Insider's Terms of Service prohibit automated access. Only the policy module may name it,
// and that module may not touch the network or a browser.
const INTERN_INSIDER_POLICY = "src/cli/source-policy.ts";

const errors = [];
for (const file of files) {
  const path = relative(root, file).replaceAll("\\", "/");
  const text = readFileSync(file, "utf8");
  if (/XMLHttpRequest/.test(text)) errors.push(`${path}: XHR is not allowed`);
  if (/\bfetch\s*\(/.test(text) && !NETWORK_ALLOWED.has(path)) errors.push(`${path}: network access is limited to ${[...NETWORK_ALLOWED].join(", ")}`);
  if (/intern\s*insider|interninsider/i.test(text) && path !== INTERN_INSIDER_POLICY) errors.push(`${path}: only ${INTERN_INSIDER_POLICY} may reference Intern Insider (no automated access)`);
  if (path === INTERN_INSIDER_POLICY && /\bfetch\s*\(|\.goto\s*\(|launchBrowser|from "\.\/browser/.test(text)) errors.push(`${path}: the source policy must not access the network or a browser`);
  if (path.startsWith("src/domain/") && /from\s+"node:/.test(text)) errors.push(`${path}: domain code is shared with the browser extension and must not import Node built-ins`);
}
if (errors.length > 0) { console.error(errors.join("\n")); process.exit(1); }
console.log(`Lint passed for ${files.length} TypeScript source files.`);
