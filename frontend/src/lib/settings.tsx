import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import type { Weights } from "../api";

export const DEFAULT_WEIGHTS: Weights = {
  mom_12_1: 1,
  mom_6_1: 0.5,
  high_52w: 0.5,
  trend: 0.25,
  reversal_1m: 0.5,
  rsi: 0,
  low_vol: 0.5,
  low_beta: 0,
  value: 0.5,
  quality: 0.5,
};

export const PRESETS: { name: string; hint: string; weights: Weights }[] = [
  { name: "Blend", hint: "Diversified multi-factor default", weights: DEFAULT_WEIGHTS },
  {
    name: "Momentum",
    hint: "Ride medium-term winners",
    weights: {
      mom_12_1: 1,
      mom_6_1: 0.75,
      high_52w: 0.5,
      trend: 0.5,
      reversal_1m: 0,
      rsi: 0,
      low_vol: 0,
      low_beta: 0,
      value: 0,
      quality: 0,
    },
  },
  {
    name: "Mean Reversion",
    hint: "Buy short-term losers, sell short-term winners",
    weights: {
      mom_12_1: 0,
      mom_6_1: 0,
      high_52w: 0,
      trend: 0,
      reversal_1m: 1,
      rsi: 0.75,
      low_vol: 0,
      low_beta: 0,
      value: 0,
      quality: 0,
    },
  },
  {
    name: "Defensive",
    hint: "Low risk and high quality",
    weights: {
      mom_12_1: 0,
      mom_6_1: 0,
      high_52w: 0.25,
      trend: 0,
      reversal_1m: 0,
      rsi: 0,
      low_vol: 1,
      low_beta: 0.75,
      value: 0.25,
      quality: 1,
    },
  },
  {
    name: "Value + Quality",
    hint: "Fundamentals only (screener only, cannot be backtested)",
    weights: {
      mom_12_1: 0,
      mom_6_1: 0,
      high_52w: 0,
      trend: 0,
      reversal_1m: 0,
      rsi: 0,
      low_vol: 0,
      low_beta: 0,
      value: 1,
      quality: 1,
    },
  },
];

interface Settings {
  weights: Weights;
  setWeights: (w: Weights) => void;
  setWeight: (k: string, v: number) => void;
  sectorNeutral: boolean;
  setSectorNeutral: (b: boolean) => void;
  quantile: number;
  setQuantile: (q: number) => void;
}

const Ctx = createContext<Settings | null>(null);

function load<T>(key: string, fallback: T): T {
  try {
    const v = localStorage.getItem(key);
    return v ? (JSON.parse(v) as T) : fallback;
  } catch {
    return fallback;
  }
}

export function SettingsProvider({ children }: { children: ReactNode }) {
  const [weights, setWeights] = useState<Weights>(() => ({ ...DEFAULT_WEIGHTS, ...load("fl.weights", {}) }));
  const [sectorNeutral, setSectorNeutral] = useState<boolean>(() => load("fl.neutral", true));
  const [quantile, setQuantile] = useState<number>(() => load("fl.quantile", 0.1));

  useEffect(() => localStorage.setItem("fl.weights", JSON.stringify(weights)), [weights]);
  useEffect(() => localStorage.setItem("fl.neutral", JSON.stringify(sectorNeutral)), [sectorNeutral]);
  useEffect(() => localStorage.setItem("fl.quantile", JSON.stringify(quantile)), [quantile]);

  const value = useMemo<Settings>(
    () => ({
      weights,
      setWeights,
      setWeight: (k, v) => setWeights((w) => ({ ...w, [k]: v })),
      sectorNeutral,
      setSectorNeutral,
      quantile,
      setQuantile,
    }),
    [weights, sectorNeutral, quantile],
  );

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useSettings() {
  const c = useContext(Ctx);
  if (!c) throw new Error("useSettings outside provider");
  return c;
}
