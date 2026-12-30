import {
  useEffectEvent, useImperativeHandle, useLayoutEffect, useRef, useState,
  type AriaAttributes, type KeyboardEvent, type ReactPortal, type Ref,
} from "react";
import { createPortal } from "react-dom";
import { redo, undo } from "prosemirror-history";
import { EditorView } from "prosemirror-view";
import { usePromptInputAttachments } from "@/components/ai-elements/prompt-input";
import { useLocalShortcut } from "@/hooks/use-shortcut";
import { deletePromptTag, insertPromptTag, promptEditorState, triggerPromptMenu, type PromptDocument, type PromptTag } from "./prompt-document";
import { PromptTagLabel } from "./prompt-tag-label";

function cursor(view: EditorView) {
  const { selection } = view.state;
  return selection.empty ? selection.from : -1;
}

export type PromptEditorHandle = {
  insert: (from: number, to: number, tag: PromptTag) => void;
  trigger: (prefix: "/" | "@") => void;
  focus: () => void;
};

export function PromptEditor({
  ref, value, onChange, onCursor, onKeyDown, onSteer, submitDisabled, placeholder, ...aria
}: AriaAttributes & {
  ref: Ref<PromptEditorHandle>;
  value: PromptDocument;
  onChange: (value: PromptDocument) => void;
  onCursor: (position: number) => void;
  onKeyDown: (event: KeyboardEvent<HTMLDivElement>) => void;
  onSteer?: (value: PromptDocument) => void;
  submitDisabled: boolean;
  placeholder: string;
}) {
  const element = useRef<HTMLDivElement>(null);
  const initial = useRef(value);
  const editor = useRef<EditorView>(null);
  const [tags, setTags] = useState<ReactPortal[]>([]);
  const matchShortcut = useLocalShortcut("prompt");
  const attachments = usePromptInputAttachments();
  const publish = useEffectEvent((view: EditorView, changed: boolean) => {
    if (changed) onChange(view.state.doc);
    onCursor(view.hasFocus() ? cursor(view) : -1);
  });

  useLayoutEffect(() => {
    let id = 0;
    const view = new EditorView({ mount: element.current! }, {
      state: promptEditorState(initial.current),
      // The enclosing prompt handles files. Ignore any accompanying text/uri-list.
      handleDOMEvents: { drop: (_, event) => Boolean(event.dataTransfer?.files.length) },
      dispatchTransaction(tr) {
        view.updateState(view.state.apply(tr));
        if (tr.docChanged || tr.selectionSet) publish(view, tr.docChanged);
      },
      nodeViews: {
        tag(node) {
          // ProseMirror owns the inline position, React owns its label and tooltip.
          const dom = document.createElement("span");
          const { label, tooltip, kind } = node.attrs;
          const portal = createPortal(<PromptTagLabel label={label} tooltip={tooltip} kind={kind} />, dom, ++id);
          setTags((current) => [...current, portal]);
          return { dom, destroy: () => setTags((current) => current.filter((tag) => tag !== portal)) };
        },
      },
    });
    editor.current = view;
    return () => {
      editor.current = null;
      view.destroy();
    };
  }, []);

  // A send or a restored draft starts a new undo history. Typing keeps the live selection and IME.
  useLayoutEffect(() => {
    const view = editor.current!;
    if (view.state.doc === value) return;
    view.updateState(promptEditorState(value));
    publish(view, false);
  }, [value]);

  useImperativeHandle(ref, () => ({
    focus() { editor.current?.focus(); },
    trigger(prefix) {
      const view = editor.current!;
      view.focus();
      view.dispatch(triggerPromptMenu(view.state, prefix));
    },
    insert(from, to, tag) {
      const view = editor.current!;
      view.focus();
      view.dispatch(insertPromptTag(view.state, from, to, tag));
    },
  }), []);

  function handleKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    const view = editor.current!;
    if (view.composing || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
    onKeyDown(event);
    if (event.defaultPrevented) return;
    const action = matchShortcut(event);
    if (action === "prompt.attach") {
      event.preventDefault();
      attachments.openFileDialog();
    } else if (action === "prompt.steer" && onSteer) {
      event.preventDefault();
      if (!submitDisabled) onSteer(view.state.doc);
    } else if (action === "prompt.send") {
      event.preventDefault();
      if (!submitDisabled) event.currentTarget.closest("form")?.requestSubmit();
    } else if (action === "prompt.newline") {
      event.preventDefault();
      view.dispatch(view.state.tr.insertText("\n").scrollIntoView());
    } else if ((event.key === "Backspace" || event.key === "Delete") && !event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey) {
      const deletion = deletePromptTag(view.state, event.key === "Backspace");
      if (deletion) {
        event.preventDefault();
        view.dispatch(deletion);
      }
    } else if ((event.ctrlKey || event.metaKey) && !event.altKey) {
      const key = event.key.toLowerCase();
      if (key !== "z" && key !== "y") return;
      event.preventDefault();
      const command = key === "y" || event.shiftKey ? redo : undo;
      command(view.state, view.dispatch);
    }
  }

  return (
    <>
      <div
        {...aria}
        ref={element}
        role="textbox"
        aria-label="消息"
        aria-multiline="true"
        aria-placeholder={placeholder}
        data-slot="input-group-control"
        data-empty={!value.content.size || undefined}
        className="chat-text max-h-48 min-h-22 w-full overflow-y-auto px-4 pt-2 pb-0.5 leading-[30px] outline-none data-empty:before:pointer-events-none data-empty:before:absolute data-empty:before:inset-x-4 data-empty:before:text-muted-foreground data-empty:before:content-[attr(aria-placeholder)]"
        onFocus={() => onCursor(cursor(editor.current!))}
        onBlur={() => onCursor(-1)}
        onPasteCapture={(event) => {
          if (!event.clipboardData.files.length) return;
          event.preventDefault();
          event.stopPropagation();
          attachments.add(event.clipboardData.files);
        }}
        onKeyDownCapture={handleKeyDown}
      />
      {tags}
    </>
  );
}
