// remark-math accepts any pair of single dollars, including prices and shell
// variables. Only let it see pairs that look like formulas on the same line.
function inlineMath(text: string) {
  let start = 0;
  let output = "";
  let open = -1;
  for (const match of text.matchAll(/\\.|\$+/g)) {
    if (match[0] !== "$") continue;
    const end = match.index;
    if (open !== -1) {
      const body = text.slice(open + 1, end);
      const price = /^\s*[\d,.]+\s*[-–—+*/]\s*$/.test(body) && /[\d.]/.test(text[end + 1] ?? "");
      const formula = /[\\{}^_=+*/<>|()[\]∇∂∫∑√∞≈≠≤≥±×÷πα-ωΑ-Ω-]/u.test(body)
        || /^(?:[a-zA-Z]|[a-z]\w{1,2}|\d+(?:\.\d+)?)$/.test(body);
      if (!price && formula && body.trim() === body) {
        open = -1;
        continue;
      }
      output += text.slice(start, open) + "\\$";
      start = open + 1;
    }
    open = end;
  }
  if (open !== -1) output += text.slice(start, open) + "\\$" + text.slice(open + 1);
  else output += text.slice(start);
  return output.replace(/(?<!\\)\\\((.+?)\\\)/g, (_, math) => "$" + math + "$");
}

export function normalizeFileMath(markdown: string) {
  if (!/\$|\\[([]/.test(markdown)) return markdown;
  let fence = "";
  let display = "";
  return markdown.split(/\r?\n/).map((line) => {
    const marker = /^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1];
    if (fence) {
      if (marker?.startsWith(fence) && line.trim() === marker) fence = "";
      return line;
    }
    if (display) {
      if (line.trim() !== display) return line;
      display = "";
      return "$$";
    }
    if (marker) {
      fence = marker;
      return line;
    }
    if (/^(?: {4}|\t)/.test(line)) return line;
    const trimmed = line.trim();
    if (trimmed === "$$" || trimmed === "\\[") {
      display = trimmed === "$$" ? "$$" : "\\]";
      return "$$";
    }
    const block = /^\$\$([^$]+)\$\$$/.exec(trimmed) ?? /^\\\[(.+)\\\]$/.exec(trimmed);
    if (block) return "$$\n" + block[1] + "\n$$";

    let output = "";
    let cursor = 0;
    for (const code of line.matchAll(/(`+)(?!`).*?\1(?!`)/g)) {
      output += inlineMath(line.slice(cursor, code.index)) + code[0];
      cursor = code.index + code[0].length;
    }
    return output + inlineMath(line.slice(cursor));
  }).join("\n");
}
