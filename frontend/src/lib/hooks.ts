import { useEffect, useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { api, type Status } from "../api";
import { scoreUniverse } from "./scoring";
import { useSettings } from "./settings";

/** Subscribe to server-sent status events; refetch data whenever the server's data version bumps. */
export function useLiveStatus() {
  const qc = useQueryClient();
  const lastVersion = useRef<number | null>(null);
  const [connected, setConnected] = useState(false);
  const q = useQuery({
    queryKey: ["status"],
    queryFn: api.status,
    refetchInterval: (query) => (query.state.data?.status === "ready" ? false : 2000),
  });

  useEffect(() => {
    let es: EventSource | null = null;
    let retry: number | undefined;
    const connect = () => {
      es = new EventSource("/api/stream");
      es.onopen = () => setConnected(true);
      es.addEventListener("status", (ev) => {
        const st = JSON.parse((ev as MessageEvent).data) as Status;
        qc.setQueryData(["status"], st);
        if (st.status === "ready" && lastVersion.current !== null && st.version !== lastVersion.current) {
          qc.invalidateQueries({
            predicate: (qq) => ["overview", "screener", "stock"].includes(qq.queryKey[0] as string),
          });
        }
        lastVersion.current = st.version;
      });
      es.onerror = () => {
        setConnected(false);
        es?.close();
        retry = window.setTimeout(connect, 5000);
      };
    };
    connect();
    return () => {
      es?.close();
      window.clearTimeout(retry);
    };
  }, [qc]);

  return { status: q.data, connected };
}

export function useScreener() {
  return useQuery({ queryKey: ["screener"], queryFn: api.screener });
}

export function useFactors() {
  return useQuery({ queryKey: ["factors"], queryFn: api.factors, staleTime: Infinity });
}

/** Universe scored with the user's current weights (recomputed client-side on every slider move). */
export function useScored() {
  const { weights, sectorNeutral, quantile } = useSettings();
  const q = useScreener();
  const scored = useMemo(
    () => (q.data ? scoreUniverse(q.data.rows, weights, sectorNeutral, quantile) : []),
    [q.data, weights, sectorNeutral, quantile],
  );
  return { ...q, scored };
}

export function useDebounced<T>(value: T, ms: number): T {
  const [v, setV] = useState(value);
  useEffect(() => {
    const id = window.setTimeout(() => setV(value), ms);
    return () => window.clearTimeout(id);
  }, [value, ms]);
  return v;
}

/** Callback ref + observed width (works even if the element mounts later). */
export function useElementWidth<T extends HTMLElement>() {
  const [el, setEl] = useState<T | null>(null);
  const [w, setW] = useState(0);
  useEffect(() => {
    if (!el) return;
    const ro = new ResizeObserver(([e]) => setW(e.contentRect.width));
    ro.observe(el);
    return () => ro.disconnect();
  }, [el]);
  return [setEl, w] as const;
}
