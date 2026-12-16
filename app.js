/* ==========================================================================
   Gold Hunter PWA — 3-Stage Gold Trading & LINE OA Alert Engine
   Global Gold (XAU/USD via PAXG) + Thai Gold 96.5% (Gold Traders Association)
   ========================================================================== */

const DEFAULT_APPS_SCRIPT_URL =
  'https://script.google.com/macros/s/AKfycbw5CrcOHgDFpMjR7-FsMJMRx6P0lRa9BbMARBksWn2JaL9hpnR4DS073JLx8iCQ18BN9g/exec';

// 1 Baht-weight of 96.5% Thai Gold = 15.244g * 0.965 / 31.1034768g = 0.472955 troy oz
const THAI_GOLD_FACTOR = 0.472955;

const TIMEFRAMES = [
  { id: '5m', label: '5m', desc: 'Scalp', binance: '5m', kraken: 5 },
  { id: '15m', label: '15m', desc: 'Intraday', binance: '15m', kraken: 15 },
  { id: '30m', label: '30m', desc: 'Intraday', binance: '30m', kraken: 30 },
  { id: '1h', label: '1H', desc: 'Swing สั้น', binance: '1h', kraken: 60 },
  { id: '4h', label: '4H', desc: 'Swing กลาง', binance: '4h', kraken: 240 },
  { id: '1d', label: '1D', desc: 'เทรนด์ใหญ่', binance: '1d', kraken: 1440 },
  { id: '1w', label: '1W', desc: 'รอบใหญ่', binance: '1w', kraken: 10080 }
];

const DEFAULT_RULES = {
  requireEma200: true,
  pullbackMin: 0.5,
  pullbackMax: 8.0,
  rsiBuyMin: 30,
  rsiBuyMax: 52,
  macdBuyMode: 'cross_or_rising', // cross_or_rising | fresh_cross | above_signal
  manualBuyUsd: null,
  rsiSellMin: 70,
  macdSellMode: 'bearish_cross', // bearish_cross | hist_falling | off
  tpPct: 2.5,
  slPct: 1.5,
  manualSellUsd: null,
  alertTf: '4h'
};

/* ==========================================================================
   Pure Technical Indicator & 3-Stage Hunter Engine (Testable in Node.js)
   ========================================================================== */

function calcEMA(values, period) {
  if (!Array.isArray(values) || values.length === 0) return [];
  const k = 2 / (period + 1);
  const out = new Array(values.length);
  out[0] = values[0];
  for (let i = 1; i < values.length; i++) {
    out[i] = values[i] * k + out[i - 1] * (1 - k);
  }
  return out;
}

function calcRSI(closes, period = 14) {
  const n = closes.length;
  const rsi = new Array(n).fill(50);
  if (n <= period) return rsi;

  let avgGain = 0;
  let avgLoss = 0;
  for (let i = 1; i <= period; i++) {
    const diff = closes[i] - closes[i - 1];
    if (diff >= 0) avgGain += diff;
    else avgLoss += -diff;
  }
  avgGain /= period;
  avgLoss /= period;

  rsi[period] = avgLoss === 0 ? 100 : 100 - 100 / (1 + avgGain / avgLoss);
  for (let i = period + 1; i < n; i++) {
    const diff = closes[i] - closes[i - 1];
    const gain = diff > 0 ? diff : 0;
    const loss = diff < 0 ? -diff : 0;
    avgGain = (avgGain * (period - 1) + gain) / period;
    avgLoss = (avgLoss * (period - 1) + loss) / period;
    rsi[i] = avgLoss === 0 ? 100 : 100 - 100 / (1 + avgGain / avgLoss);
  }
  return rsi;
}

function calcMACD(closes, fast = 12, slow = 26, signal = 9) {
  if (!closes || closes.length < 3) {
    const z = closes ? closes.map(() => 0) : [];
    return {
      macd: z,
      signal: z,
      hist: z,
      currMacd: 0,
      currSignal: 0,
      currHist: 0,
      aboveSignal: false,
      freshBullCross: false,
      freshBearCross: false,
      histRising: false,
      histFalling: false
    };
  }
  const emaFast = calcEMA(closes, fast);
  const emaSlow = calcEMA(closes, slow);
  const macd = emaFast.map((v, i) => v - emaSlow[i]);
  const sig = calcEMA(macd, signal);
  const hist = macd.map((v, i) => v - sig[i]);

  const last = closes.length - 1;
  const prev = last - 1;

  const currMacd = macd[last];
  const prevMacd = macd[prev];
  const currSignal = sig[last];
  const prevSignal = sig[prev];
  const currHist = hist[last];
  const prevHist = hist[prev];

  const aboveSignal = currMacd > currSignal;
  const freshBullCross = prevMacd <= prevSignal && currMacd > currSignal;
  const freshBearCross = prevMacd >= prevSignal && currMacd < currSignal;
  const histRising = currHist > prevHist && (aboveSignal || currMacd > prevMacd);
  const histFalling = currHist < prevHist;

  return {
    macd,
    signal: sig,
    hist,
    currMacd,
    currSignal,
    currHist,
    aboveSignal,
    freshBullCross,
    freshBearCross,
    histRising,
    histFalling
  };
}

function usdToThaiGoldBaht(usdOz, fxUsdThb, premiumThb = 0) {
  if (!usdOz || !fxUsdThb) return 0;
  return Math.round((usdOz * fxUsdThb * THAI_GOLD_FACTOR + premiumThb) / 50) * 50;
}

function analyzeGoldHunter(candles, rules = DEFAULT_RULES, position = null, fxUsdThb = 34.0) {
  if (!Array.isArray(candles) || candles.length < 30) {
    return null;
  }

  const closes = candles.map((c) => c.close);
  const highs = candles.map((c) => c.high);
  const lows = candles.map((c) => c.low);
  const lastIdx = candles.length - 1;
  const price = closes[lastIdx];

  const ema200Series = calcEMA(closes, 200);
  const ema50Series = calcEMA(closes, 50);
  const rsiSeries = calcRSI(closes, 14);
  const macdObj = calcMACD(closes, 12, 26, 9);

  const ema200 = ema200Series[lastIdx];
  const ema50 = ema50Series[lastIdx];
  const rsi = rsiSeries[lastIdx];

  // Pullback from recent 60-candle high
  const lookback = Math.min(60, candles.length);
  let recentHigh = -Infinity;
  let recentLow = Infinity;
  for (let i = candles.length - lookback; i < candles.length; i++) {
    if (highs[i] > recentHigh) recentHigh = highs[i];
    if (lows[i] < recentLow) recentLow = lows[i];
  }
  const pullbackPct = recentHigh > 0 ? ((recentHigh - price) / recentHigh) * 100 : 0;
  const distEma200Pct = ema200 > 0 ? ((price - ema200) / ema200) * 100 : 0;

  // Stage 1: Trend / EMA 200
  const stage1Pass = rules.requireEma200 ? price >= ema200 : true;
  const stage1Status = price >= ema200 ? 'pass' : rules.requireEma200 ? 'fail' : 'warn';

  // Stage 2: Pullback + RSI Pullback Zone
  const inPullbackZone = pullbackPct >= rules.pullbackMin && pullbackPct <= rules.pullbackMax;
  const inRsiBuyZone = rsi >= rules.rsiBuyMin && rsi <= rules.rsiBuyMax;
  const stage2Pass = inPullbackZone && inRsiBuyZone;
  const stage2Partial = inPullbackZone || inRsiBuyZone;
  const stage2Status = stage2Pass ? 'pass' : stage2Partial ? 'warn' : 'fail';

  // Stage 3: MACD Trigger
  let stage3Pass = false;
  let macdBuyLabel = 'รอตัดขึ้น';
  if (rules.macdBuyMode === 'fresh_cross') {
    stage3Pass = macdObj.freshBullCross;
    macdBuyLabel = macdObj.freshBullCross ? 'ลั่นไกตัดขึ้นใหม่!' : macdObj.aboveSignal ? 'ยืนเหนือ Signal แล้ว' : 'รอตัดขึ้น';
  } else if (rules.macdBuyMode === 'above_signal') {
    stage3Pass = macdObj.aboveSignal;
    macdBuyLabel = macdObj.aboveSignal ? 'ยืนเหนือ Signal' : 'อยู่ใต้ Signal';
  } else {
    // cross_or_rising
    stage3Pass = macdObj.freshBullCross || (macdObj.aboveSignal && macdObj.histRising) || (macdObj.histRising && macdObj.currHist < 0);
    if (macdObj.freshBullCross) macdBuyLabel = 'ลั่นไกตัดขึ้นใหม่!';
    else if (macdObj.aboveSignal && macdObj.histRising) macdBuyLabel = 'เหนือ Signal + แรงซื้อเพิ่ม';
    else if (macdObj.histRising) macdBuyLabel = 'Histogram งัดขึ้น (จ่อตัด)';
    else macdBuyLabel = 'รอจังหวะงัดขึ้น';
  }
  const stage3Status = stage3Pass ? 'pass' : macdObj.aboveSignal ? 'warn' : 'fail';

  // Manual Buy Target hit
  const manualBuyHit = Boolean(rules.manualBuyUsd && price <= rules.manualBuyUsd);

  // Hunter Score (0 - 100)
  let score = 0;
  // EMA 200 (30 pts)
  if (price >= ema200) {
    score += distEma200Pct <= 6 ? 30 : 22;
  } else if (distEma200Pct > -1.5) {
    score += 10;
  }
  // Pullback sweet spot (25 pts)
  if (inPullbackZone) score += 25;
  else if (pullbackPct > 0 && pullbackPct < rules.pullbackMin) score += 12;
  else if (pullbackPct > rules.pullbackMax && pullbackPct <= rules.pullbackMax * 1.5) score += 10;

  // RSI Pullback zone (20 pts)
  if (inRsiBuyZone) score += 20;
  else if (rsi < rules.rsiBuyMin && rsi >= 22) score += 14;
  else if (rsi > rules.rsiBuyMax && rsi <= 60) score += 10;

  // MACD Trigger (25 pts)
  if (macdObj.freshBullCross) score += 25;
  else if (stage3Pass) score += 20;
  else if (macdObj.aboveSignal) score += 12;
  score = Math.min(100, Math.round(score));

  // Sell / Exit Conditions
  const sellReasons = [];
  if (rsi >= rules.rsiSellMin) {
    sellReasons.push(`RSI(14) สูง ${rsi.toFixed(1)} (≥ ${rules.rsiSellMin} Overbought)`);
  }
  if (rules.macdSellMode === 'bearish_cross' && macdObj.freshBearCross) {
    sellReasons.push('MACD ตัดลงใต้ Signal (Bearish Cross)');
  } else if (rules.macdSellMode === 'hist_falling' && macdObj.histFalling && rsi >= rules.rsiSellMin - 5) {
    sellReasons.push('MACD อ่อนแรงร่วมกับ RSI สูง');
  }
  if (rules.manualSellUsd && price >= rules.manualSellUsd) {
    sellReasons.push(`ราคาถึงเป้าขายที่ตั้งไว้ ($${rules.manualSellUsd.toFixed(0)})`);
  }

  // Position-based TP / SL check
  let positionPnlPct = null;
  if (position && position.entryUsd > 0) {
    positionPnlPct = ((price - position.entryUsd) / position.entryUsd) * 100;
    if (positionPnlPct >= rules.tpPct) {
      sellReasons.push(`ถึงเป้ากำไร TP ไม้ที่ถือ (+${positionPnlPct.toFixed(2)}% ≥ +${rules.tpPct}%)`);
    } else if (positionPnlPct <= -rules.slPct) {
      sellReasons.push(`หลุดจุดตัดขาดทุน SL ไม้ที่ถือ (${positionPnlPct.toFixed(2)}% ≤ -${rules.slPct}%)`);
    }
  }

  // Overall Signal Determination
  const buyStagesPassed = (stage1Pass ? 1 : 0) + (stage2Pass ? 1 : 0) + (stage3Pass ? 1 : 0);
  let signal = 'NEUTRAL';
  let signalTitle = '⚪ รอดูทิศทาง (NEUTRAL)';
  let signalDesc = 'ยังไม่เข้าเกณฑ์ซื้อหรือขายที่ตั้งไว้ แนะนำรอราคาสร้างฐานหรือย่อตัวเข้าโซนก่อน';

  if (sellReasons.length > 0) {
    signal = 'SELL';
    signalTitle = '🔴 SELL / TAKE PROFIT SIGNAL';
    signalDesc = sellReasons.join(' • ');
  } else if ((stage1Pass && stage2Pass && stage3Pass) || manualBuyHit) {
    signal = 'BUY';
    signalTitle = '🟢 BUY SIGNAL — เข้าสูตร 3 ด่าน!';
    signalDesc = manualBuyHit
      ? `ราคาแตะเป้าซื้อที่ตั้งไว้ ($${rules.manualBuyUsd}) พร้อมพิจารณาทยอยเข้าซื้อ`
      : `ผ่านครบทั้ง 3 ด่าน (ดูทาง EMA200 • รอย่อ RSI ${rsi.toFixed(1)} • ลั่นไก MACD) พร้อมเข้าซื้อตามแผน`;
  } else if (stage1Pass && (stage2Pass || stage2Partial || stage3Pass)) {
    signal = 'WATCH';
    signalTitle = '🟡 WATCH — รอย่อ/รอลั่นไก';
    signalDesc = !stage2Pass
      ? `เทรนด์หลักยังเป็นขาขึ้น (เหนือ EMA200) รอราคาย่อตัวเข้าโซน RSI ${rules.rsiBuyMin}–${rules.rsiBuyMax}`
      : 'ราคาย่อเข้าโซนสวยแล้ว รอ MACD ลั่นไกงัดขึ้น/ตัดขึ้นเพื่อยืนยันเข้าซื้อ';
  } else if (!stage1Pass) {
    signal = 'NEUTRAL';
    signalTitle = '⚠️ ต่ำกว่า EMA 200 (ระวังขาลง)';
    signalDesc = `ราคาอยู่ต่ำกว่าเส้น EMA 200 (${distEma200Pct.toFixed(2)}%) สูตร 3 ด่านแนะนำรอให้กลับมายืนเหนือเส้นก่อน`;
  }

  // Auto Trade Plan (Entry, SL, TP1, TP2)
  const entryUsd = price;
  const pctSlUsd = entryUsd * (1 - rules.slPct / 100);
  const swingSlUsd = recentLow * 0.997;
  // Choose tighter sensible SL between configured % SL and swing low (never above entry)
  const slUsd = Math.min(entryUsd * 0.995, Math.max(pctSlUsd, Math.min(swingSlUsd, pctSlUsd * 1.02)));
  const riskUsd = Math.max(1, entryUsd - slUsd);
  const tp1Usd = entryUsd * (1 + rules.tpPct / 100);
  const tp2Usd = Math.max(tp1Usd * 1.015, recentHigh, entryUsd + riskUsd * 2.5);
  const rr = (tp1Usd - entryUsd) / riskUsd;

  return {
    price,
    ema200,
    ema50,
    rsi,
    pullbackPct,
    distEma200Pct,
    recentHigh,
    recentLow,
    ema200Series,
    ema50Series,
    rsiSeries,
    macdObj,
    score,
    signal,
    signalTitle,
    signalDesc,
    buyStagesPassed,
    stages: [
      {
        num: 1,
        name: 'ด่าน 1 • ดูทาง (EMA 200)',
        status: stage1Status,
        pass: stage1Pass,
        badge: price >= ema200 ? 'ผ่าน (ขาขึ้น)' : 'ต่ำกว่าเส้น',
        detail: `EMA 200 = $${ema200.toFixed(1)} (ห่าง ${distEma200Pct >= 0 ? '+' : ''}${distEma200Pct.toFixed(2)}%)`
      },
      {
        num: 2,
        name: 'ด่าน 2 • รอย่อ (Pullback + RSI)',
        status: stage2Status,
        pass: stage2Pass,
        badge: stage2Pass ? 'ผ่านโซนย่อ' : stage2Partial ? 'ใกล้เข้าโซน' : 'ยังไม่ย่อ',
        detail: `ย่อจาก High -${pullbackPct.toFixed(2)}% • RSI(14) = ${rsi.toFixed(1)}`
      },
      {
        num: 3,
        name: 'ด่าน 3 • ลั่นไก (MACD 12,26,9)',
        status: stage3Status,
        pass: stage3Pass,
        badge: stage3Pass ? 'ลั่นไก!' : 'รอสัญญาณ',
        detail: `${macdBuyLabel} (MACD ${macdObj.currMacd.toFixed(2)} / Sig ${macdObj.currSignal.toFixed(2)})`
      }
    ],
    sellReasons,
    positionPnlPct,
    plan: {
      entryUsd,
      slUsd,
      tp1Usd,
      tp2Usd,
      rr,
      entryThb: usdToThaiGoldBaht(entryUsd, fxUsdThb),
      slThb: usdToThaiGoldBaht(slUsd, fxUsdThb),
      tp1Thb: usdToThaiGoldBaht(tp1Usd, fxUsdThb),
      tp2Thb: usdToThaiGoldBaht(tp2Usd, fxUsdThb)
    }
  };
}

/* ==========================================================================
   Browser Application State & Live Data Fetchers
   ========================================================================== */

if (typeof window !== 'undefined' && typeof document !== 'undefined') {
  const STORAGE_KEYS = {
    rules: 'gold_hunter_rules_v1',
    position: 'gold_hunter_position_v1',
    appsScriptUrl: 'gold_hunter_gas_url_v1',
    alertLog: 'gold_hunter_log_v1',
    sound: 'gold_hunter_sound_v1',
    viewMode: 'gold_hunter_view_mode_v1'
  };

  const state = {
    activeTf: '4h',
    unit: 'USD', // USD | THB
    chartMode: 'hunter', // hunter | tv
    viewMode: localStorage.getItem(STORAGE_KEYS.viewMode) || (window.innerWidth <= 720 ? 'mobile' : 'desktop'),
    isFullscreen: false,
    showSubcharts: true,
    visibleCount: 55,
    panOffset: 0, // 0 = latest candle on right
    isDragging: false,
    dragStartX: 0,
    dragStartOffset: 0,
    pinchStartDist: 0,
    pinchStartCount: 55,
    fxUsdThb: 34.0,
    globalSource: 'Binance PAXG',
    thaiGold: null,
    candlesByTf: {},
    analysisByTf: {},
    rules: loadJson(STORAGE_KEYS.rules, { ...DEFAULT_RULES }),
    position: loadJson(STORAGE_KEYS.position, null),
    appsScriptUrl: localStorage.getItem(STORAGE_KEYS.appsScriptUrl) || DEFAULT_APPS_SCRIPT_URL,
    alertLog: loadJson(STORAGE_KEYS.alertLog, []),
    soundEnabled: localStorage.getItem(STORAGE_KEYS.sound) !== 'false',
    lastAlertSigByTf: {},
    hoverIdx: null,
    countdown: 30
  };

  function loadJson(key, fallback) {
    try {
      const raw = localStorage.getItem(key);
      return raw ? { ...fallback, ...JSON.parse(raw) } : fallback;
    } catch {
      return fallback;
    }
  }

  function saveJson(key, val) {
    try {
      localStorage.setItem(key, JSON.stringify(val));
    } catch {}
  }

  function fmtUsd(n, digits = 2) {
    if (n == null || Number.isNaN(n)) return '—';
    return '$' + Number(n).toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits });
  }

  function fmtThb(n) {
    if (n == null || Number.isNaN(n)) return '—';
    return '฿' + Math.round(Number(n)).toLocaleString('th-TH');
  }

  function fmtDisplayPrice(usdVal) {
    return state.unit === 'THB' ? fmtThb(usdToThaiGoldBaht(usdVal, state.fxUsdThb)) : fmtUsd(usdVal, 2);
  }

  function showToast(msg, type = 'info') {
    const container = document.getElementById('toastContainer');
    const el = document.createElement('div');
    el.className = `toast ${type}`;
    el.textContent = msg;
    container.appendChild(el);
    setTimeout(() => el.remove(), 3800);
  }

  function playAlertTone(isBuy) {
    if (!state.soundEnabled) return;
    try {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      const ctx = new AudioCtx();
      const notes = isBuy ? [523.25, 659.25, 783.99] : [659.25, 523.25, 440.0];
      notes.forEach((freq, i) => {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = 'sine';
        osc.frequency.value = freq;
        gain.gain.setValueAtTime(0.08, ctx.currentTime + i * 0.12);
        gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + i * 0.12 + 0.25);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(ctx.currentTime + i * 0.12);
        osc.stop(ctx.currentTime + i * 0.12 + 0.26);
      });
    } catch {}
  }

  /* ---- Data Fetching (Timeout-Protected + Thailand-Safe Multi-Source Fallback) ---- */

  async function fetchWithTimeout(url, timeoutMs = 5000) {
    const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timer = ctrl ? setTimeout(() => ctrl.abort(), timeoutMs) : null;
    try {
      return await fetch(url, ctrl ? { signal: ctrl.signal } : undefined);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  function mapBinanceRows(rows) {
    return rows.map((r) => ({
      time: Number(r[0]),
      open: parseFloat(r[1]),
      high: parseFloat(r[2]),
      low: parseFloat(r[3]),
      close: parseFloat(r[4]),
      volume: parseFloat(r[5])
    }));
  }

  async function fetchCandlesFromAppsScript(tfObj) {
    const url = `${state.appsScriptUrl}?action=intl_quote&symbol=GC=F&range=1y`;
    const res = await fetchWithTimeout(url, 10000);
    if (!res.ok) return null;
    const json = await res.json();
    const hist = Array.isArray(json.history) ? json.history : [];
    if (hist.length < 30) return null;

    // Build clean OHLC candles from COMEX GC=F daily/close series
    const candles = hist.map((pt, idx) => {
      const close = Number(pt.value);
      const prev = idx > 0 ? Number(hist[idx - 1].value) : close;
      const open = prev;
      const spread = Math.max(Math.abs(close - open) * 0.35, close * 0.0025);
      const high = Math.max(open, close) + spread;
      const low = Math.min(open, close) - spread;
      const ts = Date.parse(pt.date) || (Date.now() - (hist.length - idx) * 86400000);
      return { time: ts, open, high, low, close, volume: 0 };
    });

    // Append live latest price if newer
    if (json.price && Number(json.price) > 0) {
      const last = candles[candles.length - 1];
      const liveP = Number(json.price);
      if (Math.abs(liveP - last.close) > 0.01) {
        last.close = liveP;
        last.high = Math.max(last.high, liveP);
        last.low = Math.min(last.low, liveP);
      }
    }
    state.globalSource = `COMEX GC=F (Google Apps Script${tfObj.id !== '1d' ? ' • 1D' : ''})`;
    return candles.slice(-260);
  }

  async function fetchCandlesForTf(tfObj) {
    const errors = [];

    // 1. Binance Vision PAXGUSDT (global, CORS *)
    try {
      const res = await fetchWithTimeout(
        `https://data-api.binance.vision/api/v3/klines?symbol=PAXGUSDT&interval=${tfObj.binance}&limit=260`,
        4500
      );
      if (res.ok) {
        const rows = await res.json();
        if (Array.isArray(rows) && rows.length >= 30) {
          state.globalSource = 'Binance PAXG (Spot)';
          return mapBinanceRows(rows);
        }
      }
    } catch (e) { errors.push('binance.vision'); }

    // 2. Binance Main PAXGUSDT (often works directly in Thailand)
    try {
      const res = await fetchWithTimeout(
        `https://api.binance.com/api/v3/klines?symbol=PAXGUSDT&interval=${tfObj.binance}&limit=260`,
        4500
      );
      if (res.ok) {
        const rows = await res.json();
        if (Array.isArray(rows) && rows.length >= 30) {
          state.globalSource = 'Binance PAXG (Spot)';
          return mapBinanceRows(rows);
        }
      }
    } catch (e) { errors.push('binance.com'); }

    // 3. Coinbase Exchange PAXG-USD (US-regulated, CORS *, rarely blocked in TH)
    const cbGran = { '5m': 300, '15m': 900, '30m': 900, '1h': 3600, '4h': 21600, '1d': 86400, '1w': 86400 }[tfObj.id];
    if (cbGran) {
      try {
        const res = await fetchWithTimeout(
          `https://api.exchange.coinbase.com/products/PAXG-USD/candles?granularity=${cbGran}`,
          4500
        );
        if (res.ok) {
          const rows = await res.json();
          if (Array.isArray(rows) && rows.length >= 30) {
            state.globalSource = 'Coinbase PAXG/USD';
            // Coinbase returns [time_sec, low, high, open, close, vol] newest-first
            return rows
              .slice(0, 260)
              .reverse()
              .map((r) => ({
                time: Number(r[0]) * 1000,
                low: parseFloat(r[1]),
                high: parseFloat(r[2]),
                open: parseFloat(r[3]),
                close: parseFloat(r[4]),
                volume: parseFloat(r[5])
              }));
          }
        }
      } catch (e) { errors.push('coinbase'); }
    }

    // 4. Bitget PAXGUSDT (CORS *)
    const bgGran = { '5m': '5min', '15m': '15min', '30m': '30min', '1h': '1h', '4h': '4h', '1d': '1day', '1w': '1week' }[tfObj.id];
    if (bgGran) {
      try {
        const res = await fetchWithTimeout(
          `https://api.bitget.com/api/v2/spot/market/candles?symbol=PAXGUSDT&granularity=${bgGran}&limit=260`,
          4500
        );
        if (res.ok) {
          const json = await res.json();
          const rows = json && Array.isArray(json.data) ? json.data : [];
          if (rows.length >= 30) {
            state.globalSource = 'Bitget PAXG/USDT';
            return rows.map((r) => ({
              time: Number(r[0]),
              open: parseFloat(r[1]),
              high: parseFloat(r[2]),
              low: parseFloat(r[3]),
              close: parseFloat(r[4]),
              volume: parseFloat(r[5])
            }));
          }
        }
      } catch (e) { errors.push('bitget'); }
    }

    // 5. Kraken PAXGUSD
    try {
      const kRes = await fetchWithTimeout(
        `https://api.kraken.com/0/public/OHLC?pair=PAXGUSD&interval=${tfObj.kraken}`,
        4500
      );
      if (kRes.ok) {
        const kJson = await kRes.json();
        const pairKey = Object.keys(kJson.result || {}).find((k) => k !== 'last');
        const rows = (kJson.result && kJson.result[pairKey]) || [];
        if (rows.length >= 30) {
          state.globalSource = 'Kraken PAXG/USD';
          return rows.slice(-260).map((r) => ({
            time: Number(r[0]) * 1000,
            open: parseFloat(r[1]),
            high: parseFloat(r[2]),
            low: parseFloat(r[3]),
            close: parseFloat(r[4]),
            volume: parseFloat(r[6])
          }));
        }
      }
    } catch (e) { errors.push('kraken'); }

    // 6. Final Thailand-Safe Fallback: Google Apps Script Yahoo Finance COMEX GC=F (never blocked!)
    try {
      const gasCandles = await fetchCandlesFromAppsScript(tfObj);
      if (gasCandles && gasCandles.length >= 30) {
        return gasCandles;
      }
    } catch (e) { errors.push('apps-script'); }

    throw new Error(`ไม่สามารถดึงกราฟทองได้ (${errors.join(', ')})`);
  }

  async function fetchFxUsdThb() {
    try {
      const res = await fetchWithTimeout('https://api.frankfurter.dev/v1/latest?from=USD&to=THB', 4500);
      if (res.ok) {
        const json = await res.json();
        if (json.rates && json.rates.THB) {
          state.fxUsdThb = Number(json.rates.THB);
          return;
        }
      }
    } catch {}
    // Fallback via Apps Script
    try {
      const res = await fetchWithTimeout(`${state.appsScriptUrl}?action=fx_rates`, 6000);
      if (res.ok) {
        const json = await res.json();
        if (json.rates && json.rates.USD) {
          state.fxUsdThb = Number(json.rates.USD);
        }
      }
    } catch {}
  }

  async function fetchThaiGold() {
    try {
      const res = await fetchWithTimeout('https://api.chnwt.dev/thai-gold-api/latest', 5000);
      if (res.ok) {
        const json = await res.json();
        if (json.status === 'success' && json.response) {
          state.thaiGold = json.response;
        }
      }
    } catch {}
  }

  async function refreshAllData(showToastOnDone = false) {
    const statusText = document.getElementById('liveStatusText');
    statusText.textContent = 'กำลังอัปเดต...';

    try {
      // Load FX & Thai Gold in parallel WITHOUT blocking the primary chart candles!
      const metaPromise = Promise.all([fetchFxUsdThb(), fetchThaiGold()]).then(() => {
        renderPrices();
        if (state.candlesByTf[state.activeTf]) {
          state.analysisByTf[state.activeTf] = analyzeGoldHunter(
            state.candlesByTf[state.activeTf],
            state.rules,
            state.position,
            state.fxUsdThb
          );
          renderVerdictAndPlan();
          renderCharts();
          renderPositionSummary();
        }
      });

      const activeTfObj = TIMEFRAMES.find((t) => t.id === state.activeTf) || TIMEFRAMES[4];
      const activeCandles = await fetchCandlesForTf(activeTfObj);
      state.candlesByTf[activeTfObj.id] = activeCandles;
      state.analysisByTf[activeTfObj.id] = analyzeGoldHunter(
        activeCandles,
        state.rules,
        state.position,
        state.fxUsdThb
      );

      renderPrices();
      renderVerdictAndPlan();
      renderCharts();
      renderPositionSummary();

      await metaPromise;

      // Scan all other timeframes in background
      await Promise.all(
        TIMEFRAMES.filter((t) => t.id !== activeTfObj.id).map(async (tf) => {
          try {
            const c = await fetchCandlesForTf(tf);
            state.candlesByTf[tf.id] = c;
            state.analysisByTf[tf.id] = analyzeGoldHunter(c, state.rules, state.position, state.fxUsdThb);
          } catch {}
        })
      );

      renderMtfScanner();
      checkAndRecordLiveAlert(state.activeTf);

      const nowStr = new Date().toLocaleTimeString('th-TH', { hour12: false });
      statusText.textContent = `LIVE • ${nowStr}`;
      state.countdown = 30;
      if (showToastOnDone) showToast('อัปเดตราคาทองโลก & ทองไทยเรียบร้อย', 'success');
    } catch (err) {
      statusText.textContent = 'เชื่อมต่อขัดข้อง';
      const ohlcEl = document.getElementById('hoverOhlc');
      if (ohlcEl) ohlcEl.textContent = `⚠️ ${err.message} — กดปุ่ม ↻ รีเฟรช เพื่อลองใหม่`;
      showToast(`ดึงข้อมูลไม่สำเร็จ: ${err.message}`, 'error');
    }
  }

  /* ---- Rendering ---- */

  function renderPrices() {
    const candles = state.candlesByTf[state.activeTf] || state.candlesByTf['1h'] || [];
    const dailyCandles = state.candlesByTf['1d'];
    document.getElementById('globalSourceTag').textContent = state.globalSource;
    document.getElementById('fxUsdThb').textContent = `฿${state.fxUsdThb.toFixed(2)}`;

    if (candles.length > 0) {
      const latest = candles[candles.length - 1];
      const price = latest.close;
      let refOpen = candles[Math.max(0, candles.length - 2)].close;
      let high24 = latest.high;
      let low24 = latest.low;
      if (dailyCandles && dailyCandles.length >= 2) {
        refOpen = dailyCandles[dailyCandles.length - 2].close;
        high24 = dailyCandles[dailyCandles.length - 1].high;
        low24 = dailyCandles[dailyCandles.length - 1].low;
      } else {
        const recent = candles.slice(-24);
        high24 = Math.max(...recent.map((c) => c.high));
        low24 = Math.min(...recent.map((c) => c.low));
      }

      const diff = price - refOpen;
      const pct = refOpen > 0 ? (diff / refOpen) * 100 : 0;

      document.getElementById('xauPrice').textContent = fmtUsd(price, 2);
      const chEl = document.getElementById('xauChange');
      chEl.textContent = `${diff >= 0 ? '+' : ''}${diff.toFixed(2)} (${pct >= 0 ? '+' : ''}${pct.toFixed(2)}%)`;
      chEl.className = `price-change mono ${diff >= 0 ? 'up' : 'down'}`;

      document.getElementById('xauHigh').textContent = fmtUsd(high24, 2);
      document.getElementById('xauLow').textContent = fmtUsd(low24, 2);

      // Estimated Thai Gold from live Spot
      const estThai = usdToThaiGoldBaht(price, state.fxUsdThb);
      document.getElementById('thaiSpotEst').textContent = fmtThb(estThai);
    }

    if (state.thaiGold && state.thaiGold.price) {
      const p = state.thaiGold.price;
      document.getElementById('thaiUpdateRound').textContent =
        `${state.thaiGold.update_date || ''} ${state.thaiGold.update_time || ''}`.trim() || 'สมาคมค้าทองคำ';
      document.getElementById('thaiBarBuy').textContent = `฿${p.gold_bar?.buy || '—'}`;
      document.getElementById('thaiBarSell').textContent = `฿${p.gold_bar?.sell || '—'}`;
      document.getElementById('thaiOrnBuy').textContent = `฿${p.gold?.buy || '—'}`;
      document.getElementById('thaiOrnSell').textContent = `฿${p.gold?.sell || '—'}`;
    }
  }

  function renderMtfScanner() {
    const grid = document.getElementById('mtfGrid');
    grid.innerHTML = '';
    TIMEFRAMES.forEach((tf) => {
      const a = state.analysisByTf[tf.id];
      const card = document.createElement('button');
      card.type = 'button';
      card.className = `mtf-card ${tf.id === state.activeTf ? 'active' : ''}`;
      let sigClass = 'sig-neutral';
      let sigText = 'กำลังสแกน...';
      let metaText = tf.desc;
      if (a) {
        if (a.signal === 'BUY') { sigClass = 'sig-buy'; sigText = '🟢 BUY'; }
        else if (a.signal === 'SELL') { sigClass = 'sig-sell'; sigText = '🔴 SELL'; }
        else if (a.signal === 'WATCH') { sigClass = 'sig-watch'; sigText = '🟡 WATCH'; }
        else { sigClass = 'sig-neutral'; sigText = '⚪ WAIT'; }
        metaText = `RSI ${a.rsi.toFixed(0)} • ${a.score} คะแนน`;
      }
      card.innerHTML = `
        <div class="mtf-top">
          <span class="mono">${tf.label}</span>
          <span class="mtf-sig ${sigClass}">${sigText}</span>
        </div>
        <div class="mtf-meta">${metaText}</div>
      `;
      card.addEventListener('click', () => selectTimeframe(tf.id));
      grid.appendChild(card);
    });
  }

  function renderVerdictAndPlan() {
    const a = state.analysisByTf[state.activeTf];
    if (!a) return;

    const tfObj = TIMEFRAMES.find((t) => t.id === state.activeTf);
    document.getElementById('verdictTfLabel').textContent = tfObj ? `${tfObj.label} (${tfObj.desc})` : state.activeTf;
    document.getElementById('hunterScore').textContent = a.score;

    const badge = document.getElementById('verdictBadge');
    badge.textContent = a.signalTitle;
    badge.className = `verdict-badge ${a.signal === 'BUY' ? 'buy' : a.signal === 'SELL' ? 'sell' : a.signal === 'WATCH' ? 'watch' : ''}`;
    document.getElementById('verdictDesc').textContent = a.signalDesc;

    // 3 Stages
    const list = document.getElementById('stagesList');
    list.innerHTML = a.stages
      .map(
        (s) => `
        <div class="stage-item ${s.status}">
          <div>
            <div class="stage-title">${s.name}</div>
            <div class="stage-detail">${s.detail}</div>
          </div>
          <span class="stage-pill ${s.status}">${s.badge}</span>
        </div>`
      )
      .join('');

    // Sell Status
    const sellDetail = document.getElementById('sellStatusDetail');
    sellDetail.textContent =
      a.sellReasons.length > 0
        ? `เข้าเงื่อนไขขายแล้ว: ${a.sellReasons.join(' • ')}`
        : `ยังไม่เกิดสัญญาณขาย (RSI ปัจจุบัน ${a.rsi.toFixed(1)} / เกณฑ์ขาย ≥ ${state.rules.rsiSellMin})`;

    // Plan
    document.getElementById('planEntryUsd').textContent = fmtUsd(a.plan.entryUsd, 2);
    document.getElementById('planEntryThb').textContent = fmtThb(a.plan.entryThb);
    document.getElementById('planSlUsd').textContent = fmtUsd(a.plan.slUsd, 2);
    document.getElementById('planSlThb').textContent = fmtThb(a.plan.slThb);
    document.getElementById('planTp1Usd').textContent = fmtUsd(a.plan.tp1Usd, 2);
    document.getElementById('planTp1Thb').textContent = fmtThb(a.plan.tp1Thb);
    document.getElementById('planTp2Usd').textContent = fmtUsd(a.plan.tp2Usd, 2);
    document.getElementById('planTp2Thb').textContent = fmtThb(a.plan.tp2Thb);
    document.getElementById('planRR').textContent = `1 : ${a.plan.rr.toFixed(2)}`;

    // Subchart labels
    document.getElementById('lblRsiBuyZone').textContent = `${state.rules.rsiBuyMin}–${state.rules.rsiBuyMax}`;
    document.getElementById('lblRsiSellZone').textContent = `≥ ${state.rules.rsiSellMin}`;
    document.getElementById('currRsiVal').textContent = `RSI: ${a.rsi.toFixed(2)}`;
    document.getElementById('currMacdVal').textContent = `MACD: ${a.macdObj.currMacd.toFixed(2)} | Sig: ${a.macdObj.currSignal.toFixed(2)}`;
  }

  /* ---- Interactive HiDPI Canvas Charts (Pan + Zoom + ResizeObserver) ---- */

  function setupCanvas(canvas, customHeight = null) {
    const dpr = window.devicePixelRatio || 1;
    const parent = canvas.parentElement;
    const rawW = parent ? parent.clientWidth : canvas.getBoundingClientRect().width;
    const w = Math.max(240, Math.floor(rawW));
    const h = customHeight || parseInt(canvas.getAttribute('height'), 10) || 260;
    canvas.style.height = `${h}px`;
    canvas.width = w * dpr;
    canvas.height = h * dpr;
    const ctx = canvas.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    return { ctx, w, h };
  }

  function getVisibleWindow(candles) {
    const total = candles.length;
    const count = Math.max(18, Math.min(total, state.visibleCount));
    const maxOffset = Math.max(0, total - count);
    state.panOffset = Math.max(0, Math.min(maxOffset, Math.round(state.panOffset)));
    const endIdx = total - state.panOffset;
    const startIdx = Math.max(0, endIdx - count);
    return { startIdx, endIdx, count: endIdx - startIdx };
  }

  function updateZoomBadge(count) {
    const badge = document.getElementById('zoomStatusBadge');
    if (!badge) return;
    badge.textContent = state.panOffset > 0 ? `แสดง ${count} แท่ง (ย้อนหลัง -${state.panOffset})` : `แสดง ${count} แท่งล่าสุด`;
  }

  function updateOhlcReadout(absIdx) {
    const ohlcEl = document.getElementById('hoverOhlc');
    const candles = state.candlesByTf[state.activeTf];
    const a = state.analysisByTf[state.activeTf];
    if (!ohlcEl || !candles || !a || !candles.length) return;
    const idx = Math.max(0, Math.min(candles.length - 1, absIdx != null ? absIdx : candles.length - 1));
    const c = candles[idx];
    const dt = new Date(c.time).toLocaleString('th-TH', {
      day: '2-digit',
      month: 'short',
      hour: '2-digit',
      minute: '2-digit'
    });
    const cls = c.close >= c.open ? 'ohlc-up' : 'ohlc-down';
    ohlcEl.innerHTML = `
      <span class="ohlc-chip">🕒 <strong>${dt}</strong></span>
      <span class="ohlc-chip"><b>เปิด</b> ${fmtDisplayPrice(c.open)}</span>
      <span class="ohlc-chip"><b>สูง</b> <span class="ohlc-up">${fmtDisplayPrice(c.high)}</span></span>
      <span class="ohlc-chip"><b>ต่ำ</b> <span class="ohlc-down">${fmtDisplayPrice(c.low)}</span></span>
      <span class="ohlc-chip"><b>ปิด</b> <strong class="${cls}">${fmtDisplayPrice(c.close)}</strong></span>
      <span class="ohlc-chip"><b>EMA200</b> <span class="ohlc-gold">${fmtDisplayPrice(a.ema200Series[idx])}</span></span>
      <span class="ohlc-chip"><b>RSI</b> ${a.rsiSeries[idx].toFixed(1)}</span>
    `;
  }

  function renderCharts() {
    if (state.chartMode === 'tv') {
      renderTradingViewWidget();
      return;
    }
    const candles = state.candlesByTf[state.activeTf];
    const a = state.analysisByTf[state.activeTf];
    if (!candles || !a) return;

    const { startIdx, endIdx, count: visibleCount } = getVisibleWindow(candles);
    updateZoomBadge(visibleCount);
    const slice = candles.slice(startIdx, endIdx);
    const ema200Slice = a.ema200Series.slice(startIdx, endIdx);
    const ema50Slice = a.ema50Series.slice(startIdx, endIdx);
    const rsiSlice = a.rsiSeries.slice(startIdx, endIdx);
    const macdSlice = a.macdObj.macd.slice(startIdx, endIdx);
    const sigSlice = a.macdObj.signal.slice(startIdx, endIdx);
    const histSlice = a.macdObj.hist.slice(startIdx, endIdx);

    if (state.hoverIdx == null) {
      updateOhlcReadout(endIdx - 1);
    }

    const conv = (v) => (state.unit === 'THB' ? usdToThaiGoldBaht(v, state.fxUsdThb) : v);

    // 1. Price Candlestick Chart
    const priceCanvas = document.getElementById('priceChart');
    const priceH = state.isFullscreen
      ? Math.max(240, window.innerHeight - (state.showSubcharts ? 450 : 210))
      : state.viewMode === 'mobile'
        ? 310
        : 380;
    const { ctx, w, h } = setupCanvas(priceCanvas, priceH);
    const rightPad = w < 420 ? 58 : 70;
    const pad = { top: 18, right: rightPad, bottom: 24, left: 8 };
    const plotW = Math.max(100, w - pad.left - pad.right);
    const plotH = h - pad.top - pad.bottom;

    const allPrices = [];
    slice.forEach((c, i) => {
      allPrices.push(conv(c.high), conv(c.low), conv(ema200Slice[i]), conv(ema50Slice[i]));
    });
    if (state.panOffset === 0) {
      allPrices.push(conv(a.plan.tp1Usd), conv(a.plan.slUsd));
      if (state.rules.manualBuyUsd) allPrices.push(conv(state.rules.manualBuyUsd));
      if (state.rules.manualSellUsd) allPrices.push(conv(state.rules.manualSellUsd));
    }

    let minP = Math.min(...allPrices);
    let maxP = Math.max(...allPrices);
    const rangeP = Math.max(1, maxP - minP);
    minP -= rangeP * 0.06;
    maxP += rangeP * 0.06;

    const yOf = (val) => pad.top + ((maxP - val) / (maxP - minP)) * plotH;
    const stepX = plotW / Math.max(1, visibleCount);
    const xOf = (i) => pad.left + i * stepX + stepX / 2;

    ctx.clearRect(0, 0, w, h);

    // Gridlines & Y-axis labels
    ctx.strokeStyle = 'rgba(255,255,255,0.06)';
    ctx.fillStyle = '#8b95a5';
    ctx.font = `${w < 420 ? 10 : 11}px "JetBrains Mono", monospace`;
    ctx.textAlign = 'left';
    for (let g = 0; g <= 4; g++) {
      const y = pad.top + (plotH / 4) * g;
      const val = maxP - ((maxP - minP) / 4) * g;
      ctx.beginPath();
      ctx.moveTo(pad.left, y);
      ctx.lineTo(w - pad.right, y);
      ctx.stroke();
      const lbl = state.unit === 'THB' ? Math.round(val).toLocaleString('th-TH') : val.toFixed(1);
      ctx.fillText(lbl, w - pad.right + 5, y + 4);
    }

    // Horizontal Plan Lines (TP1 / SL / Manual Buy/Sell)
    const drawHLine = (usdVal, color, label) => {
      if (!usdVal) return;
      const y = yOf(conv(usdVal));
      if (y < pad.top || y > h - pad.bottom) return;
      ctx.save();
      ctx.setLineDash([5, 4]);
      ctx.strokeStyle = color;
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.moveTo(pad.left, y);
      ctx.lineTo(w - pad.right, y);
      ctx.stroke();
      ctx.fillStyle = color;
      ctx.font = '10px "JetBrains Mono", monospace';
      ctx.fillText(label, pad.left + 6, y - 4);
      ctx.restore();
    };
    drawHLine(a.plan.tp1Usd, '#10b981', `TP1 ${fmtDisplayPrice(a.plan.tp1Usd)}`);
    drawHLine(a.plan.slUsd, '#ef4444', `SL ${fmtDisplayPrice(a.plan.slUsd)}`);
    if (state.rules.manualBuyUsd) drawHLine(state.rules.manualBuyUsd, '#ffd166', `BUY ${fmtDisplayPrice(state.rules.manualBuyUsd)}`);
    if (state.rules.manualSellUsd) drawHLine(state.rules.manualSellUsd, '#fb7185', `SELL ${fmtDisplayPrice(state.rules.manualSellUsd)}`);

    // Candlesticks
    const bodyW = Math.max(2, stepX * 0.64);
    slice.forEach((c, i) => {
      const x = xOf(i);
      const o = yOf(conv(c.open));
      const cl = yOf(conv(c.close));
      const hi = yOf(conv(c.high));
      const lo = yOf(conv(c.low));
      const isUp = c.close >= c.open;
      const color = isUp ? '#10b981' : '#ef4444';

      ctx.strokeStyle = color;
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.moveTo(x, hi);
      ctx.lineTo(x, lo);
      ctx.stroke();

      ctx.fillStyle = color;
      const top = Math.min(o, cl);
      const bh = Math.max(1.5, Math.abs(cl - o));
      ctx.fillRect(x - bodyW / 2, top, bodyW, bh);
    });

    // EMA 200 & EMA 50 lines
    const drawLine = (arr, color, width) => {
      ctx.strokeStyle = color;
      ctx.lineWidth = width;
      ctx.beginPath();
      arr.forEach((v, i) => {
        const x = xOf(i);
        const y = yOf(conv(v));
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      });
      ctx.stroke();
    };
    drawLine(ema50Slice, '#38bdf8', 1.4);
    drawLine(ema200Slice, '#f5b731', 2.0);

    // X-axis time ticks
    ctx.fillStyle = '#667085';
    ctx.font = '10px "JetBrains Mono", monospace';
    ctx.textAlign = 'center';
    const tickCount = w < 420 ? 3 : 5;
    for (let t = 0; t < tickCount; t++) {
      const idx = Math.min(slice.length - 1, Math.floor((t / Math.max(1, tickCount - 1)) * (slice.length - 1)));
      const c = slice[idx];
      if (!c) continue;
      const d = new Date(c.time);
      const lbl = `${String(d.getDate()).padStart(2, '0')}/${String(d.getMonth() + 1).padStart(2, '0')} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
      ctx.fillText(lbl, Math.max(pad.left + 32, Math.min(w - pad.right - 32, xOf(idx))), h - 6);
    }

    // Live Current Price Line + Right-Axis Pill
    const currY = yOf(conv(a.price));
    if (currY >= pad.top && currY <= h - pad.bottom) {
      ctx.save();
      ctx.setLineDash([3, 3]);
      ctx.strokeStyle = 'rgba(255, 209, 102, 0.7)';
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.moveTo(pad.left, currY);
      ctx.lineTo(w - pad.right, currY);
      ctx.stroke();
      ctx.setLineDash([]);

      const pillText = state.unit === 'THB'
        ? Math.round(conv(a.price)).toLocaleString('th-TH')
        : conv(a.price).toFixed(1);
      ctx.fillStyle = '#f5b731';
      ctx.fillRect(w - pad.right + 2, currY - 9, rightPad - 4, 18);
      ctx.fillStyle = '#090b10';
      ctx.font = `bold ${w < 420 ? 9.5 : 10.5}px "JetBrains Mono", monospace`;
      ctx.textAlign = 'left';
      ctx.fillText(pillText, w - pad.right + 5, currY + 4);
      ctx.restore();
    }

    // Hover crosshair
    if (state.hoverIdx != null && state.hoverIdx >= 0 && state.hoverIdx < slice.length) {
      const hx = xOf(state.hoverIdx);
      ctx.save();
      ctx.strokeStyle = 'rgba(255, 209, 102, 0.5)';
      ctx.setLineDash([3, 3]);
      ctx.beginPath();
      ctx.moveTo(hx, pad.top);
      ctx.lineTo(hx, h - pad.bottom);
      ctx.stroke();
      ctx.restore();
    }

    // 2. RSI Chart
    const rsiCanvas = document.getElementById('rsiChart');
    const rCtxObj = setupCanvas(rsiCanvas);
    const rCtx = rCtxObj.ctx;
    const rw = rCtxObj.w;
    const rh = rCtxObj.h;
    const rPad = { top: 8, right: rightPad, bottom: 10, left: 8 };
    const rPlotH = rh - rPad.top - rPad.bottom;
    const rY = (v) => rPad.top + ((100 - v) / 100) * rPlotH;

    rCtx.clearRect(0, 0, rw, rh);
    rCtx.fillStyle = 'rgba(16, 185, 129, 0.12)';
    rCtx.fillRect(
      rPad.left,
      rY(state.rules.rsiBuyMax),
      rw - rPad.left - rPad.right,
      rY(state.rules.rsiBuyMin) - rY(state.rules.rsiBuyMax)
    );
    rCtx.fillStyle = 'rgba(239, 68, 68, 0.12)';
    rCtx.fillRect(rPad.left, rY(100), rw - rPad.left - rPad.right, rY(state.rules.rsiSellMin) - rY(100));

    [state.rules.rsiSellMin, 50, state.rules.rsiBuyMin].forEach((lvl) => {
      const y = rY(lvl);
      rCtx.strokeStyle = 'rgba(255,255,255,0.1)';
      rCtx.beginPath();
      rCtx.moveTo(rPad.left, y);
      rCtx.lineTo(rw - rPad.right, y);
      rCtx.stroke();
      rCtx.fillStyle = '#8b95a5';
      rCtx.font = '10px "JetBrains Mono", monospace';
      rCtx.textAlign = 'left';
      rCtx.fillText(String(lvl), rw - rPad.right + 5, y + 3);
    });

    rCtx.strokeStyle = '#c084fc';
    rCtx.lineWidth = 1.7;
    rCtx.beginPath();
    rsiSlice.forEach((v, i) => {
      const x = xOf(i);
      const y = rY(v);
      if (i === 0) rCtx.moveTo(x, y);
      else rCtx.lineTo(x, y);
    });
    rCtx.stroke();

    // 3. MACD Chart
    const macdCanvas = document.getElementById('macdChart');
    const mCtxObj = setupCanvas(macdCanvas);
    const mCtx = mCtxObj.ctx;
    const mw = mCtxObj.w;
    const mh = mCtxObj.h;
    const mPad = { top: 10, right: rightPad, bottom: 10, left: 8 };
    const mPlotH = mh - mPad.top - mPad.bottom;
    const maxAbsM = Math.max(
      0.5,
      ...macdSlice.map(Math.abs),
      ...sigSlice.map(Math.abs),
      ...histSlice.map(Math.abs)
    );
    const mY = (v) => mPad.top + ((maxAbsM - v) / (2 * maxAbsM)) * mPlotH;

    mCtx.clearRect(0, 0, mw, mh);
    const zeroY = mY(0);
    mCtx.strokeStyle = 'rgba(255,255,255,0.12)';
    mCtx.beginPath();
    mCtx.moveTo(mPad.left, zeroY);
    mCtx.lineTo(mw - mPad.right, zeroY);
    mCtx.stroke();

    histSlice.forEach((v, i) => {
      const x = xOf(i);
      const y = mY(v);
      mCtx.fillStyle = v >= 0 ? 'rgba(16, 185, 129, 0.55)' : 'rgba(239, 68, 68, 0.55)';
      mCtx.fillRect(x - bodyW / 2, Math.min(y, zeroY), bodyW, Math.max(1, Math.abs(y - zeroY)));
    });

    const drawMLine = (arr, color) => {
      mCtx.strokeStyle = color;
      mCtx.lineWidth = 1.5;
      mCtx.beginPath();
      arr.forEach((v, i) => {
        const x = xOf(i);
        const y = mY(v);
        if (i === 0) mCtx.moveTo(x, y);
        else mCtx.lineTo(x, y);
      });
      mCtx.stroke();
    };
    drawMLine(macdSlice, '#38bdf8');
    drawMLine(sigSlice, '#f59e0b');
  }

  function renderTradingViewWidget() {
    const mount = document.getElementById('tvWidgetMount');
    if (!mount) return;
    const tvIntervals = { '5m': '5', '15m': '15', '30m': '30', '1h': '60', '4h': '240', '1d': 'D', '1w': 'W' };
    const interval = tvIntervals[state.activeTf] || '240';
    const key = `OANDA:XAUUSD_${interval}`;
    if (mount.dataset.tvKey === key) return;
    mount.dataset.tvKey = key;

    const config = {
      autosize: true,
      symbol: 'OANDA:XAUUSD',
      interval,
      timezone: 'Asia/Bangkok',
      theme: 'dark',
      style: '1',
      locale: 'th_TH',
      allow_symbol_change: true,
      studies: ['STD;EMA', 'STD;RSI', 'STD;MACD'],
      support_host: 'https://www.tradingview.com'
    };
    mount.innerHTML = '';
    const wrapper = document.createElement('div');
    wrapper.className = 'tradingview-widget-container';
    wrapper.style.height = '100%';
    wrapper.style.width = '100%';
    const inner = document.createElement('div');
    inner.className = 'tradingview-widget-container__widget';
    inner.style.height = '100%';
    inner.style.width = '100%';
    const script = document.createElement('script');
    script.type = 'text/javascript';
    script.async = true;
    script.src = 'https://s3.tradingview.com/external-embedding/embed-widget-advanced-chart.js';
    script.textContent = JSON.stringify(config);
    wrapper.appendChild(inner);
    wrapper.appendChild(script);
    mount.appendChild(wrapper);
  }

  function zoomChart(factor) {
    const candles = state.candlesByTf[state.activeTf];
    if (!candles) return;
    state.visibleCount = Math.max(20, Math.min(candles.length, Math.round(state.visibleCount * factor)));
    state.hoverIdx = null;
    renderCharts();
  }

  function panChart(deltaCandles) {
    const candles = state.candlesByTf[state.activeTf];
    if (!candles) return;
    state.panOffset += deltaCandles;
    state.hoverIdx = null;
    renderCharts();
  }

  function resetChartView() {
    state.visibleCount = 55;
    state.panOffset = 0;
    state.hoverIdx = null;
    renderCharts();
  }

  function bindChartInteractions() {
    const canvas = document.getElementById('priceChart');
    const wrap = document.getElementById('priceChartWrap');

    const inspectAt = (clientX) => {
      const candles = state.candlesByTf[state.activeTf];
      if (!candles || !candles.length) return;
      const rect = canvas.getBoundingClientRect();
      const { startIdx, count } = getVisibleWindow(candles);
      const rightPad = rect.width < 420 ? 58 : 70;
      const plotW = Math.max(100, rect.width - rightPad - 8);
      const relX = clientX - rect.left - 8;
      const idx = Math.max(0, Math.min(count - 1, Math.floor((relX / plotW) * count)));
      state.hoverIdx = idx;
      updateOhlcReadout(startIdx + idx);
      renderCharts();
    };

    const touchDist = (t1, t2) => Math.hypot(t1.clientX - t2.clientX, t1.clientY - t2.clientY);

    // Mouse Drag (Pan) & Hover (Crosshair)
    canvas.addEventListener('mousedown', (e) => {
      state.isDragging = true;
      state.dragStartX = e.clientX;
      state.dragStartOffset = state.panOffset;
    });
    window.addEventListener('mouseup', () => {
      state.isDragging = false;
    });
    canvas.addEventListener('mousemove', (e) => {
      if (state.isDragging) {
        const rect = canvas.getBoundingClientRect();
        const pxPerBar = Math.max(3, (rect.width - 70) / state.visibleCount);
        const dx = e.clientX - state.dragStartX;
        state.panOffset = state.dragStartOffset + Math.round(dx / pxPerBar);
        state.hoverIdx = null;
        renderCharts();
      } else {
        inspectAt(e.clientX);
      }
    });
    canvas.addEventListener('mouseleave', () => {
      if (!state.isDragging) {
        state.hoverIdx = null;
        renderCharts();
      }
    });

    // Mouse Wheel Zoom
    canvas.addEventListener(
      'wheel',
      (e) => {
        e.preventDefault();
        zoomChart(e.deltaY > 0 ? 1.18 : 0.84);
      },
      { passive: false }
    );

    // Touch: 2-Finger Pinch-to-Zoom + 1-Finger Pan & Tap Inspect
    canvas.addEventListener(
      'touchstart',
      (e) => {
        if (e.touches.length === 2) {
          state.isDragging = false;
          state.pinchStartDist = touchDist(e.touches[0], e.touches[1]);
          state.pinchStartCount = state.visibleCount;
        } else if (e.touches.length === 1) {
          state.pinchStartDist = 0;
          state.isDragging = true;
          state.dragStartX = e.touches[0].clientX;
          state.dragStartOffset = state.panOffset;
          inspectAt(e.touches[0].clientX);
        }
      },
      { passive: true }
    );
    canvas.addEventListener(
      'touchmove',
      (e) => {
        if (e.touches.length === 2 && state.pinchStartDist > 10) {
          e.preventDefault();
          const candles = state.candlesByTf[state.activeTf];
          if (!candles) return;
          const dist = touchDist(e.touches[0], e.touches[1]);
          const scale = state.pinchStartDist / Math.max(10, dist);
          state.visibleCount = Math.max(18, Math.min(candles.length, Math.round(state.pinchStartCount * scale)));
          state.hoverIdx = null;
          renderCharts();
        } else if (state.isDragging && e.touches.length === 1) {
          const rect = canvas.getBoundingClientRect();
          const pxPerBar = Math.max(3, (rect.width - 60) / state.visibleCount);
          const dx = e.touches[0].clientX - state.dragStartX;
          if (Math.abs(dx) > 6) {
            state.panOffset = state.dragStartOffset + Math.round(dx / pxPerBar);
            state.hoverIdx = null;
            renderCharts();
          } else {
            inspectAt(e.touches[0].clientX);
          }
        }
      },
      { passive: false }
    );
    canvas.addEventListener('touchend', () => {
      state.isDragging = false;
      state.pinchStartDist = 0;
    });

    // ResizeObserver ensures canvases always fit container on window resize or Mobile/Desktop/Fullscreen switch
    if (typeof ResizeObserver !== 'undefined' && wrap) {
      const ro = new ResizeObserver(() => {
        window.requestAnimationFrame(() => renderCharts());
      });
      ro.observe(wrap);
    }
  }

  /* ---- Alerts & Position Tracking ---- */

  function addAlertLog(type, title, detail) {
    const entry = {
      id: Date.now(),
      type,
      title,
      detail,
      time: new Date().toLocaleTimeString('th-TH', { hour12: false })
    };
    state.alertLog = [entry, ...state.alertLog].slice(0, 30);
    saveJson(STORAGE_KEYS.alertLog, state.alertLog);
    renderAlertLog();
  }

  function renderAlertLog() {
    const list = document.getElementById('alertLogList');
    if (!state.alertLog.length) {
      list.innerHTML = '<div class="empty-log">ยังไม่มีประวัติแจ้งเตือนในเซสชันนี้</div>';
      return;
    }
    list.innerHTML = state.alertLog
      .map(
        (item) => `
        <div class="log-item ${item.type}">
          <div class="log-head">
            <span>${item.title}</span>
            <span class="log-time mono">${item.time}</span>
          </div>
          <div>${item.detail}</div>
        </div>`
      )
      .join('');
  }

  function checkAndRecordLiveAlert(tfId) {
    const a = state.analysisByTf[tfId];
    if (!a) return;
    if (a.signal !== 'BUY' && a.signal !== 'SELL') return;

    const sigKey = `${tfId}_${a.signal}_${Math.round(a.price / 2)}`;
    if (state.lastAlertSigByTf[tfId] === sigKey) return;
    state.lastAlertSigByTf[tfId] = sigKey;

    const title = a.signal === 'BUY' ? `🟢 BUY GOLD (${tfId.toUpperCase()})` : `🔴 SELL GOLD (${tfId.toUpperCase()})`;
    const detail = `${fmtUsd(a.price, 2)} (~${fmtThb(a.plan.entryThb)}) • ${a.signalDesc}`;
    addAlertLog(a.signal.toLowerCase(), title, detail);
    playAlertTone(a.signal === 'BUY');
    showToast(`${title}: ${fmtUsd(a.price, 2)}`, a.signal === 'BUY' ? 'success' : 'error');

    if ('Notification' in window && Notification.permission === 'granted') {
      new Notification(title, { body: detail, icon: './icon.svg' });
    }
  }

  function renderPositionSummary() {
    const box = document.getElementById('positionSummary');
    const a = state.analysisByTf[state.activeTf];
    if (!state.position || !state.position.entryUsd) {
      box.textContent = 'ยังไม่ได้บันทึกไม้ที่ถืออยู่ — กรอกราคาทุนด้านบนเพื่อเริ่มติดตาม TP/SL อัตโนมัติ';
      return;
    }
    const entryUsd = state.position.entryUsd;
    const currUsd = a ? a.price : entryUsd;
    const pnlPct = ((currUsd - entryUsd) / entryUsd) * 100;
    const tpUsd = entryUsd * (1 + state.rules.tpPct / 100);
    const slUsd = entryUsd * (1 - state.rules.slPct / 100);
    const cls = pnlPct >= 0 ? 'pos-pnl-up' : 'pos-pnl-down';
    box.innerHTML = `
      ต้นทุน: <strong class="mono">${fmtUsd(entryUsd, 2)}</strong> (${fmtThb(usdToThaiGoldBaht(entryUsd, state.fxUsdThb))})<br/>
      กำไร/ขาดทุนปัจจุบัน: <span class="mono ${cls}">${pnlPct >= 0 ? '+' : ''}${pnlPct.toFixed(2)}%</span><br/>
      เป้าขาย TP: <strong class="mono">${fmtUsd(tpUsd, 2)}</strong> • จุดคัต SL: <strong class="mono">${fmtUsd(slUsd, 2)}</strong>
    `;
  }

  /* ---- Google Apps Script & LINE OA Integration ---- */

  async function postAppsScript(payload) {
    const url = state.appsScriptUrl.trim();
    if (!url) throw new Error('กรุณาระบุ Google Apps Script Web App URL ก่อน');
    // Omit Content-Type header to avoid CORS OPTIONS preflight on Google Apps Script
    const res = await fetch(url, {
      method: 'POST',
      body: JSON.stringify(payload)
    });
    const text = await res.text();
    try {
      return JSON.parse(text);
    } catch {
      return { status: res.ok ? 'ok' : 'error', raw: text };
    }
  }

  async function pushSignalToLine() {
    const a = state.analysisByTf[state.activeTf];
    if (!a) return showToast('ยังไม่มีข้อมูลสัญญาณสำหรับส่ง', 'error');

    const thaiSell = state.thaiGold?.price?.gold_bar?.sell || fmtThb(a.plan.entryThb);
    const message = [
      `🏆 GOLD HUNTER ALERT (${state.activeTf.toUpperCase()})`,
      `${a.signalTitle} (Score ${a.score}/100)`,
      `━━━━━━━━━━━━━━━━━━`,
      `🌍 ทองโลก XAU/USD: ${fmtUsd(a.price, 2)}`,
      `🇹🇭 ทองแท่งไทย 96.5%: ${thaiSell} บาท`,
      `📊 EMA200: ${fmtUsd(a.ema200, 1)} | RSI(14): ${a.rsi.toFixed(1)}`,
      `━━━━━━━━━━━━━━━━━━`,
      `🎯 แผนเทรดอัตโนมัติ:`,
      `• Entry: ${fmtUsd(a.plan.entryUsd, 2)} (${fmtThb(a.plan.entryThb)})`,
      `• Stop Loss: ${fmtUsd(a.plan.slUsd, 2)} (${fmtThb(a.plan.slThb)})`,
      `• Take Profit 1: ${fmtUsd(a.plan.tp1Usd, 2)} (${fmtThb(a.plan.tp1Thb)})`,
      `• Take Profit 2: ${fmtUsd(a.plan.tp2Usd, 2)} (${fmtThb(a.plan.tp2Thb)})`,
      `📝 ${a.signalDesc}`
    ].join('\n');

    try {
      const json = await postAppsScript({ action: 'gold_push_signal', message });
      if (json.status === 'success' || json.ok) {
        showToast('ส่งสัญญาณทองคำเข้า LINE OA เรียบร้อย!', 'success');
        addAlertLog(a.signal === 'SELL' ? 'sell' : 'buy', '💬 ส่งเข้า LINE OA แล้ว', `${a.signalTitle} @ ${fmtUsd(a.price, 2)}`);
      } else {
        // Fallback info if user is still on legacy stock-alert-pwa v2.1 script
        showToast(
          'Apps Script เดิมยังไม่มี action gold_push_signal — แนะนำวาง GoldHunterAlert.gs หรือใช้ปุ่มส่งเข้า Watchlist',
          'error'
        );
      }
    } catch (err) {
      showToast(`ส่ง LINE OA ไม่สำเร็จ: ${err.message}`, 'error');
    }
  }

  async function syncPlanToWatchlist() {
    const a = state.analysisByTf[state.activeTf];
    if (!a) return;
    try {
      const payload = {
        action: 'add',
        symbol: 'GC=F',
        type: 'ETF',
        name: `Gold Hunter (${state.activeTf.toUpperCase()})`,
        currentPrice: Number(a.price.toFixed(2)),
        buyTarget: Number((state.rules.manualBuyUsd || a.plan.entryUsd * 0.995).toFixed(2)),
        sellTarget: Number((state.rules.manualSellUsd || a.plan.tp1Usd).toFixed(2))
      };
      const json = await postAppsScript(payload);
      showToast(`ส่งแผนทองคำเข้า Google Sheet Watchlist เรียบร้อย (${json.id || 'OK'})`, 'success');
    } catch (err) {
      showToast(`ส่งเข้า Watchlist ไม่สำเร็จ: ${err.message}`, 'error');
    }
  }

  async function syncRulesToCloud() {
    try {
      const json = await postAppsScript({
        action: 'gold_save_config',
        rules: state.rules,
        position: state.position
      });
      if (json.status === 'success' || json.ok) {
        showToast('ซิงก์หลักการซื้อ-ขายไปยัง LINE OA 24 ชม. เรียบร้อย!', 'success');
      } else {
        showToast('บันทึกในเครื่องแล้ว (หากต้องการซิงก์ 24 ชม. ให้ Deploy GoldHunterAlert.gs ในหน้าตั้งค่า LINE OA)', 'info');
      }
    } catch (err) {
      showToast(`ซิงก์ไม่สำเร็จ: ${err.message}`, 'error');
    }
  }

  /* ---- UI Event Wiring ---- */

  function selectTimeframe(tfId) {
    state.activeTf = tfId;
    state.panOffset = 0;
    state.hoverIdx = null;
    document.querySelectorAll('.tf-tab').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.tf === tfId);
    });
    if (state.candlesByTf[tfId]) {
      renderVerdictAndPlan();
      renderCharts();
      renderMtfScanner();
      renderPositionSummary();
    } else {
      refreshAllData(false);
    }
  }

  function applyViewMode(mode) {
    state.viewMode = mode === 'mobile' ? 'mobile' : 'desktop';
    localStorage.setItem(STORAGE_KEYS.viewMode, state.viewMode);
    document.body.classList.toggle('view-mobile', state.viewMode === 'mobile');
    document.body.classList.toggle('view-desktop', state.viewMode === 'desktop');

    const btn = document.getElementById('btnViewMode');
    const icon = document.getElementById('viewModeIcon');
    const label = document.getElementById('viewModeLabel');
    if (btn && icon && label) {
      const isMob = state.viewMode === 'mobile';
      btn.classList.toggle('is-mobile-active', isMob);
      icon.textContent = isMob ? '💻' : '📱';
      label.textContent = isMob ? 'สลับโหมดคอม' : 'โหมดมือถือ';
    }
    window.requestAnimationFrame(() => renderCharts());
  }

  function setChartMode(mode) {
    state.chartMode = mode === 'tv' ? 'tv' : 'hunter';
    const isTv = state.chartMode === 'tv';
    document.getElementById('btnChartHunter').classList.toggle('active', !isTv);
    document.getElementById('btnChartTV').classList.toggle('active', isTv);
    document.getElementById('hunterChartContainer').hidden = isTv;
    document.getElementById('tvChartContainer').hidden = !isTv;
    document.getElementById('zoomControls').style.display = isTv ? 'none' : 'inline-flex';
    renderCharts();
  }

  function populateRulesForm() {
    const r = state.rules;
    document.getElementById('cfgRequireEma200').checked = Boolean(r.requireEma200);
    document.getElementById('cfgPullbackMin').value = r.pullbackMin;
    document.getElementById('cfgPullbackMax').value = r.pullbackMax;
    document.getElementById('cfgRsiBuyMin').value = r.rsiBuyMin;
    document.getElementById('cfgRsiBuyMax').value = r.rsiBuyMax;
    document.getElementById('cfgMacdBuyMode').value = r.macdBuyMode;
    document.getElementById('cfgManualBuyUsd').value = r.manualBuyUsd || '';
    document.getElementById('cfgRsiSellMin').value = r.rsiSellMin;
    document.getElementById('cfgMacdSellMode').value = r.macdSellMode;
    document.getElementById('cfgTpPct').value = r.tpPct;
    document.getElementById('cfgSlPct').value = r.slPct;
    document.getElementById('cfgManualSellUsd').value = r.manualSellUsd || '';
    document.getElementById('cfgAlertTf').value = r.alertTf || '4h';

    if (state.position) {
      document.getElementById('posEntryUsd').value = state.position.entryUsd || '';
      document.getElementById('posEntryThb').value = state.position.entryThb || '';
    }
  }

  function readRulesFromForm() {
    const num = (id, fb) => {
      const v = parseFloat(document.getElementById(id).value);
      return Number.isFinite(v) ? v : fb;
    };
    const optNum = (id) => {
      const v = parseFloat(document.getElementById(id).value);
      return Number.isFinite(v) && v > 0 ? v : null;
    };
    state.rules = {
      requireEma200: document.getElementById('cfgRequireEma200').checked,
      pullbackMin: num('cfgPullbackMin', 0.5),
      pullbackMax: num('cfgPullbackMax', 8.0),
      rsiBuyMin: num('cfgRsiBuyMin', 30),
      rsiBuyMax: num('cfgRsiBuyMax', 52),
      macdBuyMode: document.getElementById('cfgMacdBuyMode').value,
      manualBuyUsd: optNum('cfgManualBuyUsd'),
      rsiSellMin: num('cfgRsiSellMin', 70),
      macdSellMode: document.getElementById('cfgMacdSellMode').value,
      tpPct: num('cfgTpPct', 2.5),
      slPct: num('cfgSlPct', 1.5),
      manualSellUsd: optNum('cfgManualSellUsd'),
      alertTf: document.getElementById('cfgAlertTf').value
    };
    saveJson(STORAGE_KEYS.rules, state.rules);

    // Re-analyze all cached timeframes immediately
    Object.keys(state.candlesByTf).forEach((tfId) => {
      state.analysisByTf[tfId] = analyzeGoldHunter(
        state.candlesByTf[tfId],
        state.rules,
        state.position,
        state.fxUsdThb
      );
    });
    renderVerdictAndPlan();
    renderCharts();
    renderMtfScanner();
    renderPositionSummary();
  }

  function buildGasSnippet() {
    return `// GoldHunterAlert.gs — ระบบแจ้งเตือนทองคำ 3 ด่าน 24 ชม. ผ่าน LINE OA
// ใส่ Token ของคุณเองใน Google Apps Script (ห้ามแชร์ Token ขึ้น GitHub)
const LINE_CHANNEL_ACCESS_TOKEN = ''; // <-- ใส่ Channel Access Token
const LINE_USER_ID = '';              // <-- ใส่ LINE User ID ของคุณ

// ดูไฟล์ฉบับเต็มพร้อมคำสั่ง setupGoldHunterTrigger() ได้ใน apps-script/GoldHunterAlert.gs
// 1. คัดลอกไฟล์ apps-script/GoldHunterAlert.gs ทั้งหมดไปวางใน Apps Script
// 2. กด Run ฟังก์ชัน setupGoldHunterTrigger() 1 ครั้ง (เช็กทุก 5 นาที 24 ชม.)
// 3. Deploy > New deployment > Web app (Execute as: Me, Access: Anyone)`;
  }

  function init() {
    applyViewMode(state.viewMode);
    populateRulesForm();
    renderAlertLog();
    bindChartInteractions();

    // Mobile / Desktop View Mode toggle
    document.getElementById('btnViewMode').addEventListener('click', () => {
      const next = state.viewMode === 'mobile' ? 'desktop' : 'mobile';
      applyViewMode(next);
      showToast(next === 'mobile' ? 'สลับเป็นโหมดมือถือแล้ว 📱' : 'สลับเป็นโหมดคอมพิวเตอร์แล้ว 💻', 'info');
    });

    // Chart Mode toggle (Hunter 3-Stage vs TradingView)
    document.getElementById('btnChartHunter').addEventListener('click', () => setChartMode('hunter'));
    document.getElementById('btnChartTV').addEventListener('click', () => setChartMode('tv'));

    // Fullscreen Chart toggle
    const toggleFullscreen = (forceState = null) => {
      state.isFullscreen = forceState != null ? forceState : !state.isFullscreen;
      const panel = document.getElementById('secChart');
      const icon = document.getElementById('fullscreenIcon');
      const label = document.getElementById('fullscreenLabel');
      panel.classList.toggle('is-fullscreen', state.isFullscreen);
      document.body.style.overflow = state.isFullscreen ? 'hidden' : '';
      if (icon && label) {
        icon.textContent = state.isFullscreen ? '✕' : '⛶';
        label.textContent = state.isFullscreen ? 'ย่อกลับ' : 'ขยายเต็มจอ';
      }
      window.requestAnimationFrame(() => renderCharts());
    };
    document.getElementById('btnFullscreenChart').addEventListener('click', () => toggleFullscreen());
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && state.isFullscreen) toggleFullscreen(false);
    });

    // RSI / MACD subcharts visibility toggle
    const chkSub = document.getElementById('chkShowSubcharts');
    if (chkSub) {
      chkSub.addEventListener('change', () => {
        state.showSubcharts = chkSub.checked;
        document.getElementById('subchartsContainer').hidden = !state.showSubcharts;
        window.requestAnimationFrame(() => renderCharts());
      });
    }

    // Chart Pan & Zoom buttons
    document.getElementById('btnZoomIn').addEventListener('click', () => zoomChart(0.72));
    document.getElementById('btnZoomOut').addEventListener('click', () => zoomChart(1.38));
    document.getElementById('btnPanLeft').addEventListener('click', () => panChart(12));
    document.getElementById('btnPanRight').addEventListener('click', () => panChart(-12));
    document.getElementById('btnZoomReset').addEventListener('click', () => resetChartView());

    // Timeframe buttons
    document.querySelectorAll('.tf-tab').forEach((btn) => {
      btn.addEventListener('click', () => selectTimeframe(btn.dataset.tf));
    });

    // Unit toggle (USD / THB)
    document.querySelectorAll('.unit-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.unit = btn.dataset.unit;
        document.querySelectorAll('.unit-btn').forEach((b) => b.classList.toggle('active', b === btn));
        renderCharts();
      });
    });

    // Sound toggle
    const updateSoundBtn = () => {
      document.getElementById('soundIcon').textContent = state.soundEnabled ? '🔔' : '🔕';
    };
    updateSoundBtn();
    document.getElementById('btnSoundToggle').addEventListener('click', () => {
      state.soundEnabled = !state.soundEnabled;
      localStorage.setItem(STORAGE_KEYS.sound, String(state.soundEnabled));
      updateSoundBtn();
      if (state.soundEnabled && 'Notification' in window && Notification.permission === 'default') {
        Notification.requestPermission();
      }
      showToast(state.soundEnabled ? 'เปิดเสียงเตือนบนหน้าเว็บแล้ว' : 'ปิดเสียงเตือนแล้ว', 'info');
    });

    document.getElementById('btnRefresh').addEventListener('click', () => refreshAllData(true));
    document.getElementById('btnPushLineNow').addEventListener('click', pushSignalToLine);
    document.getElementById('btnSyncWatchlist').addEventListener('click', syncPlanToWatchlist);

    // Rules Form
    document.getElementById('rulesForm').addEventListener('submit', (e) => {
      e.preventDefault();
      readRulesFromForm();
      showToast('บันทึกหลักการซื้อ-ขายและคำนวณกราฟใหม่แล้ว', 'success');
    });
    document.getElementById('btnResetRules').addEventListener('click', () => {
      state.rules = { ...DEFAULT_RULES };
      saveJson(STORAGE_KEYS.rules, state.rules);
      populateRulesForm();
      readRulesFromForm();
      showToast('คืนค่ามาตรฐานสูตร 3 ด่านแล้ว', 'info');
    });
    document.getElementById('btnSyncRulesToCloud').addEventListener('click', () => {
      readRulesFromForm();
      syncRulesToCloud();
    });

    // Position Tracker
    document.getElementById('btnSavePosition').addEventListener('click', () => {
      const usdIn = parseFloat(document.getElementById('posEntryUsd').value);
      const thbIn = parseFloat(document.getElementById('posEntryThb').value);
      let entryUsd = Number.isFinite(usdIn) && usdIn > 0 ? usdIn : 0;
      let entryThb = Number.isFinite(thbIn) && thbIn > 0 ? thbIn : 0;
      if (!entryUsd && entryThb) {
        entryUsd = entryThb / (state.fxUsdThb * THAI_GOLD_FACTOR);
      } else if (entryUsd && !entryThb) {
        entryThb = usdToThaiGoldBaht(entryUsd, state.fxUsdThb);
      }
      if (!entryUsd) return showToast('กรุณากรอกราคาทุน (USD หรือ บาท)', 'error');
      state.position = { entryUsd, entryThb };
      saveJson(STORAGE_KEYS.position, state.position);
      readRulesFromForm();
      showToast('บันทึกไม้ที่ถือเรียบร้อย ระบบจะเตือนเมื่อถึง TP/SL', 'success');
    });

    document.getElementById('btnClearPosition').addEventListener('click', () => {
      state.position = null;
      localStorage.removeItem(STORAGE_KEYS.position);
      document.getElementById('posEntryUsd').value = '';
      document.getElementById('posEntryThb').value = '';
      readRulesFromForm();
      showToast('ล้างข้อมูลไม้ที่ถือแล้ว', 'info');
    });

    document.getElementById('btnClearLog').addEventListener('click', () => {
      state.alertLog = [];
      saveJson(STORAGE_KEYS.alertLog, []);
      renderAlertLog();
    });

    // LINE OA Modal
    const modal = document.getElementById('lineModal');
    const urlInput = document.getElementById('cfgAppsScriptUrl');
    const statusBox = document.getElementById('appsScriptStatusBox');
    const gasBox = document.getElementById('gasCodePreview');

    // Load full GoldHunterAlert.gs if hosted together, else fallback snippet
    fetch('./apps-script/GoldHunterAlert.gs')
      .then((r) => (r.ok ? r.text() : buildGasSnippet()))
      .then((code) => { gasBox.value = code; })
      .catch(() => { gasBox.value = buildGasSnippet(); });

    document.getElementById('btnOpenLineModal').addEventListener('click', () => {
      urlInput.value = state.appsScriptUrl;
      modal.hidden = false;
    });
    document.getElementById('btnCloseLineModal').addEventListener('click', () => { modal.hidden = true; });
    modal.addEventListener('click', (e) => { if (e.target === modal) modal.hidden = true; });

    document.getElementById('btnSaveAppsScript').addEventListener('click', () => {
      state.appsScriptUrl = urlInput.value.trim() || DEFAULT_APPS_SCRIPT_URL;
      localStorage.setItem(STORAGE_KEYS.appsScriptUrl, state.appsScriptUrl);
      showToast('บันทึก Apps Script URL แล้ว', 'success');
    });

    document.getElementById('btnTestAppsScript').addEventListener('click', async () => {
      statusBox.hidden = false;
      statusBox.className = 'status-box';
      statusBox.textContent = 'กำลังทดสอบเชื่อมต่อ...';
      try {
        const res = await fetch(urlInput.value.trim() || state.appsScriptUrl);
        const json = await res.json();
        statusBox.className = 'status-box ok';
        statusBox.textContent = `✅ เชื่อมต่อสำเร็จ! (v${json.version || '2.x'}) • LINE OA: ${json.lineConfigured ? 'พร้อมใช้งาน' : 'ยังไม่ตั้งค่า Token'}`;
      } catch (err) {
        statusBox.className = 'status-box err';
        statusBox.textContent = `❌ เชื่อมต่อไม่สำเร็จ: ${err.message}`;
      }
    });

    document.getElementById('btnTestLinePush').addEventListener('click', async () => {
      statusBox.hidden = false;
      statusBox.className = 'status-box';
      statusBox.textContent = 'กำลังส่งข้อความทดสอบเข้า LINE OA...';
      try {
        state.appsScriptUrl = urlInput.value.trim() || state.appsScriptUrl;
        const json = await postAppsScript({ action: 'test_line' });
        statusBox.className = 'status-box ok';
        statusBox.textContent = `✅ ส่งข้อความทดสอบเข้า LINE OA แล้ว! (${json.message || 'OK'})`;
      } catch (err) {
        statusBox.className = 'status-box err';
        statusBox.textContent = `❌ ส่งทดสอบไม่สำเร็จ: ${err.message}`;
      }
    });

    document.getElementById('btnCopyGasCode').addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(gasBox.value);
        showToast('คัดลอกโค้ด GoldHunterAlert.gs แล้ว', 'success');
      } catch {
        gasBox.select();
        document.execCommand('copy');
        showToast('คัดลอกโค้ดแล้ว', 'success');
      }
    });

    window.addEventListener('resize', () => renderCharts());

    // Service Worker registration
    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.register('./sw.js').catch(() => {});
    }

    // Initial load + auto-refresh every 30s
    refreshAllData(false);
    setInterval(() => {
      state.countdown -= 1;
      if (state.countdown <= 0) {
        refreshAllData(false);
      }
    }, 1000);
    // PWA Install App (1-tap on Android Chrome/Edge, visual guide on iPhone Safari)
    let deferredInstallPrompt = null;
    const installBtn = document.getElementById('btnInstallApp');
    const installModal = document.getElementById('installModal');
    const isStandalone = window.matchMedia('(display-mode: standalone)').matches || window.navigator.standalone === true;
    if (isStandalone && installBtn) {
      installBtn.style.display = 'none';
    }
    window.addEventListener('beforeinstallprompt', (e) => {
      e.preventDefault();
      deferredInstallPrompt = e;
      if (installBtn) installBtn.style.display = 'inline-flex';
    });
    window.addEventListener('appinstalled', () => {
      deferredInstallPrompt = null;
      if (installBtn) installBtn.style.display = 'none';
      showToast('ติดตั้งแอป Gold Hunter ลงมือถือเรียบร้อย! 🎉', 'success');
    });
    if (installBtn) {
      installBtn.addEventListener('click', async () => {
        if (deferredInstallPrompt) {
          deferredInstallPrompt.prompt();
          const choice = await deferredInstallPrompt.userChoice;
          if (choice.outcome === 'accepted') {
            deferredInstallPrompt = null;
          }
        } else if (installModal) {
          installModal.hidden = false;
        }
      });
    }
    const btnCloseInstall = document.getElementById('btnCloseInstallModal');
    if (btnCloseInstall && installModal) {
      btnCloseInstall.addEventListener('click', () => { installModal.hidden = true; });
      installModal.addEventListener('click', (e) => { if (e.target === installModal) installModal.hidden = true; });
    }
  }

  document.addEventListener('DOMContentLoaded', init);
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    DEFAULT_RULES,
    THAI_GOLD_FACTOR,
    calcEMA,
    calcRSI,
    calcMACD,
    usdToThaiGoldBaht,
    analyzeGoldHunter
  };
}
