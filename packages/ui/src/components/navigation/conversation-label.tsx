export function ConversationTitle({ title }: { title: string }) {
  const suffix = / \(\d+\)$/.exec(title);
  if (!suffix) return <span className="truncate">{title}</span>;
  return (
    <>
      <span className="truncate">{title.slice(0, suffix.index)}</span>
      <span className="shrink-0 whitespace-pre">{suffix[0]}</span>
    </>
  );
}

export function ConversationLabel({ title, isRunning }: { title: string; isRunning: boolean }) {
  return (
    <>
      <span className="flex min-w-0 flex-1 text-left"><ConversationTitle title={title} /></span>
      {isRunning && <span className="shrink-0 text-[11px] whitespace-nowrap text-muted-foreground">运行中</span>}
    </>
  );
}
