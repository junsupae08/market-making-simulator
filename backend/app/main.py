"""FastAPI app: REST endpoints, server-sent events, and the built frontend."""

from __future__ import annotations

import asyncio
import json
import logging
from contextlib import asynccontextmanager

from fastapi import FastAPI, HTTPException, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.middleware.gzip import GZipMiddleware
from fastapi.responses import FileResponse, StreamingResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field
from starlette.concurrency import run_in_threadpool

from . import backtest as bt
from .config import FRONTEND_DIST
from .engine import ENGINE
from .factors import DEFAULT_WEIGHTS, factor_meta

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s: %(message)s")


@asynccontextmanager
async def lifespan(app: FastAPI):
    ENGINE.start()
    yield
    ENGINE.stop()


app = FastAPI(title="S&P 500 Factor Lab", version="1.0.0", lifespan=lifespan)
app.add_middleware(GZipMiddleware, minimum_size=1000)
app.add_middleware(CORSMiddleware, allow_origins=["*"], allow_methods=["*"], allow_headers=["*"])


def _require_ready():
    if ENGINE.status != "ready":
        raise HTTPException(503, detail=ENGINE.message)


class BacktestRequest(BaseModel):
    weights: dict[str, float] = Field(default_factory=lambda: dict(DEFAULT_WEIGHTS))
    rebalance_days: int = Field(21, ge=1, le=126)
    quantile: float = Field(0.1, gt=0.0, le=0.5)
    cost_bps: float = Field(5.0, ge=0, le=200)
    lag: int = Field(1, ge=0, le=5)
    mode: str = Field("long_short", pattern="^(long_short|long_only)$")
    sector_neutral: bool = True
    beta_neutral: bool = False
    start: str | None = None
    end: str | None = None

    def params(self) -> bt.BacktestParams:
        return bt.BacktestParams(**self.model_dump())


class WalkForwardRequest(BacktestRequest):
    split: str


@app.get("/api/status")
def status():
    return ENGINE.status_dict()


@app.get("/api/factors")
def factors():
    return {"factors": factor_meta(), "default_weights": DEFAULT_WEIGHTS}


@app.get("/api/overview")
def overview():
    _require_ready()
    return ENGINE.overview | {"version": ENGINE.version}


@app.get("/api/screener")
def screener():
    _require_ready()
    return ENGINE.screener()


@app.get("/api/stock/{ticker}")
async def stock(ticker: str, range: str = "2y"):
    _require_ready()
    out = await run_in_threadpool(ENGINE.stock, ticker, range)
    if out is None:
        raise HTTPException(404, detail=f"{ticker} is not in the S&P 500 universe")
    return out


@app.get("/api/stock/{ticker}/intraday")
async def stock_intraday(ticker: str):
    _require_ready()
    try:
        return await run_in_threadpool(ENGINE.intraday, ticker)
    except Exception as exc:
        raise HTTPException(502, detail=f"intraday fetch failed: {exc}") from exc


@app.post("/api/backtest")
async def run_backtest(req: BacktestRequest):
    _require_ready()
    try:
        return await run_in_threadpool(ENGINE.run_backtest, req.params())
    except ValueError as exc:
        raise HTTPException(400, detail=str(exc)) from exc


@app.post("/api/backtest/walk-forward")
async def walk_forward(req: WalkForwardRequest):
    _require_ready()
    data = req.model_dump()
    split = data.pop("split")
    try:
        return await run_in_threadpool(ENGINE.walk_forward, bt.BacktestParams(**data), split)
    except ValueError as exc:
        raise HTTPException(400, detail=str(exc)) from exc


@app.get("/api/stream")
async def stream(request: Request):
    """Server-sent events: pushes a message whenever the data version changes."""

    async def gen():
        last = None
        beat = 0
        while not await request.is_disconnected() and not ENGINE.stopping:
            st = ENGINE.status_dict()
            key = (st["version"], st["status"], st["message"])
            if key != last:
                last = key
                yield f"event: status\ndata: {json.dumps(st)}\n\n"
            beat += 1
            if beat % 15 == 0:
                yield ": keep-alive\n\n"
            await asyncio.sleep(2)

    return StreamingResponse(
        gen(),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
    )


if FRONTEND_DIST.exists():
    app.mount("/assets", StaticFiles(directory=FRONTEND_DIST / "assets"), name="assets")

    @app.get("/{path:path}", include_in_schema=False)
    def spa(path: str):
        f = (FRONTEND_DIST / path).resolve()
        if path and f.is_file() and FRONTEND_DIST.resolve() in f.parents:
            return FileResponse(f)
        return FileResponse(FRONTEND_DIST / "index.html")
