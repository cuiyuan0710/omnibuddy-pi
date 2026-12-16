import { animate, motion, useMotionValue, useReducedMotion, useTransform } from "motion/react";
import { useEffect } from "react";

export function AnimatedRefreshIcon({ refreshing }: { refreshing: boolean }) {
  const reducedMotion = useReducedMotion();
  const angle = useMotionValue(360);
  // Keep the refresh indicator spinning, but skip decorative motion when requested.
  const arcLength = useTransform(angle, (degrees) =>
    reducedMotion ? 1 : 0.9 + 0.1 * Math.cos(degrees * Math.PI / 180),
  );

  useEffect(() => {
    // Rest at 360° so even a request that finishes before the first frame gets a turn.
    if (!refreshing && angle.get() === 360) return;
    const start = angle.get() % 360;
    angle.set(start);
    const animation = refreshing
      ? animate(angle, start + 360, { duration: 0.9, ease: "linear", repeat: Infinity })
      : animate(angle, 360, { duration: Math.max(0.08, (1 - start / 360) * 0.42), ease: "easeOut" });
    return () => animation.stop();
  }, [angle, refreshing]);

  return (
    <motion.svg
      aria-hidden="true"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      className="size-4 shrink-0 motion-safe:transition-[rotate] motion-safe:duration-200 motion-safe:group-hover/button:rotate-[30deg]"
      style={{ rotate: angle }}
    >
      <motion.path d="M20.5 8.5 18 6a8.5 8.5 0 1 0 2.3 7.8" style={{ pathLength: arcLength }} />
      <path d="M20.5 3.5v5h-5" />
    </motion.svg>
  );
}
