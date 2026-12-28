export function ConversationLabel({ title, isRunning }: { title: string; isRunning: boolean }) {
  return (
    <>
      <span className="min-w-0 flex-1 truncate text-left">{title}</span>
      {isRunning && <span className="shrink-0 text-[11px] whitespace-nowrap text-muted-foreground">运行中</span>}
    </>
  );
}
