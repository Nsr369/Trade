"""Baseline AI predictor for next-candle movement and strategy setup matching."""

from __future__ import annotations

from typing import Any

import numpy as np
from sklearn.ensemble import RandomForestClassifier
from sklearn.model_selection import cross_val_score

FEATURE_NAMES = [
    "return_1",
    "return_3",
    "return_5",
    "body_ratio",
    "upper_wick_ratio",
    "lower_wick_ratio",
    "rsi14",
    "ema9_dist_pct",
    "ema20_dist_pct",
    "ema50_dist_pct",
    "bb_pos",
    "macd_hist",
    "atr_pct",
    "vol_ratio",
]


def extract_candle_features(
    candles: list[dict[str, Any]],
    indicators: dict[str, Any],
    idx: int,
) -> list[float] | None:
    """Build a normalized feature vector for candle index `idx`."""
    if idx < 25 or idx >= len(candles):
        return None

    c = candles[idx]
    c1 = candles[idx - 1]
    c3 = candles[idx - 3]
    c5 = candles[idx - 5]

    close = c["close"]
    if close <= 0:
        return None

    rng = max(c["high"] - c["low"], 1e-9)
    body = c["close"] - c["open"]
    body_ratio = body / rng
    upper_wick_ratio = (c["high"] - max(c["open"], c["close"])) / rng
    lower_wick_ratio = (min(c["open"], c["close"]) - c["low"]) / rng

    ret1 = (close - c1["close"]) / max(c1["close"], 1e-9)
    ret3 = (close - c3["close"]) / max(c3["close"], 1e-9)
    ret5 = (close - c5["close"]) / max(c5["close"], 1e-9)

    rsi = indicators.get("rsi14", [None] * len(candles))[idx]
    ema9 = indicators.get("ema9", [None] * len(candles))[idx]
    ema20 = indicators.get("ema20", [None] * len(candles))[idx]
    ema50 = indicators.get("ema50", [None] * len(candles))[idx]
    atr = indicators.get("atr14", [None] * len(candles))[idx]
    bb_upper = indicators.get("bollinger", {}).get("upper", [None] * len(candles))[idx]
    bb_lower = indicators.get("bollinger", {}).get("lower", [None] * len(candles))[idx]
    macd_hist = indicators.get("macd", {}).get("histogram", [None] * len(candles))[idx]

    if None in (rsi, ema9, ema20, ema50, atr, bb_upper, bb_lower, macd_hist):
        return None

    ema9_dist = (close - ema9) / close
    ema20_dist = (close - ema20) / close
    ema50_dist = (close - ema50) / close
    bb_width = max(bb_upper - bb_lower, 1e-9)
    bb_pos = (close - bb_lower) / bb_width
    atr_pct = atr / close

    vols = [candles[j]["volume"] for j in range(max(0, idx - 19), idx + 1)]
    avg_vol = max(float(np.mean(vols)), 1.0)
    vol_ratio = c["volume"] / avg_vol

    return [
        float(ret1),
        float(ret3),
        float(ret5),
        float(body_ratio),
        float(upper_wick_ratio),
        float(lower_wick_ratio),
        float(rsi / 100.0),
        float(ema9_dist),
        float(ema20_dist),
        float(ema50_dist),
        float(bb_pos),
        float(macd_hist / close),
        float(atr_pct),
        float(vol_ratio),
    ]


def train_and_predict_next(
    candles: list[dict[str, Any]],
    indicators: dict[str, Any],
    horizon: int = 1,
) -> dict[str, Any]:
    """Train a RandomForest on the chart's historical candles and predict the next movement."""
    X: list[list[float]] = []
    y: list[int] = []

    n = len(candles)
    for i in range(25, n - horizon):
        feats = extract_candle_features(candles, indicators, i)
        if feats is None:
            continue
        future_close = candles[i + horizon]["close"]
        cur_close = candles[i]["close"]
        target = 1 if future_close > cur_close else 0
        X.append(feats)
        y.append(target)

    latest_feats = extract_candle_features(candles, indicators, n - 1)
    if len(X) < 30 or latest_feats is None:
        return {
            "ready": False,
            "reason": "Need at least 60+ candles with valid indicators to train the baseline AI model.",
        }

    X_arr = np.array(X, dtype=float)
    y_arr = np.array(y, dtype=int)

    clf = RandomForestClassifier(
        n_estimators=120,
        max_depth=6,
        min_samples_leaf=4,
        random_state=42,
    )

    cv_acc = None
    if len(np.unique(y_arr)) > 1 and len(X_arr) >= 40:
        scores = cross_val_score(clf, X_arr, y_arr, cv=3)
        cv_acc = round(float(np.mean(scores)) * 100.0, 1)

    clf.fit(X_arr, y_arr)
    probs = clf.predict_proba(np.array([latest_feats]))[0]
    classes = list(clf.classes_)

    prob_up = float(probs[classes.index(1)]) if 1 in classes else 0.5
    prob_down = float(probs[classes.index(0)]) if 0 in classes else 0.5

    prediction = "UP (BULLISH)" if prob_up >= prob_down else "DOWN (BEARISH)"
    confidence = round(max(prob_up, prob_down) * 100.0, 1)

    importances = sorted(
        [
            {"feature": name, "importance": round(float(imp) * 100.0, 1)}
            for name, imp in zip(FEATURE_NAMES, clf.feature_importances_)
        ],
        key=lambda item: item["importance"],
        reverse=True,
    )[:5]

    return {
        "ready": True,
        "horizon_candles": horizon,
        "samples_trained": len(X_arr),
        "cv_accuracy_pct": cv_acc,
        "prediction": prediction,
        "prob_up_pct": round(prob_up * 100.0, 1),
        "prob_down_pct": round(prob_down * 100.0, 1),
        "confidence_pct": confidence,
        "top_features": importances,
    }
