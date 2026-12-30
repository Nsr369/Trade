"""OANDA v20 REST API client with realistic demo data fallback."""

from __future__ import annotations

import math
import os
import random
from datetime import datetime, timedelta, timezone
from typing import Any

import httpx

OANDA_URLS = {
    "practice": "https://api-fxpractice.oanda.com",
    "live": "https://api-fxtrade.oanda.com",
}

GRANULARITY_SECONDS = {
    "S5": 5,
    "S10": 10,
    "S15": 15,
    "S30": 30,
    "M1": 60,
    "M2": 120,
    "M4": 240,
    "M5": 300,
    "M10": 600,
    "M15": 900,
    "M30": 1800,
    "H1": 3600,
    "H2": 7200,
    "H3": 10800,
    "H4": 14400,
    "H6": 21600,
    "H8": 28800,
    "H12": 43200,
    "D": 86400,
    "W": 604800,
    "M": 2592000,
}

DEFAULT_INSTRUMENTS = [
    "EUR_USD",
    "GBP_USD",
    "USD_JPY",
    "XAU_USD",
    "AUD_USD",
    "USD_CAD",
    "EUR_JPY",
    "GBP_JPY",
    "NAS100_USD",
    "SPX500_USD",
]

BASE_PRICES = {
    "EUR_USD": 1.0850,
    "GBP_USD": 1.2680,
    "USD_JPY": 151.40,
    "XAU_USD": 2645.00,
    "AUD_USD": 0.6520,
    "USD_CAD": 1.3890,
    "EUR_JPY": 164.20,
    "GBP_JPY": 191.80,
    "NAS100_USD": 20850.0,
    "SPX500_USD": 5980.0,
}


def get_credentials(
    api_key: str | None = None,
    account_id: str | None = None,
    env: str | None = None,
) -> tuple[str, str, str]:
    """Resolve OANDA credentials from arguments or environment variables."""
    key = (api_key or os.getenv("OANDA_API_KEY") or "").strip()
    acc = (account_id or os.getenv("OANDA_ACCOUNT_ID") or "").strip()
    environment = (env or os.getenv("OANDA_ENV") or "practice").strip().lower()
    if environment not in OANDA_URLS:
        environment = "practice"
    return key, acc, environment


async def fetch_oanda_candles(
    instrument: str = "EUR_USD",
    granularity: str = "H1",
    count: int = 300,
    price: str = "M",
    api_key: str | None = None,
    env: str | None = None,
) -> dict[str, Any]:
    """Fetch OHLCV candles from OANDA v20 API, or generate demo data if no API key."""
    key, _, environment = get_credentials(api_key=api_key, env=env)
    count = max(10, min(int(count), 5000))

    if not key:
        candles = generate_demo_candles(instrument, granularity, count)
        return {
            "source": "demo",
            "instrument": instrument,
            "granularity": granularity,
            "candles": candles,
            "note": "Running in Demo Mode. Add your OANDA API key in Settings to stream live market data.",
        }

    base_url = OANDA_URLS[environment]
    url = f"{base_url}/v3/instruments/{instrument}/candles"
    headers = {"Authorization": f"Bearer {key}"}
    params = {
        "granularity": granularity,
        "count": count,
        "price": price,
    }

    async with httpx.AsyncClient(timeout=15.0) as client:
        resp = await client.get(url, headers=headers, params=params)
        if resp.status_code != 200:
            detail = resp.text
            try:
                detail = resp.json().get("errorMessage", detail)
            except Exception:
                pass
            raise RuntimeError(f"OANDA API error ({resp.status_code}): {detail}")

        data = resp.json()

    price_key = {"M": "mid", "B": "bid", "A": "ask"}.get(price, "mid")
    candles = []
    for c in data.get("candles", []):
        ohlc = c.get(price_key) or c.get("mid") or c.get("bid") or c.get("ask")
        if not ohlc:
            continue
        dt = datetime.fromisoformat(c["time"].replace("Z", "+00:00"))
        candles.append(
            {
                "time": int(dt.timestamp()),
                "iso_time": dt.isoformat(),
                "open": float(ohlc["o"]),
                "high": float(ohlc["h"]),
                "low": float(ohlc["l"]),
                "close": float(ohlc["c"]),
                "volume": int(c.get("volume", 0)),
                "complete": bool(c.get("complete", True)),
            }
        )

    return {
        "source": f"oanda_{environment}",
        "instrument": data.get("instrument", instrument),
        "granularity": data.get("granularity", granularity),
        "candles": candles,
    }


async def fetch_all_oanda_candles(
    instrument: str = "XAU_USD",
    granularity: str = "H1",
    price: str = "M",
    api_key: str | None = None,
    env: str | None = None,
    max_batches: int = 200,
) -> dict[str, Any]:
    """Paginate backwards through OANDA v20 API to download all available historical candles."""
    import asyncio

    key, _, environment = get_credentials(api_key=api_key, env=env)
    if not key:
        raise RuntimeError("OANDA API key is required to download all historical candles.")

    base_url = OANDA_URLS[environment]
    url = f"{base_url}/v3/instruments/{instrument}/candles"
    headers = {"Authorization": f"Bearer {key}"}
    price_key = {"M": "mid", "B": "bid", "A": "ask"}.get(price, "mid")

    by_time: dict[int, dict[str, Any]] = {}
    to_iso: str | None = None

    async with httpx.AsyncClient(timeout=20.0) as client:
        for _ in range(max_batches):
            params: dict[str, Any] = {
                "granularity": granularity,
                "count": 5000,
                "price": price,
            }
            if to_iso:
                params["to"] = to_iso

            resp = await client.get(url, headers=headers, params=params)
            if resp.status_code != 200:
                detail = resp.text
                try:
                    detail = resp.json().get("errorMessage", detail)
                except Exception:
                    pass
                raise RuntimeError(f"OANDA API error ({resp.status_code}): {detail}")

            raw_candles = resp.json().get("candles", [])
            if not raw_candles:
                break

            added = 0
            earliest_iso: str | None = None
            for c in raw_candles:
                ohlc = c.get(price_key) or c.get("mid") or c.get("bid") or c.get("ask")
                if not ohlc:
                    continue
                dt = datetime.fromisoformat(c["time"].replace("Z", "+00:00"))
                ts = int(dt.timestamp())
                if earliest_iso is None or c["time"] < earliest_iso:
                    earliest_iso = c["time"]
                if ts not in by_time:
                    by_time[ts] = {
                        "time": ts,
                        "iso_time": dt.isoformat(),
                        "open": float(ohlc["o"]),
                        "high": float(ohlc["h"]),
                        "low": float(ohlc["l"]),
                        "close": float(ohlc["c"]),
                        "volume": int(c.get("volume", 0)),
                        "complete": bool(c.get("complete", True)),
                    }
                    added += 1

            # Stop if we got fewer than 5000 candles or no new candles were added
            if len(raw_candles) < 5000 or added == 0 or not earliest_iso:
                break
            to_iso = earliest_iso
            await asyncio.sleep(0.1)

    candles = [by_time[k] for k in sorted(by_time.keys())]
    return {
        "source": f"oanda_{environment}",
        "instrument": instrument,
        "granularity": granularity,
        "count": len(candles),
        "from_time": candles[0]["iso_time"] if candles else None,
        "to_time": candles[-1]["iso_time"] if candles else None,
        "candles": candles,
    }


def _reverse_lines_to_csv(rev_path: Any, out_path: Any, header: str) -> None:
    """Write lines from rev_path in reverse order into out_path with low memory usage."""
    import os

    chunk_size = 1024 * 1024
    with rev_path.open("rb") as src, out_path.open("wb") as dst:
        dst.write((header + "\n").encode("utf-8"))
        src.seek(0, os.SEEK_END)
        pos = src.tell()
        rem = b""
        while pos > 0:
            read_sz = min(chunk_size, pos)
            pos -= read_sz
            src.seek(pos)
            buf = src.read(read_sz) + rem
            lines = buf.split(b"\n")
            rem = lines[0]
            for line in reversed(lines[1:]):
                if line:
                    dst.write(line + b"\n")
        if rem:
            dst.write(rem + b"\n")


async def stream_all_oanda_candles_to_csv(
    out_csv_path: Any,
    instrument: str = "XAU_USD",
    granularity: str = "M5",
    price: str = "M",
    api_key: str | None = None,
    env: str | None = None,
    max_batches: int = 50000,
    progress_every: int = 25,
) -> dict[str, Any]:
    """Stream all available OANDA historical candles directly to CSV with retries and low RAM."""
    import asyncio
    from pathlib import Path

    out_path = Path(out_csv_path)
    out_path.parent.mkdir(parents=True, exist_ok=True)
    rev_path = out_path.with_suffix(".rev.tmp")

    key, _, environment = get_credentials(api_key=api_key, env=env)
    if not key:
        raise RuntimeError("OANDA API key is required to download historical candles.")

    base_url = OANDA_URLS[environment]
    url = f"{base_url}/v3/instruments/{instrument}/candles"
    headers = {"Authorization": f"Bearer {key}"}
    price_key = {"M": "mid", "B": "bid", "A": "ask"}.get(price, "mid")

    to_iso: str | None = None
    earliest_ts_seen: int | None = None
    total_count = 0
    first_iso: str | None = None
    last_iso: str | None = None

    with rev_path.open("w", encoding="utf-8") as rev_f:
        async with httpx.AsyncClient(timeout=30.0) as client:
            for batch_idx in range(1, max_batches + 1):
                params: dict[str, Any] = {
                    "granularity": granularity,
                    "count": 5000,
                    "price": price,
                }
                if to_iso:
                    params["to"] = to_iso

                resp = None
                for attempt in range(1, 9):
                    try:
                        resp = await client.get(url, headers=headers, params=params)
                        if resp.status_code == 200:
                            break
                        if resp.status_code in (429, 500, 502, 503, 504):
                            wait_s = min(30.0, 1.5 ** attempt)
                            await asyncio.sleep(wait_s)
                            continue
                        raise RuntimeError(f"OANDA API error ({resp.status_code}): {resp.text}")
                    except (httpx.TimeoutException, httpx.TransportError):
                        if attempt == 8:
                            raise
                        await asyncio.sleep(min(30.0, 1.5 ** attempt))

                if resp is None or resp.status_code != 200:
                    raise RuntimeError(f"Failed after retries on {instrument} {granularity} batch {batch_idx}")

                raw_candles = resp.json().get("candles", [])
                if not raw_candles:
                    break

                parsed: list[tuple[int, str, str]] = []
                batch_earliest_iso: str | None = None
                for c in raw_candles:
                    ohlc = c.get(price_key) or c.get("mid") or c.get("bid") or c.get("ask")
                    if not ohlc:
                        continue
                    dt = datetime.fromisoformat(c["time"].replace("Z", "+00:00"))
                    ts = int(dt.timestamp())
                    if batch_earliest_iso is None or c["time"] < batch_earliest_iso:
                        batch_earliest_iso = c["time"]
                    if earliest_ts_seen is not None and ts >= earliest_ts_seen:
                        continue
                    iso_str = dt.isoformat()
                    line = (
                        f"{ts},{iso_str},{ohlc['o']},{ohlc['h']},{ohlc['l']},{ohlc['c']},"
                        f"{int(c.get('volume', 0))},{bool(c.get('complete', True))}"
                    )
                    parsed.append((ts, iso_str, line))

                if not parsed:
                    break

                # Write newest-to-oldest so reversing the file yields chronological order
                for ts, iso_str, line in reversed(parsed):
                    rev_f.write(line + "\n")
                    total_count += 1
                    if last_iso is None:
                        last_iso = iso_str
                    first_iso = iso_str

                earliest_ts_seen = parsed[0][0]
                if batch_idx % progress_every == 0:
                    print(f"  [{instrument} {granularity}] {total_count:,} candles (back to {first_iso})", flush=True)

                if len(raw_candles) < 5000 or not batch_earliest_iso:
                    break
                to_iso = batch_earliest_iso
                await asyncio.sleep(0.05)

    _reverse_lines_to_csv(rev_path, out_path, "time,iso_time,open,high,low,close,volume,complete")
    rev_path.unlink(missing_ok=True)
    return {
        "source": f"oanda_{environment}",
        "instrument": instrument,
        "granularity": granularity,
        "count": total_count,
        "from_time": first_iso,
        "to_time": last_iso,
        "csv_path": str(out_path),
    }


def _read_last_csv_timestamp(csv_path: Any) -> tuple[int | None, str | None]:
    import os

    if not csv_path.exists() or csv_path.stat().st_size == 0:
        return None, None
    with csv_path.open("rb") as f:
        f.seek(0, os.SEEK_END)
        pos = f.tell()
        read_sz = min(4096, pos)
        f.seek(pos - read_sz)
        lines = [ln.decode("utf-8", errors="ignore").strip() for ln in f.read(read_sz).splitlines() if ln.strip()]
    for ln in reversed(lines):
        if ln.startswith("time,"):
            continue
        parts = ln.split(",")
        if len(parts) >= 2:
            try:
                return int(parts[0]), parts[1]
            except ValueError:
                continue
    return None, None


async def append_recent_oanda_candles_to_csv(
    out_csv_path: Any,
    instrument: str = "XAU_USD",
    granularity: str = "H1",
    price: str = "M",
    api_key: str | None = None,
    env: str | None = None,
) -> dict[str, Any]:
    """Incrementally append only new candles since the last timestamp in an existing CSV."""
    import asyncio
    from pathlib import Path

    out_path = Path(out_csv_path)
    last_ts, last_iso = _read_last_csv_timestamp(out_path)
    if last_ts is None or not last_iso:
        return await stream_all_oanda_candles_to_csv(
            out_csv_path=out_path,
            instrument=instrument,
            granularity=granularity,
            price=price,
            api_key=api_key,
            env=env,
        )

    key, _, environment = get_credentials(api_key=api_key, env=env)
    if not key:
        raise RuntimeError("OANDA API key is required.")

    base_url = OANDA_URLS[environment]
    url = f"{base_url}/v3/instruments/{instrument}/candles"
    headers = {"Authorization": f"Bearer {key}"}
    price_key = {"M": "mid", "B": "bid", "A": "ask"}.get(price, "mid")

    from_iso = last_iso
    added_total = 0
    latest_iso = last_iso

    async with httpx.AsyncClient(timeout=20.0) as client:
        with out_path.open("a", encoding="utf-8") as f:
            for _ in range(100):
                params = {
                    "granularity": granularity,
                    "from": from_iso,
                    "count": 5000,
                    "price": price,
                }
                resp = await client.get(url, headers=headers, params=params)
                if resp.status_code != 200:
                    raise RuntimeError(f"OANDA API error ({resp.status_code}): {resp.text}")
                raw = resp.json().get("candles", [])
                if not raw:
                    break

                batch_added = 0
                batch_last_iso = None
                for c in raw:
                    ohlc = c.get(price_key) or c.get("mid") or c.get("bid") or c.get("ask")
                    if not ohlc:
                        continue
                    dt = datetime.fromisoformat(c["time"].replace("Z", "+00:00"))
                    ts = int(dt.timestamp())
                    batch_last_iso = c["time"]
                    if ts <= last_ts:
                        continue
                    # Only append completed candles to CSV so forming candle doesn't get frozen
                    if not bool(c.get("complete", True)):
                        continue
                    iso_str = dt.isoformat()
                    line = (
                        f"{ts},{iso_str},{ohlc['o']},{ohlc['h']},{ohlc['l']},{ohlc['c']},"
                        f"{int(c.get('volume', 0))},True"
                    )
                    f.write(line + "\n")
                    last_ts = ts
                    latest_iso = iso_str
                    added_total += 1
                    batch_added += 1

                if len(raw) < 5000 or batch_added == 0 or not batch_last_iso:
                    break
                from_iso = batch_last_iso
                await asyncio.sleep(0.05)

    return {
        "instrument": instrument,
        "granularity": granularity,
        "appended": added_total,
        "latest_iso": latest_iso,
    }


async def fetch_oanda_pricing(
    instrument: str = "EUR_USD",
    api_key: str | None = None,
    account_id: str | None = None,
    env: str | None = None,
) -> dict[str, Any]:
    """Fetch current bid/ask/spread for an instrument."""
    key, acc, environment = get_credentials(api_key=api_key, account_id=account_id, env=env)
    if not key or not acc:
        base = BASE_PRICES.get(instrument, 1.1000)
        pip = 0.01 if "JPY" in instrument or "XAU" in instrument else 0.0001
        spread = round(pip * 1.4, 5)
        return {
            "source": "demo",
            "instrument": instrument,
            "bid": base,
            "ask": round(base + spread, 5),
            "spread": spread,
            "tradeable": True,
        }

    base_url = OANDA_URLS[environment]
    url = f"{base_url}/v3/accounts/{acc}/pricing"
    headers = {"Authorization": f"Bearer {key}"}
    params = {"instruments": instrument}

    async with httpx.AsyncClient(timeout=10.0) as client:
        resp = await client.get(url, headers=headers, params=params)
        if resp.status_code != 200:
            raise RuntimeError(f"OANDA pricing error ({resp.status_code}): {resp.text}")
        data = resp.json()

    prices = data.get("prices", [])
    if not prices:
        raise RuntimeError(f"No pricing returned for {instrument}")

    p = prices[0]
    bid = float(p["bids"][0]["price"]) if p.get("bids") else 0.0
    ask = float(p["asks"][0]["price"]) if p.get("asks") else 0.0
    return {
        "source": f"oanda_{environment}",
        "instrument": instrument,
        "bid": bid,
        "ask": ask,
        "spread": round(ask - bid, 6),
        "tradeable": bool(p.get("tradeable", True)),
        "time": p.get("time"),
    }


async def fetch_oanda_account_summary(
    api_key: str | None = None,
    account_id: str | None = None,
    env: str | None = None,
) -> dict[str, Any]:
    """Fetch OANDA account summary (balance, NAV, margin, open trades)."""
    key, acc, environment = get_credentials(api_key=api_key, account_id=account_id, env=env)
    if not key or not acc:
        return {
            "source": "demo",
            "connected": False,
            "currency": "USD",
            "balance": 100000.00,
            "nav": 100000.00,
            "unrealizedPL": 0.00,
            "openTradeCount": 0,
        }

    base_url = OANDA_URLS[environment]
    url = f"{base_url}/v3/accounts/{acc}/summary"
    headers = {"Authorization": f"Bearer {key}"}

    async with httpx.AsyncClient(timeout=10.0) as client:
        resp = await client.get(url, headers=headers)
        if resp.status_code != 200:
            raise RuntimeError(f"OANDA account error ({resp.status_code}): {resp.text}")
        account = resp.json().get("account", {})

    return {
        "source": f"oanda_{environment}",
        "connected": True,
        "id": account.get("id"),
        "currency": account.get("currency", "USD"),
        "balance": float(account.get("balance", 0)),
        "nav": float(account.get("NAV", 0)),
        "unrealizedPL": float(account.get("unrealizedPL", 0)),
        "marginAvailable": float(account.get("marginAvailable", 0)),
        "openTradeCount": int(account.get("openTradeCount", 0)),
    }


def generate_demo_candles(
    instrument: str = "EUR_USD",
    granularity: str = "H1",
    count: int = 300,
) -> list[dict[str, Any]]:
    """Generate deterministic-feeling realistic OHLCV candles for offline/demo mode."""
    step = GRANULARITY_SECONDS.get(granularity, 3600)
    now = datetime.now(timezone.utc)
    # Align end time to granularity
    end_ts = int(now.timestamp()) // step * step
    start_ts = end_ts - (count - 1) * step

    base = BASE_PRICES.get(instrument, 1.1000)
    decimals = 2 if ("JPY" in instrument or "XAU" in instrument or "USD" in instrument and base > 100) else 5
    if "JPY" in instrument:
        decimals = 3
    elif "XAU" in instrument or base > 500:
        decimals = 2

    vol_scale = base * 0.0012 * math.sqrt(step / 3600.0)
    rng = random.Random(f"{instrument}:{granularity}:{end_ts // (step * 10)}")

    candles: list[dict[str, Any]] = []
    price = base
    trend = 0.0

    for i in range(count):
        ts = start_ts + i * step
        # Occasional regime shift so chart has trends, pullbacks, and ranges
        if i % 35 == 0:
            trend = rng.uniform(-0.25, 0.25) * vol_scale
        open_p = price
        body_move = trend + rng.gauss(0, vol_scale)
        close_p = max(open_p * 0.5, open_p + body_move)

        wick_up = abs(rng.gauss(0, vol_scale * 0.65))
        wick_dn = abs(rng.gauss(0, vol_scale * 0.65))
        high_p = max(open_p, close_p) + wick_up
        low_p = min(open_p, close_p) - wick_dn

        volume = int(abs(rng.gauss(1400, 500)) + abs(body_move / max(vol_scale, 1e-9)) * 700)
        dt = datetime.fromtimestamp(ts, tz=timezone.utc)

        candles.append(
            {
                "time": ts,
                "iso_time": dt.isoformat(),
                "open": round(open_p, decimals),
                "high": round(high_p, decimals),
                "low": round(low_p, decimals),
                "close": round(close_p, decimals),
                "volume": max(50, volume),
                "complete": i < count - 1,
            }
        )
        price = close_p

    return candles
