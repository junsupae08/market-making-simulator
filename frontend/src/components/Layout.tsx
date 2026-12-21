import clsx from "clsx";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { NavLink, useNavigate } from "react-router-dom";
import { useLiveStatus, useScreener } from "../lib/hooks";
import { pct } from "../lib/format";

const NAV = [
  { to: "/", label: "Market" },
  { to: "/screener", label: "Signals" },
  { to: "/backtest", label: "Backtest" },
  { to: "/methodology", label: "Notes" },
];

const MARKET_STATE: Record<string, string> = {
  open: "open",
  pre: "pre-market",
  post: "after hours",
  closed: "closed",
};

export default function Layout({ children }: { children: ReactNode }) {
  const { status, connected } = useLiveStatus();
  const ready = status?.status === "ready";

  return (
    <div className="flex min-h-full flex-col">
      <header className="border-line bg-bg sticky top-0 z-40 border-b">
        <div className="mx-auto flex h-11 max-w-[1600px] items-center gap-8 px-4">
          <NavLink to="/" className="num text-ink text-[13px] font-medium tracking-tight">
            factorlab
          </NavLink>
          <nav className="flex h-full items-center gap-5">
            {NAV.map((n) => (
              <NavLink
                key={n.to}
                to={n.to}
                end={n.to === "/"}
                className={({ isActive }) =>
                  clsx(
                    "flex h-full items-center border-b text-[13px]",
                    isActive ? "border-ink text-ink" : "text-mute hover:text-ink-2 border-transparent",
                  )
                }
              >
                {n.label}
              </NavLink>
            ))}
          </nav>
          <div className="ml-auto flex items-center gap-5">
            {ready && <TickerSearch />}
            {status && (
              <span className="num text-mute hidden text-[11px] md:inline">
                <span
                  className={clsx(
                    "mr-1.5 inline-block h-1.5 w-1.5 rounded-full align-middle",
                    status.market.is_open ? "bg-up" : "bg-mute",
                    !connected && "opacity-30",
                  )}
                />
                mkt {MARKET_STATE[status.market.state]}
                {status.updated_at &&
                  ` · ${new Date(status.updated_at).toLocaleTimeString([], {
                    hour: "2-digit",
                    minute: "2-digit",
                  })}`}
              </span>
            )}
          </div>
        </div>
      </header>
      <main className="mx-auto w-full max-w-[1600px] flex-1 px-4 py-4">
        {ready ? children : <Boot message={status?.message} error={status?.error} />}
      </main>
      <footer className="text-mute mx-auto w-full max-w-[1600px] px-4 py-3 text-[11px]">
        Prices from Yahoo Finance, possibly delayed. Not investment advice.
      </footer>
    </div>
  );
}

function Boot({ message, error }: { message?: string; error?: string | null }) {
  return (
    <div className="py-32 text-center text-sm">
      <div className={error ? "text-down" : "text-ink-2"}>{message ?? "Connecting…"}</div>
    </div>
  );
}

function TickerSearch() {
  const { data } = useScreener();
  const nav = useNavigate();
  const [q, setQ] = useState("");
  const [open, setOpen] = useState(false);
  const [sel, setSel] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "/" && document.activeElement?.tagName !== "INPUT") {
        e.preventDefault();
        inputRef.current?.focus();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const results = useMemo(() => {
    if (!data || !q.trim()) return [];
    const s = q.trim().toUpperCase();
    const byTicker = data.rows
      .filter((r) => r.ticker.startsWith(s))
      .sort((a, b) => a.ticker.length - b.ticker.length);
    const byName = data.rows.filter((r) => !r.ticker.startsWith(s) && r.name.toUpperCase().includes(s));
    return [...byTicker, ...byName].slice(0, 8);
  }, [data, q]);

  const go = (t: string) => {
    nav(`/stock/${t}`);
    setQ("");
    setOpen(false);
    inputRef.current?.blur();
  };

  return (
    <div className="relative">
      <input
        ref={inputRef}
        value={q}
        onChange={(e) => {
          setQ(e.target.value);
          setOpen(true);
          setSel(0);
        }}
        onFocus={() => setOpen(true)}
        onBlur={() => setTimeout(() => setOpen(false), 150)}
        onKeyDown={(e) => {
          if (e.key === "ArrowDown") setSel((s) => Math.min(s + 1, results.length - 1));
          if (e.key === "ArrowUp") setSel((s) => Math.max(s - 1, 0));
          if (e.key === "Enter" && results[sel]) go(results[sel].ticker);
          if (e.key === "Escape") inputRef.current?.blur();
        }}
        placeholder="Ticker  /"
        className="num border-line bg-panel placeholder:text-mute focus:border-line-2 w-44 border px-2 py-1 text-xs focus:outline-none"
      />
      {open && results.length > 0 && (
        <div className="border-line-2 bg-panel absolute right-0 mt-1 w-72 border">
          {results.map((r, i) => (
            <button
              key={r.ticker}
              onMouseDown={() => go(r.ticker)}
              onMouseEnter={() => setSel(i)}
              className={clsx(
                "flex w-full items-center gap-3 px-2 py-1 text-left text-xs",
                i === sel && "bg-panel-2",
              )}
            >
              <span className="num w-12">{r.ticker}</span>
              <span className="text-ink-2 flex-1 truncate">{r.name}</span>
              <span className={clsx("num", (r.chg_1d ?? 0) >= 0 ? "text-up" : "text-down")}>
                {pct(r.chg_1d)}
              </span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
