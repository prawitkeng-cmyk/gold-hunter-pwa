const assert = require('assert');
const {
  DEFAULT_RULES,
  calcEMA,
  calcRSI,
  calcMACD,
  usdToThaiGoldBaht,
  analyzeGoldHunter
} = require('../app.js');

function makeCandles(closes) {
  return closes.map((c, i) => ({
    time: 1700000000000 + i * 3600000,
    open: c * 0.999,
    high: c * 1.003,
    low: c * 0.997,
    close: c,
    volume: 100
  }));
}

// 1. Thai Gold conversion sanity check
const thb = usdToThaiGoldBaht(2650, 34.0);
assert.ok(thb >= 42500 && thb <= 42700, `Expected Thai gold ~42600, got ${thb}`);
console.log('✅ Test 1 passed: usdToThaiGoldBaht =', thb);

// 2. Overbought SELL signal test
const strongUp = [];
for (let i = 0; i < 220; i++) strongUp.push(2200 + i * 3.5);
const resSell = analyzeGoldHunter(makeCandles(strongUp), DEFAULT_RULES, null, 34.0);
assert.strictEqual(resSell.signal, 'SELL', `Expected SELL on overbought RSI, got ${resSell.signal} (RSI=${resSell.rsi})`);
assert.ok(resSell.rsi >= 70, `Expected RSI >= 70, got ${resSell.rsi}`);
console.log('✅ Test 2 passed: Overbought SELL signal triggered, RSI =', resSell.rsi.toFixed(1));

// 3. 3-Stage BUY signal test (uptrend above EMA200 -> pullback -> MACD turning up)
const dipSeries = [];
for (let i = 0; i < 190; i++) dipSeries.push(2100 + i * 3.0); // rallies to 2670
for (let i = 0; i < 18; i++) dipSeries.push(2670 - i * 4.5);  // pulls back ~3% to ~2590
// slight bounce to turn MACD histogram upward while RSI stays in 30-52
dipSeries.push(2598, 2606, 2614);
const resBuy = analyzeGoldHunter(makeCandles(dipSeries), DEFAULT_RULES, null, 34.0);
assert.strictEqual(resBuy.stages[0].pass, true, 'Stage 1 (EMA200) should pass');
assert.strictEqual(resBuy.stages[1].pass, true, `Stage 2 (Pullback+RSI) should pass (pullback=${resBuy.pullbackPct.toFixed(2)}, rsi=${resBuy.rsi.toFixed(1)})`);
assert.strictEqual(resBuy.stages[2].pass, true, 'Stage 3 (MACD rising/cross) should pass');
assert.strictEqual(resBuy.signal, 'BUY', `Expected BUY signal, got ${resBuy.signal}`);
console.log('✅ Test 3 passed: 3-Stage BUY signal triggered, score =', resBuy.score);

// 4. Active Position TP & SL alerts
const flatAbove = [];
for (let i = 0; i < 210; i++) flatAbove.push(2600 + Math.sin(i / 5) * 4);
const resTp = analyzeGoldHunter(makeCandles(flatAbove), DEFAULT_RULES, { entryUsd: 2500 }, 34.0);
assert.strictEqual(resTp.signal, 'SELL', 'Expected SELL when position hits TP');
assert.ok(resTp.sellReasons.some((r) => r.includes('TP')), 'Sell reason should mention TP');

const resSl = analyzeGoldHunter(makeCandles(flatAbove), DEFAULT_RULES, { entryUsd: 2700 }, 34.0);
assert.strictEqual(resSl.signal, 'SELL', 'Expected SELL when position hits SL');
assert.ok(resSl.sellReasons.some((r) => r.includes('SL')), 'Sell reason should mention SL');
console.log('✅ Test 4 passed: Active Position TP & SL alerts work');

// 5. Manual Buy Price Target
const manualRules = { ...DEFAULT_RULES, manualBuyUsd: 2650 };
const resManual = analyzeGoldHunter(makeCandles(flatAbove), manualRules, null, 34.0);
assert.strictEqual(resManual.signal, 'BUY', 'Expected BUY when price <= manualBuyUsd');
console.log('✅ Test 5 passed: Manual Buy Target alert works');

console.log('\n🎉 All 5 Gold Hunter Engine tests passed!');
