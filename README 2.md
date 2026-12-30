# OANDA Candlestick & AI Strategy Studio

An interactive trading chart & strategy-teaching studio built for **OANDA v20 API** candlestick data, technical analysis, chart setup annotation, and AI next-movement prediction.

## Features
- **OANDA v20 Integration** (`oanda_client.py`): Live/historical OHLCV candles, Bid/Ask/Spread pricing, and account summary for Practice (`fxpractice`) and Live (`fxtrade`), plus an offline **Demo Mode** when no API key is configured.
- **Technical Indicators & Structure** (`indicators.py`):
  - EMA 9, 20, 50, 200 & Bollinger Bands (20, 2)
  - RSI (14), MACD (12, 26, 9), ATR (14)
  - Automatic Swing High/Low Support & Resistance levels
  - Candlestick Pattern Scanner (Bullish/Bearish Engulfing, Pin Bars, Inside Bars, Doji)
- **Chart Strategy Labeling** (`strategy_store.py`):
  - Explain your strategy rules in structured form (Entry, Confirmation, Invalidation).
  - Click any candle on the chart to inspect its indicators & next-bar outcomes, tag it (`BUY_SETUP`, `SELL_SETUP`, `REVERSAL`, `BREAKOUT`, `FAKEOUT`, etc.), and write why your setup works there.
  - Export all labeled setups + 20-bar OHLCV windows + indicator snapshots + strategy rules as **JSONL** or **CSV** to train your AI.
- **Baseline Next-Movement AI Predictor** (`ai_predictor.py`):
  - Trains a Random Forest classifier on historical candle & indicator features to predict the next 1, 3, or 5 bars with confidence & top feature drivers.

## Quick Start

```bash
.venv/bin/python app.py
```

Then open **http://127.0.0.1:8000** in your browser.
Click **OANDA API** in the top bar to enter your OANDA v20 Personal Access Token and Account ID (or leave blank to explore in Demo Mode).
