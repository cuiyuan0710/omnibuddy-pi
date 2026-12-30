import { memo, useMemo } from "react";
import { useSourceTokens } from "./source-tokens";
import { cn } from "@/lib/utils";
import type { FileLineRange } from "./file-reference";

const highlight = "bg-sky-500/12 dark:bg-sky-400/15";

// Keep the full text searchable and selectable. Consecutive short rows can
// share one text node, but wrapped lines and highlight boundaries must start
// a fresh block so the gutter and the document always have the same height.
function sourceBlocks(lines: string[], ranges: FileLineRange[] | undefined, wrap: boolean) {
  const marked = new Uint8Array(lines.length);
  for (const { start, end } of ranges ?? []) marked.fill(1, start - 1, end);
  const target = ranges?.find(({ start }) => start <= lines.length)?.start;
  const blocks = [];
  const large = lines.length > 5000;
  const canGroup = (line: string) => !wrap || (line.length <= 4 && /^[ -~]*$/.test(line));
  for (let i = 0; i < lines.length;) {
    let end = i + 1;
    let numbers = String(end);
    if (large && canGroup(lines[i])) {
      while (end < lines.length && end - i < 256 && marked[i] === marked[end] && end + 1 !== target && canGroup(lines[end])) {
        numbers += "\n" + ++end;
      }
    }
    blocks.push({ index: i, numbers, content: end === i + 1 ? lines[i] : lines.slice(i, end).join("\n"),
      highlighted: !!marked[i], target: i + 1 === target });
    i = end;
  }
  return blocks;
}

export const FileSource = memo(function FileSource({ name, text, wrap, ranges, fontSize }: {
  name: string; text: string; wrap: boolean; ranges?: FileLineRange[]; fontSize: number;
}) {
  const lines = useMemo(() => text.split(/\r\n?|\n/), [text]);
  const tokens = useSourceTokens(name, lines);
  const blocks = useMemo(() => sourceBlocks(lines, ranges, wrap), [lines, ranges, wrap]);
  const width = "calc(" + Math.max(3, String(lines.length).length) + "ch + 1.5rem)";
  return (
    <div style={{ fontSize, lineHeight: Math.ceil(fontSize * 1.5) + "px" }}
      className={cn("py-3 pr-3 font-mono select-text", wrap ? "whitespace-pre-wrap wrap-anywhere" : "whitespace-pre")}>
      {blocks.map(({ index, content, numbers, target, highlighted }) => (
        <div key={index} data-file-line={target ? "" : undefined} className={cn("flex", highlighted && highlight)}>
          <span aria-hidden data-line-numbers="" style={{ width }} className="sticky left-0 z-1 shrink-0 bg-background text-right whitespace-pre text-muted-foreground/70 select-none">
            <span className={cn("block h-full pr-3", highlighted && highlight)}>{numbers}</span>
          </span>
          <span className="min-w-0">
            {tokens?.[index]?.length ? tokens[index].map((token) => (
              <span key={token.offset} style={{ color: token.color }}>{token.content}</span>
            )) : content}
          </span>
        </div>
      ))}
    </div>
  );
});
