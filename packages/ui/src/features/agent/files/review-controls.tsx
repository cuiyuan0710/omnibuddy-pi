import { Files } from "lucide-react";
import type { ReactNode } from "react";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectTrigger, SelectValue } from "@/components/ui/select";
import { cn } from "@/lib/utils";
import { formatResponseTime } from "../transcript";

export { FileSearchCorner as ReviewIcon } from "lucide-react";

export function ReviewTotals({ count, children }: { count: number; children: ReactNode }) {
  return (
    <div className="flex min-w-0 items-center gap-2 overflow-x-auto [scrollbar-width:none] @max-[18rem]:gap-1">
      <span className="inline-flex shrink-0 items-center gap-0.5" title={count + " 个文件"}>
        <Files className="size-3 @min-[18rem]:hidden" aria-hidden />
        {count}<span className="@max-[18rem]:sr-only">个文件</span>
      </span>
      {children}
    </div>
  );
}

type ReviewItem<T extends string> = { value: T; label: string };
type HistoryItem<T extends string> = ReviewItem<T> & { startedAt: number };

function HistoryGroup({ items }: { items: readonly HistoryItem<string>[] }) {
  const today = new Date();
  return (
    <SelectGroup className="border-t p-0">
      <SelectLabel className="px-2.5">历史变更</SelectLabel>
      <ScrollArea viewportClassName="h-auto max-h-[clamp(3.5rem,calc(var(--available-height)-7.75rem),12rem)] overscroll-contain transition-none"
        contentProps={{ className: "px-1 pb-1", style: { minWidth: 0 } }}>
        {items.map((item) => {
          const time = formatResponseTime(new Date(item.startedAt), today);
          return (
            <SelectItem key={item.value} value={item.value} label={item.label} title={item.label + " · " + time}
              size="sm" className="corner-squircle *:min-w-0">
              <span className="min-w-0 flex-1 truncate">{item.label}</span>
              <span className="shrink-0 self-center text-xs text-muted-foreground tabular-nums">{time}</span>
            </SelectItem>
          );
        })}
      </ScrollArea>
    </SelectGroup>
  );
}

export function ReviewSelect<T extends string>({ label, items, history, value, onSelect, className }: {
  label: string;
  items: readonly ReviewItem<T>[];
  history?: readonly HistoryItem<T>[];
  value: T;
  onSelect: (value: T) => void;
  className?: string;
}) {
  const options = history?.length ? [...items, ...history] : items;
  return (
    <Select<T> items={options} value={value} onValueChange={(next) => { if (next !== null) onSelect(next); }}>
      <SelectTrigger size="sm" aria-label={label} title={options.find((item) => item.value === value)?.label}
        className={cn("corner-squircle min-w-0 transition-none", className)}>
        <SelectValue className="block! min-w-0 truncate" />
      </SelectTrigger>
      <SelectContent alignItemWithTrigger={false} align="start"
        className={cn("corner-squircle animate-none!", history?.length
          ? "w-[min(22rem,var(--available-width))] min-w-0" : "max-h-[min(20rem,var(--available-height))]")}>
        <SelectGroup>
          {items.map((item) => (
            <SelectItem key={item.value} value={item.value} title={item.label} size="sm" className="corner-squircle *:min-w-0">
              <span className="truncate">{item.label}</span>
            </SelectItem>
          ))}
        </SelectGroup>
        {!!history?.length && <HistoryGroup items={history} />}
      </SelectContent>
    </Select>
  );
}
