import { useEffect, useRef } from "react";
import {
  CandlestickSeries,
  ColorType,
  CrosshairMode,
  HistogramSeries,
  LineSeries,
  LineStyle,
  AreaSeries,
  createChart,
  type IChartApi,
  type Time,
  type UTCTimestamp,
} from "lightweight-charts";
import type { Pt, StockDetail } from "../api";
import { useTheme } from "../lib/theme";

export interface Overlays {
  sma20: boolean;
  sma50: boolean;
  sma200: boolean;
  bb: boolean;
  volume: boolean;
  rsi: boolean;
  macd: boolean;
}

/** lightweight-charts draws on canvas, so it needs resolved colors, not CSS variables. */
function palette() {
  const css = getComputedStyle(document.documentElement);
  const v = (name: string) => css.getPropertyValue(`--${name}`).trim();
  return {
    up: v("up"),
    down: v("down"),
    mute: v("mute"),
    line: v("line"),
    accent: v("accent"),
    second: v("series-2"),
    third: v("placebo"),
  };
}

const alpha = (hex: string, a: number) =>
  hex +
  Math.round(a * 255)
    .toString(16)
    .padStart(2, "0");

const base = (c: ReturnType<typeof palette>) => ({
  layout: {
    background: { type: ColorType.Solid, color: "transparent" },
    textColor: c.mute,
    fontSize: 11,
    fontFamily: "IBM Plex Mono, monospace",
    panes: { separatorColor: c.line, separatorHoverColor: c.line },
  },
  grid: { vertLines: { visible: false }, horzLines: { color: alpha(c.line, 0.6) } },
  rightPriceScale: { borderColor: c.line },
  timeScale: { borderColor: c.line, rightOffset: 4 },
  crosshair: { mode: CrosshairMode.Normal },
  autoSize: true,
});

const line = (pts: Pt[]) => pts.map(([t, v]) => ({ time: t as Time, value: v }));

export default function PriceChart({
  d,
  ov,
  height = 560,
}: {
  d: StockDetail;
  ov: Overlays;
  height?: number;
}) {
  const el = useRef<HTMLDivElement>(null);
  const { theme } = useTheme();
  useEffect(() => {
    if (!el.current) return;
    const c = palette();
    const chart: IChartApi = createChart(el.current, base(c));
    const candles = chart.addSeries(CandlestickSeries, {
      upColor: c.up,
      downColor: c.down,
      borderVisible: false,
      wickUpColor: c.up,
      wickDownColor: c.down,
    });
    candles.setData(d.bars.map((b) => ({ time: b.t as Time, open: b.o, high: b.h, low: b.l, close: b.c })));

    if (ov.volume) {
      const vol = chart.addSeries(HistogramSeries, {
        priceFormat: { type: "volume" },
        priceScaleId: "vol",
        lastValueVisible: false,
        priceLineVisible: false,
      });
      vol.priceScale().applyOptions({ scaleMargins: { top: 0.82, bottom: 0 } });
      vol.setData(
        d.bars.map((b, i) => ({
          time: b.t as Time,
          value: b.v,
          color: i > 0 && b.c < d.bars[i - 1].c ? alpha(c.down, 0.35) : alpha(c.up, 0.35),
        })),
      );
    }
    const ma = (key: string, color: string) =>
      chart
        .addSeries(LineSeries, {
          color,
          lineWidth: 1,
          priceLineVisible: false,
          lastValueVisible: false,
          crosshairMarkerVisible: false,
        })
        .setData(line(d.indicators[key]));
    if (ov.sma20) ma("sma20", c.second);
    if (ov.sma50) ma("sma50", c.accent);
    if (ov.sma200) ma("sma200", c.third);
    if (ov.bb) {
      for (const k of ["bb_up", "bb_dn"]) {
        chart
          .addSeries(LineSeries, {
            color: alpha(c.mute, 0.7),
            lineWidth: 1,
            lineStyle: LineStyle.Dashed,
            priceLineVisible: false,
            lastValueVisible: false,
            crosshairMarkerVisible: false,
          })
          .setData(line(d.indicators[k]));
      }
    }
    let pane = 1;
    if (ov.rsi) {
      const r = chart.addSeries(LineSeries, { color: c.accent, lineWidth: 1, priceLineVisible: false }, pane);
      r.setData(line(d.indicators.rsi));
      r.createPriceLine({
        price: 70,
        color: alpha(c.down, 0.5),
        lineStyle: LineStyle.Dashed,
        lineWidth: 1,
        axisLabelVisible: false,
      });
      r.createPriceLine({
        price: 30,
        color: alpha(c.up, 0.5),
        lineStyle: LineStyle.Dashed,
        lineWidth: 1,
        axisLabelVisible: false,
      });
      pane++;
    }
    if (ov.macd) {
      chart.addSeries(HistogramSeries, { priceLineVisible: false, lastValueVisible: false }, pane).setData(
        d.indicators.macd_hist.map(([t, v]) => ({
          time: t as Time,
          value: v,
          color: v >= 0 ? alpha(c.up, 0.6) : alpha(c.down, 0.6),
        })),
      );
      chart
        .addSeries(
          LineSeries,
          { color: c.accent, lineWidth: 1, priceLineVisible: false, lastValueVisible: false },
          pane,
        )
        .setData(line(d.indicators.macd));
      chart
        .addSeries(
          LineSeries,
          { color: c.second, lineWidth: 1, priceLineVisible: false, lastValueVisible: false },
          pane,
        )
        .setData(line(d.indicators.macd_signal));
      pane++;
    }
    const panes = chart.panes();
    panes[0]?.setStretchFactor(3);
    for (let i = 1; i < panes.length; i++) panes[i].setStretchFactor(1);
    chart.timeScale().fitContent();
    return () => chart.remove();
  }, [d, ov, theme]);

  return <div ref={el} style={{ height }} className="w-full" />;
}

export function IntradayChart({
  bars,
  prevClose,
  height = 420,
}: {
  bars: { t: number; c: number; v: number }[];
  prevClose: number | null;
  height?: number;
}) {
  const el = useRef<HTMLDivElement>(null);
  const { theme } = useTheme();
  useEffect(() => {
    if (!el.current || !bars.length) return;
    const c = palette();
    const chart = createChart(el.current, {
      ...base(c),
      timeScale: { ...base(c).timeScale, timeVisible: true, secondsVisible: false },
    });
    const last = bars[bars.length - 1].c;
    const up = prevClose === null || last >= prevClose;
    const s = chart.addSeries(AreaSeries, {
      lineColor: up ? c.up : c.down,
      topColor: up ? alpha(c.up, 0.25) : alpha(c.down, 0.25),
      bottomColor: "rgba(0,0,0,0)",
      lineWidth: 2,
    });
    s.setData(bars.map((b) => ({ time: b.t as UTCTimestamp, value: b.c })));
    if (prevClose)
      s.createPriceLine({
        price: prevClose,
        color: c.mute,
        lineStyle: LineStyle.Dashed,
        lineWidth: 1,
        title: "prev close",
      });
    const vol = chart.addSeries(HistogramSeries, {
      priceFormat: { type: "volume" },
      priceScaleId: "vol",
      lastValueVisible: false,
      priceLineVisible: false,
      color: alpha(c.mute, 0.35),
    });
    vol.priceScale().applyOptions({ scaleMargins: { top: 0.85, bottom: 0 } });
    vol.setData(bars.map((b) => ({ time: b.t as UTCTimestamp, value: b.v })));
    chart.timeScale().fitContent();
    return () => chart.remove();
  }, [bars, prevClose, theme]);
  return <div ref={el} style={{ height }} className="w-full" />;
}
