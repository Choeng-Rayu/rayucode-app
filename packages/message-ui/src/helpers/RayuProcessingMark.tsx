import { cn } from "./cn";

export interface RayuProcessingMarkProps {
  animated?: boolean;
  className?: string;
}

/** Clockwise from the top. The last one leads, the others fade behind it. */
const DOTS: ReadonlyArray<{ cx: number; cy: number; r: number; opacity: number }> = [
  { cx: 12, cy: 4.2, r: 1.56, opacity: 0.16 },
  { cx: 17.52, cy: 6.48, r: 1.56, opacity: 0.16 },
  { cx: 19.8, cy: 12, r: 1.57, opacity: 0.17 },
  { cx: 17.52, cy: 17.52, r: 1.67, opacity: 0.27 },
  { cx: 12, cy: 19.8, r: 1.88, opacity: 0.48 },
  { cx: 6.48, cy: 17.52, r: 1.92, opacity: 0.51 },
  { cx: 4.2, cy: 12, r: 2.14, opacity: 0.73 },
  { cx: 6.48, cy: 6.48, r: 2.42, opacity: 1 },
];

/** Only the whole picture turns. Dots that move on their own cost many times as much. */
export function RayuProcessingMark({
  animated = true,
  className,
}: RayuProcessingMarkProps) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      aria-hidden="true"
      data-slot="rayu-processing-mark"
      data-animated={animated ? "true" : "false"}
      className={cn("size-4 shrink-0 text-brand", animated && "rayu-dot-orbit", className)}
    >
      {DOTS.map(({ cx, cy, r, opacity }) => (
        <circle
          key={`${cx} ${cy}`}
          cx={cx}
          cy={cy}
          r={animated ? r : 2.05}
          fill="currentColor"
          opacity={animated ? opacity : undefined}
        />
      ))}
    </svg>
  );
}
