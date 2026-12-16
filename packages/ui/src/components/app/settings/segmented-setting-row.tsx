export function SegmentedSettingRow<T extends string | number>({
  title, description, options, value, onChange,
}: {
  title: string;
  description: string;
  options: { value: T; label: string; description?: string }[];
  value: T;
  onChange: (next: T) => void;
}) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div>
        <h3 className="text-sm font-medium text-foreground">{title}</h3>
        <p className="mt-1 text-xs text-muted-foreground">{description}</p>
      </div>
      <div role="group" aria-label={title} className="corner-squircle inline-flex max-w-full flex-wrap items-center gap-1 rounded-xl bg-muted p-1">
        {options.map((option) => (
          <button
            key={option.value}
            type="button"
            title={option.description}
            aria-pressed={value === option.value}
            className="corner-squircle rounded-lg px-3 py-1.5 text-xs text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring aria-pressed:bg-background aria-pressed:text-foreground aria-pressed:shadow-sm dark:aria-pressed:bg-white/12"
            onClick={() => onChange(option.value)}
          >
            {option.label}
          </button>
        ))}
      </div>
    </div>
  );
}
