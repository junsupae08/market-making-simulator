import clsx from "clsx";
import { useFactors } from "../lib/hooks";
import { PRESETS, useSettings } from "../lib/settings";
import { Toggle } from "./ui";

export default function WeightPanel({ backtestMode = false }: { backtestMode?: boolean }) {
  const { data } = useFactors();
  const { weights, setWeight, setWeights, sectorNeutral, setSectorNeutral } = useSettings();
  if (!data) return null;

  const active = PRESETS.find((p) =>
    Object.keys(p.weights).every((k) => (p.weights[k] ?? 0) === (weights[k] ?? 0)),
  );

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap gap-x-3 gap-y-1 text-xs">
        {PRESETS.map((p) => (
          <button
            key={p.name}
            title={p.hint}
            onClick={() => setWeights({ ...p.weights })}
            className={clsx(
              active?.name === p.name
                ? "text-ink underline underline-offset-4"
                : "text-mute hover:text-ink-2",
            )}
          >
            {p.name}
          </button>
        ))}
      </div>

      <div className="space-y-1.5">
        {data.factors.map((f) => {
          const w = weights[f.key] ?? 0;
          const disabled = backtestMode && !f.backtestable;
          return (
            <div key={f.key} className={clsx(disabled && "opacity-35")} title={f.description}>
              <div className="flex items-center justify-between text-xs">
                <span className={w === 0 ? "text-mute" : "text-ink-2"}>
                  {f.name}
                  {!f.backtestable && <span className="text-mute ml-1">*</span>}
                </span>
                <span className="num text-ink-2">{w.toFixed(2)}</span>
              </div>
              <input
                type="range"
                min={-1}
                max={2}
                step={0.05}
                value={w}
                disabled={disabled}
                onChange={(e) => setWeight(f.key, Number(e.target.value))}
                onDoubleClick={() => setWeight(f.key, 0)}
              />
            </div>
          );
        })}
      </div>

      <div className="border-line space-y-1 border-t pt-2">
        <Toggle checked={sectorNeutral} onChange={setSectorNeutral} label="Rank within sector" />
        <p className="text-mute text-[11px]">* current fundamentals only, so excluded from backtests</p>
      </div>
    </div>
  );
}
