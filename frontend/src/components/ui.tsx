import clsx from "clsx";
import type { ReactNode } from "react";
import { isNum, pct, tone } from "../lib/format";
import type { Signal } from "../lib/scoring";

export function Card({
  title,
  right,
  children,
  className,
  pad = true,
}: {
  title?: ReactNode;
  right?: ReactNode;
  children: ReactNode;
  className?: string;
  pad?: boolean;
}) {
  return (
    <section className={clsx("border-line bg-panel min-w-0 rounded-lg border", className)}>
      {(title || right) && (
        <header className="flex min-h-11 flex-wrap items-center justify-between gap-x-3 gap-y-1 px-4 pt-2">
          <h2 className="text-ink text-[15px] font-semibold">{title}</h2>
          <div className="flex flex-wrap items-center gap-2">{right}</div>
        </header>
      )}
      <div className={clsx("max-sm:overflow-x-auto", pad && "p-4", pad && title && "pt-2")}>{children}</div>
    </section>
  );
}

export function Chg({
  v,
  d = 2,
  className,
}: {
  v: number | null | undefined;
  d?: number;
  className?: string;
}) {
  return <span className={clsx("num", tone(v), className)}>{pct(v, d)}</span>;
}

export function SignalBadge({ s }: { s: Signal }) {
  if (s === "NEUTRAL") return <span className="text-mute text-[11px]">hold</span>;
  return (
    <span className={clsx("text-[11px] font-medium", s === "LONG" ? "text-up" : "text-down")}>
      {s === "LONG" ? "long" : "short"}
    </span>
  );
}

export function Seg<T extends string | number>({
  value,
  options,
  onChange,
}: {
  value: T;
  options: { value: T; label: ReactNode }[];
  onChange: (v: T) => void;
}) {
  return (
    <div className="border-line-2 bg-panel inline-flex overflow-hidden rounded-md border">
      {options.map((o) => (
        <button
          key={String(o.value)}
          type="button"
          aria-pressed={o.value === value}
          onClick={() => onChange(o.value)}
          className={clsx(
            "border-line-2 border-r px-2.5 py-1 text-xs last:border-r-0",
            o.value === value ? "bg-ink text-panel font-medium" : "text-ink-2 hover:bg-panel-2",
          )}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

export function Toggle({
  checked,
  onChange,
  label,
}: {
  checked: boolean;
  onChange: (b: boolean) => void;
  label: ReactNode;
}) {
  return (
    <label className="text-ink-2 flex cursor-pointer items-center gap-2 text-xs select-none">
      <input
        type="checkbox"
        className="h-3.5 w-3.5 accent-(--accent)"
        checked={checked}
        onChange={(e) => onChange(e.target.checked)}
      />
      {label}
    </label>
  );
}

export function Spinner({ label }: { label?: string }) {
  return <div className="text-mute py-16 text-center text-sm">{label ?? "Loading…"}</div>;
}

export function ErrorBox({ error }: { error: unknown }) {
  return (
    <div className="border-down/40 text-down border px-3 py-2 text-sm">
      {error instanceof Error ? error.message : String(error)}
    </div>
  );
}

/** Diverging bar for a z-score, clipped to ±3. */
export function ZBar({ z, width = 120 }: { z: number | null | undefined; width?: number }) {
  if (!isNum(z)) return <div style={{ width }} />;
  const t = Math.max(-3, Math.min(3, z)) / 3;
  const half = width / 2;
  return (
    <div className="bg-panel-2 relative h-1.5" style={{ width }}>
      <div className="bg-mute absolute -top-0.5 h-2.5 w-px" style={{ left: half }} />
      <div
        className={clsx("absolute h-1.5", t >= 0 ? "bg-up" : "bg-down")}
        style={{ left: t >= 0 ? half : half + t * half, width: Math.abs(t) * half }}
      />
    </div>
  );
}

export const tooltipStyle = {
  contentStyle: {
    background: "var(--panel)",
    border: "1px solid var(--line-2)",
    borderRadius: 6,
    color: "var(--ink)",
    fontSize: 12,
    fontFamily: "IBM Plex Mono, monospace",
  },
  labelStyle: { color: "var(--ink-2)" },
  itemStyle: { padding: 0 },
};

export const axisTick = { fill: "var(--mute)", fontSize: 11, fontFamily: "IBM Plex Mono, monospace" };
export const gridStroke = "var(--line)";

export function PageHeader({ title, children }: { title: ReactNode; children?: ReactNode }) {
  return (
    <header className="max-w-3xl pt-2 pb-1">
      <h1 className="text-ink text-[26px] leading-tight font-semibold tracking-tight text-balance">
        {title}
      </h1>
      {children && <p className="text-ink-2 mt-2 text-[15px] leading-relaxed">{children}</p>}
    </header>
  );
}

export function Stat({ label, value, note }: { label: ReactNode; value: ReactNode; note?: ReactNode }) {
  return (
    <div className="border-line bg-panel rounded-lg border px-4 py-3">
      <div className="text-ink-2 text-[13px]">{label}</div>
      <div className="text-ink mt-1 text-[26px] leading-none font-semibold tracking-tight">{value}</div>
      {note && <div className="text-mute mt-2 text-xs leading-snug">{note}</div>}
    </div>
  );
}

/** Colored key for a series, so that text never has to carry the series color. */
export function Key({ color, children, band }: { color: string; children: ReactNode; band?: boolean }) {
  return (
    <span className="text-ink-2 inline-flex items-center gap-1.5 text-xs">
      <span
        className={band ? "h-2.5 w-3.5 rounded-sm" : "h-0.5 w-3.5 rounded"}
        style={{ background: color, opacity: band ? 0.3 : 1 }}
      />
      {children}
    </span>
  );
}
