import { use } from "react";

let math: Promise<typeof import("./math")> | undefined;

export function useMarkdownMath(text: string, mode: "chat" | "file") {
  // Files normalize inline formulas to $...$. Chat uses $$...$$. Both support math fences.
  if (!text.includes(mode === "file" ? "$" : "$$") && !/(?:```|~~~)\s*math\b|language-math|math-(?:inline|display)/.test(text)) {
    return undefined;
  }
  return use(math ??= import("./math"))[mode];
}
