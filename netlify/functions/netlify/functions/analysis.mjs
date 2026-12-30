const ALLOWED_PAIRS = new Set(["EUR/USD", "GBP/USD"]);
const CACHE_TTL_MS = 90_000;
const MAX_M15_AGE_MS = 45 * 60 * 1000;
const memoryCache = new Map();

export default async (req) => {
  const headers = {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store"
  };

  if (req.method !== "GET") {
    return new Response(JSON.stringify({ ok: false, decision: "WAIT", reasons: ["Method not allowed."] }), {
      status: 405,
      headers
    });
  }

  const url = new URL(req.url);
  const pair = (url.searchParams.get("pair") || "EUR/USD").toUpperCase();
  if (!ALLOWED_PAIRS.has(pair)) {
    return new Response(
      JSON.stringify({
        ok: false,
        pair,
        decision: "WAIT",
        reasons: ["Unsupported pair. Choose EUR/USD or GBP/USD."],
        cancelIf: "Select EUR/USD or GBP/USD."
      }),
      { status: 400, headers }
    );
  }

  const apiKey = process.env.FOREX_API_KEY;
  if (!apiKey) {
    return new Response(
      JSON.stringify({
        ok: false,
        pair,
        decision: "WAIT",
        price: null,
        time: new Date().toISOString(),
        stopLoss: null,
        takeProfit: null,
        riskReward: null,
        reasons: ["Server secret FOREX_API_KEY is missing in Netlify Environment variables."],
        cancelIf: "Add FOREX_API_KEY in Netlify and redeploy."
      }),
      { status: 500, headers }
    );
  }

  const cached = memoryCache.get(pair);
  if (cached && Date.now() - cached.savedAt < CACHE_TTL_MS) {
    return new Response(JSON.stringify({ ...cached.payload, cached: true }), { status: 200, headers });
  }

  try {
    const [d1, h1, m15] = await Promise.all([
      fetchSeries(pair, "1day", 40, apiKey),
      fetchSeries(pair, "1h", 40, apiKey),
      fetchSeries(pair, "15min", 40, apiKey)
    ]);

    const payload = evaluateSetup(pair, d1, h1, m15);
    memoryCache.set(pair, { savedAt: Date.now(), payload });
    return new Response(JSON.stringify(payload), { status: 200, headers });
  } catch (err) {
    return new Response(
      JSON.stringify({
        ok: false,
        pair,
        decision: "WAIT",
        price: null,
        time: new Date().toISOString(),
        stopLoss: null,
        takeProfit: null,
        riskReward: null,
        reasons: [`Market data unavailable or delayed: ${err.message}`],
        cancelIf: "Do not trade until D1, H1, and M15 candles return valid live data."
      }),
      { status: 200, headers }
    );
  }
};

async function fetchSeries(symbol, interval, outputsize, apiKey) {
  const endpoint = new URL("https://api.twelvedata.com/time_series");
  endpoint.searchParams.set("symbol", symbol);
  endpoint.searchParams.set("interval", interval);
  endpoint.searchParams.set("outputsize", String(outputsize));
  endpoint.searchParams.set("timezone", "UTC");
  endpoint.searchParams.set("order", "ASC");
  endpoint.searchParams.set("apikey", apiKey);

  const res = await fetch(endpoint.toString());
  if (!res.ok) {
    throw new Error(`Upstream HTTP ${res.status} on ${interval}`);
  }

  const data = await res.json();
  if (data.status === "error" || !Array.isArray(data.values)) {
    throw new Error(data.message || `No candle array returned for ${interval}`);
  }

  const candles = data.values
    .map((row) => ({
      time: row.datetime,
      open: Number(row.open),
      high: Number(row.high),
      low: Number(row.low),
      close: Number(row.close)
    }))
    .filter(
      (c) =>
        c.time &&
        Number.isFinite(c.open) &&
        Number.isFinite(c.high) &&
        Number.isFinite(c.low) &&
        Number.isFinite(c.close) &&
        c.open > 0 &&
        c.high >= c.low
    );

  if (candles.length < 22) {
    throw new Error(`Insufficient valid candles on ${interval} (${candles.length})`);
  }

  return candles;
}

function sma(values, period) {
  if (values.length < period) return null;
  const slice = values.slice(-period);
  return slice.reduce((acc, v) => acc + v, 0) / period;
}

function atr(candles, period = 14) {
  if (candles.length < period + 1) return null;
  const trs = [];
  for (let i = 1; i < candles.length; i++) {
    const cur = candles[i];
    const prev = candles[i - 1];
    trs.push(Math.max(cur.high - cur.low, Math.abs(cur.high - prev.close), Math.abs(cur.low - prev.close)));
  }
  return sma(trs, period);
}

function parseUtcTimestamp(ts) {
  const normalized = ts.includes("T") ? ts : ts.replace(" ", "T");
  const withZone = normalized.endsWith("Z") ? normalized : `${normalized}Z`;
  const ms = Date.parse(withZone);
  return Number.isFinite(ms) ? ms : null;
}

function evaluateSetup(pair, d1, h1, m15) {
  const latestM15 = m15[m15.length - 1];
  const price = latestM15.close;
  const fmt = (n) => Number(n.toFixed(5));

  const latestMs = parseUtcTimestamp(latestM15.time);
  const nowMs = Date.now();
  const isWeekendUtc = [0, 6].includes(new Date(nowMs).getUTCDay());

  if (!latestMs || nowMs - latestMs > MAX_M15_AGE_MS || isWeekendUtc) {
    return {
      ok: false,
      pair,
      decision: "WAIT",
      price: fmt(price),
      time: `${latestM15.time} UTC`,
      stopLoss: null,
      takeProfit: null,
      riskReward: null,
      reasons: [
        isWeekendUtc
          ? "Forex market is closed for the weekend (UTC)."
          : `Latest M15 candle (${latestM15.time} UTC) is older than 45 minutes or market is closed.`
      ],
      cancelIf: "Wait for fresh active session candles before acting."
    };
  }

  const d1Sma20 = sma(d1.map((c) => c.close), 20);
  const h1Sma20 = sma(h1.map((c) => c.close), 20);
  const m15Sma20 = sma(m15.map((c) => c.close), 20);
  const m15Atr = atr(m15, 14);

  if (!d1Sma20 || !h1Sma20 || !m15Sma20 || !m15Atr || m15Atr <= 0) {
    return {
      ok: false,
      pair,
      decision: "WAIT",
      price: fmt(price),
      time: `${latestM15.time} UTC`,
      stopLoss: null,
      takeProfit: null,
      riskReward: null,
      reasons: ["Indicator calculation incomplete from returned candles."],
      cancelIf: "Re-check on next M15 close."
    };
  }

  const d1Close = d1[d1.length - 1].close;
  const h1Close = h1[h1.length - 1].close;
  const d1Bias = d1Close > d1Sma20 ? "BULL" : d1Close < d1Sma20 ? "BEAR" : "FLAT";
  const h1Bias = h1Close > h1Sma20 ? "BULL" : h1Close < h1Sma20 ? "BEAR" : "FLAT";
  const m15Bias = price > m15Sma20 ? "BULL" : price < m15Sma20 ? "BEAR" : "FLAT";

  if (d1Bias === "BULL" && h1Bias === "BULL" && m15Bias === "BULL") {
    const sl = price - m15Atr * 1.5;
    const risk = price - sl;
    const tp = price + risk * 2;
    return {
      ok: true,
      pair,
      decision: "BUY",
      price: fmt(price),
      time: `${latestM15.time} UTC`,
      stopLoss: fmt(sl),
      takeProfit: fmt(tp),
      riskReward: "1:2.0",
      reasons: [
        `D1 bullish: price (${fmt(d1Close)}) is above D1 20-SMA (${fmt(d1Sma20)}).`,
        `H1 bullish: price (${fmt(h1Close)}) is above H1 20-SMA (${fmt(h1Sma20)}).`,
        `M15 bullish: price (${fmt(price)}) is above M15 20-SMA (${fmt(m15Sma20)}).`
      ],
      cancelIf: `Cancel BUY if M15 closes below ${fmt(sl)} or H1 closes below ${fmt(h1Sma20)}.`
    };
  }

  if (d1Bias === "BEAR" && h1Bias === "BEAR" && m15Bias === "BEAR") {
    const sl = price + m15Atr * 1.5;
    const risk = sl - price;
    const tp = price - risk * 2;
    return {
      ok: true,
      pair,
      decision: "SELL",
      price: fmt(price),
      time: `${latestM15.time} UTC`,
      stopLoss: fmt(sl),
      takeProfit: fmt(tp),
      riskReward: "1:2.0",
      reasons: [
        `D1 bearish: price (${fmt(d1Close)}) is below D1 20-SMA (${fmt(d1Sma20)}).`,
        `H1 bearish: price (${fmt(h1Close)}) is below H1 20-SMA (${fmt(h1Sma20)}).`,
        `M15 bearish: price (${fmt(price)}) is below M15 20-SMA (${fmt(m15Sma20)}).`
      ],
      cancelIf: `Cancel SELL if M15 closes above ${fmt(sl)} or H1 closes above ${fmt(h1Sma20)}.`
    };
  }

  return {
    ok: true,
    pair,
    decision: "WAIT",
    price: fmt(price),
    time: `${latestM15.time} UTC`,
    stopLoss: null,
    takeProfit: null,
    riskReward: null,
    reasons: [
      `Timeframes do not agree yet: D1=${d1Bias}, H1=${h1Bias}, M15=${m15Bias}.`,
      "Rule requires D1, H1, and M15 all on the same side of their 20-SMA."
    ],
    cancelIf: "No active trade; tap Analyse again after the next 15-minute candle closes."
  };
}
