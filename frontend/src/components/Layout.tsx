import clsx from "clsx";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { NavLink, useNavigate } from "react-router-dom";
import { useLiveStatus, useScreener } from "../lib/hooks";
import { pct } from "../lib/format";
import { useTheme } from "../lib/theme";

const NAV = [
  { to: "/", label: "Luck test" },
  { to: "/backtest", label: "Backtest" },
  { to: "/forward", label: "Forward test" },
  { to: "/signals", label: "Signals" },
  { to: "/market", label: "Market" },
  { to: "/data", label: "Data" },
  { to: "/methods", label: "Methods" },
];

const MARKET_STATE: Record<string, string> = {
  open: "open",
  pre: "pre-market",
  post: "after hours",
  closed: "closed",
};

export default function Layout({ children }: { children: ReactNode }) {
  const { status, connected } = useLiveStatus();
  const { theme, toggle } = useTheme();
  const ready = status?.status === "ready";

  return (
    <div className="flex min-h-full flex-col">
      <header className="border-line bg-panel sticky top-0 z-40 border-b">
        <div className="mx-auto flex h-14 max-w-[1440px] items-center gap-6 px-4 sm:px-6">
          <NavLink
            to="/"
            className="text-ink flex items-center gap-2 text-[15px] font-semibold tracking-tight"
          >
            <img src="/favicon.svg" alt="" className="h-6 w-6" />
            <span className="hidden sm:inline">factorlab</span>
          </NavLink>
          <nav className="flex h-full min-w-0 [scrollbar-width:none] items-center gap-5 overflow-x-auto">
            {NAV.map((n) => (
              <NavLink
                key={n.to}
                to={n.to}
                end={n.to === "/"}
                className={({ isActive }) =>
                  clsx(
                    "flex h-full shrink-0 items-center border-b-2 pt-0.5 text-sm",
                    isActive
                      ? "border-accent text-ink font-medium"
                      : "text-ink-2 hover:text-ink border-transparent",
                  )
                }
              >
                {n.label}
              </NavLink>
            ))}
          </nav>
          <div className="ml-auto flex shrink-0 items-center gap-4">
            {ready && <TickerSearch />}
            {status && (
              <span className="num text-mute hidden text-xs xl:inline">
                <span
                  className={clsx(
                    "mr-1.5 inline-block h-1.5 w-1.5 rounded-full align-middle",
                    status.market.is_open ? "bg-up" : "bg-mute",
                    !connected && "opacity-30",
                  )}
                />
                Market {MARKET_STATE[status.market.state]}
                {status.updated_at &&
                  ` · ${new Date(status.updated_at).toLocaleTimeString([], {
                    hour: "2-digit",
                    minute: "2-digit",
                  })}`}
              </span>
            )}
            <button
              type="button"
              onClick={toggle}
              aria-label={`Switch to ${theme === "dark" ? "light" : "dark"} theme`}
              className="border-line-2 text-ink-2 hover:bg-panel-2 h-8 w-8 rounded-md border text-sm"
            >
              {theme === "dark" ? "☀" : "☾"}
            </button>
          </div>
        </div>
      </header>
      <main className="mx-auto w-full max-w-[1440px] flex-1 px-4 py-5 sm:px-6">
        {ready ? children : <Boot message={status?.message} error={status?.error} />}
      </main>
      <footer className="text-mute mx-auto w-full max-w-[1440px] px-4 py-5 text-xs sm:px-6">
        Prices from Yahoo Finance, possibly delayed. A research project, not investment advice.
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
        aria-label="Find a stock"
        placeholder="Find a stock  /"
        className="border-line-2 bg-bg placeholder:text-mute hidden h-8 w-40 rounded-md border px-2.5 text-sm md:block"
      />
      {open && results.length > 0 && (
        <div className="border-line-2 bg-panel absolute right-0 mt-1 w-80 overflow-hidden rounded-lg border py-1 shadow-lg">
          {results.map((r, i) => (
            <button
              key={r.ticker}
              onMouseDown={() => go(r.ticker)}
              onMouseEnter={() => setSel(i)}
              className={clsx(
                "flex w-full items-center gap-3 px-3 py-1.5 text-left text-[13px]",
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
