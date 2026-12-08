import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { emptyLedger, type Ledger } from "../domain/application-ledger.js";
import type { ApplicantProfile } from "../domain/answers.js";
import type { CandidatePreferences } from "../domain/matching.js";

/** Repository root (dist/cli/ → ../../). */
export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
/** Everything personal lives under data/local/, which is git-ignored. Override with ASSIST_DATA_DIR. */
export const DATA = resolve(process.env.ASSIST_DATA_DIR ?? join(ROOT, "data/local"));
export const JOBS = join(DATA, "jobs");

export function jobDir(jobKey: string): string { return join(JOBS, jobKey); }

export function readJson<T>(path: string): T { return JSON.parse(readFileSync(path, "utf8")) as T; }
export function writeJson(path: string, value: unknown): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`);
}
export function writeText(path: string, value: string): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, value);
}

export function sha256(data: string | Buffer): string { return createHash("sha256").update(data).digest("hex"); }

function loadLocalConfig<T>(name: string): T {
  const path = join(DATA, name);
  if (!existsSync(path)) {
    throw new Error(`Missing ${path}. Copy config/${name.replace(".json", ".example.json")} there and fill it in (see README → Setup).`);
  }
  return readJson<T>(path);
}

export function loadPreferences(): CandidatePreferences { return loadLocalConfig<CandidatePreferences>("preferences.json"); }
export function loadProfile(): ApplicantProfile { return loadLocalConfig<ApplicantProfile>("profile.json"); }

const LEDGER = () => join(DATA, "ledger.json");
export function loadLedger(): Ledger { return existsSync(LEDGER()) ? readJson<Ledger>(LEDGER()) : emptyLedger(); }
export function saveLedger(ledger: Ledger): void { writeJson(LEDGER(), ledger); }

export function listJobKeys(): string[] {
  if (!existsSync(JOBS)) return [];
  return readdirSync(JOBS, { withFileTypes: true }).filter((entry) => entry.isDirectory() && existsSync(join(JOBS, entry.name, "posting.json"))).map((entry) => entry.name).sort();
}
