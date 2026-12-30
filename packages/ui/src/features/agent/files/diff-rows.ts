import type { FileChangeDiff } from "@omnibuddy/contracts";
import { diffWordsWithSpace } from "diff";

type Hunk = FileChangeDiff["hunks"][number];
type Offset = { row: number; oldLine: number; newLine: number; hunk: Hunk; line: number };
type Span = { start: number; end: number };
export type DiffRow = {
  row: number;
  marker: string;
  text: string;
  oldLine?: number;
  newLine?: number;
  spans?: Span[];
};

function header(hunk: Hunk) {
  const { oldStart, oldLines, newStart, newLines } = hunk;
  return "@@ -" + (oldLines ? oldStart : oldStart - 1) + "," + oldLines
    + " +" + (newLines ? newStart : newStart - 1) + "," + newLines + " @@";
}

// Keep a sparse line-number index. A jump deep into a large patch need not create
// a React node (or even a row object) for every preceding line.
export function indexDiff(hunks: Hunk[]) {
  const blocks: Offset[] = [];
  let count = 0, chars = 0, maxLine = 0;
  let splitNumbers = false;
  for (const hunk of hunks) {
    let oldLine = hunk.oldStart, newLine = hunk.newStart;
    blocks.push({ row: count++, oldLine, newLine, hunk, line: -1 });
    for (let i = 0; i < hunk.lines.length; i++) {
      if (i > 0 && i % 128 === 0) blocks.push({ row: count, oldLine, newLine, hunk, line: i });
      const line = hunk.lines[i];
      chars += line.length;
      // Only unchanged lines can need two different numbers.
      if (line[0] === " " && oldLine !== newLine) splitNumbers = true;
      if (line[0] !== "+" && line[0] !== "\\") oldLine++;
      if (line[0] !== "-" && line[0] !== "\\") newLine++;
      count++;
    }
    if (hunk.oldLines) maxLine = Math.max(maxLine, oldLine - 1);
    if (hunk.newLines) maxLine = Math.max(maxLine, newLine - 1);
  }

  function slice(start: number, end: number) {
    const rows: DiffRow[] = [];
    let left = 0, right = blocks.length;
    while (right - left > 1) {
      const mid = (left + right) >> 1;
      if (blocks[mid].row > start) right = mid;
      else left = mid;
    }
    for (let i = left; i < blocks.length && blocks[i].row < end; i++) {
      const block = blocks[i];
      let { row, oldLine, newLine, line } = block;
      if (line === -1) {
        if (row >= start) rows.push({ row, marker: "@", text: header(block.hunk) });
        row++;
        line++;
      }
      const stop = Math.min(end, blocks[i + 1]?.row ?? count);
      for (; row < stop; row++, line++) {
        const raw = block.hunk.lines[line];
        const marker = raw[0];
        const old = marker !== "+" && marker !== "\\" ? oldLine++ : undefined;
        const next = marker !== "-" && marker !== "\\" ? newLine++ : undefined;
        if (row >= start) rows.push({ row, marker, oldLine: old, newLine: next,
          text: marker === "\\" ? "文件末尾无换行" : raw.slice(1).replace(/\r$/, "") });
      }
    }
    return rows;
  }

  // Use the whole patch so scrolling through virtualized rows never shifts the code.
  const layout = { count, splitNumbers, numberWidth: String(maxLine).length + "ch" };
  if (count > 2000 || chars > 96 * 1024) return { ...layout, slice, before: undefined, after: undefined };
  const rows = slice(0, count);
  markReplacements(rows);
  // Separate sides so deleted strings and comments don't affect the new code's grammar.
  const before = rows.some((row) => row.marker === "-") ? rows.map((row) => row.oldLine ? row.text : "") : undefined;
  const after = rows.some((row) => row.newLine) ? rows.map((row) => row.newLine ? row.text : "") : undefined;
  return { ...layout, slice: (start: number, end: number) => rows.slice(start, end), before, after };
}

function markReplacements(rows: DiffRow[]) {
  for (let i = 0; i < rows.length;) {
    if (rows[i].marker !== "-") { i++; continue; }
    const removed: DiffRow[] = [], added: DiffRow[] = [];
    while (rows[i]?.marker === "-" || rows[i]?.marker === "\\") {
      if (rows[i].marker === "-") removed.push(rows[i]);
      i++;
    }
    while (rows[i]?.marker === "+" || rows[i]?.marker === "\\") {
      if (rows[i].marker === "+") added.push(rows[i]);
      i++;
    }
    if (!added.length) continue;
    const a = removed.map((row) => row.text).join("\n");
    const b = added.map((row) => row.text).join("\n");
    if (a.length + b.length > 8192) continue;
    const parts = diffWordsWithSpace(a, b, { maxEditLength: 128, timeout: 8 });
    if (!parts?.some((part) => !part.added && !part.removed && part.value.trim())) continue;
    for (const side of [removed, added]) {
      let line = 0, column = 0;
      for (const part of parts) {
        if (side === removed ? part.added : part.removed) continue;
        const text = part.value.split("\n");
        for (const [index, chunk] of text.entries()) {
          if (index) { line++; column = 0; }
          if (chunk && (part.added || part.removed)) {
            (side[line].spans ??= []).push({ start: column, end: column + chunk.length });
          }
          column += chunk.length;
        }
      }
    }
  }
}
