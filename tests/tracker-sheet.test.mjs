import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { deflateRawSync } from "node:zlib";
import { readXlsx } from "../dist/cli/xlsx.js";
import { findInTracker, openLeads, rowsAsTsv, trackerSheetFromValues } from "../dist/domain/tracker.js";

/** Builds a zip (deflated entries, no CRC check needed by the reader). */
function zip(files) {
  const locals = [], centrals = []; let offset = 0;
  for (const [name, text] of Object.entries(files)) {
    const nameBuf = Buffer.from(name), data = deflateRawSync(Buffer.from(text));
    const local = Buffer.alloc(30); local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(8, 8); local.writeUInt32LE(data.length, 18); local.writeUInt16LE(nameBuf.length, 26);
    const central = Buffer.alloc(46); central.writeUInt32LE(0x02014b50, 0); central.writeUInt16LE(8, 10); central.writeUInt32LE(data.length, 20); central.writeUInt16LE(nameBuf.length, 28); central.writeUInt32LE(offset, 42);
    locals.push(local, nameBuf, data); centrals.push(central, nameBuf); offset += 30 + nameBuf.length + data.length;
  }
  const dir = Buffer.concat(centrals), end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(Object.keys(files).length, 10); end.writeUInt32LE(dir.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, dir, end]);
}

test("readXlsx reads shared strings, inline strings, numbers and gaps by sheet name", () => {
  const path = join(mkdtempSync(join(tmpdir(), "xlsx-")), "t.xlsx");
  writeFileSync(path, zip({
    "xl/workbook.xml": `<workbook><sheets><sheet name="Job Leads" sheetId="1" r:id="rId1"/></sheets></workbook>`,
    "xl/_rels/workbook.xml.rels": `<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>`,
    "xl/sharedStrings.xml": `<sst><si><t>Company</t></si><si><t>Role</t></si><si><r><t>Acme </t></r><r><t>&amp; Co</t></r></si></sst>`,
    "xl/worksheets/sheet1.xml": `<worksheet><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c></row><row r="3"><c r="A3" t="s"><v>2</v></c><c r="C3"><v>42</v></c><c r="B3" t="inlineStr"><is><t>Dev Intern</t></is></c></row></sheetData></worksheet>`,
  }));
  const sheets = readXlsx(path);
  assert.deepEqual(sheets["Job Leads"][0], ["Company", "Role"]);
  assert.deepEqual(sheets["Job Leads"][1], []);
  assert.deepEqual(sheets["Job Leads"][2], ["Acme & Co", "Dev Intern", "42"]);
});

const atsKey = (url) => /gh_jid=(\d+)/.exec(url)?.[1] ?? /greenhouse\.io\/[^/]+\/jobs\/(\d+)/.exec(url)?.[1];
const snapshot = {
  spreadsheetId: "x", spreadsheetTitle: "x", readAt: "",
  sheets: [
    trackerSheetFromValues("Applications", [["Company", "Role", "Status", "Link"], ["AlayaCare", "Intern, Fullstack Developer", "Rejected", "https://alayacare.com/open-positions/?gh_jid=8811336002"]]),
    trackerSheetFromValues("Job Leads", [["Company", "Role", "Status", "Link"],
      ["AlayaCare", "Intern, Fullstack Developer", "New", "https://alayacare.com/open-positions/?gh_jid=8811336002"],
      ["Steel", "Software Engineer Intern", "Apply Soon", "https://jobs.ashbyhq.com/steel/1"],
      ["Old Co", "Intern", "Closed", "https://example.com/1"]]),
  ],
};

test("the same job behind two different links counts as already applied", () => {
  const posting = { company: "AlayaCare Inc", role: "Fullstack Intern", url: "https://job-boards.greenhouse.io/alayacare/jobs/8811336002" };
  assert.equal(findInTracker(snapshot, posting, atsKey, ["Applications"])?.sheet, "Applications");
  assert.equal(findInTracker(snapshot, { ...posting, url: "https://job-boards.greenhouse.io/alayacare/jobs/1" }, atsKey, ["Applications"]), undefined);
});

test("open leads exclude closed rows and rows already in Applications", () => {
  assert.deepEqual(openLeads(snapshot, atsKey).map((row) => row.values.Company), ["Steel"]);
});

test("paste rows follow the sheet's column order and stay on one line", () => {
  assert.equal(rowsAsTsv(["Company", "Role", "Notes"], [{ Role: "Intern", Company: "Acme", Notes: "a\tb\nc" }]), "Acme\tIntern\ta b c");
});
