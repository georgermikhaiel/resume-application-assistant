import { createRequire } from "node:module";
import { writeFileSync } from "node:fs";
import type { PlannedAnswer } from "../domain/answers.js";
import type { PreviewMetrics } from "../domain/one-page-validation.js";

/* Minimal structural types for the parts of Playwright used here, so the package stays optional. */
interface Locator {
  count(): Promise<number>; first(): Locator; click(options?: { timeout?: number }): Promise<void>; fill(value: string, options?: { timeout?: number }): Promise<void>;
  pressSequentially(text: string, options?: { delay?: number }): Promise<void>; setInputFiles(path: string): Promise<void>;
  evaluate<R>(fn: (element: any) => R): Promise<R>; waitFor(options?: { state?: string; timeout?: number }): Promise<void>; isVisible(): Promise<boolean>;
  selectOption(option: { label: string }): Promise<unknown>; press(key: string): Promise<void>; filter(options: { hasText: string | RegExp }): Locator;
  nth(index: number): Locator; locator(selector: string): Locator; check(options?: { force?: boolean; timeout?: number }): Promise<void>; isChecked(): Promise<boolean>;
}
interface Page {
  goto(url: string, options?: object): Promise<unknown>; setContent(html: string, options?: object): Promise<void>; locator(selector: string): Locator;
  evaluate<R>(fn: () => R): Promise<R>; pdf(options: object): Promise<Buffer>; screenshot(options: object): Promise<Buffer>; url(): string;
  waitForTimeout(ms: number): Promise<void>; getByRole(role: string, options?: object): Locator; waitForLoadState(state?: string, options?: object): Promise<void>;
  on(event: "request", handler: (request: { method(): string; url(): string }) => void): void;
  route(url: string | RegExp, handler: (route: { abort(): Promise<void>; continue(): Promise<void>; request(): { url(): string } }) => Promise<void>): Promise<void>;
}
interface Browser { newPage(options?: object): Promise<Page>; close(): Promise<void> }

export async function launchBrowser(): Promise<Browser> {
  let playwright: { chromium: { launch(options?: object): Promise<Browser> } };
  try {
    playwright = createRequire(import.meta.url)("playwright");
  } catch {
    throw new Error("Playwright is not installed. Run: npm install --no-save playwright && npx playwright install chromium");
  }
  const executablePath = process.env.PLAYWRIGHT_CHROMIUM_PATH;
  return playwright.chromium.launch({ headless: process.env.ASSIST_HEADED !== "1", ...(executablePath ? { executablePath } : {}) });
}

/** Renders the résumé, measures the layout the one-page gate needs, and writes the PDF. */
export async function renderPdf(html: string, pdfPath: string): Promise<{ metrics: PreviewMetrics; pdfPages: number }> {
  const browser = await launchBrowser();
  try {
    const page = await browser.newPage({ viewport: { width: 816, height: 1056 } });
    await page.setContent(html, { waitUntil: "load" });
    const metrics = await page.evaluate(() => {
      const root = document.getElementById("resume") as HTMLElement;
      const all = Array.from(root.querySelectorAll<HTMLElement>("*"));
      const fontSizes = all.filter((element) => (element.textContent ?? "").trim()).map((element) => parseFloat(getComputedStyle(element).fontSize));
      const hidden = all.filter((element) => { const style = getComputedStyle(element); return (element.textContent ?? "").trim() && (style.display === "none" || style.visibility === "hidden" || style.opacity === "0"); }).length;
      return { pageWidthPx: 816, pageHeightPx: 1056, contentHeightPx: root.scrollHeight, minFontSizePx: Math.min(...fontSizes), columnCount: parseInt(getComputedStyle(root).columnCount, 10) || 1, textLength: (root.innerText ?? "").trim().length, hiddenElementCount: hidden };
    });
    const pdf = await page.pdf({ format: "Letter", printBackground: true, margin: { top: "0", right: "0", bottom: "0", left: "0" } });
    writeFileSync(pdfPath, pdf);
    const pdfPages = (pdf.toString("latin1").match(/\/Type\s*\/Page(?![a-z])/g) ?? []).length;
    return { metrics, pdfPages };
  } finally { await browser.close(); }
}

export interface FieldResult { name: string; label: string; status: "filled" | "not-found" | "failed" | "skipped"; detail?: string }
export interface FillReport {
  url: string; finalUrl: string; fields: FieldResult[]; captchaDetected: boolean; submitButtonFound: boolean;
  /** Every non-GET request the page sent while the assistant was filling (before any submit click). */
  outgoingRequests: string[];
  screenshot: string; submitted?: { outcome: "confirmed" | "unclear"; detail: string; confirmationText?: string; screenshot: string };
}

const CONFIRMATION = /thank you for (applying|your application|your interest)|application (has been |was )?(submitted|received)|we('|’)ve received your application|successfully submitted/i;

function byId(page: Page, id: string): Locator { return page.locator(`[id="${id.replace(/"/g, "\\\"")}"]`); }

async function chooseFromCombobox(page: Page, input: Locator, label: string): Promise<{ clicked: string; shown?: string }> {
  await input.click();
  await input.fill("").catch(() => undefined);
  await input.pressSequentially(label.slice(0, 40), { delay: 10 });
  const option = page.getByRole("option").filter({ hasText: label.slice(0, 40) }).first();
  await option.waitFor({ state: "visible", timeout: 8000 });
  const clicked = (await option.evaluate((node: HTMLElement) => node.innerText)).trim();
  await option.click();
  await page.waitForTimeout(150);
  // Read back what the widget now shows, so the report states what is really selected.
  const shown = await input.evaluate((element: HTMLElement) => {
    const shell = (element.closest(".select-shell") ?? element.closest(".select__control")?.parentElement) as HTMLElement | null;
    const values = shell ? Array.from(shell.querySelectorAll<HTMLElement>("[class*='single-value'], [class*='multi-value__label']")).map((node) => node.innerText.trim()) : [];
    return values.join(" | ") || undefined;
  });
  return { clicked, shown };
}

const norm = (text: string) => text.replace(/\s+/g, " ").trim().toLowerCase();

/** Clicks the radio/checkbox among `inputs` whose value or label text is `wanted`; true once it is checked. */
async function chooseInput(inputs: Locator, wanted: string): Promise<boolean> {
  const count = await inputs.count();
  for (let index = 0; index < count; index += 1) {
    const input = inputs.nth(index);
    const text = await input.evaluate((element: HTMLInputElement) => `${element.value}\u0000${(element.labels?.[0]?.innerText ?? element.closest("label")?.innerText ?? element.parentElement?.innerText ?? "")}`);
    const [value, label] = text.split("\u0000");
    if (norm(value) === norm(wanted) || norm(label) === norm(wanted)) {
      const target = await input.evaluate((element: HTMLInputElement) => Boolean(element.labels?.[0] ?? element.closest("label")));
      if (target) await input.evaluate((element: HTMLInputElement) => ((element.labels?.[0] ?? element.closest("label")) as HTMLElement).click());
      else await input.check({ force: true, timeout: 5000 });
      return input.isChecked();
    }
  }
  return false;
}

/** Lever and Ashby forms: the question says where its control is and what kind of widget it is. */
async function fillWidget(page: Page, answer: PlannedAnswer, value: string, result: (status: FieldResult["status"], detail?: string) => FieldResult): Promise<FieldResult> {
  const target = page.locator(answer.selector as string);
  if ((await target.count()) === 0) return result("not-found", `Nothing matches ${answer.selector}`);
  const first = target.first();
  switch (answer.widget) {
    case "file": {
      const input = (await first.evaluate((element: HTMLElement) => element.tagName === "INPUT")) ? first : first.locator("input[type=file]").first();
      await input.setInputFiles(value);
      await page.waitForTimeout(3000);
      const fileName = value.split("/").pop() as string;
      const shown = await page.evaluate(() => document.body.innerText);
      return shown.includes(fileName) || shown.includes(fileName.replace(/\.pdf$/, "")) ? result("filled", fileName) : result("failed", `${fileName} is not shown on the form after attaching (the upload may have failed).`);
    }
    case "select": await first.selectOption({ label: value }); return result("filled", value);
    case "radio": case "checkbox": return (await chooseInput(target, value)) ? result("filled", value) : result("failed", `No option "${value}" could be selected.`);
    case "yes-no-buttons": {
      const button = first.locator("button").filter({ hasText: new RegExp(`^\\s*${value === "Yes" ? "Yes" : "No"}\\s*$`) }).first();
      if ((await button.count()) === 0) return result("not-found", `No "${value}" button in ${answer.selector}`);
      await button.click();
      await page.waitForTimeout(200);
      const checked = await first.locator("input[type=checkbox]").first().isChecked().catch(() => undefined);
      return checked === undefined || checked === (value === "Yes") ? result("filled", value) : result("failed", `Clicked "${value}" but the field did not change.`);
    }
    case "choice": {
      const inputs = first.locator("input[type=radio], input[type=checkbox]");
      if ((await inputs.count()) > 0) return (await chooseInput(inputs, value)) ? result("filled", value) : result("failed", `No option "${value}" could be selected.`);
      const box = first.locator("input[role=combobox], input").first();
      const { clicked } = await chooseFromCombobox(page, box, value);
      return norm(clicked).includes(norm(value).slice(0, 25)) ? result("filled", clicked) : result("failed", `Chose "${clicked}" for "${value}"`);
    }
    case "combobox": {
      const box = (await first.evaluate((element: HTMLElement) => element.tagName === "INPUT")) ? first : first.locator("input[role=combobox], input").first();
      const typed = value.split(",")[0].trim();
      const { clicked } = await chooseFromCombobox(page, box, typed);
      return result("filled", clicked);
    }
    default: {
      const input = (await first.evaluate((element: HTMLElement) => ["INPUT", "TEXTAREA"].includes(element.tagName))) ? first : first.locator("input, textarea").first();
      await input.fill(value);
      if (/date/i.test((await input.evaluate((element: HTMLInputElement) => element.placeholder || "")) ?? "")) await input.press("Enter").catch(() => undefined);
      await page.waitForTimeout(150);
      const shown = await input.evaluate((element: HTMLInputElement) => element.value);
      // Number inputs drop formatting; compare digits for those, the exact text otherwise.
      const same = norm(shown) === norm(value) || (shown.replace(/\D/g, "") !== "" && shown.replace(/\D/g, "") === value.replace(/\D/g, ""));
      return same ? result("filled", value) : result("failed", `Typed "${value}" but the field shows "${shown}".`);
    }
  }
}

async function fillField(page: Page, answer: PlannedAnswer): Promise<FieldResult> {
  const result = (status: FieldResult["status"], detail?: string): FieldResult => ({ name: answer.name, label: answer.label, status, detail });
  if (answer.status !== "answered" || answer.value === undefined) return result("skipped", answer.status);
  if (answer.selector) {
    try { return await fillWidget(page, answer, answer.value, result); } catch (error) { return result("failed", error instanceof Error ? error.message.split("\n")[0] : String(error)); }
  }
  const id = answer.name === "location" ? "candidate-location" : answer.name;
  let element = byId(page, id);
  if ((await element.count()) === 0 && answer.kind === "file") element = page.locator("input[type=file]").first();
  if ((await element.count()) === 0) return result("not-found", `No element with id ${id}`);
  try {
    const tag = await element.first().evaluate((node: HTMLElement) => node.tagName.toLowerCase());
    if (answer.kind === "file") {
      await element.first().setInputFiles(answer.value);
      await page.waitForTimeout(3000);
      const fileName = answer.value.split("/").pop() as string;
      const shown = await page.evaluate(() => document.body.innerText);
      return shown.includes(fileName) ? result("filled", fileName) : result("failed", `${fileName} is not shown on the form after attaching (the upload may have failed).`);
    }
    if (tag === "select") { await element.first().selectOption({ label: answer.value }); return result("filled", answer.value); }
    if (answer.kind === "single-select" || answer.kind === "multi-select" || answer.name === "location") {
      // Location autocompletes offer "City, Province, Country"; type and match on the city alone.
      const typed = answer.name === "location" ? answer.value.split(",")[0].trim() : answer.value;
      const { clicked, shown } = await chooseFromCombobox(page, element.first(), typed);
      // Some widgets display an abbreviation once chosen (a phone-country picker shows "+1" for "Canada+1"),
      // so the shown value must be a non-empty part of the option that was clicked, which itself contains the answer.
      const ok = Boolean(shown) && clicked.toLowerCase().includes(typed.slice(0, 25).toLowerCase()) && clicked.toLowerCase().includes((shown as string).toLowerCase());
      return result(ok ? "filled" : "failed", ok ? `${clicked}${shown !== clicked ? ` (shows "${shown}")` : ""}` : `Widget shows "${shown ?? ""}" after choosing "${clicked}"`);
    }
    await element.first().fill(answer.value);
    return result("filled", answer.value);
  } catch (error) {
    return result("failed", error instanceof Error ? error.message.split("\n")[0] : String(error));
  }
}

/**
 * Opens the employer's application form, fills every answered field, attaches the résumé and takes a
 * full-page screenshot. With `submit: false` (the default) it never clicks the submit button.
 * With `submit: true` it clicks only if every required field filled, and `onBeforeSubmitClick` has run
 * (the caller records "submitting" in the ledger there).
 */
export async function fillApplication(options: { url: string; answers: PlannedAnswer[]; extra: PlannedAnswer[]; screenshotPath: string; submit?: boolean; attachFiles?: boolean; onBeforeSubmitClick?: () => void }): Promise<FillReport> {
  const browser = await launchBrowser();
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 1600 } });
    const outgoingRequests: string[] = [];
    page.on("request", (request) => {
      if (request.method() === "GET" || request.method() === "OPTIONS") return;
      const url = new URL(request.url());
      const operation = url.searchParams.get("op");
      outgoingRequests.push(`${request.method()} ${url.host}${url.pathname}${operation ? ` (${operation})` : ""}`);
    });
    const blocked: string[] = [];
    if (!options.submit) {
      // Some forms save each answer to the employer's system as it is typed (Ashby: ApiSetFormValue).
      // A dry run must not send anything, so those saves are blocked; the page still shows what was typed.
      await page.route(/non-user-graphql\?op=ApiSetFormValue/, async (route) => { blocked.push(new URL(route.request().url()).searchParams.get("op") ?? "save"); await route.abort(); });
    }
    await page.goto(options.url, { waitUntil: "networkidle", timeout: 60000 });
    const fields: FieldResult[] = [];
    // Attaching a file on many ATS forms uploads it to the employer's storage immediately, so dry runs
    // leave files out unless asked; submission always attaches.
    const attach = options.submit || options.attachFiles;
    for (const answer of [...options.extra, ...options.answers]) {
      if (answer.kind === "file" && !attach) { fields.push({ name: answer.name, label: answer.label, status: "skipped", detail: "Not attached in the dry run: attaching uploads the file to the employer's storage. Attached at submit, or use --attach." }); continue; }
      fields.push(await fillField(page, answer));
    }
    const captchaDetected = await page.evaluate(() => Boolean(document.querySelector("iframe[src*='recaptcha'], iframe[src*='hcaptcha'], iframe[src*='turnstile'], script[src*='recaptcha'], script[src*='hcaptcha'], script[src*='turnstile'], .g-recaptcha, .h-captcha, .cf-turnstile")));
    const named = page.locator("button:has-text('Submit application'), button:has-text('Submit Application'), #btn-submit");
    const submitButton = ((await named.count()) > 0 ? named : page.locator("button[type=submit], input[type=submit]")).first();
    const submitButtonFound = (await submitButton.count()) > 0;
    writeFileSync(options.screenshotPath, await page.screenshot({ fullPage: true }));
    const report: FillReport = { url: options.url, finalUrl: page.url(), fields, captchaDetected, submitButtonFound, outgoingRequests: outgoingRequests.map((request) => blocked.length && /ApiSetFormValue/.test(request) ? `${request} [blocked, not sent]` : request), screenshot: options.screenshotPath };
    if (!options.submit) return report;

    const requiredProblems = fields.filter((field) => field.status !== "filled" && options.answers.concat(options.extra).find((answer) => answer.name === field.name)?.required);
    if (requiredProblems.length > 0) throw new SubmitNotAttempted(`Required fields not filled: ${requiredProblems.map((field) => field.label).join("; ")}`, report);
    if (!submitButtonFound) throw new SubmitNotAttempted("No submit button found on the form.", report);

    options.onBeforeSubmitClick?.();
    const before = page.url();
    await submitButton.click();
    let outcome: "confirmed" | "unclear" = "unclear";
    let detail = "No confirmation message or confirmation page appeared within 30 seconds.";
    let confirmationText: string | undefined;
    // Headed on the candidate's own machine, a human check (emailed code, CAPTCHA) is theirs to complete in the
    // visible window; wait for them instead of stopping. Headless, those checks end the attempt.
    const headed = process.env.ASSIST_HEADED === "1";
    const humanCheckSeen = { value: false };
    const limit = () => (headed && humanCheckSeen.value ? 10 * 60000 : 30000);
    for (let waited = 0; waited < limit(); waited += 1000) {
      await page.waitForTimeout(1000);
      const text = await page.evaluate(() => document.body.innerText);
      const match = CONFIRMATION.exec(text);
      if (match || /confirmation|thank/i.test(page.url())) {
        outcome = "confirmed";
        const index = match ? match.index : 0;
        confirmationText = text.slice(Math.max(0, index - 80), index + 300).trim();
        detail = `Confirmation shown at ${page.url()}`;
        break;
      }
      // Greenhouse's "confirm you're a human" step: an emailed code must be typed before the application is
      // sent. That is a check for a person, so the assistant stops here and the candidate finishes by hand.
      const codeStep = /verification code was sent|enter the \d+-character code|security code/i.test(text);
      const challenge = await page.evaluate(() => Boolean(document.querySelector("iframe[src*='recaptcha/api2/bframe'], iframe[title*='challenge']")));
      if (codeStep || challenge) {
        if (headed) {
          if (!humanCheckSeen.value) console.log(codeStep ? "\n>>> The employer emailed you a security code. Type it into the browser window and click Submit. Waiting up to 10 minutes…" : "\n>>> A CAPTCHA appeared. Complete it in the browser window and click Submit if needed. Waiting up to 10 minutes…");
          humanCheckSeen.value = true;
          continue;
        }
        detail = codeStep
          ? "The employer asked for an emailed security code to confirm a human is applying. The application was NOT sent; the assistant does not complete human checks. Finish it in your own browser, or run with ASSIST_HEADED=1 on your computer and type the code yourself."
          : "A CAPTCHA challenge appeared after clicking submit. The assistant does not solve CAPTCHAs; finish this one in your own browser, or run with ASSIST_HEADED=1 on your computer.";
        break;
      }
      const errors = await page.evaluate(() => Array.from(document.querySelectorAll("[class*='error'], [role=alert]")).map((node) => (node as HTMLElement).innerText.trim()).filter(Boolean).slice(0, 5));
      if (errors.length > 0 && waited >= 3000 && page.url() === before && !humanCheckSeen.value) { detail = `The form showed messages after submit: ${errors.join(" | ")}`; break; }
    }
    const afterShot = options.screenshotPath.replace(/\.png$/, "-after-submit.png");
    writeFileSync(afterShot, await page.screenshot({ fullPage: true }));
    report.submitted = { outcome, detail, confirmationText, screenshot: afterShot };
    report.finalUrl = page.url();
    return report;
  } finally { await browser.close(); }
}

export class SubmitNotAttempted extends Error {
  constructor(message: string, readonly report: FillReport) { super(message); }
}
