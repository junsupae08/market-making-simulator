import { hierarchy, treemap, treemapSquarify, type HierarchyRectangularNode } from "d3-hierarchy";
import { useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import type { Tile } from "../api";
import { useElementWidth } from "../lib/hooks";
import { big, pct, retColor, usd } from "../lib/format";

type Metric = "chg_1d" | "chg_5d" | "chg_1m" | "chg_ytd" | "score";

const CAPS: Record<Metric, number> = { chg_1d: 0.03, chg_5d: 0.06, chg_1m: 0.1, chg_ytd: 0.35, score: 1.2 };

interface Leaf extends Tile {
  value: number;
  metric: number | null;
}
interface Node {
  name: string;
  children?: (Node | Leaf)[];
}

export default function Treemap({
  tiles,
  metric,
  scores,
  height = 560,
}: {
  tiles: Tile[];
  metric: Metric;
  scores?: Map<string, number | null>;
  height?: number;
}) {
  const [ref, width] = useElementWidth<HTMLDivElement>();
  const nav = useNavigate();
  const [hover, setHover] = useState<{ leaf: Leaf; x: number; y: number } | null>(null);

  const root = useMemo(() => {
    if (!width) return null;
    const bySector = new Map<string, Leaf[]>();
    for (const t of tiles) {
      const value = Math.max(t.weight ?? 0, 1);
      const m = metric === "score" ? (scores?.get(t.ticker) ?? null) : t[metric];
      const arr = bySector.get(t.sector) ?? [];
      arr.push({ ...t, value, metric: m });
      bySector.set(t.sector, arr);
    }
    const data: Node = {
      name: "root",
      children: [...bySector].map(([name, children]) => ({ name, children })),
    };
    const h = hierarchy<Node | Leaf>(data as Node | Leaf, (d) =>
      "children" in d ? (d as Node).children : undefined,
    )
      .sum((d) => ("value" in d && !("children" in d) ? (d as Leaf).value : 0))
      .sort((a, b) => (b.value ?? 0) - (a.value ?? 0));
    return treemap<Node | Leaf>()
      .tile(treemapSquarify.ratio(1.2))
      .size([width, height])
      .paddingTop(16)
      .paddingInner(1)
      .paddingOuter(1)
      .round(true)(h);
  }, [tiles, metric, scores, width, height]);

  const cap = CAPS[metric];
  const fmt = (v: number | null) =>
    metric === "score" ? (v === null ? "—" : v.toFixed(2)) : pct(v, metric === "chg_ytd" ? 1 : 2);

  return (
    <div
      ref={ref}
      className="relative w-full select-none"
      style={{ height }}
      onMouseLeave={() => setHover(null)}
    >
      {root?.children?.map((sector) => (
        <div key={(sector.data as Node).name}>
          <div
            className="text-ink-2 absolute truncate px-1 text-[11px]"
            style={{ left: sector.x0, top: sector.y0 + 2, width: sector.x1 - sector.x0 }}
          >
            {(sector.data as Node).name}
          </div>
          {sector.leaves().map((leaf: HierarchyRectangularNode<Node | Leaf>) => {
            const d = leaf.data as Leaf;
            const w = leaf.x1 - leaf.x0;
            const h = leaf.y1 - leaf.y0;
            const showText = w > 28 && h > 16;
            const fs = Math.max(9, Math.min(22, Math.sqrt(w * h) / 4.2));
            return (
              <div
                key={d.ticker}
                onClick={() => nav(`/stock/${d.ticker}`)}
                onMouseMove={(e) => setHover({ leaf: d, x: e.clientX, y: e.clientY })}
                className="hover:outline-ink absolute flex cursor-pointer flex-col items-center justify-center overflow-hidden text-[#f2f2ef] hover:z-10 hover:outline hover:outline-1"
                style={{
                  left: leaf.x0,
                  top: leaf.y0,
                  width: w,
                  height: h,
                  background: retColor(d.metric, cap),
                }}
              >
                {showText && (
                  <>
                    <span className="leading-none font-medium" style={{ fontSize: fs }}>
                      {d.ticker}
                    </span>
                    {h > fs * 2.3 && (
                      <span
                        className="num mt-0.5 leading-none opacity-85"
                        style={{ fontSize: Math.max(8, fs * 0.62) }}
                      >
                        {fmt(d.metric)}
                      </span>
                    )}
                  </>
                )}
              </div>
            );
          })}
        </div>
      ))}
      {hover && (
        <div
          className="border-line-2 bg-panel pointer-events-none fixed z-50 w-60 border p-2.5 text-xs"
          style={{
            left: Math.min(hover.x + 14, window.innerWidth - 270),
            top: Math.min(hover.y + 14, window.innerHeight - 170),
          }}
        >
          <div className="flex items-baseline justify-between">
            <span className="num text-sm">{hover.leaf.ticker}</span>
            <span className="num">{usd(hover.leaf.price)}</span>
          </div>
          <div className="text-ink-2 truncate">{hover.leaf.name}</div>
          <div className="text-mute mb-2 truncate">{hover.leaf.industry}</div>
          <div className="num grid grid-cols-4 gap-1 text-center">
            {(["chg_1d", "chg_5d", "chg_1m", "chg_ytd"] as const).map((k) => (
              <div key={k}>
                <div className="text-mute text-[10px]">{k.slice(4)}</div>
                <div className={(hover.leaf[k] ?? 0) >= 0 ? "text-up" : "text-down"}>
                  {pct(hover.leaf[k], 1)}
                </div>
              </div>
            ))}
          </div>
          {scores && (
            <div className="text-mute mt-2">
              score <span className="num text-ink">{scores.get(hover.leaf.ticker)?.toFixed(2) ?? "—"}</span>
            </div>
          )}
          <div className="text-mute mt-0.5">
            mkt cap <span className="text-ink">{big(hover.leaf.weight)}</span>
          </div>
        </div>
      )}
    </div>
  );
}

export function Legend({ metric }: { metric: Metric }) {
  const cap = CAPS[metric];
  const steps = [-1, -0.66, -0.33, 0, 0.33, 0.66, 1];
  return (
    <div className="flex items-center gap-0.5">
      {steps.map((s) => (
        <div
          key={s}
          className="num flex h-4 w-10 items-center justify-center text-[10px] text-[#f2f2ef]"
          style={{ background: retColor(s * cap, cap) }}
        >
          {metric === "score"
            ? (s * cap).toFixed(1)
            : `${s > 0 ? "+" : ""}${(s * cap * 100).toFixed(metric === "chg_1d" ? 0 : 0)}%`}
        </div>
      ))}
    </div>
  );
}
