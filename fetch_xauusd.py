"""Download all available historical OANDA candle data across timeframes."""

from __future__ import annotations

import argparse
import asyncio
import csv
import json
from pathlib import Path

from oanda_client import (
    GRANULARITY_SECONDS,
    append_recent_oanda_candles_to_csv,
    fetch_all_oanda_candles,
    stream_all_oanda_candles_to_csv,
)
from strategy_store import load_oanda_config

OUT_DIR = Path(__file__).parent / "data" / "candles"
ALL_GRANULARITIES = list(GRANULARITY_SECONDS.keys())
SUB15M_GRANULARITIES = ["M10", "M5", "M4", "M2", "M1", "S30", "S15", "S10", "S5"]


def save_candles(instrument: str, granularity: str, candles: list[dict]) -> tuple[Path, Path]:
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    csv_path = OUT_DIR / f"{instrument}_{granularity}.csv"
    json_path = OUT_DIR / f"{instrument}_{granularity}.json"

    with csv_path.open("w", newline="", encoding="utf-8") as f:
        writer = csv.DictWriter(
            f,
            fieldnames=["time", "iso_time", "open", "high", "low", "close", "volume", "complete"],
        )
        writer.writeheader()
        writer.writerows(candles)

    json_path.write_text(json.dumps(candles, separators=(",", ":")), encoding="utf-8")
    return csv_path, json_path


async def main() -> None:
    parser = argparse.ArgumentParser(description="Fetch historical OANDA candles across timeframes.")
    parser.add_argument("--instrument", default="XAU_USD", help="OANDA instrument (default: XAU_USD)")
    parser.add_argument(
        "--granularities",
        default="ALL",
        help="Comma-separated granularities, ALL, or SUB15M",
    )
    parser.add_argument("--price", default="M", choices=["M", "B", "A"], help="M=Mid, B=Bid, A=Ask")
    parser.add_argument("--overwrite", action="store_true", help="Re-download existing files")
    parser.add_argument(
        "--csv-stream",
        action="store_true",
        help="Stream directly to CSV with unlimited history and minimal RAM",
    )
    parser.add_argument(
        "--update-recent",
        action="store_true",
        help="Incrementally append only new candles since the last timestamp in existing CSVs",
    )
    parser.add_argument(
        "--max-batches-sub15m",
        type=int,
        default=20,
        help="Max 5000-candle batches for sub-15m timeframes when not using --csv-stream",
    )
    args = parser.parse_args()

    cfg = load_oanda_config()
    api_key = cfg.get("api_key") or None
    env = cfg.get("env") or "practice"

    g_arg = args.granularities.strip().upper()
    if g_arg == "ALL":
        granularities = ALL_GRANULARITIES
    elif g_arg == "SUB15M":
        granularities = SUB15M_GRANULARITIES
    else:
        granularities = [g.strip().upper() for g in args.granularities.split(",") if g.strip()]

    for gran in granularities:
        csv_path = OUT_DIR / f"{args.instrument}_{gran}.csv"
        if args.update_recent and csv_path.exists():
            res = await append_recent_oanda_candles_to_csv(
                out_csv_path=csv_path,
                instrument=args.instrument,
                granularity=gran,
                price=args.price,
                api_key=api_key,
                env=env,
            )
            print(f"[UPDATED] {args.instrument} ({gran}): +{res['appended']} new candles (now up to {res['latest_iso']})", flush=True)
            continue

        if csv_path.exists() and not args.overwrite:
            print(f"[SKIP] {args.instrument} ({gran}) already exists at {csv_path}")
            continue

        if args.csv_stream:
            print(f"Streaming ALL {args.instrument} ({gran}) history to CSV...", flush=True)
            result = await stream_all_oanda_candles_to_csv(
                out_csv_path=csv_path,
                instrument=args.instrument,
                granularity=gran,
                price=args.price,
                api_key=api_key,
                env=env,
            )
            print(
                f"[DONE] {args.instrument} ({gran}): {result['count']:,} candles "
                f"({result['from_time']} -> {result['to_time']}) -> {csv_path.name}",
                flush=True,
            )
            continue

        secs = GRANULARITY_SECONDS.get(gran, 3600)
        max_batches = args.max_batches_sub15m if secs < 900 else 200

        print(f"Fetching {args.instrument} ({gran}) candles (max_batches={max_batches})...")
        result = await fetch_all_oanda_candles(
            instrument=args.instrument,
            granularity=gran,
            price=args.price,
            api_key=api_key,
            env=env,
            max_batches=max_batches,
        )
        candles = result["candles"]
        csv_p, json_p = save_candles(args.instrument, gran, candles)
        print(
            f"Saved {len(candles)} candles ({result['from_time']} -> {result['to_time']}) -> {csv_p.name}"
        )


if __name__ == "__main__":
    asyncio.run(main())
