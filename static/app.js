const state = {
  instrument: "XAU_USD",
  granularity: "H1",
  count: 300,
  fromDate: "",
  currentUser: null,
  candles: [],
  indicators: {},
  annotations: [],
  strategies: [],
  selectedIndex: null,
  autoTimer: null,
};

const chart = new NativeCandlestickChart(
  document.getElementById("mainChart"),
  document.getElementById("rsiChart"),
  document.getElementById("macdChart"),
  (idx) => selectCandle(idx)
);

window.addEventListener("resize", () => chart.render());

async function api(url, opts = {}) {
  const res = await fetch(url, opts);
  if (!res.ok) {
    const err = await res.json().catch(() => ({ detail: res.statusText }));
    throw new Error(err.detail || "Request failed");
  }
  return res.json();
}

async function loadMeta() {
  const meta = await api("/api/meta");
  const instSel = document.getElementById("instrumentSelect");
  instSel.innerHTML = meta.instruments.map((inst) => `<option value="${inst}">${inst}</option>`).join("");
  instSel.value = state.instrument;

  const tfSel = document.getElementById("tfSelect");
  tfSel.innerHTML = meta.granularities.map((tf) => `<option value="${tf}">${tf}</option>`).join("");
  tfSel.value = state.granularity;

  updateSourceBadge(meta.oanda_configured ? `OANDA ${meta.env.toUpperCase()}` : "DEMO MODE", meta.oanda_configured);
}

function updateSourceBadge(text, isLive) {
  const badge = document.getElementById("sourceBadge");
  badge.textContent = text;
  badge.className = `badge ${isLive ? "badge-live" : "badge-demo"}`;
}

async function loadChartData() {
  const reqInst = state.instrument;
  const reqGran = state.granularity;
  let url = `/api/candles?instrument=${encodeURIComponent(reqInst)}&granularity=${encodeURIComponent(reqGran)}&count=${state.count}`;
  if (state.fromDate) {
    url += `&from_date=${encodeURIComponent(state.fromDate)}`;
  }
  const data = await api(url);
  if (state.instrument !== reqInst || state.granularity !== reqGran) return;

  state.candles = data.candles || [];
  state.indicators = data.indicators || {};

  updateSourceBadge(data.source === "demo" ? "DEMO MODE" : data.source.toUpperCase(), data.source !== "demo");
  await loadAnnotations();
  if (state.instrument !== reqInst || state.granularity !== reqGran) return;
  chart.setData(state.candles, state.indicators, state.annotations, reqInst, reqGran);
  await loadSavedDrawings(reqInst, reqGran);
  refreshPricing();
}

function drawingsStorageKey(inst = state.instrument, gran = state.granularity) {
  return `oanda_drawings:guest:${inst}:${gran}`;
}

async function loadSavedDrawings(inst = state.instrument, gran = state.granularity) {
  if (state.currentUser) {
    try {
      const res = await api(
        `/api/drawings?instrument=${encodeURIComponent(inst)}&granularity=${encodeURIComponent(gran)}`
      );
      if (state.instrument !== inst || state.granularity !== gran) return;
      if (res.presets) chart.dm.toolPresets = res.presets;
      chart.setDrawings(res.drawings || []);
      return;
    } catch (e) {
      console.warn("Load user drawings error:", e.message);
    }
  }
  try {
    const raw = localStorage.getItem(drawingsStorageKey(inst, gran));
    chart.setDrawings(raw ? JSON.parse(raw) : []);
  } catch {
    chart.setDrawings([]);
  }
}

chart.dm.onDrawingsChange = async (drawings) => {
  if (state.currentUser) {
    try {
      await api("/api/drawings", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          instrument: state.instrument,
          granularity: state.granularity,
          drawings,
          presets: chart.dm.toolPresets,
        }),
      });
    } catch (e) {
      console.warn("Save user drawings error:", e.message);
    }
    return;
  }
  try {
    localStorage.setItem(drawingsStorageKey(), JSON.stringify(drawings));
  } catch {}
};

chart.dm.onToolChange = (tool) => {
  document.querySelectorAll("#drawToolbar .draw-btn[data-tool]").forEach((b) => {
    b.classList.toggle("active", b.dataset.tool === tool);
  });
  document.querySelectorAll("#drawToolbar .fly-item").forEach((item) => {
    const match = item.dataset.tool === tool;
    item.classList.toggle("active", match);
    if (match) {
      const grp = item.closest(".tool-group");
      if (grp) {
        const trig = grp.querySelector(".group-trigger");
        trig.dataset.tool = tool;
        trig.classList.add("active");
      }
    }
  });
};

chart.dm.onSelectionChange = (d) => {
  const qb = document.getElementById("drawingQuickBar");
  if (!d) {
    qb.classList.add("hidden");
    return;
  }
  qb.classList.remove("hidden");
  document.getElementById("qbColor").value = d.style?.color || "#38bdf8";
  document.getElementById("qbWidth").value = String(d.style?.lineWidth || 1.6);
  document.getElementById("qbStyle").value = d.style?.lineStyle || "solid";
  document.getElementById("qbLockBtn").textContent = d.style?.locked ? "🔒" : "🔓";
};

function openDrawingSettings(d) {
  if (!d) return;
  const modal = document.getElementById("drawingSettingsModal");
  const st = d.style || {};
  document.getElementById("dsTitle").textContent = `${d.type.replace("_", " ").toUpperCase()} Settings`;
  document.getElementById("dsColor").value = st.color || "#38bdf8";
  document.getElementById("dsFillColor").value = st.fillColor || "#2f81f7";
  document.getElementById("dsWidth").value = String(st.lineWidth || 1.6);
  document.getElementById("dsLineStyle").value = st.lineStyle || "solid";
  document.getElementById("dsOpacity").value = String(st.fillOpacity ?? 0.16);
  document.getElementById("dsFontSize").value = String(st.fontSize || 12);
  document.getElementById("dsExtendLeft").checked = Boolean(st.extendLeft);
  document.getElementById("dsExtendRight").checked = Boolean(st.extendRight);
  document.getElementById("dsLocked").checked = Boolean(st.locked);

  const textWrap = document.getElementById("dsTextWrap");
  if (d.type === "text" || d.type === "callout") {
    textWrap.classList.remove("hidden");
    document.getElementById("dsText").value = d.text || "";
  } else {
    textWrap.classList.add("hidden");
  }

  const posWrap = document.getElementById("dsPosWrap");
  if (d.type === "long" || d.type === "short") {
    posWrap.classList.remove("hidden");
    document.getElementById("dsEntry").value = d.entry;
    document.getElementById("dsTp").value = d.tp;
    document.getElementById("dsSl").value = d.sl;
  } else {
    posWrap.classList.add("hidden");
  }

  const priceWrap = document.getElementById("dsPriceWrap");
  if (d.type === "hline" || d.type === "hray" || d.type === "price_label") {
    priceWrap.classList.remove("hidden");
    document.getElementById("dsSinglePrice").value = d.price;
  } else {
    priceWrap.classList.add("hidden");
  }

  const fibWrap = document.getElementById("dsFibWrap");
  if (d.type === "fib" || d.type === "fib_ext") {
    fibWrap.classList.remove("hidden");
    _renderFibSettingsRows(d);
  } else {
    fibWrap.classList.add("hidden");
  }

  modal.classList.remove("hidden");
}

function _renderFibSettingsRows(d) {
  const fibGrid = document.getElementById("dsFibLevels");
  const levels = d.levels || DrawingManager.DEFAULT_FIB_LEVELS;
  fibGrid.innerHTML = levels
    .map(
      (lv, idx) => `
      <div class="fib-level-item" data-fib-idx="${idx}">
        <input type="checkbox" class="fib-en" ${lv.enabled !== false ? "checked" : ""} />
        <input type="number" step="any" class="fib-ratio" value="${lv.r}" />
        <input type="color" class="fib-col" value="${lv.col || "#2196f3"}" />
        <button type="button" class="del-btn fib-del" title="Remove level">✕</button>
      </div>`
    )
    .join("");
}

chart.dm.onOpenSettings = openDrawingSettings;

document.getElementById("drawToolbar").addEventListener("click", (e) => {
  const flyItem = e.target.closest(".fly-item");
  if (flyItem) {
    chart.setTool(flyItem.dataset.tool);
    document.querySelectorAll(".tool-group.open").forEach((g) => g.classList.remove("open"));
    return;
  }
  const btn = e.target.closest(".draw-btn");
  if (!btn) return;
  if (btn.dataset.tool) {
    chart.setTool(btn.dataset.tool);
  }
});

// Quick-bar controls
document.getElementById("qbColor").addEventListener("input", (e) => {
  chart.dm.updateSelected({ style: { color: e.target.value } });
});
document.getElementById("qbWidth").addEventListener("change", (e) => {
  chart.dm.updateSelected({ style: { lineWidth: Number(e.target.value) } });
});
document.getElementById("qbStyle").addEventListener("change", (e) => {
  chart.dm.updateSelected({ style: { lineStyle: e.target.value } });
});
document.getElementById("qbLockBtn").addEventListener("click", () => {
  const d = chart.dm.getSelected();
  if (d) chart.dm.updateSelected({ style: { locked: !d.style?.locked } });
});
document.getElementById("qbSettingsBtn").addEventListener("click", () => {
  openDrawingSettings(chart.dm.getSelected());
});
document.getElementById("qbDeleteBtn").addEventListener("click", () => {
  chart.deleteSelectedDrawing();
});

function _collectDrawingSettingsPatch(d) {
  const patch = {
    style: {
      color: document.getElementById("dsColor").value,
      fillColor: document.getElementById("dsFillColor").value,
      lineWidth: Number(document.getElementById("dsWidth").value),
      lineStyle: document.getElementById("dsLineStyle").value,
      fillOpacity: Number(document.getElementById("dsOpacity").value),
      fontSize: Number(document.getElementById("dsFontSize").value) || 12,
      extendLeft: document.getElementById("dsExtendLeft").checked,
      extendRight: document.getElementById("dsExtendRight").checked,
      locked: document.getElementById("dsLocked").checked,
    },
  };
  if (d.type === "text" || d.type === "callout") {
    patch.text = document.getElementById("dsText").value;
  }
  if (d.type === "long" || d.type === "short") {
    const en = Number(document.getElementById("dsEntry").value);
    const tp = Number(document.getElementById("dsTp").value);
    const sl = Number(document.getElementById("dsSl").value);
    if (!Number.isNaN(en)) patch.entry = en;
    if (!Number.isNaN(tp)) patch.tp = tp;
    if (!Number.isNaN(sl)) patch.sl = sl;
  }
  if (d.type === "hline" || d.type === "hray" || d.type === "price_label") {
    const p = Number(document.getElementById("dsSinglePrice").value);
    if (!Number.isNaN(p)) patch.price = p;
  }
  if (d.type === "fib" || d.type === "fib_ext") {
    const levels = [];
    document.querySelectorAll("#dsFibLevels .fib-level-item").forEach((row) => {
      const rVal = Number(row.querySelector(".fib-ratio").value);
      if (Number.isNaN(rVal)) return;
      levels.push({
        r: rVal,
        col: row.querySelector(".fib-col").value,
        enabled: row.querySelector(".fib-en").checked,
      });
    });
    patch.levels = levels;
  }
  return patch;
}

document.getElementById("addFibLevelBtn").addEventListener("click", () => {
  const d = chart.dm.getSelected();
  if (!d || (d.type !== "fib" && d.type !== "fib_ext")) return;
  const rVal = Number(document.getElementById("newFibRatio").value);
  if (Number.isNaN(rVal)) {
    alert("Enter a valid Fib ratio (e.g. 0.705, 0.886, 1.618, -0.27)");
    return;
  }
  const col = document.getElementById("newFibColor").value || "#00bcd4";
  const levels = JSON.parse(JSON.stringify(d.levels || DrawingManager.DEFAULT_FIB_LEVELS));
  levels.push({ r: rVal, col, enabled: true });
  levels.sort((a, b) => a.r - b.r);
  chart.dm.updateSelected({ levels }, true, true);
  _renderFibSettingsRows(chart.dm.getSelected());
  document.getElementById("newFibRatio").value = "";
});

document.getElementById("dsFibLevels").addEventListener("click", (e) => {
  const del = e.target.closest(".fib-del");
  if (!del) return;
  const d = chart.dm.getSelected();
  if (!d || (d.type !== "fib" && d.type !== "fib_ext")) return;
  const idx = Number(del.closest(".fib-level-item").dataset.fibIdx);
  const levels = JSON.parse(JSON.stringify(d.levels || DrawingManager.DEFAULT_FIB_LEVELS));
  levels.splice(idx, 1);
  chart.dm.updateSelected({ levels }, true, true);
  _renderFibSettingsRows(chart.dm.getSelected());
});

// Drawing Settings Modal (live preview + preserved per-tool preset)
document.getElementById("closeDsBtn").addEventListener("click", () => {
  document.getElementById("drawingSettingsModal").classList.add("hidden");
});
const dsForm = document.getElementById("drawingSettingsForm");
dsForm.addEventListener("input", () => {
  const d = chart.dm.getSelected();
  if (!d) return;
  chart.dm.updateSelected(_collectDrawingSettingsPatch(d), true, false);
});
dsForm.addEventListener("change", () => {
  const d = chart.dm.getSelected();
  if (!d) return;
  chart.dm.updateSelected(_collectDrawingSettingsPatch(d), true, false);
});
dsForm.addEventListener("submit", (e) => {
  e.preventDefault();
  const d = chart.dm.getSelected();
  if (d) chart.dm.updateSelected(_collectDrawingSettingsPatch(d), true, true);
  document.getElementById("drawingSettingsModal").classList.add("hidden");
});

// Utility toolbar buttons
document.getElementById("magnetBtn").addEventListener("click", (e) => {
  chart.dm.magnet = !chart.dm.magnet;
  e.currentTarget.classList.toggle("active", chart.dm.magnet);
});
document.getElementById("stayModeBtn").addEventListener("click", (e) => {
  chart.dm.stayInMode = !chart.dm.stayInMode;
  e.currentTarget.classList.toggle("active", chart.dm.stayInMode);
});
document.getElementById("lockAllBtn").addEventListener("click", (e) => {
  chart.dm.lockAll = !chart.dm.lockAll;
  e.currentTarget.classList.toggle("active", chart.dm.lockAll);
  chart.render();
});
document.getElementById("hideAllBtn").addEventListener("click", (e) => {
  chart.dm.hideAll = !chart.dm.hideAll;
  e.currentTarget.classList.toggle("active", chart.dm.hideAll);
  chart.render();
});
document.getElementById("undoDrawingBtn").addEventListener("click", () => {
  chart.dm.undo();
});
document.getElementById("drawingSettingsBtn").addEventListener("click", () => {
  const d = chart.dm.getSelected();
  if (!d) {
    alert("Select a drawing on the chart first (or double-click any drawing).");
    return;
  }
  openDrawingSettings(d);
});
document.getElementById("deleteDrawingBtn").addEventListener("click", () => {
  chart.deleteSelectedDrawing();
});
document.getElementById("clearDrawingsBtn").addEventListener("click", () => {
  if (chart.dm.drawings.length && confirm("Clear all drawings on this chart?")) {
    chart.clearDrawings();
  }
});

async function refreshPricing() {
  try {
    const p = await api(`/api/pricing?instrument=${encodeURIComponent(state.instrument)}`);
    document.getElementById("bidPrice").textContent = p.bid;
    document.getElementById("askPrice").textContent = p.ask;
    document.getElementById("spreadVal").textContent = p.spread;
  } catch (e) {
    console.warn("Pricing error:", e.message);
  }
}

function selectCandle(idx) {
  state.selectedIndex = idx;
  const c = state.candles[idx];
  const ind = state.indicators;
  const rsi = ind.rsi14?.[idx] ?? "-";
  const ema20 = ind.ema20?.[idx] ?? "-";
  const atr = ind.atr14?.[idx] ?? "-";
  const macdH = ind.macd?.histogram?.[idx] ?? "-";
  const next1 = state.candles[idx + 1];
  const next3 = state.candles[idx + 3];
  const next1Dir = next1 ? (next1.close >= c.close ? "UP" : "DOWN") : "N/A";
  const next3Dir = next3 ? (next3.close >= c.close ? "UP" : "DOWN") : "N/A";

  document.getElementById("selectedCandleInfo").innerHTML = `
    <div class="kv-grid">
      <div>Time: <strong>${c.iso_time.slice(0, 16).replace("T", " ")}</strong></div>
      <div>Close: <strong>${c.close}</strong></div>
      <div>Open: <strong>${c.open}</strong></div>
      <div>High / Low: <strong>${c.high} / ${c.low}</strong></div>
      <div>RSI(14): <strong>${rsi}</strong></div>
      <div>EMA(20): <strong>${ema20}</strong></div>
      <div>ATR(14): <strong>${atr}</strong></div>
      <div>MACD Hist: <strong>${macdH}</strong></div>
      <div>Next 1 Bar: <strong>${next1Dir}</strong></div>
      <div>Next 3 Bars: <strong>${next3Dir}</strong></div>
    </div>
  `;
}

// --- Strategies ---
async function loadStrategies() {
  state.strategies = await api("/api/strategies");
  const sel = document.getElementById("annStrategy");
  sel.innerHTML =
    `<option value="">-- Optional: Link Strategy --</option>` +
    state.strategies.map((s) => `<option value="${s.id}">${s.name}</option>`).join("");

  const list = document.getElementById("strategiesList");
  if (!state.strategies.length) {
    list.innerHTML = `<div class="muted small">No strategies saved yet. Explain your first strategy above!</div>`;
    return;
  }
  list.innerHTML = state.strategies
    .map(
      (s) => `
    <div class="list-item">
      <div class="list-item-head">
        <strong>${s.name} (${s.direction})</strong>
        <button class="del-btn" onclick="deleteStrategy('${s.id}')">Delete</button>
      </div>
      <div class="small muted">${s.entry_rules || "No entry rules"}</div>
    </div>
  `
    )
    .join("");
}

window.deleteStrategy = async (id) => {
  await api(`/api/strategies/${id}`, { method: "DELETE" });
  await loadStrategies();
};

document.getElementById("strategyForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  await api("/api/strategies", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      name: document.getElementById("stratName").value,
      direction: document.getElementById("stratDirection").value,
      entry_rules: document.getElementById("stratEntry").value,
      confirmation_rules: document.getElementById("stratConfirm").value,
      exit_invalidation: document.getElementById("stratExit").value,
    }),
  });
  e.target.reset();
  await loadStrategies();
});

// --- Annotations ---
async function loadAnnotations() {
  state.annotations = await api(
    `/api/annotations?instrument=${encodeURIComponent(state.instrument)}&granularity=${encodeURIComponent(state.granularity)}`
  );
  document.getElementById("annCount").textContent = state.annotations.length;
  const list = document.getElementById("annotationsList");
  if (!state.annotations.length) {
    list.innerHTML = `<div class="muted small">No setups marked on ${state.instrument} ${state.granularity} yet.</div>`;
    return;
  }
  list.innerHTML = state.annotations
    .map(
      (a) => `
    <div class="list-item">
      <div class="list-item-head">
        <strong>${a.label} @ ${a.price}</strong>
        <button class="del-btn" onclick="deleteAnnotation('${a.id}')">Delete</button>
      </div>
      <div class="small muted">${a.iso_time.slice(0, 16).replace("T", " ")} ${a.strategy_name ? "• " + a.strategy_name : ""}</div>
      <div class="small">${a.explanation || ""}</div>
    </div>
  `
    )
    .join("");
}

window.deleteAnnotation = async (id) => {
  await api(`/api/annotations/${id}`, { method: "DELETE" });
  await loadAnnotations();
  chart.setAnnotations(state.annotations);
};

document.getElementById("annotationForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  if (state.selectedIndex === null) {
    alert("Click a candle on the chart first!");
    return;
  }
  const idx = state.selectedIndex;
  const c = state.candles[idx];
  const ind = state.indicators;
  const stratId = document.getElementById("annStrategy").value;
  const stratObj = state.strategies.find((s) => s.id === stratId);

  const rng = Math.max(c.high - c.low, 1e-9);
  const ema9 = ind.ema9?.[idx];
  const ema20 = ind.ema20?.[idx];
  const ema50 = ind.ema50?.[idx];

  const features = {
    rsi14: ind.rsi14?.[idx] ?? null,
    atr14: ind.atr14?.[idx] ?? null,
    ema9_dist: ema9 ? (c.close - ema9) / c.close : null,
    ema20_dist: ema20 ? (c.close - ema20) / c.close : null,
    ema50_dist: ema50 ? (c.close - ema50) / c.close : null,
    macd_hist: ind.macd?.histogram?.[idx] ?? null,
    body_ratio: (c.close - c.open) / rng,
  };

  const next1 = state.candles[idx + 1];
  const next3 = state.candles[idx + 3];
  const future_outcome = {
    next_1_dir: next1 ? (next1.close >= c.close ? "UP" : "DOWN") : null,
    next_3_dir: next3 ? (next3.close >= c.close ? "UP" : "DOWN") : null,
    next_3_return_pct: next3 ? Number((((next3.close - c.close) / c.close) * 100).toFixed(4)) : null,
  };

  const windowStart = Math.max(0, idx - 19);
  const windowCandles = state.candles.slice(windowStart, idx + 1);

  await api("/api/annotations", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      instrument: state.instrument,
      granularity: state.granularity,
      time: c.time,
      iso_time: c.iso_time,
      price: c.close,
      label: document.getElementById("annLabel").value,
      strategy_id: stratId,
      strategy_name: stratObj ? stratObj.name : "",
      explanation: document.getElementById("annExplanation").value,
      features,
      window: windowCandles,
      future_outcome,
    }),
  });
  document.getElementById("annExplanation").value = "";
  await loadAnnotations();
  chart.setAnnotations(state.annotations);
});

// --- AI Predictor ---
document.getElementById("runPredictBtn").addEventListener("click", async () => {
  const box = document.getElementById("predictResult");
  box.textContent = "Training Random Forest on chart candles...";
  try {
    const horizon = Number(document.getElementById("predictHorizon").value);
    const res = await api("/api/predict", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        instrument: state.instrument,
        granularity: state.granularity,
        count: state.count,
        horizon,
      }),
    });
    if (!res.ready) {
      box.textContent = res.reason;
      return;
    }
    const featsHtml = res.top_features
      .map((f) => `<div>${f.feature}: <strong>${f.importance}%</strong></div>`)
      .join("");
    box.innerHTML = `
      <div>Prediction (+${res.horizon_candles} bar): <strong>${res.prediction}</strong></div>
      <div>Confidence: <strong>${res.confidence_pct}%</strong> (Up ${res.prob_up_pct}% / Down ${res.prob_down_pct}%)</div>
      <div class="prob-bar"><div class="prob-fill" style="width:${res.prob_up_pct}%"></div></div>
      <div class="small muted">Trained on ${res.samples_trained} bars • CV Accuracy: ${res.cv_accuracy_pct ?? "N/A"}%</div>
      <div class="small"><strong>Top Drivers:</strong></div>
      <div class="kv-grid">${featsHtml}</div>
    `;
  } catch (err) {
    box.textContent = `Error: ${err.message}`;
  }
});

// --- UI Event Listeners ---
document.getElementById("instrumentSelect").addEventListener("change", (e) => {
  state.instrument = e.target.value;
  loadChartData();
});

document.getElementById("tfSelect").addEventListener("change", (e) => {
  state.granularity = e.target.value;
  loadChartData();
});

document.getElementById("chartTypeSelect").addEventListener("change", (e) => {
  chart.setOptions({ chartType: e.target.value });
});

document.getElementById("countSelect").addEventListener("change", (e) => {
  state.count = Number(e.target.value);
  loadChartData();
});

document.getElementById("fromDateInput").addEventListener("change", (e) => {
  state.fromDate = e.target.value;
  if (state.fromDate) {
    state.count = 0;
    document.getElementById("countSelect").value = "0";
  }
  loadChartData();
});

document.getElementById("refreshBtn").addEventListener("click", loadChartData);
document.getElementById("resetViewBtn").addEventListener("click", () => chart.resetView());

// --- TradingView-style Bar Replay Controls ---
let replayTimer = null;

function stopReplayPlayback() {
  if (replayTimer) {
    clearInterval(replayTimer);
    replayTimer = null;
  }
  document.getElementById("replayPlayBtn").textContent = "▶ Play";
}

function updateReplayUI(idx, isPicking) {
  const bar = document.getElementById("replayToolbar");
  const status = document.getElementById("replayStatus");
  const btn = document.getElementById("replayBtn");
  const playBtn = document.getElementById("replayPlayBtn");
  const backBtn = document.getElementById("replayBackBtn");
  const fwdBtn = document.getElementById("replayFwdBtn");

  if (!isPicking && idx === null) {
    bar.classList.add("hidden");
    btn.classList.remove("btn-primary");
    btn.classList.add("btn-secondary");
    stopReplayPlayback();
    return;
  }

  bar.classList.remove("hidden");
  btn.classList.add("btn-primary");
  btn.classList.remove("btn-secondary");

  if (isPicking) {
    stopReplayPlayback();
    playBtn.disabled = false;
    backBtn.disabled = false;
    fwdBtn.disabled = false;
    status.textContent = "Click any candle on chart (or press Play)";
  } else if (idx !== null && state.candles[idx]) {
    playBtn.disabled = false;
    backBtn.disabled = idx <= 0;
    fwdBtn.disabled = idx >= state.candles.length - 1;
    const t = state.candles[idx].iso_time.slice(0, 16).replace("T", " ");
    status.textContent = `Bar ${idx + 1} / ${state.candles.length} (${t})`;
  }
}

// Keyboard shortcuts: Ctrl/Cmd+Z = Undo, Delete/Backspace = remove selected, Esc = finish path or cursor
window.addEventListener("keydown", (e) => {
  if (["INPUT", "TEXTAREA", "SELECT"].includes(document.activeElement?.tagName)) return;
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "z") {
    e.preventDefault();
    chart.dm.undo();
    return;
  }
  if (e.code === "Escape") {
    if (chart.dm.pending && chart.dm.pending.type === "path") {
      chart.dm.finishPendingPath();
    } else {
      chart.setTool("cursor");
    }
    return;
  }
  if ((e.code === "Delete" || e.code === "Backspace") && chart.dm.selectedId) {
    e.preventDefault();
    chart.deleteSelectedDrawing();
    return;
  }
  if (chart.replayIndex === null) return;
  if (e.code === "Space") {
    e.preventDefault();
    document.getElementById("replayPlayBtn").click();
  } else if (e.code === "ArrowRight") {
    e.preventDefault();
    document.getElementById("replayFwdBtn").click();
  } else if (e.code === "ArrowLeft") {
    e.preventDefault();
    document.getElementById("replayBackBtn").click();
  }
});

chart.onReplayChange = updateReplayUI;

document.getElementById("replayBtn").addEventListener("click", () => {
  if (chart.replayIndex !== null || chart.replayPicking) {
    chart.exitReplay();
  } else {
    chart.startReplayPick();
  }
});

document.getElementById("replayPickBtn").addEventListener("click", () => {
  chart.startReplayPick();
});

document.getElementById("replayBackBtn").addEventListener("click", () => {
  stopReplayPlayback();
  if (chart.replayIndex === null && state.candles.length) {
    chart.setReplayIndex(Math.max(0, state.candles.length - 60));
  }
  chart.stepReplay(-1);
});

document.getElementById("replayFwdBtn").addEventListener("click", () => {
  stopReplayPlayback();
  if (chart.replayIndex === null && state.candles.length) {
    chart.setReplayIndex(Math.max(0, state.candles.length - 60));
  }
  chart.stepReplay(1);
});

document.getElementById("replayPlayBtn").addEventListener("click", () => {
  if (chart.replayIndex === null) {
    if (!state.candles.length) return;
    const defaultStart = Math.max(0, state.candles.length - 60);
    chart.setReplayIndex(defaultStart);
  }
  if (replayTimer) {
    stopReplayPlayback();
    return;
  }
  const speedMs = Number(document.getElementById("replaySpeedSel").value) || 1000;
  const subSteps = 10;
  const tickMs = Math.max(25, Math.round(speedMs / subSteps));
  document.getElementById("replayPlayBtn").textContent = "⏸ Pause";
  replayTimer = setInterval(() => {
    const ok = chart.stepReplayTick(subSteps);
    if (!ok) stopReplayPlayback();
  }, tickMs);
});

document.getElementById("replaySpeedSel").addEventListener("change", () => {
  if (replayTimer) {
    stopReplayPlayback();
    document.getElementById("replayPlayBtn").click();
  }
});

document.getElementById("replayExitBtn").addEventListener("click", () => {
  chart.exitReplay();
});

async function pollRealtime() {
  if (chart.replayIndex !== null || state.fromDate) return;
  const reqInst = state.instrument;
  const reqGran = state.granularity;
  try {
    const rt = await api(
      `/api/realtime?instrument=${encodeURIComponent(reqInst)}&granularity=${encodeURIComponent(reqGran)}`
    );
    if (state.instrument !== reqInst || state.granularity !== reqGran) return;
    if (rt.granularity && rt.granularity !== reqGran) return;
    if (rt.candles && rt.candles.length) {
      chart.updateRealtimeCandles(rt.candles, reqInst, reqGran);
    }
    if (rt.pricing) {
      document.getElementById("bidPrice").textContent = rt.pricing.bid;
      document.getElementById("askPrice").textContent = rt.pricing.ask;
      document.getElementById("spreadVal").textContent = rt.pricing.spread;
    }
  } catch (e) {
    console.warn("Realtime poll error:", e.message);
  }
}

function startRealtimePolling() {
  if (state.autoTimer) clearInterval(state.autoTimer);
  if (document.getElementById("autoRefreshChk").checked) {
    state.autoTimer = setInterval(pollRealtime, 1000);
  }
}

document.getElementById("autoRefreshChk").addEventListener("change", startRealtimePolling);

const toggleMap = [
  ["togEma9", "ema9"],
  ["togEma20", "ema20"],
  ["togEma50", "ema50"],
  ["togEma200", "ema200"],
  ["togBB", "bb"],
  ["togLevels", "levels"],
  ["togPatterns", "patterns"],
  ["togVolume", "volume"],
];
for (const [id, optKey] of toggleMap) {
  document.getElementById(id).addEventListener("change", (e) => {
    chart.setOptions({ [optKey]: e.target.checked });
  });
}

document.getElementById("togRsi").addEventListener("change", (e) => {
  document.getElementById("rsiChartWrap").classList.toggle("hidden", !e.target.checked);
  chart.setOptions({ rsi: e.target.checked });
});
document.getElementById("togMacd").addEventListener("change", (e) => {
  document.getElementById("macdChartWrap").classList.toggle("hidden", !e.target.checked);
  chart.setOptions({ macd: e.target.checked });
});

// Tabs
document.querySelectorAll(".tab-btn").forEach((btn) => {
  btn.addEventListener("click", () => {
    document.querySelectorAll(".tab-btn").forEach((b) => b.classList.remove("active"));
    document.querySelectorAll(".tab-panel").forEach((p) => p.classList.remove("active"));
    btn.classList.add("active");
    document.getElementById(`tab-${btn.dataset.tab}`).classList.add("active");
  });
});

// Toggle right sidebar
document.getElementById("toggleSidebarBtn").addEventListener("click", (e) => {
  const ws = document.getElementById("workspace");
  const hidden = ws.classList.toggle("sidebar-hidden");
  e.currentTarget.textContent = hidden ? "Show Panel" : "Hide Panel";
  setTimeout(() => chart.render(), 20);
});

// Settings modal
document.getElementById("settingsBtn").addEventListener("click", () => {
  document.getElementById("settingsModal").classList.remove("hidden");
});
document.getElementById("closeSettingsBtn").addEventListener("click", () => {
  document.getElementById("settingsModal").classList.add("hidden");
});
document.getElementById("settingsForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  await api("/api/config", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      env: document.getElementById("cfgEnv").value,
      api_key: document.getElementById("cfgApiKey").value,
      account_id: document.getElementById("cfgAccountId").value,
    }),
  });
  document.getElementById("settingsModal").classList.add("hidden");
  await loadChartData();
});

// --- User Auth (Per-User Private Drawings) ---
function updateAuthUI() {
  const btn = document.getElementById("authBtn");
  const signedBox = document.getElementById("authSignedInBox");
  const form = document.getElementById("authForm");
  if (state.currentUser) {
    btn.textContent = `👤 ${state.currentUser}`;
    btn.classList.add("btn-primary");
    btn.classList.remove("btn-secondary");
    document.getElementById("authCurrentUser").textContent = state.currentUser;
    signedBox.classList.remove("hidden");
    form.classList.add("hidden");
  } else {
    btn.textContent = "👤 Sign In";
    btn.classList.remove("btn-primary");
    btn.classList.add("btn-secondary");
    signedBox.classList.add("hidden");
    form.classList.remove("hidden");
  }
}

async function loadAuthMe() {
  try {
    const res = await api("/api/auth/me");
    state.currentUser = res.authenticated ? res.username : null;
  } catch {
    state.currentUser = null;
  }
  updateAuthUI();
}

document.getElementById("authBtn").addEventListener("click", () => {
  document.getElementById("authError").textContent = "";
  updateAuthUI();
  document.getElementById("authModal").classList.remove("hidden");
});
document.getElementById("closeAuthBtn").addEventListener("click", () => {
  document.getElementById("authModal").classList.add("hidden");
});
document.getElementById("closeAuthBtn2").addEventListener("click", () => {
  document.getElementById("authModal").classList.add("hidden");
});

document.getElementById("authForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  document.getElementById("authError").textContent = "";
  try {
    const res = await api("/api/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        username: document.getElementById("authUsername").value,
        password: document.getElementById("authPassword").value,
      }),
    });
    state.currentUser = res.username;
    updateAuthUI();
    document.getElementById("authModal").classList.add("hidden");
    await loadSavedDrawings();
  } catch (err) {
    document.getElementById("authError").textContent = err.message;
  }
});

document.getElementById("authRegisterBtn").addEventListener("click", async () => {
  document.getElementById("authError").textContent = "";
  try {
    const res = await api("/api/auth/register", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        username: document.getElementById("authUsername").value,
        password: document.getElementById("authPassword").value,
      }),
    });
    state.currentUser = res.username;
    updateAuthUI();
    document.getElementById("authModal").classList.add("hidden");
    await loadSavedDrawings();
  } catch (err) {
    document.getElementById("authError").textContent = err.message;
  }
});

document.getElementById("authLogoutBtn").addEventListener("click", async () => {
  await api("/api/auth/logout", { method: "POST" });
  state.currentUser = null;
  updateAuthUI();
  document.getElementById("authModal").classList.add("hidden");
  await loadSavedDrawings();
});

// Boot
(async function init() {
  await loadAuthMe();
  await loadMeta();
  await loadStrategies();
  await loadChartData();
  startRealtimePolling();
  // Keep bar countdown ticking every second even if Live 1s is unchecked
  setInterval(() => {
    if (chart.replayIndex === null && !document.getElementById("autoRefreshChk").checked) {
      chart.render();
    }
  }, 1000);
})();
