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

export interface Overlays {
  sma20: boolean;
  sma50: boolean;
  sma200: boolean;
  bb: boolean;
  volume: boolean;
  rsi: boolean;
  macd: boolean;
}

const BASE = {
  layout: {
    background: { type: ColorType.Solid, color: "transparent" },
    textColor: "#707276",
    fontSize: 10,
    fontFamily: "IBM Plex Mono, monospace",
    panes: { separatorColor: "#23262b", separatorHoverColor: "#30343a" },
  },
  grid: { vertLines: { visible: false }, horzLines: { color: "#1a1d21" } },
  rightPriceScale: { borderColor: "#23262b" },
  timeScale: { borderColor: "#23262b", rightOffset: 4 },
  crosshair: { mode: CrosshairMode.Normal },
  autoSize: true,
};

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
  useEffect(() => {
    if (!el.current) return;
    const chart: IChartApi = createChart(el.current, BASE);
    const candles = chart.addSeries(CandlestickSeries, {
      upColor: "#4fae7d",
      downColor: "#d9605a",
      borderVisible: false,
      wickUpColor: "#4fae7d",
      wickDownColor: "#d9605a",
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
          color: i > 0 && b.c < d.bars[i - 1].c ? "rgba(217,96,90,.35)" : "rgba(79,174,125,.35)",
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
    if (ov.sma20) ma("sma20", "#d6a656");
    if (ov.sma50) ma("sma50", "#7fa7d9");
    if (ov.sma200) ma("sma200", "#b48ad6");
    if (ov.bb) {
      for (const k of ["bb_up", "bb_dn"]) {
        chart
          .addSeries(LineSeries, {
            color: "rgba(112,114,118,.7)",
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
      const r = chart.addSeries(
        LineSeries,
        { color: "#7fa7d9", lineWidth: 1, priceLineVisible: false },
        pane,
      );
      r.setData(line(d.indicators.rsi));
      r.createPriceLine({
        price: 70,
        color: "rgba(217,96,90,.5)",
        lineStyle: LineStyle.Dashed,
        lineWidth: 1,
        axisLabelVisible: false,
      });
      r.createPriceLine({
        price: 30,
        color: "rgba(79,174,125,.5)",
        lineStyle: LineStyle.Dashed,
        lineWidth: 1,
        axisLabelVisible: false,
      });
      pane++;
    }
    if (ov.macd) {
      chart
        .addSeries(HistogramSeries, { priceLineVisible: false, lastValueVisible: false }, pane)
        .setData(
          d.indicators.macd_hist.map(([t, v]) => ({
            time: t as Time,
            value: v,
            color: v >= 0 ? "rgba(79,174,125,.6)" : "rgba(217,96,90,.6)",
          })),
        );
      chart
        .addSeries(
          LineSeries,
          { color: "#7fa7d9", lineWidth: 1, priceLineVisible: false, lastValueVisible: false },
          pane,
        )
        .setData(line(d.indicators.macd));
      chart
        .addSeries(
          LineSeries,
          { color: "#d6a656", lineWidth: 1, priceLineVisible: false, lastValueVisible: false },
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
  }, [d, ov]);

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
  useEffect(() => {
    if (!el.current || !bars.length) return;
    const chart = createChart(el.current, {
      ...BASE,
      timeScale: { ...BASE.timeScale, timeVisible: true, secondsVisible: false },
    });
    const last = bars[bars.length - 1].c;
    const up = prevClose === null || last >= prevClose;
    const s = chart.addSeries(AreaSeries, {
      lineColor: up ? "#4fae7d" : "#d9605a",
      topColor: up ? "rgba(79,174,125,.25)" : "rgba(217,96,90,.25)",
      bottomColor: "rgba(0,0,0,0)",
      lineWidth: 2,
    });
    s.setData(bars.map((b) => ({ time: b.t as UTCTimestamp, value: b.c })));
    if (prevClose)
      s.createPriceLine({
        price: prevClose,
        color: "#707276",
        lineStyle: LineStyle.Dashed,
        lineWidth: 1,
        title: "prev close",
      });
    const vol = chart.addSeries(HistogramSeries, {
      priceFormat: { type: "volume" },
      priceScaleId: "vol",
      lastValueVisible: false,
      priceLineVisible: false,
      color: "rgba(112,114,118,.35)",
    });
    vol.priceScale().applyOptions({ scaleMargins: { top: 0.85, bottom: 0 } });
    vol.setData(bars.map((b) => ({ time: b.t as UTCTimestamp, value: b.v })));
    chart.timeScale().fitContent();
    return () => chart.remove();
  }, [bars, prevClose]);
  return <div ref={el} style={{ height }} className="w-full" />;
}
