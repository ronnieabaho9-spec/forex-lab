(() => {
  "use strict";

  let selectedPair = "EUR/USD";

  const activePairLabel = document.getElementById("activePairLabel");
  const analyseBtn = document.getElementById("analyseBtn");
  const decisionVal = document.getElementById("decisionVal");
  const priceVal = document.getElementById("priceVal");
  const timeVal = document.getElementById("timeVal");
  const slVal = document.getElementById("slVal");
  const tpVal = document.getElementById("tpVal");
  const rrVal = document.getElementById("rrVal");
  const reasonsList = document.getElementById("reasonsList");
  const cancelVal = document.getElementById("cancelVal");

  document.querySelectorAll(".pair-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      selectedPair = btn.dataset.pair;
      activePairLabel.textContent = `${selectedPair} Decision`;
      document.querySelectorAll(".pair-btn").forEach((b) => b.classList.toggle("active", b === btn));
    });
  });

  function escapeHtml(text) {
    return String(text)
      .replaceAll("&", "&amp;")
      .replaceAll("<", "&lt;")
      .replaceAll(">", "&gt;")
      .replaceAll('"', "&quot;");
  }

  function renderResult(data) {
    const decision = ["BUY", "SELL", "WAIT"].includes(data.decision) ? data.decision : "WAIT";
    decisionVal.textContent = decision;
    decisionVal.className = `decision ${decision.toLowerCase()}`;

    priceVal.textContent = data.price ?? "Unavailable";
    timeVal.textContent = data.time ?? "Unavailable";
    slVal.textContent = data.stopLoss ?? "—";
    tpVal.textContent = data.takeProfit ?? "—";
    rrVal.textContent = data.riskReward ?? "—";

    const reasons = Array.isArray(data.reasons) && data.reasons.length ? data.reasons : ["No details returned."];
    reasonsList.innerHTML = reasons.map((r) => `<li>${escapeHtml(r)}</li>`).join("");
    cancelVal.textContent = data.cancelIf || "Wait for next valid candle close.";
  }

  analyseBtn.addEventListener("click", async () => {
    analyseBtn.disabled = true;
    analyseBtn.textContent = `Analysing ${selectedPair}...`;

    try {
      const res = await fetch(`/.netlify/functions/analysis?pair=${encodeURIComponent(selectedPair)}`);
      const data = await res.json();
      renderResult(data);
    } catch (err) {
      renderResult({
        decision: "WAIT",
        reasons: [`Connection error: ${err.message}`],
        cancelIf: "Market data unavailable; do not trade until connection recovers."
      });
    } finally {
      analyseBtn.disabled = false;
      analyseBtn.textContent = "Analyse";
    }
  });
})();
