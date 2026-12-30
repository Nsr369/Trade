"""Technical indicators, market structure, and candlestick pattern scanner."""

from __future__ import annotations

from typing import Any

import numpy as np


def _ema(values: np.ndarray, period: int) -> list[float | None]:
    n = len(values)
    out: list[float | None] = [None] * n
    if n < period:
        return out
    k = 2.0 / (period + 1)
    ema_val = float(np.mean(values[:period]))
    out[period - 1] = round(ema_val, 6)
    for i in range(period, n):
        ema_val = float(values[i]) * k + ema_val * (1.0 - k)
        out[i] = round(ema_val, 6)
    return out


def _sma(values: np.ndarray, period: int) -> list[float | None]:
    n = len(values)
    out: list[float | None] = [None] * n
    if n < period:
        return out
    cumsum = np.cumsum(np.insert(values, 0, 0.0))
    avgs = (cumsum[period:] - cumsum[:-period]) / period
    for i, val in enumerate(avgs):
        out[i + period - 1] = round(float(val), 6)
    return out


def _rsi(closes: np.ndarray, period: int = 14) -> list[float | None]:
    n = len(closes)
    out: list[float | None] = [None] * n
    if n <= period:
        return out
    deltas = np.diff(closes)
    gains = np.where(deltas > 0, deltas, 0.0)
    losses = np.where(deltas < 0, -deltas, 0.0)

    avg_gain = float(np.mean(gains[:period]))
    avg_loss = float(np.mean(losses[:period]))

    def calc(g: float, l: float) -> float:
        if l == 0:
            return 100.0
        rs = g / l
        return round(100.0 - (100.0 / (1.0 + rs)), 2)

    out[period] = calc(avg_gain, avg_loss)
    for i in range(period, len(deltas)):
        avg_gain = (avg_gain * (period - 1) + float(gains[i])) / period
        avg_loss = (avg_loss * (period - 1) + float(losses[i])) / period
        out[i + 1] = calc(avg_gain, avg_loss)
    return out


def _atr(highs: np.ndarray, lows: np.ndarray, closes: np.ndarray, period: int = 14) -> list[float | None]:
    n = len(closes)
    out: list[float | None] = [None] * n
    if n <= period:
        return out
    tr = np.zeros(n)
    tr[0] = highs[0] - lows[0]
    for i in range(1, n):
        tr[i] = max(
            highs[i] - lows[i],
            abs(highs[i] - closes[i - 1]),
            abs(lows[i] - closes[i - 1]),
        )
    atr_val = float(np.mean(tr[1 : period + 1]))
    out[period] = round(atr_val, 6)
    for i in range(period + 1, n):
        atr_val = (atr_val * (period - 1) + float(tr[i])) / period
        out[i] = round(atr_val, 6)
    return out


def _bollinger(closes: np.ndarray, period: int = 20, std_mult: float = 2.0) -> dict[str, list[float | None]]:
    n = len(closes)
    upper: list[float | None] = [None] * n
    middle: list[float | None] = [None] * n
    lower: list[float | None] = [None] * n
    if n < period:
        return {"upper": upper, "middle": middle, "lower": lower}
    for i in range(period - 1, n):
        window = closes[i - period + 1 : i + 1]
        m = float(np.mean(window))
        s = float(np.std(window))
        middle[i] = round(m, 6)
        upper[i] = round(m + std_mult * s, 6)
        lower[i] = round(m - std_mult * s, 6)
    return {"upper": upper, "middle": middle, "lower": lower}


def _macd(closes: np.ndarray, fast: int = 12, slow: int = 26, signal: int = 9) -> dict[str, list[float | None]]:
    n = len(closes)
    ema_fast = _ema(closes, fast)
    ema_slow = _ema(closes, slow)
    macd_line: list[float | None] = [None] * n
    valid_vals = []
    valid_idx = []
    for i in range(n):
        if ema_fast[i] is not None and ema_slow[i] is not None:
            val = round(ema_fast[i] - ema_slow[i], 6)
            macd_line[i] = val
            valid_vals.append(val)
            valid_idx.append(i)

    signal_line: list[float | None] = [None] * n
    hist_line: list[float | None] = [None] * n
    if len(valid_vals) >= signal:
        sig_arr = _ema(np.array(valid_vals, dtype=float), signal)
        for j, idx in enumerate(valid_idx):
            if sig_arr[j] is not None:
                signal_line[idx] = sig_arr[j]
                hist_line[idx] = round(macd_line[idx] - sig_arr[j], 6)
    return {"macd": macd_line, "signal": signal_line, "histogram": hist_line}


def detect_candlestick_patterns(candles: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Scan candles for classic price-action patterns to help users spot setups."""
    patterns: list[dict[str, Any]] = []
    for i in range(1, len(candles)):
        prev = candles[i - 1]
        cur = candles[i]
        o, h, l, c = cur["open"], cur["high"], cur["low"], cur["close"]
        po, ph, pl, pc = prev["open"], prev["high"], prev["low"], prev["close"]

        rng = max(h - l, 1e-9)
        body = abs(c - o)
        upper_wick = h - max(o, c)
        lower_wick = min(o, c) - l
        prev_body = abs(pc - po)

        # Bullish / Bearish Engulfing
        if pc < po and c > o and o <= pc and c >= po and body > prev_body * 1.05:
            patterns.append(
                {
                    "time": cur["time"],
                    "index": i,
                    "pattern": "Bullish Engulfing",
                    "bias": "bullish",
                    "price": l,
                }
            )
        elif pc > po and c < o and o >= pc and c <= po and body > prev_body * 1.05:
            patterns.append(
                {
                    "time": cur["time"],
                    "index": i,
                    "pattern": "Bearish Engulfing",
                    "bias": "bearish",
                    "price": h,
                }
            )
        # Pin Bar / Hammer / Shooting Star
        elif lower_wick > body * 2.2 and upper_wick < body * 0.6 and body / rng < 0.35:
            patterns.append(
                {
                    "time": cur["time"],
                    "index": i,
                    "pattern": "Bullish Pin Bar",
                    "bias": "bullish",
                    "price": l,
                }
            )
        elif upper_wick > body * 2.2 and lower_wick < body * 0.6 and body / rng < 0.35:
            patterns.append(
                {
                    "time": cur["time"],
                    "index": i,
                    "pattern": "Bearish Pin Bar",
                    "bias": "bearish",
                    "price": h,
                }
            )
        # Inside Bar
        elif h < ph and l > pl:
            patterns.append(
                {
                    "time": cur["time"],
                    "index": i,
                    "pattern": "Inside Bar",
                    "bias": "neutral",
                    "price": h,
                }
            )
        # Doji
        elif body / rng < 0.08:
            patterns.append(
                {
                    "time": cur["time"],
                    "index": i,
                    "pattern": "Doji",
                    "bias": "neutral",
                    "price": c,
                }
            )
    return patterns


def detect_support_resistance(candles: list[dict[str, Any]], lookback: int = 5) -> list[dict[str, Any]]:
    """Detect swing highs and swing lows as key price levels."""
    levels: list[dict[str, Any]] = []
    n = len(candles)
    if n < lookback * 2 + 1:
        return levels

    for i in range(lookback, n - lookback):
        high_i = candles[i]["high"]
        low_i = candles[i]["low"]
        if all(high_i >= candles[j]["high"] for j in range(i - lookback, i + lookback + 1) if j != i):
            levels.append({"time": candles[i]["time"], "price": high_i, "type": "resistance"})
        if all(low_i <= candles[j]["low"] for j in range(i - lookback, i + lookback + 1) if j != i):
            levels.append({"time": candles[i]["time"], "price": low_i, "type": "support"})

    # Return most recent 6 levels to keep chart clean
    return levels[-6:]


def compute_all_indicators(candles: list[dict[str, Any]]) -> dict[str, Any]:
    """Compute all chart indicators, patterns, and key levels for a candle series."""
    if not candles:
        return {}
    closes = np.array([c["close"] for c in candles], dtype=float)
    highs = np.array([c["high"] for c in candles], dtype=float)
    lows = np.array([c["low"] for c in candles], dtype=float)

    return {
        "ema9": _ema(closes, 9),
        "ema20": _ema(closes, 20),
        "ema50": _ema(closes, 50),
        "ema200": _ema(closes, 200),
        "sma20": _sma(closes, 20),
        "rsi14": _rsi(closes, 14),
        "atr14": _atr(highs, lows, closes, 14),
        "bollinger": _bollinger(closes, 20, 2.0),
        "macd": _macd(closes, 12, 26, 9),
        "patterns": detect_candlestick_patterns(candles),
        "levels": detect_support_resistance(candles, lookback=5),
    }
