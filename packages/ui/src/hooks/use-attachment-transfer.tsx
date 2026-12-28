import { useEffect, useState, type RefObject } from "react";
import type { UiRuntime, WorkspaceProject } from "@omnibuddy/contracts";
import type { EnvironmentProps } from "@/components/app/environment-picker";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { createPromptUploads } from "@/features/agent/prompt-uploads";
import type { useConversationTabs } from "./use-conversation-tabs";

export type AttachmentTransfer = { destination: string; text: string; files: File[] };
type Confirmation = { message: string; label: string; accept: () => void };

export function useAttachmentTransfer(
  runtime: UiRuntime, tabs: ReturnType<typeof useConversationTabs>, environment: EnvironmentProps | undefined,
  transfer: RefObject<AttachmentTransfer | null>, online: boolean,
) {
  const [confirmation, setConfirmation] = useState<Confirmation>();
  const { active } = tabs;
  const scope = runtime.cloud?.environmentId ?? "local";
  const controls = runtime.attachments;

  // A cloud connection remounts the workspace. Wait for the selected host's own event stream.
  useEffect(() => {
    const pending = transfer.current;
    if (!pending || environment?.busy) return;
    if (pending.destination !== scope) {
      transfer.current = null; // The requested connection failed or was replaced.
      return;
    }
    if (!online || !controls) return;
    transfer.current = null;
    tabs.openDraft(pending.text).uploads.add({ controls }, pending.files);
  }, [transfer, scope, environment?.busy, online, controls, tabs.openDraft]);

  function selectProject(project: WorkspaceProject) {
    if (active.projectId === project.id || active.sessionId || active.draft.getState().creating) return;
    const files = active.draft.uploads.items.getState().map((item) => item.file);
    if (!files.length || active.project?.hostId === project.hostId || !controls) {
      tabs.selectProject(project);
      return;
    }
    const destination = project.hostId ? "SSH 项目“" + project.name + "”" : "本机项目“" + project.name + "”";
    setConfirmation({
      message: "切换到" + destination + "后，将把这 " + files.length + " 个附件重新上传到目标环境，并清理原环境的草稿副本。",
      label: "切换并重新上传",
      accept() {
        const uploads = createPromptUploads();
        tabs.selectProject(project, uploads);
        uploads.add({ controls, hostId: project.hostId }, files);
      },
    });
  }

  function switchEnvironment(id?: string) {
    if (!environment) return;
    const switchTo = () => id ? environment.onConnect(id) : environment.onDisconnect();
    const files = active.draft.uploads.items.getState().map((item) => item.file);
    const background = tabs.tabs.some((tab) => tab.id !== active.id && tab.draft.uploads.items.getState().length);
    if (!files.length && !background) return switchTo();
    const move = !active.sessionId && files.length && (id || environment.desktop);
    const destination = id || "本机";
    setConfirmation({
      message: move
        ? "将在“" + destination + "”中打开新对话，保留当前输入并重新上传这 " + files.length + " 个附件。" + (background ? "其他标签页未发送的附件将被清理。" : "")
        : "离开后会清理当前环境中未发送的附件，已发送的附件会保留。",
      label: move ? "切换并重新上传" : "确认离开",
      accept() {
        transfer.current = move ? { destination: id ?? "local", text: active.draft.getState().prompt.textContent, files } : null;
        switchTo();
      },
    });
  }

  return {
    selectProject,
    environment: environment && { ...environment, onConnect: switchEnvironment, onDisconnect: () => switchEnvironment() },
    dialog: confirmation && (
      <AlertDialog open onOpenChange={(open) => { if (!open) setConfirmation(undefined); }}>
        <AlertDialogContent className="corner-squircle animate-none! rounded-[var(--dialog-radius)]" overlayClassName="animate-none!">
          <AlertDialogHeader>
            <AlertDialogTitle>切换运行环境？</AlertDialogTitle>
            <AlertDialogDescription className="wrap-anywhere">{confirmation.message}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel size="sm">取消</AlertDialogCancel>
            <AlertDialogAction size="sm" onClick={() => { setConfirmation(undefined); confirmation.accept(); }}>{confirmation.label}</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    ),
  };
}
