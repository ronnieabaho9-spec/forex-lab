const ALLOWED_PAIRS = {
  "EUR/USD": { decimals: 5, pipSize: 0.0001 },
  "GBP/USD": { decimals: 5, pipSize: 0.0001 },
  "USD/JPY": { decimals: 3, pipSize: 0.01 },
  "XAU/USD": { decimals: 2, pipSize: 0.1 }
};

const FULL_CACHE_TTL_MS = 60_000;
const TICK_CACHE_TTL_MS = 12_000;
const fullCache = new Map();
const tickCache = new Map();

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
  const mode = url.searchParams.get("mode") === "intraday" ? "intraday" : "swing";
  const tickOnly = url.searchParams.get("tick") === "1";
  const force = url.searchParams.get("force") === "1";

  const meta = ALLOWED_PAIRS[pair];
  if (!meta) {
    return new Response(
      JSON.stringify({
        ok: false,
        pair,
        decision: "WAIT",
        reasons: ["Unsupported pair."],
        cancelIf: "Select EUR/USD, GBP/USD, USD/JPY, or XAU/USD."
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
        reasons: ["Server secret FOREX_API_KEY is missing in Netlify."],
        cancelIf: "Add FOREX_API_KEY in Netlify Environment variables."
      }),
      { status: 500, headers }
    );
  }

  // Lightweight 1-credit live tick for moving the active candle
  if (tickOnly) {
    const cachedTick = tickCache.get(pair);
    if (cachedTick && Date.now() - cachedTick.savedAt < TICK_CACHE_TTL_MS) {
      return new Response(JSON.stringify({ ok: true, pair, price: cachedTick.price, serverTime: new Date().toISOString(), cached: true }), {
        status: 200,
        headers
      });
    }
    try {
      const price = await fetchLivePrice(pair, apiKey);
      const rounded = Number(price.toFixed(meta.decimals));
      tickCache.set(pair, { savedAt: Date.now(), price: rounded });
      return new Response(
        JSON.stringify({ ok: true, pair, price: rounded, serverTime: new Date().toISOString(), cached: false }),
        { status: 200, headers }
      );
    } catch (err) {
      return new Response(JSON.stringify({ ok: false, pair, error: err.message }), { status: 200, headers });
    }
  }

  const cacheKey = `${pair}:${mode}`;
  const cached = fullCache.get(cacheKey);
  if (!force && cached && Date.now() - cached.savedAt < FULL_CACHE_TTL_MS) {
    return new Response(JSON.stringify({ ...cached.payload, cached: true }), { status: 200, headers });
  }

  try {
    const intervals = mode === "swing" ? ["1day", "4h", "1h"] : ["1day", "1h", "15min"];
    const [tfHigh, tfMid, tfLow] = await Promise.all([
      fetchSeries(pair, intervals[0], 55, apiKey),
      fetchSeries(pair, intervals[1], 55, apiKey),
      fetchSeries(pair, intervals[2], 65, apiKey)
    ]);

    const payload = evaluateSetup(pair, mode, meta, tfHigh, tfMid, tfLow);
    fullCache.set(cacheKey, { savedAt: Date.now(), payload });
    return new Response(JSON.stringify(payload), { status: 200, headers });
  } catch (err) {
    return new Response(
      JSON.stringify({
        ok: false,
        pair,
        mode,
        decision: "WAIT",
        price: null,
        time: new Date().toISOString(),
        stopLoss: null,
        takeProfit: null,
        riskReward: null,
        atrPips: null,
        timeframes: {},
        candles: [],
        smaLine: [],
        reasons: [`Market data error: ${err.message}`],
        cancelIf: "Wait 60 seconds and tap Analyse again (Twelve Data free tier allows 8 API calls/min)."
      }),
      { status: 200, headers }
    );
  }
};

async function fetchLivePrice(symbol, apiKey) {
  const endpoint = new URL("https://api.twelvedata.com/price");
  endpoint.searchParams.set("symbol", symbol);
  endpoint.searchParams.set("apikey", apiKey);

  const res = await fetch(endpoint.toString());
  if (!res.ok) throw new Error(`Price HTTP ${res.status}`);
  const data = await res.json();
  const price = Number(data.price);
  if (!Number.isFinite(price) || price <= 0) {
    throw new Error(data.message || "Invalid live price response");
  }
  return price;
}

async function fetchSeries(symbol, interval, outputsize, apiKey) {
  const endpoint = new URL("https://api.twelvedata.com/time_series");
  endpoint.searchParams.set("symbol", symbol);
  endpoint.searchParams.set("interval", interval);
  endpoint.searchParams.set("outputsize", String(outputsize));
  endpoint.searchParams.set("timezone", "UTC");
  endpoint.searchParams.set("order", "ASC");
  endpoint.searchParams.set("apikey", apiKey);

  const res = await fetch(endpoint.toString());
  if (!res.ok) throw new Error(`HTTP ${res.status} on ${interval}`);

  const data = await res.json();
  if (data.status === "error" || !Array.isArray(data.values)) {
    throw new Error(data.message || `No candle array for ${interval}`);
  }

  const candles = data.values
    .map((row) => {
      const unixSec = toUnixSeconds(row.datetime);
      return {
        rawTime: row.datetime,
        time: unixSec,
        open: Number(row.open),
        high: Number(row.high),
        low: Number(row.low),
        close: Number(row.close)
      };
    })
    .filter(
      (c) =>
        Number.isFinite(c.time) &&
        Number.isFinite(c.open) &&
        Number.isFinite(c.high) &&
        Number.isFinite(c.low) &&
        Number.isFinite(c.close) &&
        c.open > 0 &&
        c.high >= c.low
    );

  if (candles.length < 25) {
    throw new Error(`Not enough candles on ${interval} (${candles.length})`);
  }

  return candles;
}

function toUnixSeconds(ts) {
  const normalized = ts.includes("T") ? ts : ts.replace(" ", "T");
  const withZone = normalized.endsWith("Z") ? normalized : `${normalized}Z`;
  const ms = Date.parse(withZone);
  return Number.isFinite(ms) ? Math.floor(ms / 1000) : NaN;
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

function buildSmaSeries(candles, period = 20, decimals = 5) {
  const out = [];
  for (let i = period - 1; i < candles.length; i++) {
    let sum = 0;
    for (let j = i - period + 1; j <= i; j++) sum += candles[j].close;
    out.push({
      time: candles[i].time,
      value: Number((sum / period).toFixed(decimals))
    });
  }
  return out;
}

function evaluateSetup(pair, mode, meta, tfHigh, tfMid, tfLow) {
  const fmt = (n) => Number(n.toFixed(meta.decimals));
  const latestLow = tfLow[tfLow.length - 1];
  const price = latestLow.close;

  const highCloses = tfHigh.map((c) => c.close);
  const midCloses = tfMid.map((c) => c.close);
  const lowCloses = tfLow.map((c) => c.close);

  const highSma20 = sma(highCloses, 20);
  const midSma20 = sma(midCloses, 20);
  const midSma50 = sma(midCloses, 50) || midSma20;
  const lowSma20 = sma(lowCloses, 20);
  const lowAtr = atr(tfLow, 14);

  const highLast = highCloses[highCloses.length - 1];
  const midLast = midCloses[midCloses.length - 1];

  const highBias = highLast > highSma20 ? "BULL" : highLast < highSma20 ? "BEAR" : "FLAT";
  const midBias = midLast > midSma20 && midSma20 >= midSma50 ? "BULL" : midLast < midSma20 && midSma20 <= midSma50 ? "BEAR" : "MIXED";
  const lowBias = price > lowSma20 ? "BULL" : price < lowSma20 ? "BEAR" : "FLAT";

  const labels = mode === "swing" ? ["D1", "H4", "H1"] : ["D1", "H1", "M15"];
  const timeframes = {
    [labels[0]]: highBias,
    [labels[1]]: midBias,
    [labels[2]]: lowBias
  };

  const atrPips = lowAtr ? Number((lowAtr / meta.pipSize).toFixed(1)) : null;

  const chartCandles = tfLow.slice(-50).map((c) => ({
    time: c.time,
    open: fmt(c.open),
    high: fmt(c.high),
    low: fmt(c.low),
    close: fmt(c.close)
  }));
  const smaLine = buildSmaSeries(tfLow.slice(-50), 20, meta.decimals);

  const nowSec = Math.floor(Date.now() / 1000);
  const maxAgeSec = mode === "swing" ? 4 * 3600 : 45 * 60;
  const isWeekend = [0, 6].includes(new Date().getUTCDay());
  const isStale = isWeekend || nowSec - latestLow.time > maxAgeSec;

  if (isStale) {
    return {
      ok: true,
      pair,
      mode,
      chartInterval: mode === "swing" ? "1H" : "15M",
      decision: "WAIT",
      price: fmt(price),
      time: `${latestLow.rawTime} UTC`,
      candleUnix: latestLow.time,
      stopLoss: null,
      takeProfit: null,
      riskReward: null,
      atrPips,
      timeframes,
      candles: chartCandles,
      smaLine,
      reasons: [
        isWeekend
          ? "Forex market is closed for the weekend (UTC)."
          : `Latest ${labels[2]} candle (${latestLow.rawTime} UTC) is stale or market is between sessions.`,
        `Current bias snapshot: ${labels[0]}=${highBias}, ${labels[1]}=${midBias}, ${labels[2]}=${lowBias}.`
      ],
      cancelIf: "Wait for fresh active session candles before opening a trade."
    };
  }

  const atrMult = mode === "swing" ? 2.0 : 1.5;
  const rrMult = mode === "swing" ? 2.5 : 2.0;
  const rrLabel = mode === "swing" ? "1:2.5" : "1:2.0";

  // Swing & Intraday alignment + pullback proximity check (within 1.5 ATR of entry SMA)
  const distFromLowSma = Math.abs(price - lowSma20);
  const nearValue = lowAtr ? distFromLowSma <= lowAtr * 2.2 : true;

  const bullAligned =
    mode === "swing"
      ? highBias === "BULL" && (midBias === "BULL" || lowBias === "BULL") && lowBias === "BULL"
      : highBias === "BULL" && midBias === "BULL" && lowBias === "BULL";

  const bearAligned =
    mode === "swing"
      ? highBias === "BEAR" && (midBias === "BEAR" || lowBias === "BEAR") && lowBias === "BEAR"
      : highBias === "BEAR" && midBias === "BEAR" && lowBias === "BEAR";

  if (bullAligned && nearValue && lowAtr) {
    const sl = price - lowAtr * atrMult;
    const tp = price + (price - sl) * rrMult;
    return {
      ok: true,
      pair,
      mode,
      chartInterval: mode === "swing" ? "1H" : "15M",
      decision: "BUY",
      price: fmt(price),
      time: `${latestLow.rawTime} UTC`,
      candleUnix: latestLow.time,
      stopLoss: fmt(sl),
      takeProfit: fmt(tp),
      riskReward: rrLabel,
      atrPips,
      timeframes,
      candles: chartCandles,
      smaLine,
      reasons: [
        `${mode.toUpperCase()} bullish structure: ${labels[0]}=${highBias}, ${labels[1]}=${midBias}, ${labels[2]}=${lowBias}.`,
        `Price (${fmt(price)}) is above ${labels[2]} 20-SMA (${fmt(lowSma20)}) without being overextended.`,
        `${labels[2]} ATR(14) is ${atrPips} pips → SL set at ${atrMult}x ATR.`
      ],
      cancelIf: `Cancel BUY if ${labels[2]} candle closes below ${fmt(sl)} or below 20-SMA (${fmt(lowSma20)}).`
    };
  }

  if (bearAligned && nearValue && lowAtr) {
    const sl = price + lowAtr * atrMult;
    const tp = price - (sl - price) * rrMult;
    return {
      ok: true,
      pair,
      mode,
      chartInterval: mode === "swing" ? "1H" : "15M",
      decision: "SELL",
      price: fmt(price),
      time: `${latestLow.rawTime} UTC`,
      candleUnix: latestLow.time,
      stopLoss: fmt(sl),
      takeProfit: fmt(tp),
      riskReward: rrLabel,
      atrPips,
      timeframes,
      candles: chartCandles,
      smaLine,
      reasons: [
        `${mode.toUpperCase()} bearish structure: ${labels[0]}=${highBias}, ${labels[1]}=${midBias}, ${labels[2]}=${lowBias}.`,
        `Price (${fmt(price)}) is below ${labels[2]} 20-SMA (${fmt(lowSma20)}) within active swing zone.`,
        `${labels[2]} ATR(14) is ${atrPips} pips → SL set at ${atrMult}x ATR.`
      ],
      cancelIf: `Cancel SELL if ${labels[2]} candle closes above ${fmt(sl)} or above 20-SMA (${fmt(lowSma20)}).`
    };
  }

  const waitReason =
    (bullAligned || bearAligned) && !nearValue
      ? `Trend is ${bullAligned ? "BULL" : "BEAR"}, but price is overextended (${fmt(distFromLowSma)} from ${labels[2]} 20-SMA) — wait for a pullback.`
      : `Timeframes mixed (${labels[0]}=${highBias}, ${labels[1]}=${midBias}, ${labels[2]}=${lowBias}).`;

  return {
    ok: true,
    pair,
    mode,
    chartInterval: mode === "swing" ? "1H" : "15M",
    decision: "WAIT",
    price: fmt(price),
    time: `${latestLow.rawTime} UTC`,
    candleUnix: latestLow.time,
    stopLoss: null,
    takeProfit: null,
    riskReward: null,
    atrPips,
    timeframes,
    candles: chartCandles,
    smaLine,
    reasons: [waitReason, `${labels[2]} 20-SMA sits at ${fmt(lowSma20)} · ATR(14): ${atrPips ?? "—"} pips.`],
    cancelIf: `No active entry yet; watch for ${labels[2]} pullback/reclaim around ${fmt(lowSma20)}.`
  };
}
