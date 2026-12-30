"""FastAPI backend for OANDA Candlestick Chart, Strategy Studio, and AI Dataset Builder."""

from __future__ import annotations

import csv
from pathlib import Path
from typing import Any

import uvicorn
from fastapi import Cookie, FastAPI, HTTPException, Query, Response
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, PlainTextResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel

from ai_predictor import train_and_predict_next
from indicators import compute_all_indicators
from oanda_client import (
    DEFAULT_INSTRUMENTS,
    GRANULARITY_SECONDS,
    fetch_oanda_account_summary,
    fetch_oanda_candles,
    fetch_oanda_pricing,
)
from strategy_store import (
    add_annotation,
    delete_annotation,
    delete_strategy,
    export_dataset_csv,
    export_dataset_jsonl,
    list_annotations,
    list_strategies,
    load_oanda_config,
    save_oanda_config,
    save_strategy,
)
from user_store import (
    get_user_drawings,
    get_username_for_token,
    login_user,
    logout_token,
    register_user,
    save_user_drawings,
)

BASE_DIR = Path(__file__).parent
STATIC_DIR = BASE_DIR / "static"
STATIC_DIR.mkdir(exist_ok=True)

app = FastAPI(title="OANDA Candlestick & AI Strategy Studio", version="1.0.0")
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["*"],
    allow_headers=["*"],
)


class OandaConfigPayload(BaseModel):
    api_key: str = ""
    account_id: str = ""
    env: str = "practice"


class StrategyPayload(BaseModel):
    id: str | None = None
    name: str
    direction: str = "BOTH"
    timeframes: list[str] = ["H1"]
    entry_rules: str = ""
    confirmation_rules: str = ""
    exit_invalidation: str = ""


class AnnotationPayload(BaseModel):
    instrument: str
    granularity: str
    time: int
    iso_time: str = ""
    price: float
    label: str = "BUY_SETUP"
    strategy_id: str = ""
    strategy_name: str = ""
    explanation: str = ""
    features: dict[str, Any] = {}
    window: list[dict[str, Any]] = []
    future_outcome: dict[str, Any] = {}


class PredictPayload(BaseModel):
    instrument: str = "EUR_USD"
    granularity: str = "H1"
    count: int = 300
    horizon: int = 1


class AuthPayload(BaseModel):
    username: str
    password: str


class DrawingsPayload(BaseModel):
    instrument: str
    granularity: str
    drawings: list[dict[str, Any]] = []
    presets: dict[str, Any] | None = None


def _resolved_creds() -> tuple[str, str, str]:
    cfg = load_oanda_config()
    return cfg.get("api_key", ""), cfg.get("account_id", ""), cfg.get("env", "practice")


def _parse_csv_line(ln: str) -> dict[str, Any] | None:
    parts = ln.split(",")
    if len(parts) < 8:
        return None
    return {
        "time": int(parts[0]),
        "iso_time": parts[1],
        "open": float(parts[2]),
        "high": float(parts[3]),
        "low": float(parts[4]),
        "close": float(parts[5]),
        "volume": int(parts[6]),
        "complete": parts[7] == "True",
    }


def _load_cached_candles(
    instrument: str,
    granularity: str,
    limit: int = 150000,
    from_date: str | None = None,
) -> list[dict[str, Any]]:
    import os

    csv_path = BASE_DIR / "data" / "candles" / f"{instrument}_{granularity}.csv"
    if not csv_path.exists():
        return []

    if from_date:
        target = from_date.strip()
        rows: list[dict[str, Any]] = []
        cap = min(limit, 60000) if limit > 0 else 60000
        with csv_path.open("r", encoding="utf-8") as f:
            header = f.readline()
            for ln in f:
                ln = ln.strip()
                if not ln:
                    continue
                row = _parse_csv_line(ln)
                if row and row["iso_time"] >= target:
                    rows.append(row)
                    if len(rows) >= cap:
                        break
        return rows

    if limit > 0:
        # Fast binary tail read so multi-million-row CSVs load in milliseconds
        lines: list[bytes] = []
        chunk_size = 1024 * 512
        with csv_path.open("rb") as f:
            f.seek(0, os.SEEK_END)
            pos = f.tell()
            rem = b""
            while pos > 0 and len(lines) <= limit + 1:
                read_sz = min(chunk_size, pos)
                pos -= read_sz
                f.seek(pos)
                buf = f.read(read_sz) + rem
                parts = buf.split(b"\n")
                rem = parts[0]
                lines = parts[1:] + lines
            if rem:
                lines = [rem] + lines
        text_lines = [ln.decode("utf-8") for ln in lines if ln.strip()]
        if text_lines and text_lines[0].startswith("time,"):
            text_lines = text_lines[1:]
        text_lines = text_lines[-limit:]
        rows = []
        for ln in text_lines:
            row = _parse_csv_line(ln)
            if row:
                rows.append(row)
        return rows

    rows = []
    with csv_path.open("r", encoding="utf-8") as f:
        reader = csv.DictReader(f)
        for r in reader:
            rows.append(
                {
                    "time": int(r["time"]),
                    "iso_time": r["iso_time"],
                    "open": float(r["open"]),
                    "high": float(r["high"]),
                    "low": float(r["low"]),
                    "close": float(r["close"]),
                    "volume": int(r["volume"]),
                    "complete": r.get("complete", "True") == "True",
                }
            )
    return rows


@app.get("/")
async def serve_index() -> FileResponse:
    return FileResponse(STATIC_DIR / "index.html")


@app.get("/api/meta")
async def get_meta() -> dict[str, Any]:
    api_key, account_id, env = _resolved_creds()
    return {
        "instruments": DEFAULT_INSTRUMENTS,
        "granularities": list(GRANULARITY_SECONDS.keys()),
        "oanda_configured": bool(api_key),
        "account_id": account_id,
        "env": env,
    }


@app.post("/api/config")
async def update_config(payload: OandaConfigPayload) -> dict[str, Any]:
    cfg = save_oanda_config(payload.api_key, payload.account_id, payload.env)
    return {
        "ok": True,
        "oanda_configured": bool(cfg["api_key"]),
        "account_id": cfg["account_id"],
        "env": cfg["env"],
    }


@app.get("/api/candles")
async def get_candles(
    instrument: str = Query("EUR_USD"),
    granularity: str = Query("H1"),
    count: int = Query(300, ge=0, le=50000),
    from_date: str | None = Query(None),
    price: str = Query("M"),
) -> dict[str, Any]:
    api_key, _, env = _resolved_creds()
    if count == 0 or from_date:
        # Load up to 150,000 bars (covers 100% of H1, H2, H3, H4, H6..M back to 2006)
        # or 50,000 bars starting from `from_date` for M30..S5
        lim = 50000 if from_date else 150000
        cached = _load_cached_candles(instrument, granularity, limit=lim, from_date=from_date)
        if cached:
            if not from_date and api_key:
                try:
                    live_tail = await fetch_oanda_candles(
                        instrument=instrument,
                        granularity=granularity,
                        count=50,
                        price=price,
                        api_key=api_key,
                        env=env,
                    )
                    last_cached_ts = cached[-1]["time"]
                    for lc in live_tail.get("candles", []):
                        if lc["time"] == last_cached_ts:
                            cached[-1] = lc
                        elif lc["time"] > last_cached_ts:
                            cached.append(lc)
                            last_cached_ts = lc["time"]
                except Exception:
                    pass
            indicators = compute_all_indicators(cached)
            return {
                "source": "oanda_cached_history",
                "instrument": instrument,
                "granularity": granularity,
                "candles": cached,
                "indicators": indicators,
            }
        count = 2000

    try:
        result = await fetch_oanda_candles(
            instrument=instrument,
            granularity=granularity,
            count=count,
            price=price,
            api_key=api_key or None,
            env=env,
        )
    except Exception as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    indicators = compute_all_indicators(result["candles"])
    result["indicators"] = indicators
    return result


@app.get("/api/pricing")
async def get_pricing(instrument: str = Query("EUR_USD")) -> dict[str, Any]:
    api_key, account_id, env = _resolved_creds()
    try:
        return await fetch_oanda_pricing(
            instrument=instrument,
            api_key=api_key or None,
            account_id=account_id or None,
            env=env,
        )
    except Exception as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@app.get("/api/realtime")
async def get_realtime(
    instrument: str = Query("XAU_USD"),
    granularity: str = Query("H1"),
    price: str = Query("M"),
) -> dict[str, Any]:
    """Fast 1-second realtime endpoint returning latest 3 candles + live Bid/Ask/Spread."""
    api_key, account_id, env = _resolved_creds()
    try:
        candles_res = await fetch_oanda_candles(
            instrument=instrument,
            granularity=granularity,
            count=3,
            price=price,
            api_key=api_key or None,
            env=env,
        )
        pricing_res = await fetch_oanda_pricing(
            instrument=instrument,
            api_key=api_key or None,
            account_id=account_id or None,
            env=env,
        )
        return {
            "source": candles_res.get("source"),
            "instrument": candles_res.get("instrument", instrument),
            "granularity": candles_res.get("granularity", granularity),
            "candles": candles_res.get("candles", []),
            "pricing": pricing_res,
        }
    except Exception as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@app.get("/api/account")
async def get_account() -> dict[str, Any]:
    api_key, account_id, env = _resolved_creds()
    try:
        return await fetch_oanda_account_summary(
            api_key=api_key or None,
            account_id=account_id or None,
            env=env,
        )
    except Exception as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@app.get("/api/strategies")
async def api_list_strategies() -> list[dict[str, Any]]:
    return list_strategies()


@app.post("/api/strategies")
async def api_save_strategy(payload: StrategyPayload) -> dict[str, Any]:
    return save_strategy(payload.model_dump())


@app.delete("/api/strategies/{strategy_id}")
async def api_delete_strategy(strategy_id: str) -> dict[str, bool]:
    if not delete_strategy(strategy_id):
        raise HTTPException(status_code=404, detail="Strategy not found")
    return {"ok": True}


@app.get("/api/annotations")
async def api_list_annotations(
    instrument: str | None = None,
    granularity: str | None = None,
) -> list[dict[str, Any]]:
    return list_annotations(instrument=instrument, granularity=granularity)


@app.post("/api/annotations")
async def api_add_annotation(payload: AnnotationPayload) -> dict[str, Any]:
    return add_annotation(payload.model_dump())


@app.delete("/api/annotations/{annotation_id}")
async def api_delete_annotation(annotation_id: str) -> dict[str, bool]:
    if not delete_annotation(annotation_id):
        raise HTTPException(status_code=404, detail="Annotation not found")
    return {"ok": True}


@app.post("/api/predict")
async def api_predict(payload: PredictPayload) -> dict[str, Any]:
    api_key, _, env = _resolved_creds()
    if payload.count == 0:
        cached = _load_cached_candles(payload.instrument, payload.granularity, limit=20000)
        if cached:
            indicators = compute_all_indicators(cached)
            pred = train_and_predict_next(cached, indicators, horizon=payload.horizon)
            pred["source"] = "oanda_cached_history"
            pred["instrument"] = payload.instrument
            pred["granularity"] = payload.granularity
            return pred

    try:
        data = await fetch_oanda_candles(
            instrument=payload.instrument,
            granularity=payload.granularity,
            count=payload.count or 1000,
            api_key=api_key or None,
            env=env,
        )
    except Exception as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    indicators = compute_all_indicators(data["candles"])
    pred = train_and_predict_next(data["candles"], indicators, horizon=payload.horizon)
    pred["source"] = data["source"]
    pred["instrument"] = payload.instrument
    pred["granularity"] = payload.granularity
    return pred


@app.get("/api/export/jsonl")
async def api_export_jsonl() -> PlainTextResponse:
    content = export_dataset_jsonl()
    return PlainTextResponse(
        content=content,
        media_type="application/x-ndjson",
        headers={"Content-Disposition": "attachment; filename=ai_strategy_dataset.jsonl"},
    )


@app.get("/api/export/csv")
async def api_export_csv() -> PlainTextResponse:
    content = export_dataset_csv()
    return PlainTextResponse(
        content=content,
        media_type="text/csv",
        headers={"Content-Disposition": "attachment; filename=ai_strategy_dataset.csv"},
    )


# --- User Auth & Per-User Drawings ---
@app.get("/api/auth/me")
async def api_auth_me(session_token: str | None = Cookie(default=None)) -> dict[str, Any]:
    uname = get_username_for_token(session_token)
    return {"authenticated": bool(uname), "username": uname}


@app.post("/api/auth/register")
async def api_auth_register(payload: AuthPayload, response: Response) -> dict[str, Any]:
    try:
        res = register_user(payload.username, payload.password)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    response.set_cookie(key="session_token", value=res["token"], httponly=True, samesite="lax", max_age=2592000)
    return {"ok": True, "username": res["username"]}


@app.post("/api/auth/login")
async def api_auth_login(payload: AuthPayload, response: Response) -> dict[str, Any]:
    try:
        res = login_user(payload.username, payload.password)
    except ValueError as exc:
        raise HTTPException(status_code=401, detail=str(exc)) from exc
    response.set_cookie(key="session_token", value=res["token"], httponly=True, samesite="lax", max_age=2592000)
    return {"ok": True, "username": res["username"]}


@app.post("/api/auth/logout")
async def api_auth_logout(response: Response, session_token: str | None = Cookie(default=None)) -> dict[str, Any]:
    logout_token(session_token)
    response.delete_cookie("session_token")
    return {"ok": True}


@app.get("/api/drawings")
async def api_get_drawings(
    instrument: str = Query("XAU_USD"),
    granularity: str = Query("H1"),
    session_token: str | None = Cookie(default=None),
) -> dict[str, Any]:
    uname = get_username_for_token(session_token)
    if not uname:
        return {"authenticated": False, "username": None, "drawings": [], "presets": {}}
    res = get_user_drawings(uname, instrument, granularity)
    res["authenticated"] = True
    return res


@app.put("/api/drawings")
async def api_save_drawings(
    payload: DrawingsPayload,
    session_token: str | None = Cookie(default=None),
) -> dict[str, Any]:
    uname = get_username_for_token(session_token)
    if not uname:
        raise HTTPException(status_code=401, detail="Sign in to save drawings to your account.")
    return save_user_drawings(
        username=uname,
        instrument=payload.instrument,
        granularity=payload.granularity,
        drawings=payload.drawings,
        presets=payload.presets,
    )


app.mount("/static", StaticFiles(directory=STATIC_DIR), name="static")

if __name__ == "__main__":
    uvicorn.run("app:app", host="127.0.0.1", port=8000, reload=True)
