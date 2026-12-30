/**
 * TradingView-style DrawingManager:
 * Supports Lines (Trend, Ray, Extended, Info, HLine, HRay, VLine, Cross, Parallel Channel),
 * Fib & Gann (Fib Retracement, Fib Extension, Pitchfork),
 * Shapes & Brush (Brush, Rectangle, Circle, Triangle, Arrow, Path),
 * Annotations (Text, Callout, Price Label, Arrow Up/Down),
 * Forecasting & Measurement (Long/Short Position, Price Range, Date Range, Date & Price Range),
 * plus Magnet OHLC snapping, per-drawing Styles/Settings, Lock, Visibility, and Undo.
 */
class DrawingManager {
  constructor(chart) {
    this.chart = chart;
    this.drawings = [];
    this.history = [];
    this.pending = null;
    this.selectedId = null;
    this.activeTool = "cursor";

    // TradingView-style global toggles
    this.magnet = false;
    this.stayInMode = false;
    this.lockAll = false;
    this.hideAll = false;

    this.onDrawingsChange = null;
    this.onToolChange = null;
    this.onSelectionChange = null;
    this.onOpenSettings = null;

    this.toolPresets = this._loadToolPresets();
  }

  _loadToolPresets() {
    try {
      const raw = localStorage.getItem("oanda_tool_presets");
      return raw ? JSON.parse(raw) : {};
    } catch {
      return {};
    }
  }

  _saveToolPreset(type, d) {
    if (!type || !d) return;
    const preset = { style: JSON.parse(JSON.stringify(d.style || {})) };
    delete preset.style.locked; // don't auto-lock future drawings
    if (d.levels) preset.levels = JSON.parse(JSON.stringify(d.levels));
    this.toolPresets[type] = preset;
    try {
      localStorage.setItem("oanda_tool_presets", JSON.stringify(this.toolPresets));
    } catch {}
  }

  getStyleForTool(tool) {
    const base = DrawingManager.defaultStyle(tool);
    const preset = this.toolPresets[tool]?.style;
    return preset ? { ...base, ...preset } : base;
  }

  getLevelsForTool(tool) {
    const preset = this.toolPresets[tool]?.levels;
    return JSON.parse(JSON.stringify(preset || DrawingManager.DEFAULT_FIB_LEVELS));
  }

  static DEFAULT_FIB_LEVELS = [
    { r: 0, col: "#787b86", enabled: true },
    { r: 0.236, col: "#f44336", enabled: true },
    { r: 0.382, col: "#ff9800", enabled: true },
    { r: 0.5, col: "#4caf50", enabled: true },
    { r: 0.618, col: "#2196f3", enabled: true },
    { r: 0.786, col: "#9c27b0", enabled: true },
    { r: 1, col: "#787b86", enabled: true },
    { r: 1.272, col: "#00bcd4", enabled: false },
    { r: 1.618, col: "#e91e63", enabled: false },
  ];

  static defaultStyle(tool) {
    const base = {
      color: "#38bdf8",
      fillColor: "#2f81f7",
      fillOpacity: 0.16,
      lineWidth: 1.6,
      lineStyle: "solid", // solid | dashed | dotted
      fontSize: 12,
      extendLeft: false,
      extendRight: tool === "ray" || tool === "extended" || tool === "hray",
      locked: false,
    };
    if (tool === "rect" || tool === "circle" || tool === "triangle") {
      base.color = "#f59e0b";
      base.fillColor = "#f59e0b";
      base.fillOpacity = 0.14;
    } else if (tool === "brush") {
      base.lineWidth = 2.2;
      base.color = "#a855f7";
    } else if (tool === "text" || tool === "callout" || tool === "price_label") {
      base.color = "#e6edf3";
      base.fillColor = "#161b22";
      base.fillOpacity = 0.9;
    } else if (tool === "arrow_up") {
      base.color = "#26a69a";
    } else if (tool === "arrow_down") {
      base.color = "#ef5350";
    } else if (tool === "price_range" || tool === "date_range" || tool === "date_price_range") {
      base.color = "#2f81f7";
      base.fillColor = "#2f81f7";
      base.fillOpacity = 0.14;
    }
    return base;
  }

  _snapshot() {
    this.history.push(JSON.stringify(this.drawings));
    if (this.history.length > 40) this.history.shift();
  }

  undo() {
    if (!this.history.length) return false;
    this.drawings = JSON.parse(this.history.pop());
    this.selectedId = null;
    this.pending = null;
    this._notifyChange();
    this.chart.render();
    return true;
  }

  setTool(tool) {
    this.activeTool = tool || "cursor";
    this.pending = null;
    this.chart.render();
    if (this.onToolChange) this.onToolChange(this.activeTool);
  }

  setDrawings(list) {
    this.drawings = Array.isArray(list) ? list : [];
    this.history = [];
    this.selectedId = null;
    this.pending = null;
    this.chart.render();
    if (this.onSelectionChange) this.onSelectionChange(null);
  }

  getSelected() {
    return this.drawings.find((d) => d.id === this.selectedId) || null;
  }

  select(id) {
    this.selectedId = id;
    this.chart.render();
    if (this.onSelectionChange) this.onSelectionChange(this.getSelected());
  }

  updateSelected(patch, saveAsPreset = true, recordUndo = true) {
    const d = this.getSelected();
    if (!d) return;
    if (recordUndo) this._snapshot();
    if (patch.style) {
      d.style = { ...(d.style || {}), ...patch.style };
      delete patch.style;
    }
    Object.assign(d, patch);
    if (saveAsPreset) {
      this._saveToolPreset(d.type, d);
    }
    this._notifyChange();
    this.chart.render();
    if (this.onSelectionChange) this.onSelectionChange(d);
  }

  deleteSelected() {
    if (!this.selectedId) return false;
    this._snapshot();
    this.drawings = this.drawings.filter((d) => d.id !== this.selectedId);
    this.selectedId = null;
    this._notifyChange();
    this.chart.render();
    if (this.onSelectionChange) this.onSelectionChange(null);
    return true;
  }

  clearAll() {
    if (!this.drawings.length) return;
    this._snapshot();
    this.drawings = [];
    this.selectedId = null;
    this.pending = null;
    this._notifyChange();
    this.chart.render();
    if (this.onSelectionChange) this.onSelectionChange(null);
  }

  _notifyChange() {
    if (this.onDrawingsChange) this.onDrawingsChange(this.drawings);
  }

  snapPoint(bar, price) {
    if (!this.magnet || !this.chart.candles.length) return { bar, price };
    const idx = Math.max(0, Math.min(this.chart.candles.length - 1, Math.round(bar)));
    const c = this.chart.candles[idx];
    if (!c) return { bar, price };
    const candidates = [c.open, c.high, c.low, c.close];
    let best = candidates[0];
    let minDist = Math.abs(price - best);
    for (const p of candidates) {
      const dist = Math.abs(price - p);
      if (dist < minDist) {
        minDist = dist;
        best = p;
      }
    }
    return { bar: idx, price: best };
  }

  _finishTool(d) {
    this._snapshot();
    this.drawings.push(d);
    this.selectedId = d.id;
    this.pending = null;
    this._notifyChange();
    if (this.onSelectionChange) this.onSelectionChange(d);
    if (!this.stayInMode) {
      this.setTool("cursor");
    } else {
      this.chart.render();
    }
  }

  handleClick(rawPt) {
    const pt = this.snapPoint(rawPt.bar, rawPt.price);
    const tool = this.activeTool;
    const id = `drw_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    const style = this.getStyleForTool(tool);

    // 1-click tools
    if (tool === "hline") {
      this._finishTool({ id, type: "hline", price: pt.price, style });
      return;
    }
    if (tool === "hray") {
      this._finishTool({ id, type: "hray", bar: pt.bar, price: pt.price, style });
      return;
    }
    if (tool === "vline") {
      this._finishTool({ id, type: "vline", bar: Math.round(pt.bar), style });
      return;
    }
    if (tool === "cross_line") {
      this._finishTool({ id, type: "cross_line", bar: pt.bar, price: pt.price, style });
      return;
    }
    if (tool === "price_label") {
      this._finishTool({ id, type: "price_label", bar: pt.bar, price: pt.price, style });
      return;
    }
    if (tool === "arrow_up" || tool === "arrow_down") {
      this._finishTool({ id, type: tool, bar: pt.bar, price: pt.price, style });
      return;
    }
    if (tool === "text") {
      const txt = window.prompt("Enter chart text note:");
      if (txt && txt.trim()) {
        this._finishTool({ id, type: "text", bar: pt.bar, price: pt.price, text: txt.trim(), style });
      } else if (!this.stayInMode) {
        this.setTool("cursor");
      }
      return;
    }
    if (tool === "long" || tool === "short") {
      const priceSpan = Math.max(1e-5, (this.chart._lastMaxP - this.chart._lastMinP) * 0.14);
      const barSpan = Math.max(10, Math.round((this.chart.viewEnd - this.chart.viewStart) * 0.16));
      const entry = pt.price;
      const sl = tool === "long" ? entry - priceSpan * 0.5 : entry + priceSpan * 0.5;
      const tp = tool === "long" ? entry + priceSpan : entry - priceSpan;
      this._finishTool({
        id,
        type: tool,
        bar1: pt.bar,
        bar2: pt.bar + barSpan,
        entry,
        tp,
        sl,
        style,
      });
      return;
    }

    // 2-click tools
    const twoClick = [
      "trendline",
      "ray",
      "extended",
      "info_line",
      "arrow",
      "rect",
      "circle",
      "fib",
      "price_range",
      "date_range",
      "date_price_range",
      "callout",
    ];
    if (twoClick.includes(tool)) {
      if (!this.pending) {
        this.pending = {
          id,
          type: tool,
          bar1: pt.bar,
          price1: pt.price,
          bar2: pt.bar,
          price2: pt.price,
          style,
          ...(tool === "fib" ? { levels: this.getLevelsForTool("fib") } : {}),
        };
        this.chart.render();
      } else {
        this.pending.bar2 = pt.bar;
        this.pending.price2 = pt.price;
        if (tool === "callout") {
          const txt = window.prompt("Enter callout text:", "Key Level");
          if (!txt || !txt.trim()) {
            this.pending = null;
            this.chart.render();
            return;
          }
          this.pending.text = txt.trim();
        }
        this._finishTool(this.pending);
      }
      return;
    }

    // 3-click tools: parallel_channel, fib_ext, pitchfork, triangle
    if (["parallel_channel", "fib_ext", "pitchfork", "triangle"].includes(tool)) {
      if (!this.pending) {
        this.pending = {
          id,
          type: tool,
          points: [{ bar: pt.bar, price: pt.price }, { bar: pt.bar, price: pt.price }],
          step: 1,
          style,
          ...(tool === "fib_ext" ? { levels: this.getLevelsForTool("fib_ext") } : {}),
        };
        this.chart.render();
      } else if (this.pending.step === 1) {
        this.pending.points[1] = { bar: pt.bar, price: pt.price };
        this.pending.points.push({ bar: pt.bar, price: pt.price });
        this.pending.step = 2;
        this.chart.render();
      } else {
        this.pending.points[2] = { bar: pt.bar, price: pt.price };
        delete this.pending.step;
        this._finishTool(this.pending);
      }
      return;
    }

    // Multi-click path tool (double-click or Enter/Esc finishes)
    if (tool === "path") {
      if (!this.pending) {
        this.pending = {
          id,
          type: "path",
          points: [{ bar: pt.bar, price: pt.price }, { bar: pt.bar, price: pt.price }],
          style,
        };
      } else {
        this.pending.points[this.pending.points.length - 1] = { bar: pt.bar, price: pt.price };
        this.pending.points.push({ bar: pt.bar, price: pt.price });
      }
      this.chart.render();
    }
  }

  finishPendingPath() {
    if (this.pending && this.pending.type === "path" && this.pending.points.length >= 2) {
      if (this.pending.points.length > 2) this.pending.points.pop();
      this._finishTool(this.pending);
    }
  }

  handleMovePreview(rawPt) {
    if (!this.pending) return;
    const pt = this.snapPoint(rawPt.bar, rawPt.price);
    if (this.pending.points) {
      this.pending.points[this.pending.points.length - 1] = { bar: pt.bar, price: pt.price };
    } else {
      this.pending.bar2 = pt.bar;
      this.pending.price2 = pt.price;
    }
    this.chart.render();
  }

  startBrush(rawPt) {
    const id = `drw_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    this.pending = {
      id,
      type: "brush",
      points: [{ bar: rawPt.bar, price: rawPt.price }],
      style: DrawingManager.defaultStyle("brush"),
    };
  }

  moveBrush(rawPt) {
    if (!this.pending || this.pending.type !== "brush") return;
    this.pending.points.push({ bar: rawPt.bar, price: rawPt.price });
    this.chart.render();
  }

  endBrush() {
    if (!this.pending || this.pending.type !== "brush") return;
    if (this.pending.points.length >= 2) {
      this._finishTool(this.pending);
    } else {
      this.pending = null;
      this.chart.render();
    }
  }

  hitTest(x, y) {
    if (this.hideAll) return null;
    const tol = 8;
    const sel = this.getSelected();
    if (sel && !sel.style?.locked && !this.lockAll) {
      const h = this._hitTestHandles(sel, x, y, tol);
      if (h) return { id: sel.id, handle: h };
    }
    for (let i = this.drawings.length - 1; i >= 0; i--) {
      const d = this.drawings[i];
      if (!d.style?.locked && !this.lockAll) {
        const h = this._hitTestHandles(d, x, y, tol);
        if (h) return { id: d.id, handle: h };
      }
      if (this._hitTestBody(d, x, y, tol)) return { id: d.id, handle: "move" };
    }
    return null;
  }

  _hitTestHandles(d, x, y, tol) {
    const near = (px, py) => Math.hypot(x - px, y - py) <= tol;
    if (d.points && d.type !== "brush") {
      for (let i = 0; i < d.points.length; i++) {
        const p = this.chart._barPriceToXY(d.points[i].bar, d.points[i].price);
        if (near(p.x, p.y)) return `pt_${i}`;
      }
      return null;
    }
    if (d.bar1 !== undefined && d.price1 !== undefined) {
      const a = this.chart._barPriceToXY(d.bar1, d.price1);
      const b = this.chart._barPriceToXY(d.bar2, d.price2);
      if (near(a.x, a.y)) return "p1";
      if (near(b.x, b.y)) return "p2";
    }
    if (d.type === "long" || d.type === "short") {
      const ePt = this.chart._barPriceToXY(d.bar1, d.entry);
      const endPt = this.chart._barPriceToXY(d.bar2, d.entry);
      const tpPt = this.chart._barPriceToXY((d.bar1 + d.bar2) / 2, d.tp);
      const slPt = this.chart._barPriceToXY((d.bar1 + d.bar2) / 2, d.sl);
      if (near(tpPt.x, tpPt.y)) return "tp";
      if (near(slPt.x, slPt.y)) return "sl";
      if (near(endPt.x, endPt.y)) return "end";
      if (near(ePt.x, ePt.y)) return "p1";
    }
    return null;
  }

  _distSeg(x, y, x1, y1, x2, y2, clampStart = true, clampEnd = true) {
    const dx = x2 - x1;
    const dy = y2 - y1;
    const len2 = dx * dx + dy * dy;
    if (len2 < 1) return Math.hypot(x - x1, y - y1);
    let t = ((x - x1) * dx + (y - y1) * dy) / len2;
    if (clampStart) t = Math.max(0, t);
    if (clampEnd) t = Math.min(1, t);
    return Math.hypot(x - (x1 + t * dx), y - (y1 + t * dy));
  }

  _hitTestBody(d, x, y, tol) {
    const toXY = (b, p) => this.chart._barPriceToXY(b, p);
    if (d.type === "hline") return Math.abs(y - toXY(0, d.price).y) <= tol;
    if (d.type === "hray") {
      const p = toXY(d.bar, d.price);
      return Math.abs(y - p.y) <= tol && x >= p.x - tol;
    }
    if (d.type === "vline") return Math.abs(x - toXY(d.bar, 0).x) <= tol;
    if (d.type === "cross_line") {
      const p = toXY(d.bar, d.price);
      return Math.abs(x - p.x) <= tol || Math.abs(y - p.y) <= tol;
    }
    if (["text", "price_label", "arrow_up", "arrow_down"].includes(d.type)) {
      const p = toXY(d.bar, d.price);
      return Math.hypot(x - p.x, y - p.y) <= 28;
    }
    if (["trendline", "ray", "extended", "info_line", "arrow"].includes(d.type)) {
      const a = toXY(d.bar1, d.price1);
      const b = toXY(d.bar2, d.price2);
      return (
        this._distSeg(
          x,
          y,
          a.x,
          a.y,
          b.x,
          b.y,
          d.type !== "extended" && !d.style?.extendLeft,
          d.type === "trendline" || d.type === "info_line" || d.type === "arrow" ? !d.style?.extendRight : false
        ) <= tol
      );
    }
    if (["rect", "circle", "fib", "price_range", "date_range", "date_price_range", "callout"].includes(d.type)) {
      const a = toXY(d.bar1, d.price1);
      const b = toXY(d.bar2, d.price2);
      const minX = Math.min(a.x, b.x) - tol;
      const maxX = Math.max(a.x, b.x) + tol;
      const minY = Math.min(a.y, b.y) - tol;
      const maxY = Math.max(a.y, b.y) + tol;
      return x >= minX && x <= maxX && y >= minY && y <= maxY;
    }
    if (d.type === "long" || d.type === "short") {
      const l = toXY(d.bar1, d.entry);
      const r = toXY(d.bar2, d.entry);
      const tpY = toXY(d.bar1, d.tp).y;
      const slY = toXY(d.bar1, d.sl).y;
      return (
        x >= Math.min(l.x, r.x) &&
        x <= Math.max(l.x, r.x) &&
        y >= Math.min(tpY, slY) &&
        y <= Math.max(tpY, slY)
      );
    }
    if (d.points && d.points.length >= 2) {
      for (let i = 1; i < d.points.length; i++) {
        const a = toXY(d.points[i - 1].bar, d.points[i - 1].price);
        const b = toXY(d.points[i].bar, d.points[i].price);
        if (this._distSeg(x, y, a.x, a.y, b.x, b.y) <= tol) return true;
      }
    }
    return false;
  }

  dragUpdate(dragInfo, rawPt) {
    const d = this.drawings.find((item) => item.id === dragInfo.id);
    if (!d || d.style?.locked || this.lockAll) return;
    const pt = dragInfo.handle === "move" ? rawPt : this.snapPoint(rawPt.bar, rawPt.price);
    const dBar = pt.bar - dragInfo.startBar;
    const dPrice = pt.price - dragInfo.startPrice;
    const o = dragInfo.orig;
    const h = dragInfo.handle;

    if (d.type === "hline") {
      d.price = pt.price;
    } else if (d.type === "vline") {
      d.bar = Math.round(pt.bar);
    } else if (["hray", "cross_line", "text", "price_label", "arrow_up", "arrow_down"].includes(d.type)) {
      d.bar = o.bar + dBar;
      d.price = o.price + dPrice;
    } else if (d.points) {
      if (h.startsWith("pt_")) {
        const idx = Number(h.slice(3));
        d.points[idx] = { bar: pt.bar, price: pt.price };
      } else {
        d.points = o.points.map((p) => ({ bar: p.bar + dBar, price: p.price + dPrice }));
      }
    } else if (d.type === "long" || d.type === "short") {
      if (h === "tp") {
        d.tp = d.type === "long" ? Math.max(d.entry + 1e-6, pt.price) : Math.min(d.entry - 1e-6, pt.price);
      } else if (h === "sl") {
        d.sl = d.type === "long" ? Math.min(d.entry - 1e-6, pt.price) : Math.max(d.entry + 1e-6, pt.price);
      } else if (h === "end") {
        d.bar2 = Math.max(d.bar1 + 3, pt.bar);
      } else if (h === "p1") {
        d.bar1 = Math.min(d.bar2 - 3, pt.bar);
        d.entry = pt.price;
      } else {
        d.bar1 = o.bar1 + dBar;
        d.bar2 = o.bar2 + dBar;
        d.entry = o.entry + dPrice;
        d.tp = o.tp + dPrice;
        d.sl = o.sl + dPrice;
      }
    } else {
      if (h === "p1") {
        d.bar1 = pt.bar;
        d.price1 = pt.price;
      } else if (h === "p2") {
        d.bar2 = pt.bar;
        d.price2 = pt.price;
      } else {
        d.bar1 = o.bar1 + dBar;
        d.price1 = o.price1 + dPrice;
        d.bar2 = o.bar2 + dBar;
        d.price2 = o.price2 + dPrice;
      }
    }
    this.chart.render();
  }

  _applyLineStyle(ctx, style, isSel) {
    ctx.strokeStyle = isSel ? "#f59e0b" : style?.color || "#38bdf8";
    ctx.lineWidth = (style?.lineWidth || 1.6) + (isSel ? 0.6 : 0);
    const ls = style?.lineStyle || "solid";
    if (ls === "dashed") ctx.setLineDash([6, 4]);
    else if (ls === "dotted") ctx.setLineDash([2, 3]);
    else ctx.setLineDash([]);
  }

  _hexToRgba(hex, alpha) {
    const clean = (hex || "#2f81f7").replace("#", "");
    const num = parseInt(clean.length === 3 ? clean.replace(/(.)/g, "$1$1") : clean, 16);
    if (Number.isNaN(num)) return `rgba(47,129,247,${alpha})`;
    const r = (num >> 16) & 255;
    const g = (num >> 8) & 255;
    const b = num & 255;
    return `rgba(${r},${g},${b},${alpha})`;
  }

  _drawHandle(ctx, x, y) {
    ctx.save();
    ctx.setLineDash([]);
    ctx.fillStyle = "#0d1117";
    ctx.strokeStyle = "#2f81f7";
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(x, y, 4.5, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
    ctx.restore();
  }

  render(ctx, plotW, plotH, pToY, idxToX) {
    if (this.hideAll) return;
    const all = this.pending ? [...this.drawings, this.pending] : this.drawings;
    if (!all.length) return;
    const fmt = (p) => this.chart._fmtPrice(p);

    for (const d of all) {
      const isSel = d.id === this.selectedId;
      const st = d.style || {};
      ctx.save();
      this._applyLineStyle(ctx, st, isSel);

      if (d.type === "hline") {
        const y = pToY(d.price);
        ctx.beginPath();
        ctx.moveTo(0, y);
        ctx.lineTo(plotW, y);
        ctx.stroke();
        ctx.fillStyle = ctx.strokeStyle;
        ctx.font = "10px monospace";
        ctx.fillText(fmt(d.price), 8, y - 4);
      } else if (d.type === "hray") {
        const x = st.extendLeft ? 0 : idxToX(d.bar);
        const y = pToY(d.price);
        ctx.beginPath();
        ctx.moveTo(x, y);
        ctx.lineTo(plotW, y);
        ctx.stroke();
        if (isSel) this._drawHandle(ctx, idxToX(d.bar), y);
      } else if (d.type === "vline") {
        const x = idxToX(d.bar);
        ctx.beginPath();
        ctx.moveTo(x, this.chart.padTop);
        ctx.lineTo(x, this.chart.padTop + plotH);
        ctx.stroke();
      } else if (d.type === "cross_line") {
        const x = idxToX(d.bar);
        const y = pToY(d.price);
        ctx.beginPath();
        ctx.moveTo(0, y);
        ctx.lineTo(plotW, y);
        ctx.moveTo(x, this.chart.padTop);
        ctx.lineTo(x, this.chart.padTop + plotH);
        ctx.stroke();
        if (isSel) this._drawHandle(ctx, x, y);
      } else if (["trendline", "ray", "extended", "info_line", "arrow"].includes(d.type)) {
        const x1 = idxToX(d.bar1);
        const y1 = pToY(d.price1);
        const x2 = idxToX(d.bar2);
        const y2 = pToY(d.price2);

        let sx = x1;
        let sy = y1;
        let ex = x2;
        let ey = y2;
        const dx = x2 - x1;
        if (Math.abs(dx) > 0.5) {
          const slope = (y2 - y1) / dx;
          if (d.type === "extended" || st.extendLeft) {
            sx = dx >= 0 ? 0 : plotW;
            sy = y1 + slope * (sx - x1);
          }
          if (d.type === "ray" || d.type === "extended" || st.extendRight) {
            ex = dx >= 0 ? plotW : 0;
            ey = y1 + slope * (ex - x1);
          }
        }
        ctx.beginPath();
        ctx.moveTo(sx, sy);
        ctx.lineTo(ex, ey);
        ctx.stroke();

        if (d.type === "arrow") {
          const ang = Math.atan2(y2 - y1, x2 - x1);
          const hl = 10;
          ctx.setLineDash([]);
          ctx.beginPath();
          ctx.moveTo(x2, y2);
          ctx.lineTo(x2 - hl * Math.cos(ang - 0.4), y2 - hl * Math.sin(ang - 0.4));
          ctx.moveTo(x2, y2);
          ctx.lineTo(x2 - hl * Math.cos(ang + 0.4), y2 - hl * Math.sin(ang + 0.4));
          ctx.stroke();
        }
        if (d.type === "info_line") {
          const dp = d.price2 - d.price1;
          const pct = d.price1 ? ((dp / d.price1) * 100).toFixed(2) : "0.00";
          const bars = Math.round(d.bar2 - d.bar1);
          const label = `${dp >= 0 ? "+" : ""}${fmt(dp)} (${pct}%) | ${bars} bars`;
          ctx.font = "bold 10px monospace";
          const mx = (x1 + x2) / 2;
          const my = (y1 + y2) / 2 - 8;
          ctx.fillStyle = "rgba(13,17,23,0.85)";
          ctx.fillRect(mx - 4, my - 11, ctx.measureText(label).width + 8, 15);
          ctx.fillStyle = "#e6edf3";
          ctx.fillText(label, mx, my);
        }
        if (isSel || d === this.pending) {
          this._drawHandle(ctx, x1, y1);
          this._drawHandle(ctx, x2, y2);
        }
      } else if (d.type === "parallel_channel" && d.points?.length >= 2) {
        const p0 = { x: idxToX(d.points[0].bar), y: pToY(d.points[0].price) };
        const p1 = { x: idxToX(d.points[1].bar), y: pToY(d.points[1].price) };
        const p2 = d.points[2] ? { x: idxToX(d.points[2].bar), y: pToY(d.points[2].price) } : p1;
        const offX = p2.x - (p0.x + p1.x) / 2;
        const offY = p2.y - (p0.y + p1.y) / 2;
        const q0 = { x: p0.x + offX, y: p0.y + offY };
        const q1 = { x: p1.x + offX, y: p1.y + offY };

        ctx.fillStyle = this._hexToRgba(st.fillColor || "#2f81f7", st.fillOpacity ?? 0.14);
        ctx.beginPath();
        ctx.moveTo(p0.x, p0.y);
        ctx.lineTo(p1.x, p1.y);
        ctx.lineTo(q1.x, q1.y);
        ctx.lineTo(q0.x, q0.y);
        ctx.closePath();
        ctx.fill();

        ctx.beginPath();
        ctx.moveTo(p0.x, p0.y);
        ctx.lineTo(p1.x, p1.y);
        ctx.moveTo(q0.x, q0.y);
        ctx.lineTo(q1.x, q1.y);
        ctx.stroke();

        // Midline
        ctx.save();
        ctx.setLineDash([4, 4]);
        ctx.beginPath();
        ctx.moveTo((p0.x + q0.x) / 2, (p0.y + q0.y) / 2);
        ctx.lineTo((p1.x + q1.x) / 2, (p1.y + q1.y) / 2);
        ctx.stroke();
        ctx.restore();

        if (isSel || d === this.pending) {
          d.points.forEach((pt) => this._drawHandle(ctx, idxToX(pt.bar), pToY(pt.price)));
        }
      } else if (d.type === "pitchfork" && d.points?.length >= 2) {
        const p0 = { x: idxToX(d.points[0].bar), y: pToY(d.points[0].price) };
        const p1 = { x: idxToX(d.points[1].bar), y: pToY(d.points[1].price) };
        const p2 = d.points[2] ? { x: idxToX(d.points[2].bar), y: pToY(d.points[2].price) } : p1;
        const mid = { x: (p1.x + p2.x) / 2, y: (p1.y + p2.y) / 2 };
        const drawRay = (a, b) => {
          const dx = b.x - a.x;
          if (Math.abs(dx) < 0.2) return;
          const ex = dx >= 0 ? plotW : 0;
          const ey = a.y + ((b.y - a.y) / dx) * (ex - a.x);
          ctx.beginPath();
          ctx.moveTo(a.x, a.y);
          ctx.lineTo(ex, ey);
          ctx.stroke();
        };
        drawRay(p0, mid);
        const slope = Math.abs(mid.x - p0.x) > 0.2 ? (mid.y - p0.y) / (mid.x - p0.x) : 0;
        const dir = mid.x >= p0.x ? plotW : 0;
        for (const prong of [p1, p2]) {
          ctx.beginPath();
          ctx.moveTo(prong.x, prong.y);
          ctx.lineTo(dir, prong.y + slope * (dir - prong.x));
          ctx.stroke();
        }
        ctx.beginPath();
        ctx.moveTo(p1.x, p1.y);
        ctx.lineTo(p2.x, p2.y);
        ctx.stroke();
        if (isSel || d === this.pending) {
          d.points.forEach((pt) => this._drawHandle(ctx, idxToX(pt.bar), pToY(pt.price)));
        }
      } else if (d.type === "rect") {
        const x1 = idxToX(d.bar1);
        const y1 = pToY(d.price1);
        const x2 = idxToX(d.bar2);
        const y2 = pToY(d.price2);
        ctx.fillStyle = this._hexToRgba(st.fillColor || "#f59e0b", st.fillOpacity ?? 0.14);
        ctx.fillRect(Math.min(x1, x2), Math.min(y1, y2), Math.abs(x2 - x1), Math.abs(y2 - y1));
        ctx.strokeRect(Math.min(x1, x2), Math.min(y1, y2), Math.abs(x2 - x1), Math.abs(y2 - y1));
        if (isSel || d === this.pending) {
          this._drawHandle(ctx, x1, y1);
          this._drawHandle(ctx, x2, y2);
        }
      } else if (d.type === "circle") {
        const x1 = idxToX(d.bar1);
        const y1 = pToY(d.price1);
        const x2 = idxToX(d.bar2);
        const y2 = pToY(d.price2);
        const cx = (x1 + x2) / 2;
        const cy = (y1 + y2) / 2;
        const rx = Math.max(4, Math.abs(x2 - x1) / 2);
        const ry = Math.max(4, Math.abs(y2 - y1) / 2);
        ctx.fillStyle = this._hexToRgba(st.fillColor || "#f59e0b", st.fillOpacity ?? 0.14);
        ctx.beginPath();
        ctx.ellipse(cx, cy, rx, ry, 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
        if (isSel || d === this.pending) {
          this._drawHandle(ctx, x1, y1);
          this._drawHandle(ctx, x2, y2);
        }
      } else if (d.type === "triangle" && d.points?.length >= 2) {
        ctx.fillStyle = this._hexToRgba(st.fillColor || "#f59e0b", st.fillOpacity ?? 0.14);
        ctx.beginPath();
        d.points.forEach((pt, idx) => {
          const px = idxToX(pt.bar);
          const py = pToY(pt.price);
          if (idx === 0) ctx.moveTo(px, py);
          else ctx.lineTo(px, py);
        });
        ctx.closePath();
        ctx.fill();
        ctx.stroke();
        if (isSel || d === this.pending) {
          d.points.forEach((pt) => this._drawHandle(ctx, idxToX(pt.bar), pToY(pt.price)));
        }
      } else if ((d.type === "brush" || d.type === "path") && d.points?.length >= 2) {
        ctx.lineCap = "round";
        ctx.lineJoin = "round";
        ctx.beginPath();
        d.points.forEach((pt, idx) => {
          const px = idxToX(pt.bar);
          const py = pToY(pt.price);
          if (idx === 0) ctx.moveTo(px, py);
          else ctx.lineTo(px, py);
        });
        ctx.stroke();
        if (isSel && d.type === "path") {
          d.points.forEach((pt) => this._drawHandle(ctx, idxToX(pt.bar), pToY(pt.price)));
        }
      } else if (d.type === "fib") {
        const x1 = idxToX(d.bar1);
        const y1 = pToY(d.price1);
        const x2 = idxToX(d.bar2);
        const y2 = pToY(d.price2);
        const minX = st.extendLeft ? 0 : Math.min(x1, x2);
        const maxX = st.extendRight ? plotW : Math.max(Math.min(x1, x2) + 60, Math.max(x1, x2));
        const levels = (d.levels || DrawingManager.DEFAULT_FIB_LEVELS).filter((l) => l.enabled !== false);

        ctx.save();
        ctx.setLineDash([4, 4]);
        ctx.strokeStyle = "#8b949e";
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(x1, y1);
        ctx.lineTo(x2, y2);
        ctx.stroke();
        ctx.restore();

        const fs = st.fontSize || 10;
        ctx.font = `${fs}px monospace`;
        const diff = d.price1 - d.price2;
        const fillOp = st.fillOpacity ?? 0.09;
        for (let i = 0; i < levels.length; i++) {
          const lv = levels[i];
          const p = d.price2 + diff * lv.r;
          const y = pToY(p);
          if (i > 0 && fillOp > 0) {
            const prevY = pToY(d.price2 + diff * levels[i - 1].r);
            ctx.fillStyle = this._hexToRgba(lv.col, fillOp);
            ctx.fillRect(minX, Math.min(y, prevY), maxX - minX, Math.abs(y - prevY));
          }
          ctx.strokeStyle = lv.col;
          ctx.lineWidth = (st.lineWidth || 1.2) + (isSel ? 0.5 : 0);
          ctx.beginPath();
          ctx.moveTo(minX, y);
          ctx.lineTo(maxX, y);
          ctx.stroke();
          ctx.fillStyle = lv.col;
          ctx.fillText(`${lv.r} (${fmt(p)})`, minX + 4, y - 3);
        }
        if (isSel || d === this.pending) {
          this._drawHandle(ctx, x1, y1);
          this._drawHandle(ctx, x2, y2);
        }
      } else if (d.type === "fib_ext" && d.points?.length >= 2) {
        const a = d.points[0];
        const b = d.points[1];
        const c = d.points[2] || b;
        const xa = idxToX(a.bar);
        const ya = pToY(a.price);
        const xb = idxToX(b.bar);
        const yb = pToY(b.price);
        const xc = idxToX(c.bar);
        const yc = pToY(c.price);
        ctx.save();
        ctx.setLineDash([4, 4]);
        ctx.strokeStyle = "#8b949e";
        ctx.beginPath();
        ctx.moveTo(xa, ya);
        ctx.lineTo(xb, yb);
        ctx.lineTo(xc, yc);
        ctx.stroke();
        ctx.restore();

        const levels = (d.levels || DrawingManager.DEFAULT_FIB_LEVELS).filter((l) => l.enabled !== false);
        const move = b.price - a.price;
        const minX = st.extendLeft ? 0 : xc;
        const maxX = st.extendRight ? plotW : Math.max(xc + 120, plotW - 10);
        const fs = st.fontSize || 10;
        ctx.font = `${fs}px monospace`;
        for (const lv of levels) {
          const p = c.price + move * lv.r;
          const y = pToY(p);
          ctx.strokeStyle = lv.col;
          ctx.lineWidth = (st.lineWidth || 1.2) + (isSel ? 0.5 : 0);
          ctx.beginPath();
          ctx.moveTo(minX, y);
          ctx.lineTo(maxX, y);
          ctx.stroke();
          ctx.fillStyle = lv.col;
          ctx.fillText(`${lv.r} (${fmt(p)})`, minX + 4, y - 3);
        }
        if (isSel || d === this.pending) {
          d.points.forEach((pt) => this._drawHandle(ctx, idxToX(pt.bar), pToY(pt.price)));
        }
      } else if (d.type === "long" || d.type === "short") {
        const x1 = idxToX(d.bar1);
        const x2 = idxToX(d.bar2);
        const left = Math.min(x1, x2);
        const width = Math.max(24, Math.abs(x2 - x1));
        const yEntry = pToY(d.entry);
        const yTp = pToY(d.tp);
        const ySl = pToY(d.sl);
        const boxOp = st.fillOpacity ?? 0.22;

        ctx.save();
        ctx.fillStyle = `rgba(38, 166, 154, ${boxOp})`;
        ctx.fillRect(left, Math.min(yEntry, yTp), width, Math.abs(yTp - yEntry));
        ctx.strokeStyle = "#26a69a";
        ctx.lineWidth = st.lineWidth || 1.2;
        ctx.strokeRect(left, Math.min(yEntry, yTp), width, Math.abs(yTp - yEntry));

        ctx.fillStyle = `rgba(239, 83, 80, ${boxOp})`;
        ctx.fillRect(left, Math.min(yEntry, ySl), width, Math.abs(ySl - yEntry));
        ctx.strokeStyle = "#ef5350";
        ctx.strokeRect(left, Math.min(yEntry, ySl), width, Math.abs(ySl - yEntry));

        ctx.strokeStyle = st.color && st.color !== "#38bdf8" ? st.color : "#e6edf3";
        ctx.lineWidth = Math.max(1.5, st.lineWidth || 1.5);
        ctx.beginPath();
        ctx.moveTo(left, yEntry);
        ctx.lineTo(left + width, yEntry);
        ctx.stroke();
        ctx.restore();

        const risk = Math.abs(d.entry - d.sl);
        const reward = Math.abs(d.tp - d.entry);
        const rr = risk > 0 ? (reward / risk).toFixed(2) : "0.00";
        const pctTp = d.entry > 0 ? (((d.tp - d.entry) / d.entry) * 100).toFixed(2) : "0.00";
        const pctSl = d.entry > 0 ? (((d.sl - d.entry) / d.entry) * 100).toFixed(2) : "0.00";

        const fs = st.fontSize || 10;
        ctx.font = `bold ${fs}px monospace`;
        ctx.fillStyle = "#26a69a";
        ctx.fillText(`TP: ${fmt(d.tp)} (${pctTp}%)`, left + 4, yTp + (d.type === "long" ? fs + 2 : -5));
        ctx.fillStyle = "#ef5350";
        ctx.fillText(`SL: ${fmt(d.sl)} (${pctSl}%)`, left + 4, ySl + (d.type === "long" ? -5 : fs + 2));

        ctx.fillStyle = "rgba(13, 17, 23, 0.85)";
        ctx.fillRect(left + 4, yEntry - fs - 6, 128, fs + 5);
        ctx.fillStyle = "#e6edf3";
        ctx.fillText(`${d.type.toUpperCase()}  R:R ${rr}`, left + 8, yEntry - 5);

        if (isSel) {
          this._drawHandle(ctx, x1, yEntry);
          this._drawHandle(ctx, x2, yEntry);
          this._drawHandle(ctx, (left + left + width) / 2, yTp);
          this._drawHandle(ctx, (left + left + width) / 2, ySl);
        }
      } else if (["price_range", "date_range", "date_price_range"].includes(d.type)) {
        const x1 = idxToX(d.bar1);
        const y1 = pToY(d.price1);
        const x2 = idxToX(d.bar2);
        const y2 = pToY(d.price2);
        const left = Math.min(x1, x2);
        const top = Math.min(y1, y2);
        const w = Math.abs(x2 - x1);
        const h = Math.abs(y2 - y1);

        ctx.fillStyle = this._hexToRgba(st.fillColor || "#2f81f7", st.fillOpacity ?? 0.14);
        ctx.fillRect(left, top, w, h);
        ctx.strokeRect(left, top, w, h);

        const dp = d.price2 - d.price1;
        const pct = d.price1 ? ((dp / d.price1) * 100).toFixed(2) : "0.00";
        const bars = Math.round(d.bar2 - d.bar1);
        let txt = "";
        if (d.type === "price_range") txt = `${dp >= 0 ? "+" : ""}${fmt(dp)} (${pct}%)`;
        else if (d.type === "date_range") txt = `${bars} bars`;
        else txt = `${dp >= 0 ? "+" : ""}${fmt(dp)} (${pct}%) • ${bars} bars`;

        ctx.font = "bold 10px monospace";
        const tw = ctx.measureText(txt).width;
        ctx.fillStyle = "#2f81f7";
        ctx.fillRect(left + w / 2 - tw / 2 - 6, top + h + 4, tw + 12, 16);
        ctx.fillStyle = "#fff";
        ctx.fillText(txt, left + w / 2 - tw / 2, top + h + 15);
        if (isSel || d === this.pending) {
          this._drawHandle(ctx, x1, y1);
          this._drawHandle(ctx, x2, y2);
        }
      } else if (d.type === "text") {
        const x = idxToX(d.bar);
        const y = pToY(d.price);
        const fs = st.fontSize || 12;
        ctx.font = `bold ${fs}px sans-serif`;
        const tw = ctx.measureText(d.text).width;
        ctx.fillStyle = this._hexToRgba(st.fillColor || "#161b22", st.fillOpacity ?? 0.85);
        ctx.strokeStyle = isSel ? "#2f81f7" : "#2b333e";
        ctx.lineWidth = 1;
        ctx.fillRect(x - 4, y - fs - 2, tw + 12, fs + 8);
        ctx.strokeRect(x - 4, y - fs - 2, tw + 12, fs + 8);
        ctx.fillStyle = st.color || "#e6edf3";
        ctx.fillText(d.text, x + 2, y);
      } else if (d.type === "callout") {
        const x1 = idxToX(d.bar1);
        const y1 = pToY(d.price1);
        const x2 = idxToX(d.bar2);
        const y2 = pToY(d.price2);
        const fs = st.fontSize || 12;
        ctx.font = `bold ${fs}px sans-serif`;
        const txt = d.text || "Note";
        const tw = ctx.measureText(txt).width;
        ctx.beginPath();
        ctx.moveTo(x1, y1);
        ctx.lineTo(x2, y2);
        ctx.stroke();
        ctx.fillStyle = this._hexToRgba(st.fillColor || "#161b22", st.fillOpacity ?? 0.9);
        ctx.fillRect(x2 - 4, y2 - fs - 4, tw + 14, fs + 10);
        ctx.strokeRect(x2 - 4, y2 - fs - 4, tw + 14, fs + 10);
        ctx.fillStyle = st.color || "#e6edf3";
        ctx.fillText(txt, x2 + 3, y2 - 1);
        if (isSel || d === this.pending) {
          this._drawHandle(ctx, x1, y1);
          this._drawHandle(ctx, x2, y2);
        }
      } else if (d.type === "price_label") {
        const x = idxToX(d.bar);
        const y = pToY(d.price);
        const lbl = fmt(d.price);
        ctx.font = "bold 11px monospace";
        const tw = ctx.measureText(lbl).width;
        ctx.fillStyle = st.color || "#2f81f7";
        ctx.fillRect(x, y - 9, tw + 10, 18);
        ctx.fillStyle = "#fff";
        ctx.fillText(lbl, x + 5, y + 4);
      } else if (d.type === "arrow_up" || d.type === "arrow_down") {
        const x = idxToX(d.bar);
        const y = pToY(d.price);
        ctx.font = "bold 16px sans-serif";
        ctx.fillStyle = st.color || (d.type === "arrow_up" ? "#26a69a" : "#ef5350");
        ctx.fillText(d.type === "arrow_up" ? "⬆" : "⬇", x - 7, y + 5);
      }

      ctx.restore();
    }
  }
}
