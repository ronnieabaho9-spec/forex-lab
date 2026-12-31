(() => {
  "use strict";

  const PAIR_DECIMALS = { "EUR/USD": 5, "GBP/USD": 5, "USD/JPY": 3, "XAU/USD": 2 };

  let selectedPair = "EUR/USD";
  let selectedMode = "swing";
  let liveEnabled = true;
  let pollTimer = null;
  let lastCandle = null;
  let priceLines = [];

  const activePairLabel = document.getElementById("activePairLabel");
  const chartTitle = document.getElementById("chartTitle");
  const liveTickStatus = document.getElementById("liveTickStatus");
  const liveToggleBtn = document.getElementById("liveToggleBtn");
  const analyseBtn = document.getElementById("analyseBtn");
  const decisionVal = document.getElementById("decisionVal");
  const tfStrip = document.getElementById("tfStrip");
  const priceVal = document.getElementById("priceVal");
  const timeVal = document.getElementById("timeVal");
  const slVal = document.getElementById("slVal");
  const tpVal = document.getElementById("tpVal");
  const rrVal = document.getElementById("rrVal");
  const atrVal = document.getElementById("atrVal");
  const reasonsList = document.getElementById("reasonsList");
  const cancelVal = document.getElementById("cancelVal");
  const chartContainer = document.getElementById("chartContainer");

  let chart = null;
  let candleSeries = null;
  let smaSeries = null;

  function initChart() {
    if (!window.LightweightCharts || chart) return;
    chart = window.LightweightCharts.createChart(chartContainer, {
      width: chartContainer.clientWidth || 340,
      height: 270,
      layout: {
        background: { color: "#070b14" },
        textColor: "#94a3b8"
      },
      grid: {
        vertLines: { color: "#131c31" },
        horzLines: { color: "#131c31" }
      },
      rightPriceScale: { borderColor: "#2a3d63" },
      timeScale: {
        borderColor: "#2a3d63",
        timeVisible: true,
        secondsVisible: false
      }
    });

    candleSeries = chart.addCandlestickSeries({
      upColor: "#16a34a",
      downColor: "#dc2626",
      borderUpColor: "#22c55e",
      borderDownColor: "#ef4444",
      wickUpColor: "#22c55e",
      wickDownColor: "#ef4444"
    });

    smaSeries = chart.addLineSeries({
      color: "#38bdf8",
      lineWidth: 2,
      priceLineVisible: false
    });

    window.addEventListener("resize", () => {
      if (chart) chart.applyOptions({ width: chartContainer.clientWidth });
    });
  }

  function clearLevelLines() {
    if (!candleSeries) return;
    priceLines.forEach((line) => candleSeries.removePriceLine(line));
    priceLines = [];
  }

  function drawLevelLines(data) {
    clearLevelLines();
    if (!candleSeries || !data) return;

    if (Number.isFinite(data.price)) {
      priceLines.push(
        candleSeries.createPriceLine({
          price: data.price,
          color: "#60a5fa",
          lineWidth: 1,
          lineStyle: 2,
          axisLabelVisible: true,
          title: "ENTRY"
        })
      );
    }
    if (Number.isFinite(data.stopLoss)) {
      priceLines.push(
        candleSeries.createPriceLine({
          price: data.stopLoss,
          color: "#f87171",
          lineWidth: 2,
          lineStyle: 0,
          axisLabelVisible: true,
          title: "SL"
        })
      );
    }
    if (Number.isFinite(data.takeProfit)) {
      priceLines.push(
        candleSeries.createPriceLine({
          price: data.takeProfit,
          color: "#4ade80",
          lineWidth: 2,
          lineStyle: 0,
          axisLabelVisible: true,
          title: "TP"
        })
      );
    }
  }

  function updateHeaders() {
    const modeName = selectedMode === "swing" ? "Swing" : "Intraday";
    const tfName = selectedMode === "swing" ? "1H" : "15M";
    activePairLabel.textContent = `${selectedPair} ${modeName} Verdict`;
    chartTitle.textContent = `${selectedPair} · ${tfName} Candles`;
  }

  document.querySelectorAll(".pair-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      selectedPair = btn.dataset.pair;
      document.querySelectorAll(".pair-btn").forEach((b) => b.classList.toggle("active", b === btn));
      updateHeaders();
      runAnalysis(false);
    });
  });

  document.querySelectorAll(".mode-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      selectedMode = btn.dataset.mode;
      document.querySelectorAll(".mode-btn").forEach((b) => b.classList.toggle("active", b === btn));
      updateHeaders();
      runAnalysis(false);
    });
  });

  liveToggleBtn.addEventListener("click", () => {
    liveEnabled = !liveEnabled;
    liveToggleBtn.classList.toggle("on", liveEnabled);
    liveToggleBtn.setAttribute("aria-pressed", String(liveEnabled));
    liveToggleBtn.innerHTML = liveEnabled ? '<span class="dot"></span> Live ON' : '<span class="dot"></span> Live OFF';
    if (liveEnabled) {
      startPolling();
    } else {
      stopPolling();
      liveTickStatus.textContent = "Live candle updates paused";
    }
  });

  function escapeHtml(text) {
    return String(text)
      .replaceAll("&", "&amp;")
      .replaceAll("<", "&lt;")
      .replaceAll(">", "&gt;")
      .replaceAll('"', "&quot;");
  }

  function renderTimeframes(tfs) {
    if (!tfs || typeof tfs !== "object") {
      tfStrip.innerHTML = "";
      return;
    }
    tfStrip.innerHTML = Object.entries(tfs)
      .map(([tf, bias]) => {
        const cls = bias === "BULL" ? "bull" : bias === "BEAR" ? "bear" : "";
        return `<span class="tf-chip ${cls}">${escapeHtml(tf)}: ${escapeHtml(bias)}</span>`;
      })
      .join("");
  }

  function renderResult(data) {
    initChart();
    const decimals = PAIR_DECIMALS[selectedPair] ?? 5;
    const fmt = (v) => (Number.isFinite(v) ? Number(v).toFixed(decimals) : "—");

    const decision = ["BUY", "SELL", "WAIT"].includes(data.decision) ? data.decision : "WAIT";
    decisionVal.textContent = decision;
    decisionVal.className = `decision ${decision.toLowerCase()}`;

    renderTimeframes(data.timeframes);
    priceVal.textContent = Number.isFinite(data.price) ? fmt(data.price) : "Unavailable";
    timeVal.textContent = data.time ?? "Unavailable";
    slVal.textContent = fmt(data.stopLoss);
    tpVal.textContent = fmt(data.takeProfit);
    rrVal.textContent = data.riskReward ?? "—";
    atrVal.textContent = Number.isFinite(data.atrPips) ? `${data.atrPips} pips` : "—";

    const reasons = Array.isArray(data.reasons) && data.reasons.length ? data.reasons : ["No details returned."];
    reasonsList.innerHTML = reasons.map((r) => `<li>${escapeHtml(r)}</li>`).join("");
    cancelVal.textContent = data.cancelIf || "Wait for next valid candle close.";

    if (chart && candleSeries && smaSeries && Array.isArray(data.candles) && data.candles.length) {
      candleSeries.applyOptions({
        priceFormat: { type: "price", precision: decimals, minMove: Number((1 / 10 ** decimals).toFixed(decimals)) }
      });
      candleSeries.setData(data.candles);
      smaSeries.setData(Array.isArray(data.smaLine) ? data.smaLine : []);
      lastCandle = { ...data.candles[data.candles.length - 1] };
      drawLevelLines(data);
      chart.timeScale().fitContent();
    }
  }

  async function pollLiveTick() {
    if (!liveEnabled || !lastCandle || !candleSeries) return;
    try {
      const res = await fetch(`/.netlify/functions/analysis?pair=${encodeURIComponent(selectedPair)}&tick=1`);
      const tick = await res.json();
      if (!tick.ok || !Number.isFinite(tick.price)) return;

      const decimals = PAIR_DECIMALS[selectedPair] ?? 5;
      const p = Number(tick.price);
      lastCandle = {
        ...lastCandle,
        close: p,
        high: Math.max(lastCandle.high, p),
        low: Math.min(lastCandle.low, p)
      };
      candleSeries.update(lastCandle);
      priceVal.textContent = p.toFixed(decimals);
      const localClock = new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
      liveTickStatus.textContent = `Live tick: ${p.toFixed(decimals)} · ${localClock}`;
    } catch {
      liveTickStatus.textContent = "Reconnecting live tick...";
    }
  }

  function startPolling() {
    stopPolling();
    if (liveEnabled) {
      pollTimer = setInterval(pollLiveTick, 20_000);
    }
  }

  function stopPolling() {
    if (pollTimer) {
      clearInterval(pollTimer);
      pollTimer = null;
    }
  }

  async function runAnalysis(force = true) {
    analyseBtn.disabled = true;
    analyseBtn.textContent = `Analysing ${selectedPair}...`;
    liveTickStatus.textContent = "Fetching live candles...";

    try {
      const url = `/.netlify/functions/analysis?pair=${encodeURIComponent(selectedPair)}&mode=${encodeURIComponent(selectedMode)}&force=${force ? "1" : "0"}`;
      const res = await fetch(url);
      const data = await res.json();
      renderResult(data);
      liveTickStatus.textContent = liveEnabled ? "Live candle feed active (updates every 20s)" : "Live updates paused";
      startPolling();
    } catch (err) {
      renderResult({
        decision: "WAIT",
        reasons: [`Connection error: ${err.message}`],
        cancelIf: "Check internet connection and tap Analyse Live Market again."
      });
    } finally {
      analyseBtn.disabled = false;
      analyseBtn.textContent = "Analyse Live Market";
    }
  }

  analyseBtn.addEventListener("click", () => runAnalysis(true));
  initChart();
  runAnalysis(false);
})();
