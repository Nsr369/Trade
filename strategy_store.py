"""Persistence for user strategies, chart setup annotations, and AI training dataset export."""

from __future__ import annotations

import csv
import io
import json
import uuid
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

DATA_DIR = Path(__file__).parent / "data"
STRATEGIES_FILE = DATA_DIR / "strategies.json"
ANNOTATIONS_FILE = DATA_DIR / "annotations.json"
CONFIG_FILE = DATA_DIR / "oanda_config.json"


def _ensure_data_dir() -> None:
    DATA_DIR.mkdir(parents=True, exist_ok=True)


def _read_json(path: Path, default: Any) -> Any:
    if not path.exists():
        return default
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except Exception:
        return default


def _write_json(path: Path, data: Any) -> None:
    _ensure_data_dir()
    path.write_text(json.dumps(data, indent=2), encoding="utf-8")


# --- OANDA Config (local convenience, optional; falls back to .env / env vars) ---
def _load_dotenv_vars() -> dict[str, str]:
    env_file = Path(__file__).parent / ".env"
    out: dict[str, str] = {}
    if not env_file.exists():
        return out
    for ln in env_file.read_text(encoding="utf-8").splitlines():
        ln = ln.strip()
        if not ln or ln.startswith("#") or "=" not in ln:
            continue
        k, v = ln.split("=", 1)
        out[k.strip()] = v.strip().strip('"').strip("'")
    return out


def load_oanda_config() -> dict[str, str]:
    import os

    cfg = _read_json(CONFIG_FILE, {})
    dotenv = _load_dotenv_vars()
    return {
        "api_key": (cfg.get("api_key") or os.getenv("OANDA_API_KEY") or dotenv.get("OANDA_API_KEY") or "").strip(),
        "account_id": (cfg.get("account_id") or os.getenv("OANDA_ACCOUNT_ID") or dotenv.get("OANDA_ACCOUNT_ID") or "").strip(),
        "env": (cfg.get("env") or os.getenv("OANDA_ENV") or dotenv.get("OANDA_ENV") or "practice").strip().lower(),
    }


def save_oanda_config(api_key: str, account_id: str, env: str = "practice") -> dict[str, str]:
    cfg = {
        "api_key": api_key.strip(),
        "account_id": account_id.strip(),
        "env": env.strip().lower() if env.strip().lower() in ("practice", "live") else "practice",
    }
    _write_json(CONFIG_FILE, cfg)
    return cfg


# --- Strategies ---
def list_strategies() -> list[dict[str, Any]]:
    return _read_json(STRATEGIES_FILE, [])


def save_strategy(payload: dict[str, Any]) -> dict[str, Any]:
    strategies = list_strategies()
    strategy = {
        "id": payload.get("id") or f"strat_{uuid.uuid4().hex[:8]}",
        "name": (payload.get("name") or "Untitled Strategy").strip(),
        "direction": payload.get("direction", "BOTH"),
        "timeframes": payload.get("timeframes", ["H1"]),
        "entry_rules": (payload.get("entry_rules") or "").strip(),
        "confirmation_rules": (payload.get("confirmation_rules") or "").strip(),
        "exit_invalidation": (payload.get("exit_invalidation") or "").strip(),
        "created_at": payload.get("created_at") or datetime.now(timezone.utc).isoformat(),
    }
    strategies = [s for s in strategies if s["id"] != strategy["id"]]
    strategies.insert(0, strategy)
    _write_json(STRATEGIES_FILE, strategies)
    return strategy


def delete_strategy(strategy_id: str) -> bool:
    strategies = list_strategies()
    updated = [s for s in strategies if s["id"] != strategy_id]
    if len(updated) == len(strategies):
        return False
    _write_json(STRATEGIES_FILE, updated)
    return True


# --- Chart Annotations (Labeled Setups for AI) ---
def list_annotations(instrument: str | None = None, granularity: str | None = None) -> list[dict[str, Any]]:
    items = _read_json(ANNOTATIONS_FILE, [])
    if instrument:
        items = [a for a in items if a.get("instrument") == instrument]
    if granularity:
        items = [a for a in items if a.get("granularity") == granularity]
    return items


def add_annotation(payload: dict[str, Any]) -> dict[str, Any]:
    items = _read_json(ANNOTATIONS_FILE, [])
    annotation = {
        "id": f"ann_{uuid.uuid4().hex[:8]}",
        "instrument": payload["instrument"],
        "granularity": payload["granularity"],
        "time": int(payload["time"]),
        "iso_time": payload.get("iso_time", ""),
        "price": float(payload["price"]),
        "label": payload.get("label", "BUY_SETUP"),
        "strategy_id": payload.get("strategy_id", ""),
        "strategy_name": payload.get("strategy_name", ""),
        "explanation": (payload.get("explanation") or "").strip(),
        "features": payload.get("features", {}),
        "window": payload.get("window", []),
        "future_outcome": payload.get("future_outcome", {}),
        "created_at": datetime.now(timezone.utc).isoformat(),
    }
    items.insert(0, annotation)
    _write_json(ANNOTATIONS_FILE, items)
    return annotation


def delete_annotation(annotation_id: str) -> bool:
    items = _read_json(ANNOTATIONS_FILE, [])
    updated = [a for a in items if a["id"] != annotation_id]
    if len(updated) == len(items):
        return False
    _write_json(ANNOTATIONS_FILE, updated)
    return True


def export_dataset_jsonl() -> str:
    """Export all labeled setups + strategy explanations as JSONL for AI training."""
    strategies = {s["id"]: s for s in list_strategies()}
    annotations = list_annotations()
    lines = []
    for ann in annotations:
        strat = strategies.get(ann.get("strategy_id", ""), {})
        record = {
            "id": ann["id"],
            "instrument": ann["instrument"],
            "granularity": ann["granularity"],
            "time": ann["time"],
            "iso_time": ann.get("iso_time"),
            "label": ann["label"],
            "strategy": {
                "id": ann.get("strategy_id"),
                "name": ann.get("strategy_name") or strat.get("name", ""),
                "entry_rules": strat.get("entry_rules", ""),
                "confirmation_rules": strat.get("confirmation_rules", ""),
                "exit_invalidation": strat.get("exit_invalidation", ""),
            },
            "user_explanation": ann.get("explanation", ""),
            "indicator_snapshot": ann.get("features", {}),
            "lookback_candles": ann.get("window", []),
            "future_outcome": ann.get("future_outcome", {}),
        }
        lines.append(json.dumps(record))
    return "\n".join(lines)


def export_dataset_csv() -> str:
    """Export flattened indicator features + labels as CSV for ML training."""
    annotations = list_annotations()
    buf = io.StringIO()
    fieldnames = [
        "id",
        "instrument",
        "granularity",
        "time",
        "price",
        "label",
        "strategy_name",
        "explanation",
        "rsi14",
        "atr14",
        "ema9_dist",
        "ema20_dist",
        "ema50_dist",
        "macd_hist",
        "body_ratio",
        "next_1_dir",
        "next_3_dir",
        "next_3_return_pct",
    ]
    writer = csv.DictWriter(buf, fieldnames=fieldnames)
    writer.writeheader()
    for ann in annotations:
        f = ann.get("features", {})
        out = ann.get("future_outcome", {})
        writer.writerow(
            {
                "id": ann["id"],
                "instrument": ann["instrument"],
                "granularity": ann["granularity"],
                "time": ann["time"],
                "price": ann["price"],
                "label": ann["label"],
                "strategy_name": ann.get("strategy_name", ""),
                "explanation": ann.get("explanation", ""),
                "rsi14": f.get("rsi14", ""),
                "atr14": f.get("atr14", ""),
                "ema9_dist": f.get("ema9_dist", ""),
                "ema20_dist": f.get("ema20_dist", ""),
                "ema50_dist": f.get("ema50_dist", ""),
                "macd_hist": f.get("macd_hist", ""),
                "body_ratio": f.get("body_ratio", ""),
                "next_1_dir": out.get("next_1_dir", ""),
                "next_3_dir": out.get("next_3_dir", ""),
                "next_3_return_pct": out.get("next_3_return_pct", ""),
            }
        )
    return buf.getvalue()
