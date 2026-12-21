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
    <section className={clsx("border-line bg-panel rounded-sm border", className)}>
      {(title || right) && (
        <header className="border-line flex h-9 items-center justify-between gap-3 border-b px-3">
          <h2 className="text-ink text-[13px] font-medium">{title}</h2>
          <div className="flex items-center gap-2">{right}</div>
        </header>
      )}
      <div className={clsx(pad && "p-3")}>{children}</div>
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
    <div className="border-line inline-flex border">
      {options.map((o) => (
        <button
          key={String(o.value)}
          onClick={() => onChange(o.value)}
          className={clsx(
            "border-line border-r px-2 py-0.5 text-xs last:border-r-0",
            o.value === value ? "bg-panel-2 text-ink" : "text-mute hover:text-ink-2",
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
        className="h-3 w-3 accent-[#d6a656]"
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
    <div className="bg-line relative h-1.5" style={{ width }}>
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
    background: "#131518",
    border: "1px solid #30343a",
    borderRadius: 2,
    fontSize: 12,
    fontFamily: "IBM Plex Mono, monospace",
  },
  labelStyle: { color: "#a9aaa6" },
  itemStyle: { padding: 0 },
};

export const axisTick = { fill: "#707276", fontSize: 10, fontFamily: "IBM Plex Mono, monospace" };
export const gridStroke = "#1f2226";
