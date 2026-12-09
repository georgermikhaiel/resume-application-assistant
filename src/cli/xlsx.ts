import { readFileSync } from "node:fs";
import { inflateRawSync } from "node:zlib";

/**
 * Minimal .xlsx reader (no dependency): returns each sheet's cell values as text rows. Enough for a
 * tracker spreadsheet exported from Google Sheets: shared strings, inline strings, numbers, booleans.
 * Formulas give their cached value. Dates stay as Sheets wrote them (text, or a serial number).
 */
export function readXlsx(path: string): Record<string, string[][]> {
  const files = unzip(readFileSync(path));
  const text = (name: string) => files.get(name)?.toString("utf8") ?? "";
  const shared = [...text("xl/sharedStrings.xml").matchAll(/<si>([\s\S]*?)<\/si>/g)].map((match) => runsText(match[1]));
  const rels = new Map([...text("xl/_rels/workbook.xml.rels").matchAll(/<Relationship\b[^>]*>/g)].map((match) => [attr(match[0], "Id"), attr(match[0], "Target")]));
  const sheets: Record<string, string[][]> = {};
  for (const match of text("xl/workbook.xml").matchAll(/<sheet\b[^>]*>/g)) {
    const name = decode(attr(match[0], "name"));
    const target = rels.get(attr(match[0], "r:id")) ?? "";
    const xml = text(target.startsWith("/") ? target.slice(1) : `xl/${target}`);
    const rows: string[][] = [];
    for (const row of xml.matchAll(/<row\b[^>]*?(?:\/>|>([\s\S]*?)<\/row>)/g)) {
      const rowIndex = Number(attr(row[0], "r")) - 1;
      const cells: string[] = [];
      for (const cell of (row[1] ?? "").matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
        const column = columnIndex(attr(`<c${cell[1]}>`, "r"));
        const type = attr(`<c${cell[1]}>`, "t");
        const body = cell[2] ?? "";
        const raw = /<v>([\s\S]*?)<\/v>/.exec(body)?.[1] ?? "";
        cells[column] = type === "s" ? shared[Number(raw)] ?? "" : type === "inlineStr" ? runsText(body) : type === "b" ? (raw === "1" ? "TRUE" : "FALSE") : decode(raw);
      }
      rows[rowIndex] = Array.from(cells, (value) => value ?? "");
    }
    sheets[name] = Array.from(rows, (row) => row ?? []);
  }
  return sheets;
}

function attr(tag: string, name: string): string {
  return new RegExp(`\\s${name.replace(":", "\\:")}="([^"]*)"`).exec(tag)?.[1] ?? "";
}
function decode(value: string): string {
  return value.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, "\"").replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_m, code: string) => String.fromCodePoint(Number(code))).replace(/&#x([0-9a-f]+);/gi, (_m, code: string) => String.fromCodePoint(parseInt(code, 16))).replace(/&amp;/g, "&");
}
function runsText(xml: string): string {
  return decode([...xml.replace(/<rPh\b[\s\S]*?<\/rPh>/g, "").matchAll(/<t\b[^>]*>([\s\S]*?)<\/t>/g)].map((match) => match[1]).join(""));
}
function columnIndex(ref: string): number {
  const letters = /^[A-Z]+/.exec(ref)?.[0] ?? "A";
  return [...letters].reduce((total, letter) => total * 26 + letter.charCodeAt(0) - 64, 0) - 1;
}

/** Reads a zip archive's files (stored or deflated) via its central directory. */
function unzip(buffer: Buffer): Map<string, Buffer> {
  let end = buffer.length - 22;
  while (end >= 0 && buffer.readUInt32LE(end) !== 0x06054b50) end -= 1;
  if (end < 0) throw new Error("Not an .xlsx file (no zip directory found).");
  const count = buffer.readUInt16LE(end + 10);
  let offset = buffer.readUInt32LE(end + 16);
  const files = new Map<string, Buffer>();
  for (let index = 0; index < count; index += 1) {
    const method = buffer.readUInt16LE(offset + 10);
    const compressedSize = buffer.readUInt32LE(offset + 20);
    const nameLength = buffer.readUInt16LE(offset + 28), extraLength = buffer.readUInt16LE(offset + 30), commentLength = buffer.readUInt16LE(offset + 32);
    const localOffset = buffer.readUInt32LE(offset + 42);
    const name = buffer.subarray(offset + 46, offset + 46 + nameLength).toString("utf8");
    const dataStart = localOffset + 30 + buffer.readUInt16LE(localOffset + 26) + buffer.readUInt16LE(localOffset + 28);
    const data = buffer.subarray(dataStart, dataStart + compressedSize);
    files.set(name, method === 0 ? data : inflateRawSync(data));
    offset += 46 + nameLength + extraLength + commentLength;
  }
  return files;
}
