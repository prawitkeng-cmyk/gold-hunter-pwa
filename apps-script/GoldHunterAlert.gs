/**
 * GoldHunterAlert.gs — ระบบแจ้งเตือนเทรดทองคำ 3 ด่าน 24 ชม. ผ่าน LINE OA
 * (รองรับทั้งทองคำโลก XAU/USD และทองคำแท่งไทย 96.5%)
 *
 * วิธีติดตั้ง:
 * 1. เปิด Google Sheet > ส่วนขยาย (Extensions) > Apps Script
 * 2. วางโค้ดนี้ แล้วกรอก LINE_CHANNEL_ACCESS_TOKEN และ LINE_USER_ID ของคุณด้านล่าง
 *    (ห้ามนำ Token ไปวางหรือ commit ขึ้น GitHub Public Repo เด็ดขาด)
 * 3. กดเลือกฟังก์ชัน setupGoldHunterTrigger แล้วกด Run 1 ครั้ง (ตั้งเช็กทุก 5 นาที 24 ชม.)
 * 4. กด Deploy > New deployment > Web app (Execute as: Me, Who has access: Anyone)
 * 5. คัดลอก Web App URL ไปวางในหน้าเว็บ Gold Hunter > ปุ่ม "💬 LINE OA / ตั้งค่า"
 */

const LINE_CHANNEL_ACCESS_TOKEN = ''; // <-- ใส่ LINE Channel Access Token ของคุณที่นี่
const LINE_USER_ID = '';              // <-- ใส่ LINE User ID ของคุณที่นี่

const GOLD_VERSION = '1.0-gold-hunter';
const THAI_GOLD_FACTOR = 0.472955;

const DEFAULT_GOLD_RULES = {
  requireEma200: true,
  pullbackMin: 0.5,
  pullbackMax: 8.0,
  rsiBuyMin: 30,
  rsiBuyMax: 52,
  macdBuyMode: 'cross_or_rising',
  manualBuyUsd: null,
  rsiSellMin: 70,
  macdSellMode: 'bearish_cross',
  tpPct: 2.5,
  slPct: 1.5,
  manualSellUsd: null,
  alertTf: '4h'
};

function doGet(e) {
  const action = (e && e.parameter && e.parameter.action) || '';
  if (action === 'test_line') {
    const res = pushLineMessage_('🏆 ทดสอบจาก Gold Hunter 24/7\nเชื่อมต่อ LINE OA สำเร็จพร้อมแจ้งเตือนทองคำ!');
    return jsonResponse_({ status: res.ok ? 'success' : 'error', message: res.message });
  }
  if (action === 'check_gold_now') {
    const result = checkGoldHunterAndNotify(true);
    return jsonResponse_({ status: 'success', result: result });
  }
  return jsonResponse_({
    status: 'ok',
    version: GOLD_VERSION,
    lineConfigured: Boolean(LINE_CHANNEL_ACCESS_TOKEN && LINE_USER_ID),
    rules: getSavedRules_(),
    position: getSavedPosition_()
  });
}

function doPost(e) {
  try {
    const body = JSON.parse((e && e.postData && e.postData.contents) || '{}');
    const action = body.action || '';

    if (action === 'test_line') {
      const res = pushLineMessage_('🏆 ทดสอบจาก Gold Hunter PWA\nระบบแจ้งเตือน LINE OA พร้อมใช้งาน 24 ชม.!');
      return jsonResponse_({ status: res.ok ? 'success' : 'error', ok: res.ok, message: res.message });
    }

    if (action === 'gold_push_signal') {
      const msg = String(body.message || '').trim();
      if (!msg) return jsonResponse_({ status: 'error', message: 'Empty message' });
      const res = pushLineMessage_(msg);
      return jsonResponse_({ status: res.ok ? 'success' : 'error', ok: res.ok, message: res.message });
    }

    if (action === 'gold_save_config') {
      const props = PropertiesService.getScriptProperties();
      if (body.rules) {
        props.setProperty('GOLD_RULES', JSON.stringify(body.rules));
      }
      if (body.position) {
        props.setProperty('GOLD_POSITION', JSON.stringify(body.position));
      } else {
        props.deleteProperty('GOLD_POSITION');
      }
      return jsonResponse_({ status: 'success', ok: true, message: 'Saved Gold Hunter config for 24/7 trigger' });
    }

    if (action === 'check_gold_now') {
      const result = checkGoldHunterAndNotify(Boolean(body.force));
      return jsonResponse_({ status: 'success', ok: true, result: result });
    }

    return jsonResponse_({ status: 'error', message: 'Unknown action: ' + action });
  } catch (err) {
    return jsonResponse_({ status: 'error', message: String(err) });
  }
}

/**
 * รันฟังก์ชันนี้ 1 ครั้งเพื่อสร้าง Trigger เช็กกราฟทองคำอัตโนมัติทุก 5 นาทีตลอด 24 ชม.
 */
function setupGoldHunterTrigger() {
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (t.getHandlerFunction() === 'checkGoldHunterAndNotify') {
      ScriptApp.deleteTrigger(t);
    }
  });
  ScriptApp.newTrigger('checkGoldHunterAndNotify')
    .timeBased()
    .everyMinutes(5)
    .create();
  Logger.log('สร้าง Trigger checkGoldHunterAndNotify ทุก 5 นาทีเรียบร้อย');
}

/**
 * ฟังก์ชันหลักที่ Trigger เรียกทุก 5 นาที: ดึงแท่งเทียนทองโลก + ทองไทย คำนวณสูตร 3 ด่าน และแจ้งเตือน LINE OA
 */
function checkGoldHunterAndNotify(forceSend) {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(15000)) {
    return { skipped: 'locked' };
  }
  try {
    const rules = getSavedRules_();
    const position = getSavedPosition_();
    const tf = rules.alertTf || '4h';

    const candles = fetchGoldCandles_(tf);
    if (!candles || candles.length < 30) {
      return { error: 'Not enough candles' };
    }

    const fx = fetchUsdThb_();
    const thaiGold = fetchThaiGold_();
    const analysis = analyzeGold3Stage_(candles, rules, position, fx);

    if (analysis.signal !== 'BUY' && analysis.signal !== 'SELL' && !forceSend) {
      return { signal: analysis.signal, price: analysis.price, notified: false };
    }

    const props = PropertiesService.getScriptProperties();
    const lastCandleTime = candles[candles.length - 1].time;
    const dedupeKey = tf + '_' + analysis.signal + '_' + lastCandleTime;
    const prevKey = props.getProperty('GOLD_LAST_ALERT_KEY') || '';

    if (!forceSend && prevKey === dedupeKey) {
      return { signal: analysis.signal, price: analysis.price, notified: false, reason: 'already_notified_candle' };
    }

    const thaiSellText = (thaiGold && thaiGold.price && thaiGold.price.gold_bar && thaiGold.price.gold_bar.sell)
      ? thaiGold.price.gold_bar.sell + ' บาท'
      : '฿' + analysis.plan.entryThb.toLocaleString('en-US');

    const msg = [
      '🏆 GOLD HUNTER 24/7 (' + tf.toUpperCase() + ')',
      analysis.signalTitle + ' (Score ' + analysis.score + '/100)',
      '━━━━━━━━━━━━━━━━━━',
      '🌍 ทองโลก XAU/USD: $' + analysis.price.toFixed(2),
      '🇹🇭 ทองแท่งไทย 96.5%: ' + thaiSellText,
      '📊 EMA200: $' + analysis.ema200.toFixed(1) + ' | RSI(14): ' + analysis.rsi.toFixed(1),
      '━━━━━━━━━━━━━━━━━━',
      '🎯 แผนเทรด:',
      '• Entry: $' + analysis.plan.entryUsd.toFixed(2) + ' (~฿' + analysis.plan.entryThb.toLocaleString('en-US') + ')',
      '• SL: $' + analysis.plan.slUsd.toFixed(2) + ' (~฿' + analysis.plan.slThb.toLocaleString('en-US') + ')',
      '• TP1: $' + analysis.plan.tp1Usd.toFixed(2) + ' (~฿' + analysis.plan.tp1Thb.toLocaleString('en-US') + ')',
      '📝 ' + analysis.signalDesc
    ].join('\n');

    const pushRes = pushLineMessage_(msg);
    if (pushRes.ok) {
      props.setProperty('GOLD_LAST_ALERT_KEY', dedupeKey);
    }
    return { signal: analysis.signal, price: analysis.price, notified: pushRes.ok, lineStatus: pushRes.message };
  } finally {
    lock.releaseLock();
  }
}

/* ---- Market Data Helpers ---- */

function fetchGoldCandles_(tf) {
  const url = 'https://data-api.binance.vision/api/v3/klines?symbol=PAXGUSDT&interval=' + encodeURIComponent(tf) + '&limit=260';
  const res = UrlFetchApp.fetch(url, { muteHttpExceptions: true });
  if (res.getResponseCode() !== 200) return [];
  const rows = JSON.parse(res.getContentText());
  return rows.map(function (r) {
    return {
      time: r[0],
      open: parseFloat(r[1]),
      high: parseFloat(r[2]),
      low: parseFloat(r[3]),
      close: parseFloat(r[4])
    };
  });
}

function fetchUsdThb_() {
  try {
    const res = UrlFetchApp.fetch('https://api.frankfurter.dev/v1/latest?from=USD&to=THB', { muteHttpExceptions: true });
    if (res.getResponseCode() === 200) {
      const json = JSON.parse(res.getContentText());
      if (json.rates && json.rates.THB) return Number(json.rates.THB);
    }
  } catch (e) {}
  return 34.0;
}

function fetchThaiGold_() {
  try {
    const res = UrlFetchApp.fetch('https://api.chnwt.dev/thai-gold-api/latest', { muteHttpExceptions: true });
    if (res.getResponseCode() === 200) {
      const json = JSON.parse(res.getContentText());
      if (json.status === 'success') return json.response;
    }
  } catch (e) {}
  return null;
}

/* ---- 3-Stage Indicator Engine ---- */

function calcEma_(values, period) {
  const k = 2 / (period + 1);
  const out = [values[0]];
  for (var i = 1; i < values.length; i++) {
    out.push(values[i] * k + out[i - 1] * (1 - k));
  }
  return out;
}

function calcRsi_(closes, period) {
  var avgGain = 0, avgLoss = 0;
  for (var i = 1; i <= period; i++) {
    var diff = closes[i] - closes[i - 1];
    if (diff >= 0) avgGain += diff; else avgLoss += -diff;
  }
  avgGain /= period;
  avgLoss /= period;
  var rsi = avgLoss === 0 ? 100 : 100 - 100 / (1 + avgGain / avgLoss);
  for (var j = period + 1; j < closes.length; j++) {
    var d = closes[j] - closes[j - 1];
    avgGain = (avgGain * (period - 1) + (d > 0 ? d : 0)) / period;
    avgLoss = (avgLoss * (period - 1) + (d < 0 ? -d : 0)) / period;
    rsi = avgLoss === 0 ? 100 : 100 - 100 / (1 + avgGain / avgLoss);
  }
  return rsi;
}

function analyzeGold3Stage_(candles, rules, position, fx) {
  const closes = candles.map(function (c) { return c.close; });
  const last = closes.length - 1;
  const price = closes[last];

  const ema200 = calcEma_(closes, 200)[last];
  const rsi = calcRsi_(closes, 14);

  const ema12 = calcEma_(closes, 12);
  const ema26 = calcEma_(closes, 26);
  const macd = ema12.map(function (v, i) { return v - ema26[i]; });
  const sig = calcEma_(macd, 9);
  const hist = macd.map(function (v, i) { return v - sig[i]; });

  const aboveSignal = macd[last] > sig[last];
  const freshBullCross = macd[last - 1] <= sig[last - 1] && macd[last] > sig[last];
  const freshBearCross = macd[last - 1] >= sig[last - 1] && macd[last] < sig[last];
  const histRising = hist[last] > hist[last - 1] && (aboveSignal || macd[last] > macd[last - 1]);
  const histFalling = hist[last] < hist[last - 1];

  var recentHigh = 0;
  var recentLow = 1e9;
  for (var i = Math.max(0, candles.length - 60); i < candles.length; i++) {
    if (candles[i].high > recentHigh) recentHigh = candles[i].high;
    if (candles[i].low < recentLow) recentLow = candles[i].low;
  }
  const pullbackPct = recentHigh > 0 ? ((recentHigh - price) / recentHigh) * 100 : 0;

  const s1 = rules.requireEma200 ? price >= ema200 : true;
  const s2 = pullbackPct >= rules.pullbackMin && pullbackPct <= rules.pullbackMax && rsi >= rules.rsiBuyMin && rsi <= rules.rsiBuyMax;
  var s3 = false;
  if (rules.macdBuyMode === 'fresh_cross') s3 = freshBullCross;
  else if (rules.macdBuyMode === 'above_signal') s3 = aboveSignal;
  else s3 = freshBullCross || (aboveSignal && histRising) || (histRising && hist[last] < 0);

  const manualBuyHit = Boolean(rules.manualBuyUsd && price <= rules.manualBuyUsd);

  const sellReasons = [];
  if (rsi >= rules.rsiSellMin) sellReasons.push('RSI ' + rsi.toFixed(1) + ' Overbought');
  if (rules.macdSellMode === 'bearish_cross' && freshBearCross) sellReasons.push('MACD ตัดลงใต้ Signal');
  if (rules.macdSellMode === 'hist_falling' && histFalling && rsi >= rules.rsiSellMin - 5) sellReasons.push('MACD อ่อนแรง');
  if (rules.manualSellUsd && price >= rules.manualSellUsd) sellReasons.push('ถึงเป้าขาย $' + rules.manualSellUsd);
  if (position && position.entryUsd > 0) {
    const pnl = ((price - position.entryUsd) / position.entryUsd) * 100;
    if (pnl >= rules.tpPct) sellReasons.push('ถึงเป้ากำไร TP (+' + pnl.toFixed(2) + '%)');
    if (pnl <= -rules.slPct) sellReasons.push('หลุดจุดคัต SL (' + pnl.toFixed(2) + '%)');
  }

  var signal = 'NEUTRAL';
  var signalTitle = '⚪ รอจังหวะ';
  var signalDesc = 'ยังไม่ครบเงื่อนไข';
  if (sellReasons.length > 0) {
    signal = 'SELL';
    signalTitle = '🔴 SELL / TAKE PROFIT SIGNAL';
    signalDesc = sellReasons.join(' • ');
  } else if ((s1 && s2 && s3) || manualBuyHit) {
    signal = 'BUY';
    signalTitle = '🟢 BUY SIGNAL — เข้าสูตร 3 ด่าน!';
    signalDesc = manualBuyHit ? 'ราคาถึงเป้าซื้อที่ตั้งไว้' : 'ผ่านครบ 3 ด่าน (EMA200 + ย่อตัว/RSI + MACD ลั่นไก)';
  }

  const score = (s1 ? 35 : 0) + (s2 ? 35 : 0) + (s3 ? 30 : 0);
  const slUsd = price * (1 - rules.slPct / 100);
  const tp1Usd = price * (1 + rules.tpPct / 100);
  const toThb = function (u) { return Math.round((u * fx * THAI_GOLD_FACTOR) / 50) * 50; };

  return {
    price: price,
    ema200: ema200,
    rsi: rsi,
    score: score,
    signal: signal,
    signalTitle: signalTitle,
    signalDesc: signalDesc,
    plan: {
      entryUsd: price,
      slUsd: slUsd,
      tp1Usd: tp1Usd,
      entryThb: toThb(price),
      slThb: toThb(slUsd),
      tp1Thb: toThb(tp1Usd)
    }
  };
}

/* ---- LINE OA Push & Storage Helpers ---- */

function pushLineMessage_(text) {
  if (!LINE_CHANNEL_ACCESS_TOKEN || !LINE_USER_ID) {
    return { ok: false, message: 'ยังไม่ได้ตั้งค่า LINE_CHANNEL_ACCESS_TOKEN หรือ LINE_USER_ID' };
  }
  const url = 'https://api.line.me/v2/bot/message/push';
  const res = UrlFetchApp.fetch(url, {
    method: 'post',
    contentType: 'application/json',
    headers: { Authorization: 'Bearer ' + LINE_CHANNEL_ACCESS_TOKEN },
    payload: JSON.stringify({
      to: LINE_USER_ID,
      messages: [{ type: 'text', text: text }]
    }),
    muteHttpExceptions: true
  });
  const code = res.getResponseCode();
  return { ok: code >= 200 && code < 300, message: 'HTTP ' + code };
}

function getSavedRules_() {
  const raw = PropertiesService.getScriptProperties().getProperty('GOLD_RULES');
  if (!raw) return DEFAULT_GOLD_RULES;
  try {
    return Object.assign({}, DEFAULT_GOLD_RULES, JSON.parse(raw));
  } catch (e) {
    return DEFAULT_GOLD_RULES;
  }
}

function getSavedPosition_() {
  const raw = PropertiesService.getScriptProperties().getProperty('GOLD_POSITION');
  if (!raw) return null;
  try {
    return JSON.parse(raw);
  } catch (e) {
    return null;
  }
}

function jsonResponse_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}
