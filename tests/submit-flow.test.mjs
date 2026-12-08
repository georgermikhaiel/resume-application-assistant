// End-to-end test of tailor → prepare → approve → submit against a LOCAL mock form.
// It never contacts a real employer. Skipped when Playwright is not installed.
import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { createRequire } from "node:module";
import { mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
let playwrightAvailable = true;
try { createRequire(import.meta.url)("playwright"); } catch { playwrightAvailable = false; }

test("guarded submission against a local mock form", { skip: !playwrightAvailable && "Playwright not installed", timeout: 240000 }, async () => {
  const html = readFileSync(join(root, "tests/fixtures/mock-ats-form.html"), "utf8");
  const clicks = { confirm: 0, silent: 0 };
  const server = createServer((request, response) => {
    if (request.method === "POST" && request.url.startsWith("/submitted")) { clicks[new URL(request.url, "http://x").searchParams.get("mode")] += 1; response.end("ok"); return; }
    response.setHeader("content-type", "text/html"); response.end(html);
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = server.address().port;
  const data = mkdtempSync(join(tmpdir(), "assist-test-"));
  // Async on purpose: the mock server lives in this process, so a blocking exec would starve it.
  const run = async (...args) => {
    try {
      const { stdout, stderr } = await promisify(execFile)(process.execPath, [join(root, "dist/cli/main.js"), ...args], { env: { ...process.env, ASSIST_DATA_DIR: data, NO_PROXY: "127.0.0.1,localhost", no_proxy: "127.0.0.1,localhost" } });
      return { code: 0, out: `${stdout}${stderr}` };
    } catch (error) { return { code: error.code, out: `${error.stdout}${error.stderr}` }; }
  };
  try {
    writeFileSync(join(data, "preferences.json"), readFileSync(join(root, "config/preferences.example.json")));
    writeFileSync(join(data, "profile.json"), JSON.stringify({
      contact: { firstName: "Test", lastName: "Candidate", email: "test@example.com", phone: "780-555-0100", city: "Edmonton", province: "AB", country: "Canada", postalCode: "A1A 1A1", linkedin: null, github: null, website: null },
      education: { school: "University", expectedGraduation: "2028-04", currentlyEnrolled: true, country: "Canada" }, savedAnswers: [],
    }));
    const questions = [
      { name: "first_name", label: "First Name", required: true, kind: "text", options: [] },
      { name: "last_name", label: "Last Name", required: true, kind: "text", options: [] },
      { name: "email", label: "Email", required: true, kind: "text", options: [] },
      { name: "phone", label: "Phone", required: true, kind: "text", options: [] },
      { name: "resume", label: "Resume/CV", required: true, kind: "file", options: [] },
      { name: "q_enrolled", label: "Are you currently attending a university in Canada?", required: true, kind: "single-select", options: [{ label: "Yes", value: "1" }, { label: "No", value: "0" }] },
      { name: "location", label: "Location", required: true, kind: "text", options: [] },
    ];
    for (const mode of ["confirm", "silent"]) {
      const key = `greenhouse-mock-${mode}`;
      mkdirSync(join(data, "jobs", key), { recursive: true });
      writeFileSync(join(data, "jobs", key, "posting.json"), JSON.stringify({
        id: key, company: `Mock ${mode}`, role: "Software Engineer Intern (Summer 2027)", location: "Toronto, Canada", term: "Summer 2027", deadline: "", posted: "2026-12-01",
        url: `http://127.0.0.1:${port}/posting/${mode}`, description: "Build web tools with TypeScript and JavaScript; automated testing.", source: "greenhouse",
        ats: { kind: "greenhouse", board: "mock", jobId: mode, applyUrl: `http://127.0.0.1:${port}/form?mode=${mode}` },
      }));
      writeFileSync(join(data, "jobs", key, "questions.json"), JSON.stringify(questions));
    }
    const key = "greenhouse-mock-confirm";
    const dir = join(data, "jobs", key);

    assert.match((await run("tailor", key)).out, /1 page\(s\), structural checks pass/);
    assert.match((await run("prepare", key)).out, /required: 0/);
    const hash = JSON.parse(readFileSync(join(dir, "package.json"), "utf8")).hash;

    // Not approved yet → refused, nothing clicked.
    let result = await run("submit", key);
    assert.equal(result.code, 3); assert.match(result.out, /not been approved/);

    // Approval must name the current package hash and carry the candidate's words.
    assert.match((await run("approve", key, "--hash", "0".repeat(64), "--statement", "yes")).out, /now [0-9a-f]{12}/);
    assert.match((await run("approve", key, "--hash", hash)).out, /Usage/);
    assert.match((await run("approve", key, "--hash", hash, "--statement", "I approve the Mock confirm application")).out, /Approved/);

    // Changing an answer after approval invalidates it.
    writeFileSync(join(dir, "answers.override.json"), JSON.stringify({ phone: "780-555-0199" }));
    result = await run("submit", key);
    assert.equal(result.code, 3); assert.match(result.out, /changed after approval/);
    rmSync(join(dir, "answers.override.json"));

    // Approved and unchanged → submitted once, confirmation recorded.
    result = await run("submit", key);
    assert.equal(result.code, 0, result.out); assert.match(result.out, /Submitted .*Thank you for applying/s);
    let ledger = JSON.parse(readFileSync(join(data, "ledger.json"), "utf8"));
    let entry = ledger.entries.find((item) => item.jobKey === key);
    assert.equal(entry.status, "submitted"); assert.match(entry.confirmation.text, /MOCK-42/);
    assert.ok(existsSync(join(dir, entry.attempts[0].evidence[1])), "after-submit screenshot is kept as evidence");

    // A second submit is refused before the browser opens.
    result = await run("submit", key);
    assert.equal(result.code, 3); assert.match(result.out, /Already submitted/);
    assert.equal(clicks.confirm, 1, "exactly one submit click reached the form");

    // A form that gives no confirmation → needs-review, and no automatic retry.
    const silent = "greenhouse-mock-silent";
    await run("tailor", silent); await run("prepare", silent);
    const silentHash = JSON.parse(readFileSync(join(data, "jobs", silent, "package.json"), "utf8")).hash;
    await run("approve", silent, "--hash", silentHash, "--statement", "approve silent");
    result = await run("submit", silent);
    assert.match(result.out, /Outcome unclear/);
    result = await run("submit", silent);
    assert.equal(result.code, 3); assert.match(result.out, /unclear outcome/);
    assert.equal(clicks.silent, 1);
    assert.match((await run("resolve", silent, "--not-submitted", "--note", "No email from employer")).out, /resolved/);
    ledger = JSON.parse(readFileSync(join(data, "ledger.json"), "utf8"));
    entry = ledger.entries.find((item) => item.jobKey === silent);
    assert.equal(entry.status, "prepared", "after resolving, a retry needs a fresh approval");
  } finally {
    server.close();
    rmSync(data, { recursive: true, force: true });
  }
});
