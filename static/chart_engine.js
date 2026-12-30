/**
 * Zero-dependency HTML5 Canvas Candlestick, Indicator, RSI, and MACD Chart Engine.
 * Smooth TradingView-style navigation: fractional pan, kinetic inertia, trackpad swipe,
 * cursor-centered zoom, price-axis vertical scaling, future right margin, and auto-scale reset.
 */
class NativeCandlestickChart {
  constructor(mainCanvas, rsiCanvas, macdCanvas, onCandleClick) {
    this.mainCanvas = mainCanvas;
    this.rsiCanvas = rsiCanvas;
    this.macdCanvas = macdCanvas;
    this.onCandleClick = onCandleClick;

    this.candles = [];
    this.indicators = {};
    this.annotations = [];
    this.options = {
      chartType: "candles",
      ema9: false,
      ema20: false,
      ema50: false,
      ema200: false,
      bb: false,
      levels: false,
      patterns: false,
      volume: false,
      rsi: false,
      macd: false,
    };

    // Floating-point viewport for sub-pixel smooth panning
    this.viewStart = 0;
    this.viewEnd = 0;

    // Price axis state (autoScale=true fits visible candles; false allows vertical pan/zoom)
    this.autoScale = true;
    this.manualMinP = 0;
    this.manualMaxP = 1;
    this._lastMinP = 0;
    this._lastMaxP = 1;

    this.hoverIndex = null;
    this.hoverX = null;
    this.hoverY = null;
    this.selectedIndex = null;

    // Bar Replay state (TradingView-style with live intra-candle tick movement)
    this.replayPicking = false;
    this.replayIndex = null;
    this.replayPartialCandle = null;
    this.replayTickStep = 0;
    this.onReplayChange = null;

    // TradingView-style Drawing Manager
    this.dm = new DrawingManager(this);
    this.dragDrawing = null;

    // Drag & inertia state
    this.dragMode = null; // 'pan' | 'priceScale'
    this.dragStartX = 0;
    this.dragStartY = 0;
    this.dragStartViewStart = 0;
    this.dragStartViewEnd = 0;
    this.dragStartMinP = 0;
    this.dragStartMaxP = 1;
    this.dragMoved = false;
    this.velocityX = 0;
    this.lastMoveTime = 0;
    this.inertiaRaf = null;

    this.padRight = 72;
    this.padBottom = 24;
    this.padTop = 26;

    this._bindEvents();
  }

  setData(candles, indicators, annotations, instrument = "", granularity = "") {
    const prevLen = this.candles.length;
    const tfChanged = this.instrument !== instrument || this.granularity !== granularity;
    this.instrument = instrument;
    this.granularity = granularity;
    this.candles = candles || [];
    this.indicators = indicators || {};
    this.annotations = annotations || [];

    if (this.candles.length > 0) {
      const visibleCount = Math.min(120, this.candles.length);
      if (prevLen === 0 || tfChanged || this.viewEnd > this.candles.length + 30) {
        this.viewEnd = this.candles.length + 6; // slight right margin like TradingView
        this.viewStart = Math.max(-10, this.viewEnd - visibleCount);
      }
    } else {
      this.viewStart = 0;
      this.viewEnd = 0;
    }
    this.autoScale = true;
    this.render();
  }

  setAnnotations(annotations) {
    this.annotations = annotations || [];
    this.render();
  }

  updateRealtimeCandles(latestCandles, instrument, granularity) {
    if (!latestCandles || !latestCandles.length || !this.candles.length) return;
    if (this.replayIndex !== null) return; // Don't interfere with Bar Replay
    if (instrument !== this.instrument || granularity !== this.granularity) return;

    const tfSeconds = {
      S5: 5, S10: 10, S15: 15, S30: 30,
      M1: 60, M2: 120, M4: 240, M5: 300, M10: 600, M15: 900, M30: 1800,
      H1: 3600, H2: 7200, H3: 10800, H4: 14400, H6: 21600, H8: 28800, H12: 43200,
      D: 86400, W: 604800, M: 2592000,
    };
    const minStep = tfSeconds[granularity] || 60;

    let added = 0;
    for (const lc of latestCandles) {
      const last = this.candles[this.candles.length - 1];
      if (lc.time === last.time) {
        this.candles[this.candles.length - 1] = lc;
      } else if (lc.time - last.time >= minStep) {
        this.candles.push(lc);
        added += 1;
      }
    }
    if (added > 0 && this.viewEnd >= this.candles.length - added - 2) {
      this.viewStart += added;
      this.viewEnd += added;
    }
    this.render();
  }

  setOptions(partial) {
    Object.assign(this.options, partial);
    this.render();
  }

  resetView() {
    if (!this.candles.length) return;
    const maxIdx = this._maxVisibleIndex();
    const visibleCount = Math.min(120, maxIdx + 1);
    this.viewEnd = maxIdx + 6;
    this.viewStart = Math.max(-10, this.viewEnd - visibleCount);
    this.autoScale = true;
    this._stopInertia();
    this.render();
  }

  _maxVisibleIndex() {
    if (!this.candles.length) return -1;
    if (this.replayIndex !== null) {
      return Math.max(0, Math.min(this.candles.length - 1, this.replayIndex));
    }
    return this.candles.length - 1;
  }

  startReplayPick() {
    if (!this.candles.length) return;
    this.replayPicking = true;
    this.replayIndex = null;
    this._stopInertia();
    this.render();
    if (this.onReplayChange) this.onReplayChange(null, true);
  }

  setReplayIndex(idx) {
    if (!this.candles.length) return;
    const clamped = Math.max(0, Math.min(this.candles.length - 1, idx));
    this.replayPicking = false;
    this.replayIndex = clamped;
    this.replayPartialCandle = null;
    this.replayTickStep = 0;
    const span = Math.max(20, this.viewEnd - this.viewStart);
    this.viewEnd = clamped + Math.max(4, span * 0.12);
    this.viewStart = this.viewEnd - span;
    this._clampViewport();
    this.render();
    if (this.onReplayChange) this.onReplayChange(clamped, false);
  }

  _getCandle(i) {
    if (this.replayIndex !== null && i === this.replayIndex && this.replayPartialCandle) {
      return this.replayPartialCandle;
    }
    return this.candles[i];
  }

  stepReplayTick(subSteps = 10) {
    if (this.replayIndex === null || !this.candles.length) return false;
    // Start animating the next candle if we're at rest on a completed candle
    if (!this.replayPartialCandle) {
      if (this.replayIndex + 1 >= this.candles.length) return false;
      this.replayIndex += 1;
      this.replayTickStep = 0;
      const target = this.candles[this.replayIndex];
      this.replayPartialCandle = {
        ...target,
        high: target.open,
        low: target.open,
        close: target.open,
        volume: 0,
      };
      if (this.replayIndex > this.viewEnd - 4) {
        const span = this.viewEnd - this.viewStart;
        this.viewEnd = this.replayIndex + Math.max(4, span * 0.12);
        this.viewStart = this.viewEnd - span;
        this._clampViewport();
      }
      if (this.onReplayChange) this.onReplayChange(this.replayIndex, false);
    }

    this.replayTickStep += 1;
    const t = Math.min(1, this.replayTickStep / subSteps);
    const target = this.candles[this.replayIndex];
    const isBull = target.close >= target.open;
    // Realistic intra-bar path: Open -> Wick1 -> Wick2 -> Close
    const p1 = isBull ? target.low : target.high;
    const p2 = isBull ? target.high : target.low;

    let price;
    if (t <= 0.28) {
      const k = t / 0.28;
      price = target.open + (p1 - target.open) * k;
    } else if (t <= 0.72) {
      const k = (t - 0.28) / 0.44;
      price = p1 + (p2 - p1) * k;
    } else {
      const k = (t - 0.72) / 0.28;
      price = p2 + (target.close - p2) * k;
    }

    const cur = this.replayPartialCandle;
    cur.close = Number(price.toFixed(5));
    cur.high = Math.max(cur.high, cur.close, target.open);
    cur.low = Math.min(cur.low, cur.close, target.open);
    cur.volume = Math.round(target.volume * t);

    if (this.replayTickStep >= subSteps) {
      this.replayPartialCandle = null;
      this.replayTickStep = 0;
    }
    this.render();
    return true;
  }

  stepReplay(delta) {
    if (this.replayIndex === null || !this.candles.length) return false;
    this.replayPartialCandle = null;
    this.replayTickStep = 0;
    const next = this.replayIndex + delta;
    if (next < 0 || next >= this.candles.length) return false;
    this.replayIndex = next;
    if (next > this.viewEnd - 4) {
      const span = this.viewEnd - this.viewStart;
      this.viewEnd = next + Math.max(4, span * 0.12);
      this.viewStart = this.viewEnd - span;
      this._clampViewport();
    } else if (next < this.viewStart + 2) {
      const span = this.viewEnd - this.viewStart;
      this.viewStart = next - 4;
      this.viewEnd = this.viewStart + span;
      this._clampViewport();
    }
    this.render();
    if (this.onReplayChange) this.onReplayChange(next, false);
    return true;
  }

  exitReplay() {
    this.replayPicking = false;
    this.replayIndex = null;
    this.replayPartialCandle = null;
    this.replayTickStep = 0;
    this.resetView();
    if (this.onReplayChange) this.onReplayChange(null, false);
  }

  // --- Drawing Tools API (delegated to DrawingManager) ---
  setTool(tool) {
    this.dm.setTool(tool);
  }

  setDrawings(drawings) {
    this.dm.setDrawings(drawings);
  }

  deleteSelectedDrawing() {
    return this.dm.deleteSelected();
  }

  clearDrawings() {
    this.dm.clearAll();
  }

  _clientToBarPrice(e) {
    const rect = this.mainCanvas.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;
    const plotW = Math.max(1, rect.width - this.padRight);
    const plotH = Math.max(1, rect.height - this.padTop - this.padBottom);
    const span = Math.max(1, this.viewEnd - this.viewStart);
    const bar = this.viewStart + (x / plotW) * span - 0.5;
    const minP = this._lastMinP;
    const maxP = this._lastMaxP;
    const price = maxP - ((y - this.padTop) / plotH) * (maxP - minP);
    return { x, y, bar, price, plotW, plotH };
  }

  _barPriceToXY(bar, price) {
    const rect = this.mainCanvas.getBoundingClientRect();
    const plotW = Math.max(1, rect.width - this.padRight);
    const plotH = Math.max(1, rect.height - this.padTop - this.padBottom);
    const span = Math.max(1, this.viewEnd - this.viewStart);
    const x = (bar - this.viewStart + 0.5) * (plotW / span);
    const y = this.padTop + ((this._lastMaxP - price) / (this._lastMaxP - this._lastMinP)) * plotH;
    return { x, y, plotW, plotH };
  }

  _stopInertia() {
    if (this.inertiaRaf) {
      cancelAnimationFrame(this.inertiaRaf);
      this.inertiaRaf = null;
    }
    this.velocityX = 0;
  }

  _clampViewport() {
    if (!this.candles.length) return;
    const maxLen = this._maxVisibleIndex() + 1;
    const span = this.viewEnd - this.viewStart;
    const minVisible = 5;
    if (this.viewEnd < minVisible) {
      this.viewEnd = minVisible;
      this.viewStart = this.viewEnd - span;
    }
    if (this.viewStart > maxLen - minVisible) {
      this.viewStart = maxLen - minVisible;
      this.viewEnd = this.viewStart + span;
    }
  }

  _bindEvents() {
    const attach = (canvas) => {
      canvas.addEventListener("mousemove", (e) => this._onMouseMove(e, canvas));
      canvas.addEventListener("mouseleave", () => {
        this.hoverIndex = null;
        this.hoverX = null;
        this.hoverY = null;
        this.render();
      });
      canvas.addEventListener("mousedown", (e) => {
        this._stopInertia();
        const rect = canvas.getBoundingClientRect();
        const x = e.clientX - rect.left;
        const plotW = rect.width - this.padRight;

        this.dragStartX = e.clientX;
        this.dragStartY = e.clientY;
        this.dragStartViewStart = this.viewStart;
        this.dragStartViewEnd = this.viewEnd;
        this.dragStartMinP = this._lastMinP;
        this.dragStartMaxP = this._lastMaxP;
        this.dragMoved = false;
        this.velocityX = 0;
        this.lastMoveTime = performance.now();

        if (canvas === this.mainCanvas && x >= plotW) {
          this.dragMode = "priceScale";
          this.autoScale = false;
          this.manualMinP = this._lastMinP;
          this.manualMaxP = this._lastMaxP;
        } else if (canvas === this.mainCanvas && this.dm.activeTool === "brush" && !this.replayPicking) {
          this.dragMode = "brush";
          this.dm.startBrush(this._clientToBarPrice(e));
        } else if (canvas === this.mainCanvas && !this.replayPicking && this.dm.activeTool === "cursor") {
          const hit = this.dm.hitTest(x, e.clientY - rect.top);
          if (hit) {
            this.dm.select(hit.id);
            const dObj = this.dm.getSelected();
            const pt = this._clientToBarPrice(e);
            if (!dObj.style?.locked && !this.dm.lockAll) {
              this.dm._snapshot();
              this.dragMode = "drawing";
              this.dragDrawing = {
                id: hit.id,
                handle: hit.handle,
                startBar: pt.bar,
                startPrice: pt.price,
                orig: JSON.parse(JSON.stringify(dObj)),
              };
            }
          } else {
            this.dm.select(null);
            this.dragMode = "pan";
          }
        } else if (!this.replayPicking && this.dm.activeTool === "cursor") {
          this.dragMode = "pan";
        }
      });

      canvas.addEventListener("dblclick", (e) => {
        const rect = canvas.getBoundingClientRect();
        const x = e.clientX - rect.left;
        const plotW = rect.width - this.padRight;
        if (canvas === this.mainCanvas && this.dm.activeTool === "path" && this.dm.pending) {
          this.dm.finishPendingPath();
          return;
        }
        if (canvas === this.mainCanvas && this.dm.activeTool === "cursor") {
          const hit = this.dm.hitTest(x, e.clientY - rect.top);
          if (hit) {
            this.dm.select(hit.id);
            if (this.dm.onOpenSettings) this.dm.onOpenSettings(this.dm.getSelected());
            return;
          }
        }
        if (canvas === this.mainCanvas && x >= plotW) {
          this.autoScale = true;
          this.render();
        } else {
          this.resetView();
        }
      });

      canvas.addEventListener("click", (e) => {
        const rect = canvas.getBoundingClientRect();
        if (e.clientX - rect.left >= rect.width - this.padRight) return;

        if (this.replayPicking) {
          const plotW = Math.max(1, rect.width - this.padRight);
          const span = Math.max(1, this.viewEnd - this.viewStart);
          const rel = (e.clientX - rect.left) / plotW;
          let idx = Math.floor(this.viewStart + rel * span);
          idx = Math.max(0, Math.min(this.candles.length - 1, idx));
          this.setReplayIndex(idx);
          return;
        }

        if (canvas === this.mainCanvas && this.dm.activeTool !== "cursor" && this.dm.activeTool !== "brush") {
          this.dm.handleClick(this._clientToBarPrice(e));
          return;
        }

        if (this.dragMoved) return;
        const idx = this._xToIndex(e, canvas);
        if (idx !== null && idx >= 0 && idx <= this._maxVisibleIndex()) {
          this.selectedIndex = idx;
          this.render();
          if (this.onCandleClick) this.onCandleClick(idx);
        }
      });

      canvas.addEventListener(
        "wheel",
        (e) => {
          e.preventDefault();
          this._stopInertia();
          this._onWheel(e, canvas);
        },
        { passive: false }
      );
    };

    window.addEventListener("mousemove", (e) => {
      if (!this.dragMode) return;
      this._onGlobalDrag(e);
    });

    window.addEventListener("mouseup", () => {
      if (this.dragMode === "pan" && Math.abs(this.velocityX) > 0.02) {
        this._startInertia();
      }
      if (this.dragMode === "brush") {
        this.dm.endBrush();
      }
      if (this.dragMode === "drawing") {
        this.dm._notifyChange();
      }
      this.dragMode = null;
      this.dragDrawing = null;
    });

    attach(this.mainCanvas);
    attach(this.rsiCanvas);
    attach(this.macdCanvas);
  }

  _startInertia() {
    const step = () => {
      if (Math.abs(this.velocityX) < 0.01) {
        this.inertiaRaf = null;
        return;
      }
      this.viewStart += this.velocityX;
      this.viewEnd += this.velocityX;
      this._clampViewport();
      this.velocityX *= 0.91;
      this.render();
      this.inertiaRaf = requestAnimationFrame(step);
    };
    this.inertiaRaf = requestAnimationFrame(step);
  }

  _onGlobalDrag(e) {
    if (!this.candles.length) return;
    const rect = this.mainCanvas.getBoundingClientRect();
    const dx = e.clientX - this.dragStartX;
    const dy = e.clientY - this.dragStartY;
    if (Math.abs(dx) > 6 || Math.abs(dy) > 6) this.dragMoved = true;

    if (this.dragMode === "priceScale") {
      const mid = (this.dragStartMinP + this.dragStartMaxP) / 2;
      const half = (this.dragStartMaxP - this.dragStartMinP) / 2;
      const scale = Math.exp(dy * 0.006);
      const newHalf = Math.max(1e-7, half * scale);
      this.manualMinP = mid - newHalf;
      this.manualMaxP = mid + newHalf;
      this.render();
      return;
    }

    if (this.dragMode === "brush") {
      this.dm.moveBrush(this._clientToBarPrice(e));
      return;
    }

    if (this.dragMode === "drawing" && this.dragDrawing) {
      this.dm.dragUpdate(this.dragDrawing, this._clientToBarPrice(e));
      return;
    }

    if (this.dragMode === "pan") {
      const plotW = Math.max(1, rect.width - this.padRight);
      const span = this.dragStartViewEnd - this.dragStartViewStart;
      const shiftBars = (-dx / plotW) * span;

      const prevStart = this.viewStart;
      this.viewStart = this.dragStartViewStart + shiftBars;
      this.viewEnd = this.dragStartViewEnd + shiftBars;
      this._clampViewport();

      const now = performance.now();
      const dt = Math.max(8, now - this.lastMoveTime);
      this.velocityX = ((this.viewStart - prevStart) / dt) * 16;
      this.lastMoveTime = now;

      if (!this.autoScale) {
        const plotH = Math.max(1, rect.height - this.padTop - this.padBottom);
        const priceSpan = this.dragStartMaxP - this.dragStartMinP;
        const shiftPrice = (dy / plotH) * priceSpan;
        this.manualMinP = this.dragStartMinP + shiftPrice;
        this.manualMaxP = this.dragStartMaxP + shiftPrice;
      }
      this.render();
    }
  }

  _xToIndex(e, canvas) {
    if (!this.candles.length) return null;
    const rect = canvas.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const plotW = Math.max(1, rect.width - this.padRight);
    const span = Math.max(1, this.viewEnd - this.viewStart);
    const rel = x / plotW;
    const idx = Math.floor(this.viewStart + rel * span);
    if (idx < 0 || idx > this._maxVisibleIndex()) return null;
    return idx;
  }

  _onMouseMove(e, canvas) {
    const rect = canvas.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const plotW = rect.width - this.padRight;

    canvas.style.cursor = canvas === this.mainCanvas && x >= plotW ? "ns-resize" : this.dragMode ? "grabbing" : "crosshair";

    if (!this.dragMode) {
      this.hoverIndex = this._xToIndex(e, canvas);
      this.hoverX = x < plotW ? x : null;
      this.hoverY = canvas === this.mainCanvas ? e.clientY - rect.top : null;
      if (canvas === this.mainCanvas && this.dm.pending) {
        this.dm.handleMovePreview(this._clientToBarPrice(e));
        return;
      }
      this.render();
    }
  }

  _onWheel(e, canvas) {
    if (!this.candles.length) return;
    const rect = canvas.getBoundingClientRect();
    const plotW = Math.max(1, rect.width - this.padRight);
    const span = this.viewEnd - this.viewStart;

    // Trackpad horizontal swipe pans smoothly like TradingView
    if (Math.abs(e.deltaX) > Math.abs(e.deltaY) && Math.abs(e.deltaX) > 0) {
      const shift = (e.deltaX / plotW) * span * 0.8;
      this.viewStart += shift;
      this.viewEnd += shift;
      this._clampViewport();
      this.render();
      return;
    }

    // Vertical wheel / pinch zooms smoothly centered on cursor
    const zoomFactor = Math.exp(e.deltaY * 0.0015);
    const newSpan = Math.max(10, Math.min(this.candles.length + 40, span * zoomFactor));
    if (Math.abs(newSpan - span) < 0.01) return;

    const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / plotW));
    const anchor = this.viewStart + ratio * span;
    this.viewStart = anchor - ratio * newSpan;
    this.viewEnd = this.viewStart + newSpan;
    this._clampViewport();
    this.render();
  }

  _prepCanvas(canvas) {
    const parent = canvas.parentElement;
    const w = parent.clientWidth;
    const h = parent.clientHeight;
    const dpr = window.devicePixelRatio || 1;
    if (canvas.width !== Math.floor(w * dpr) || canvas.height !== Math.floor(h * dpr)) {
      canvas.width = Math.floor(w * dpr);
      canvas.height = Math.floor(h * dpr);
    }
    const ctx = canvas.getContext("2d");
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    return { ctx, w, h };
  }

  render() {
    this._renderMain();
    if (this.options.rsi) this._renderRsi();
    if (this.options.macd) this._renderMacd();
  }

  _renderMain() {
    const { ctx, w, h } = this._prepCanvas(this.mainCanvas);
    ctx.fillStyle = "#0d1117";
    ctx.fillRect(0, 0, w, h);

    const span = this.viewEnd - this.viewStart;
    if (span <= 0 || !this.candles.length) {
      ctx.fillStyle = "#8b949e";
      ctx.font = "13px sans-serif";
      ctx.fillText("No candle data loaded", 20, 40);
      return;
    }

    const plotW = w - this.padRight;
    const plotH = h - this.padTop - this.padBottom;
    const maxVisIdx = this._maxVisibleIndex();
    const firstIdx = Math.max(0, Math.floor(this.viewStart));
    const lastIdx = Math.min(maxVisIdx, Math.ceil(this.viewEnd));

    let minP = Infinity;
    let maxP = -Infinity;
    let maxVol = 1;
    for (let i = firstIdx; i <= lastIdx; i++) {
      const c = this.candles[i];
      if (c.low < minP) minP = c.low;
      if (c.high > maxP) maxP = c.high;
      if (c.volume > maxVol) maxVol = c.volume;
    }
    if (!isFinite(minP) || !isFinite(maxP)) {
      minP = this.candles[this.candles.length - 1].low;
      maxP = this.candles[this.candles.length - 1].high;
    }

    if (this.autoScale) {
      const pad = (maxP - minP) * 0.08 || 1;
      minP -= pad;
      maxP += pad;
    } else {
      minP = this.manualMinP;
      maxP = this.manualMaxP;
    }
    this._lastMinP = minP;
    this._lastMaxP = maxP;

    const pToY = (p) => this.padTop + ((maxP - p) / (maxP - minP)) * plotH;
    const yToP = (y) => maxP - ((y - this.padTop) / plotH) * (maxP - minP);
    const stepX = plotW / span;
    const idxToX = (globalIdx) => (globalIdx - this.viewStart + 0.5) * stepX;

    // Clip plot region so candles never draw over the right price axis
    ctx.save();
    ctx.beginPath();
    ctx.rect(0, 0, plotW, h);
    ctx.clip();

    // Horizontal grid
    ctx.strokeStyle = "#1c222b";
    ctx.lineWidth = 1;
    const gridRows = 6;
    for (let r = 0; r <= gridRows; r++) {
      const y = this.padTop + (r / gridRows) * plotH;
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(plotW, y);
      ctx.stroke();
    }

    // Vertical time grid
    const timeStep = Math.max(1, Math.floor(span / 7));
    const gridStart = Math.max(0, Math.floor(firstIdx / timeStep) * timeStep);
    ctx.font = "11px monospace";
    for (let i = gridStart; i <= lastIdx; i += timeStep) {
      const x = idxToX(i);
      ctx.strokeStyle = "#1c222b";
      ctx.beginPath();
      ctx.moveTo(x, this.padTop);
      ctx.lineTo(x, this.padTop + plotH);
      ctx.stroke();

      const label = this.candles[i].iso_time.slice(5, 16).replace("T", " ");
      ctx.fillStyle = "#8b949e";
      ctx.fillText(label, Math.max(2, x - 34), h - 7);
    }

    // Support / Resistance Levels
    if (this.options.levels && this.indicators.levels) {
      for (const lv of this.indicators.levels) {
        if (lv.price < minP || lv.price > maxP) continue;
        const y = pToY(lv.price);
        ctx.save();
        ctx.setLineDash([4, 4]);
        ctx.strokeStyle = lv.type === "resistance" ? "rgba(239,83,80,0.55)" : "rgba(38,166,154,0.55)";
        ctx.beginPath();
        ctx.moveTo(0, y);
        ctx.lineTo(plotW, y);
        ctx.stroke();
        ctx.restore();
      }
    }

    // Volume bars
    if (this.options.volume) {
      const volH = plotH * 0.18;
      const barW = Math.max(1, stepX * 0.65);
      for (let i = firstIdx; i <= lastIdx; i++) {
        const c = this.candles[i];
        const x = idxToX(i) - barW / 2;
        const vh = (c.volume / maxVol) * volH;
        ctx.fillStyle = c.close >= c.open ? "rgba(38,166,154,0.25)" : "rgba(239,83,80,0.25)";
        ctx.fillRect(x, this.padTop + plotH - vh, barW, vh);
      }
    }

    // Candlesticks or Line Chart
    if (this.options.chartType === "line") {
      if (firstIdx <= lastIdx) {
        ctx.save();
        const grad = ctx.createLinearGradient(0, this.padTop, 0, this.padTop + plotH);
        grad.addColorStop(0, "rgba(47, 129, 247, 0.28)");
        grad.addColorStop(1, "rgba(47, 129, 247, 0.0)");

        ctx.beginPath();
        for (let i = firstIdx; i <= lastIdx; i++) {
          const x = idxToX(i);
          const y = pToY(this._getCandle(i).close);
          if (i === firstIdx) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        }
        ctx.strokeStyle = "#2f81f7";
        ctx.lineWidth = 2;
        ctx.stroke();

        // Subtle area fill under line
        ctx.lineTo(idxToX(lastIdx), this.padTop + plotH);
        ctx.lineTo(idxToX(firstIdx), this.padTop + plotH);
        ctx.closePath();
        ctx.fillStyle = grad;
        ctx.fill();

        if (this.selectedIndex !== null && this.selectedIndex >= firstIdx && this.selectedIndex <= lastIdx) {
          const sx = idxToX(this.selectedIndex);
          const sy = pToY(this.candles[this.selectedIndex].close);
          ctx.fillStyle = "#f59e0b";
          ctx.beginPath();
          ctx.arc(sx, sy, 4, 0, Math.PI * 2);
          ctx.fill();
        }
        ctx.restore();
      }
    } else {
      const candleW = Math.max(1.5, Math.min(20, stepX * 0.72));
      for (let i = firstIdx; i <= lastIdx; i++) {
        const c = this._getCandle(i);
        const x = idxToX(i);
        const isUp = c.close >= c.open;
        const color = isUp ? "#26a69a" : "#ef5350";

        if (i === this.selectedIndex) {
          ctx.fillStyle = "rgba(47,129,247,0.18)";
          ctx.fillRect(x - stepX / 2, this.padTop, stepX, plotH);
        }

        ctx.strokeStyle = color;
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(x, pToY(c.high));
        ctx.lineTo(x, pToY(c.low));
        ctx.stroke();

        const yOpen = pToY(c.open);
        const yClose = pToY(c.close);
        const bodyTop = Math.min(yOpen, yClose);
        const bodyH = Math.max(1.5, Math.abs(yClose - yOpen));
        ctx.fillStyle = color;
        ctx.fillRect(x - candleW / 2, bodyTop, candleW, bodyH);
      }
    }

    // Overlays
    const drawOverlay = (arr, color, dashed = false) => {
      if (!arr) return;
      ctx.save();
      ctx.strokeStyle = color;
      ctx.lineWidth = 1.4;
      if (dashed) ctx.setLineDash([4, 3]);
      ctx.beginPath();
      let started = false;
      for (let i = firstIdx; i <= lastIdx; i++) {
        const val = arr[i];
        if (val === null || val === undefined) continue;
        const x = idxToX(i);
        const y = pToY(val);
        if (!started) {
          ctx.moveTo(x, y);
          started = true;
        } else {
          ctx.lineTo(x, y);
        }
      }
      ctx.stroke();
      ctx.restore();
    };

    if (this.options.ema9) drawOverlay(this.indicators.ema9, "#38bdf8");
    if (this.options.ema20) drawOverlay(this.indicators.ema20, "#f59e0b");
    if (this.options.ema50) drawOverlay(this.indicators.ema50, "#a855f7");
    if (this.options.ema200) drawOverlay(this.indicators.ema200, "#ec4899");
    if (this.options.bb && this.indicators.bollinger) {
      drawOverlay(this.indicators.bollinger.upper, "#64748b", true);
      drawOverlay(this.indicators.bollinger.lower, "#64748b", true);
    }

    // Pattern markers
    if (this.options.patterns && this.indicators.patterns) {
      ctx.font = "bold 10px sans-serif";
      for (const p of this.indicators.patterns) {
        if (p.index < firstIdx || p.index > lastIdx) continue;
        const x = idxToX(p.index);
        const c = this.candles[p.index];
        const isBull = p.bias === "bullish";
        const y = isBull ? pToY(c.low) + 12 : pToY(c.high) - 6;
        ctx.fillStyle = isBull ? "#26a69a" : p.bias === "bearish" ? "#ef5350" : "#8b949e";
        ctx.fillText(isBull ? "▲" : p.bias === "bearish" ? "▼" : "●", x - 4, y);
      }
    }

    // User annotations
    const timeToIdx = new Map();
    for (let i = firstIdx; i <= lastIdx; i++) timeToIdx.set(this.candles[i].time, i);
    ctx.font = "bold 10px sans-serif";
    for (const ann of this.annotations) {
      const idx = timeToIdx.get(ann.time);
      if (idx === undefined) continue;
      const x = idxToX(idx);
      const y = pToY(this.candles[idx].high) - 14;
      ctx.fillStyle = "#f59e0b";
      ctx.fillText(`★ ${ann.label}`, x - 18, Math.max(14, y));
    }

    // TradingView-style Drawings (Lines, Fib, Shapes, Brush, Annotations, Long/Short, Ranges)
    this.dm.render(ctx, plotW, plotH, pToY, idxToX);

    // Live last price dashed line (respects Bar Replay cut point & forming candle)
    const lastC = this._getCandle(maxVisIdx);
    const lastY = pToY(lastC.close);
    const lastCol = lastC.close >= lastC.open ? "#26a69a" : "#ef5350";
    if (lastY >= this.padTop && lastY <= this.padTop + plotH) {
      ctx.save();
      ctx.setLineDash([2, 3]);
      ctx.strokeStyle = lastCol;
      ctx.beginPath();
      ctx.moveTo(0, lastY);
      ctx.lineTo(plotW, lastY);
      ctx.stroke();
      ctx.restore();
    }

    // Crosshair lines
    if (this.hoverX !== null && this.hoverX < plotW) {
      const hx = this.hoverIndex !== null ? idxToX(this.hoverIndex) : this.hoverX;
      ctx.save();
      ctx.setLineDash([3, 3]);
      ctx.strokeStyle = "#484f58";
      ctx.beginPath();
      ctx.moveTo(hx, this.padTop);
      ctx.lineTo(hx, this.padTop + plotH);
      if (this.hoverY !== null && this.hoverY >= this.padTop && this.hoverY <= this.padTop + plotH) {
        ctx.moveTo(0, this.hoverY);
        ctx.lineTo(plotW, this.hoverY);
      }
      ctx.stroke();
      ctx.restore();

      // Bottom time badge
      if (this.hoverIndex !== null && this.candles[this.hoverIndex]) {
        const tStr = this.candles[this.hoverIndex].iso_time.slice(0, 16).replace("T", " ");
        ctx.fillStyle = "#2f81f7";
        ctx.fillRect(Math.max(0, hx - 54), h - 20, 108, 17);
        ctx.fillStyle = "#fff";
        ctx.font = "10px monospace";
        ctx.fillText(tStr, Math.max(4, hx - 48), h - 8);
      }
    }

    // TradingView-style Bar Replay Cut Line while picking start bar
    if (this.replayPicking && this.hoverX !== null && this.hoverX < plotW) {
      const cutX = this.hoverIndex !== null ? idxToX(this.hoverIndex) : this.hoverX;
      ctx.fillStyle = "rgba(13, 17, 23, 0.62)";
      ctx.fillRect(cutX, this.padTop, plotW - cutX, plotH);

      ctx.strokeStyle = "#2f81f7";
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(cutX, this.padTop);
      ctx.lineTo(cutX, this.padTop + plotH);
      ctx.stroke();

      ctx.fillStyle = "#2f81f7";
      ctx.fillRect(Math.max(4, cutX - 58), this.padTop + 6, 116, 20);
      ctx.fillStyle = "#fff";
      ctx.font = "bold 11px sans-serif";
      ctx.fillText("✂ Jump to Bar", Math.max(12, cutX - 42), this.padTop + 20);
    }

    // OHLCV HUD
    const activeIdx = this.hoverIndex !== null ? this.hoverIndex : maxVisIdx;
    const ac = this._getCandle(activeIdx);
    if (ac) {
      ctx.fillStyle = "#e6edf3";
      ctx.font = "11px monospace";
      const hud = `${ac.iso_time.slice(0, 16).replace("T", " ")}  O:${ac.open}  H:${ac.high}  L:${ac.low}  C:${ac.close}  V:${ac.volume}`;
      ctx.fillText(hud, 10, 16);
    }

    ctx.restore(); // end clip

    // Right Price Axis
    ctx.fillStyle = "#0d1117";
    ctx.fillRect(plotW, 0, this.padRight, h);
    ctx.strokeStyle = "#2b333e";
    ctx.beginPath();
    ctx.moveTo(plotW, 0);
    ctx.lineTo(plotW, h);
    ctx.stroke();

    ctx.font = "11px monospace";
    for (let r = 0; r <= gridRows; r++) {
      const y = this.padTop + (r / gridRows) * plotH;
      ctx.fillStyle = "#8b949e";
      ctx.fillText(this._fmtPrice(yToP(y)), plotW + 6, y + 4);
    }

    // Last price tag + remaining bar time countdown on right axis
    if (lastY >= this.padTop && lastY <= this.padTop + plotH) {
      ctx.fillStyle = lastCol;
      ctx.fillRect(plotW + 2, lastY - 9, this.padRight - 4, 18);
      ctx.fillStyle = "#fff";
      ctx.fillText(this._fmtPrice(lastC.close), plotW + 6, lastY + 4);

      if (this.replayIndex === null && this.granularity) {
        const tfSecMap = {
          S5: 5, S10: 10, S15: 15, S30: 30,
          M1: 60, M2: 120, M4: 240, M5: 300, M10: 600, M15: 900, M30: 1800,
          H1: 3600, H2: 7200, H3: 10800, H4: 14400, H6: 21600, H8: 28800, H12: 43200,
          D: 86400, W: 604800, M: 2592000,
        };
        const tfSec = tfSecMap[this.granularity] || 3600;
        const nowSec = Math.floor(Date.now() / 1000);
        let rem = lastC.time + tfSec - nowSec;
        if (rem < 0) rem = 0;

        let remStr;
        if (rem >= 86400) {
          const d = Math.floor(rem / 86400);
          const hh = String(Math.floor((rem % 86400) / 3600)).padStart(2, "0");
          const mm = String(Math.floor((rem % 3600) / 60)).padStart(2, "0");
          remStr = `${d}d ${hh}:${mm}`;
        } else if (rem >= 3600) {
          const hh = String(Math.floor(rem / 3600)).padStart(2, "0");
          const mm = String(Math.floor((rem % 3600) / 60)).padStart(2, "0");
          const ss = String(rem % 60).padStart(2, "0");
          remStr = `${hh}:${mm}:${ss}`;
        } else {
          const mm = String(Math.floor(rem / 60)).padStart(2, "0");
          const ss = String(rem % 60).padStart(2, "0");
          remStr = `${mm}:${ss}`;
        }

        ctx.fillStyle = "#1c222b";
        ctx.fillRect(plotW + 2, lastY + 9, this.padRight - 4, 15);
        ctx.strokeStyle = lastCol;
        ctx.lineWidth = 1;
        ctx.strokeRect(plotW + 2, lastY + 9, this.padRight - 4, 15);
        ctx.fillStyle = "#e6edf3";
        ctx.font = "10px monospace";
        ctx.fillText(remStr, plotW + 6, lastY + 20);
        ctx.font = "11px monospace";
      }
    }

    // Crosshair price tag on right axis
    if (this.hoverY !== null && this.hoverY >= this.padTop && this.hoverY <= this.padTop + plotH) {
      ctx.fillStyle = "#2f81f7";
      ctx.fillRect(plotW + 2, this.hoverY - 9, this.padRight - 4, 18);
      ctx.fillStyle = "#fff";
      ctx.fillText(this._fmtPrice(yToP(this.hoverY)), plotW + 6, this.hoverY + 4);
    }
  }

  _renderRsi() {
    const { ctx, w, h } = this._prepCanvas(this.rsiCanvas);
    ctx.fillStyle = "#0d1117";
    ctx.fillRect(0, 0, w, h);
    const span = this.viewEnd - this.viewStart;
    const rsi = this.indicators.rsi14;
    if (span <= 0 || !rsi) return;

    const plotW = w - this.padRight;
    const plotH = h - 16;
    const firstIdx = Math.max(0, Math.floor(this.viewStart));
    const lastIdx = Math.min(this._maxVisibleIndex(), Math.ceil(this.viewEnd));
    const stepX = plotW / span;
    const idxToX = (i) => (i - this.viewStart + 0.5) * stepX;
    const toY = (v) => 8 + ((100 - v) / 100) * plotH;

    ctx.save();
    ctx.setLineDash([3, 3]);
    for (const [lvl, col] of [
      [70, "rgba(239,83,80,0.45)"],
      [30, "rgba(38,166,154,0.45)"],
    ]) {
      const y = toY(lvl);
      ctx.strokeStyle = col;
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(plotW, y);
      ctx.stroke();
      ctx.fillStyle = "#8b949e";
      ctx.font = "10px monospace";
      ctx.fillText(String(lvl), plotW + 6, y + 3);
    }
    ctx.restore();

    ctx.save();
    ctx.beginPath();
    ctx.rect(0, 0, plotW, h);
    ctx.clip();
    ctx.strokeStyle = "#38bdf8";
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    let started = false;
    for (let i = firstIdx; i <= lastIdx; i++) {
      const val = rsi[i];
      if (val === null || val === undefined) continue;
      const x = idxToX(i);
      const y = toY(val);
      if (!started) {
        ctx.moveTo(x, y);
        started = true;
      } else {
        ctx.lineTo(x, y);
      }
    }
    ctx.stroke();
    ctx.restore();
  }

  _renderMacd() {
    const { ctx, w, h } = this._prepCanvas(this.macdCanvas);
    ctx.fillStyle = "#0d1117";
    ctx.fillRect(0, 0, w, h);
    const span = this.viewEnd - this.viewStart;
    const macd = this.indicators.macd;
    if (span <= 0 || !macd) return;

    const plotW = w - this.padRight;
    const plotH = h - 16;
    const firstIdx = Math.max(0, Math.floor(this.viewStart));
    const lastIdx = Math.min(this._maxVisibleIndex(), Math.ceil(this.viewEnd));
    const stepX = plotW / span;
    const idxToX = (i) => (i - this.viewStart + 0.5) * stepX;

    let maxAbs = 1e-6;
    for (let i = firstIdx; i <= lastIdx; i++) {
      for (const arr of [macd.macd, macd.signal, macd.histogram]) {
        const v = arr?.[i];
        if (v !== null && v !== undefined) maxAbs = Math.max(maxAbs, Math.abs(v));
      }
    }
    const toY = (v) => 8 + ((maxAbs - v) / (2 * maxAbs)) * plotH;
    const zeroY = toY(0);
    const barW = Math.max(1, stepX * 0.6);

    ctx.save();
    ctx.beginPath();
    ctx.rect(0, 0, plotW, h);
    ctx.clip();

    ctx.strokeStyle = "#2b333e";
    ctx.beginPath();
    ctx.moveTo(0, zeroY);
    ctx.lineTo(plotW, zeroY);
    ctx.stroke();

    for (let i = firstIdx; i <= lastIdx; i++) {
      const v = macd.histogram?.[i];
      if (v === null || v === undefined) continue;
      const x = idxToX(i) - barW / 2;
      const y = toY(v);
      ctx.fillStyle = v >= 0 ? "rgba(38,166,154,0.55)" : "rgba(239,83,80,0.55)";
      ctx.fillRect(x, Math.min(y, zeroY), barW, Math.max(1, Math.abs(y - zeroY)));
    }

    for (const [arr, col] of [
      [macd.macd, "#38bdf8"],
      [macd.signal, "#f59e0b"],
    ]) {
      ctx.strokeStyle = col;
      ctx.lineWidth = 1.3;
      ctx.beginPath();
      let started = false;
      for (let i = firstIdx; i <= lastIdx; i++) {
        const v = arr?.[i];
        if (v === null || v === undefined) continue;
        const x = idxToX(i);
        const y = toY(v);
        if (!started) {
          ctx.moveTo(x, y);
          started = true;
        } else {
          ctx.lineTo(x, y);
        }
      }
      ctx.stroke();
    }
    ctx.restore();
  }

  _fmtPrice(p) {
    if (Math.abs(p) >= 100) return p.toFixed(2);
    if (Math.abs(p) >= 10) return p.toFixed(3);
    return p.toFixed(5);
  }
}
