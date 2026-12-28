import type { WorkspaceFileEntry } from "@omnibuddy/contracts";
import { Schema, type Node } from "prosemirror-model";
import { closeHistory, history } from "prosemirror-history";
import { EditorState, TextSelection } from "prosemirror-state";

export type PromptDocument = Node;
export type PromptTag = { value: string; label: string; tooltip: string; kind?: WorkspaceFileEntry["kind"] };

// A single plain-text block. Tags occupy one editor position, but copying and
// submitting the document always use the original Pi syntax.
const schema = new Schema({
  nodes: {
    doc: { content: "(text | tag)*", code: true },
    text: {},
    tag: {
      inline: true,
      atom: true,
      selectable: false,
      attrs: { value: {}, label: {}, tooltip: {}, kind: { default: null } },
      leafText: (node) => node.attrs.value,
      toDOM: (node) => ["span", node.attrs.value],
    },
  },
});

export function promptDocument(text = ""): PromptDocument {
  return schema.node("doc", null, text ? schema.text(text) : undefined);
}

export function joinPrompts(first: PromptDocument, second: PromptDocument) {
  if (!second.content.size) return first;
  if (!first.content.size) return second;
  return schema.node("doc", null, [...first.content.content, schema.text("\n"), ...second.content.content]);
}

export function promptEditorState(doc: PromptDocument) {
  return EditorState.create({ doc, plugins: [history()], selection: TextSelection.create(doc, doc.content.size) });
}

// Match against editor positions so an earlier tag never shifts a later @ query.
export function promptMenuText(doc: PromptDocument) {
  return doc.textBetween(0, doc.content.size, null, "\uFFFC");
}

export function triggerPromptMenu(state: EditorState, prefix: "/" | "@") {
  const text = promptMenuText(state.doc);
  const tr = closeHistory(state.tr);
  let pos = state.selection.to;
  if (prefix === "/") {
    // Commands must lead the message. Keep the draft as arguments, including @ tags.
    const first = state.doc.firstChild;
    const commandTag = first?.type === schema.nodes.tag && first.attrs.value.startsWith("/");
    const end = commandTag ? 1 : /^\/(?:compact|export|skill:[^\s]+)?(?=\s|$)/u.exec(text)?.[0].length ?? 0;
    tr.insertText(end || !text || /^\s/.test(text) ? "/" : "/ ", 0, end);
    pos = 1;
  } else {
    const before = text.slice(0, pos);
    if (!/(?:^|\s)@$/.test(before)) {
      const marker = before && !/\s$/.test(before) ? " @" : "@";
      tr.insertText(marker, pos, pos);
      pos += marker.length;
    }
  }
  return tr.setSelection(TextSelection.create(tr.doc, pos)).scrollIntoView();
}

export function insertPromptTag(state: EditorState, from: number, to: number, tag: PromptTag) {
  const end = state.doc.resolve(to).nodeAfter?.text?.startsWith(" ") ? to + 1 : to;
  const tr = closeHistory(state.tr).replaceWith(from, end, [schema.nodes.tag.create(tag), schema.text(" ")]);
  return tr.setSelection(TextSelection.create(tr.doc, from + 2)).scrollIntoView();
}

// Treat the separator we add on completion as part of a single deletion.
export function deletePromptTag(state: EditorState, backward: boolean) {
  const { empty, $from } = state.selection;
  if (!empty) return;
  const start = backward ? $from.pos - ($from.nodeBefore?.text === " " ? 2 : 1) : $from.pos;
  if (start < 0 || state.doc.nodeAt(start)?.type !== schema.nodes.tag) return;
  const end = start + (state.doc.nodeAt(start + 1)?.text?.startsWith(" ") ? 2 : 1);
  return closeHistory(state.tr).delete(start, end).scrollIntoView();
}
