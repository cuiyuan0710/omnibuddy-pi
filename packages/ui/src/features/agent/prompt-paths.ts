import type { WorkspaceFileEntry } from "@omnibuddy/contracts";

// Match Pi's @ boundaries and quoting without pulling its terminal/Node dependencies into the UI.
const separator = /\s|(?=\p{Punctuation})[\p{scx=Han}\p{scx=Hiragana}\p{scx=Katakana}\p{scx=Hangul}\p{scx=Bopomofo}]|[，．：；！？（）［］｛｝“”‘’…—]/u;
const tokenStart = '(?:^|' + separator.source + ')[([{<`]*';
const pathCharacter = '(?:(?!' + separator.source + ')[^"])';
const pathPrefix = new RegExp(tokenStart + '(@(?:"[^"]*|' + pathCharacter + '*))$', "u");
const pathToken = new RegExp(tokenStart + '(@(?:"[^"\\r\\n]+"|' + pathCharacter + '+))', "gu");
const outsideWorkspace = /^(?:\/|~\/)|:|\/\/|(?:^|\/)\.\.(?:\/|$)/;
const trailingPunctuation = /[.,;!?)}\]>`]+$/;

// Pi stores only text. Quote ambiguous names so @mentions and @scope/package stay plain text.
function needsQuotes(path: string) {
  const name = path.slice(path.lastIndexOf("/") + 1);
  return separator.test(path) || trailingPunctuation.test(path)
    || (name && !name.includes(".") && !path.startsWith("./"));
}

export function promptPath(text: string, cursor: number) {
  if (cursor <= 0 || cursor > text.length) return;
  const line = text.slice(text.lastIndexOf("\n", cursor - 1) + 1, cursor);
  if (!line.includes("@")) return;
  const prefix = pathPrefix.exec(line)?.[1];
  if (!prefix || prefix.includes("\uFFFC")) return;
  const quoted = prefix.startsWith('@"');
  const query = prefix.slice(quoted ? 2 : 1).replaceAll("\\", "/");
  // Only the current workspace can supply completions.
  if (outsideWorkspace.test(query)) return;
  return { start: cursor - prefix.length, end: cursor, query, quoted };
}

export function completePromptPath(
  text: string, match: NonNullable<ReturnType<typeof promptPath>>, entry: WorkspaceFileEntry,
) {
  const directory = entry.kind === "directory";
  const path = (match.query.startsWith("./") ? "./" : "") + entry.path + (directory ? "/" : "");
  const quoted = match.quoted || needsQuotes(path);
  const reference = quoted ? `@"${path}"` : `@${path}`;
  const end = match.end + (match.quoted && text[match.end] === '"' ? 1 : 0);
  return { start: match.start, end, reference };
}

export function* promptFileReferences(text: string) {
  if (!text.includes("@")) return;
  for (const match of text.matchAll(pathToken)) {
    const raw = match[1];
    const quoted = raw.startsWith('@"');
    const reference = quoted ? raw : raw.replace(trailingPunctuation, "");
    const value = quoted ? reference.slice(2, -1) : reference.slice(1);
    if (!quoted && needsQuotes(value)) continue;
    const path = value.replace(/^\.\//, "");
    if (outsideWorkspace.test(path) || /[\\\x00-\x1f]|(?:^|\/)\.(?:\/|$)/.test(path)) continue;
    const kind: WorkspaceFileEntry["kind"] = path.endsWith("/") ? "directory" : "file";
    const basename = path.replace(/\/$/, "");
    const label = basename.slice(basename.lastIndexOf("/") + 1);
    if (!label) continue;
    const start = match.index + match[0].length - raw.length;
    yield { start, end: start + reference.length, path, label, kind };
  }
}
