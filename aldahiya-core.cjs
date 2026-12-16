/* محرك مطابق لمنطق مؤشر «الداهية / Japanese Candles PRO v2.3 — Lite» لاستخراج إشارات الشراء والبيع */
(function (global) {
  'use strict';

  var DEFAULTS = {
    atrLen: 14, minRangeAtr: 0.65, maxRangeAtr: 2.10, newsRangeMult: 3.20,
    bodyStrength: 0.58, pinWickRatio: 2.00, validMinRR2: 1.20,
    useStructure: true, structLen: 4, bosMaxBars: 45, requireRetest: false,
    retestMaxBars: 20, retestTolATR: 0.25,
    trendOnly: true, emaLen: 144, slopeLen: 14, minSlopeATR: 0.05, minDistEmaATR: 0.20,
    useHTF: true, htfTF: '15', useVolFilter: true, volLen: 20, volMinMult: 0.85,
    maxStretchAtr: 2.50, minDistResAtr: 0.65,
    slMode: 'swing', swingBufAtr: 0.35, swingMaxBars: 40, minRiskAtr: 1.10, maxRiskAtr: 2.80,
    tpMode: 'struct', tp1RR: 1.50, tp2RR: 2.80, tpStructLook: 160,
    showOnlyValid: true, cooldown: 8, alertMinScore: 7
  };

  function isNum(x) { return typeof x === 'number' && isFinite(x); }
  function fMinN(a, b) { return a === null || a === undefined ? b : (b === null || b === undefined ? a : Math.min(a, b)); }
  function fMaxN(a, b) { return a === null || a === undefined ? b : (b === null || b === undefined ? a : Math.max(a, b)); }

  function smaArr(arr, p) {
    var n = arr.length, out = new Array(n).fill(null), sum = 0, cnt = 0;
    for (var i = 0; i < n; i++) {
      var v = arr[i];
      if (isNum(v)) { sum += v; cnt++; }
      if (i >= p) {
        var old = arr[i - p];
        if (isNum(old)) { sum -= old; cnt--; }
      }
      if (i >= p - 1 && cnt === p) out[i] = sum / p;
    }
    return out;
  }

  function emaArr(arr, len) {
    var n = arr.length, out = new Array(n).fill(null);
    if (n < len) return out;
    var seed = 0;
    for (var i = 0; i < len; i++) seed += arr[i];
    out[len - 1] = seed / len;
    var alpha = 2 / (len + 1);
    for (var j = len; j < n; j++) out[j] = alpha * arr[j] + (1 - alpha) * out[j - 1];
    return out;
  }

  function rmaArr(arr, len) {
    var n = arr.length, out = new Array(n).fill(null);
    if (n < len) return out;
    var seed = 0;
    for (var i = 0; i < len; i++) seed += arr[i];
    out[len - 1] = seed / len;
    for (var j = len; j < n; j++) out[j] = (out[j - 1] * (len - 1) + arr[j]) / len;
    return out;
  }

  function rollingMax(arr, p) {
    var n = arr.length, out = new Array(n).fill(null), dq = [];
    for (var i = 0; i < n; i++) {
      while (dq.length && arr[dq[dq.length - 1]] <= arr[i]) dq.pop();
      dq.push(i);
      while (dq[0] < i - p + 1) dq.shift();
      if (i >= p - 1) out[i] = arr[dq[0]];
    }
    return out;
  }

  function rollingMin(arr, p) {
    var n = arr.length, out = new Array(n).fill(null), dq = [];
    for (var i = 0; i < n; i++) {
      while (dq.length && arr[dq[dq.length - 1]] >= arr[i]) dq.pop();
      dq.push(i);
      while (dq[0] < i - p + 1) dq.shift();
      if (i >= p - 1) out[i] = arr[dq[0]];
    }
    return out;
  }

  function tfSeconds(tf) {
    var m = String(tf).match(/^(\d+)([smhdw]?)$/i);
    if (!m) return 0;
    var v = parseInt(m[1], 10), u = (m[2] || 'm').toLowerCase();
    return v * ({ s: 1, m: 60, h: 3600, d: 86400, w: 604800 }[u] || 60);
  }

  function parseKlines(raw) {
    return raw.map(function (k) {
      return {
        t: +k[0], open: +k[1], high: +k[2], low: +k[3], close: +k[4],
        volume: +k[5], closeTime: +k[6]
      };
    });
  }

  function computeSignals(rawKlines, userOpts, htfKlines) {
    var o = Object.assign({}, DEFAULTS, userOpts || {});
    var K = rawKlines.map ? rawKlines.map(function (k) {
      if (Array.isArray(k)) return { t: +k[0], open: +k[1], high: +k[2], low: +k[3], close: +k[4], volume: +k[5], closeTime: +k[6] };
      return k;
    }) : [];
    var n = K.length;
    if (n < 250) return { signals: [], ready: false, reason: 'عدد الشموع غير كافٍ' };

    var open = K.map(function (x) { return x.open; });
    var high = K.map(function (x) { return x.high; });
    var low = K.map(function (x) { return x.low; });
    var close = K.map(function (x) { return x.close; });
    var vol = K.map(function (x) { return x.volume; });

    // ATR (RMA)
    var tr = new Array(n);
    for (var i = 0; i < n; i++) {
      if (i === 0) tr[i] = high[i] - low[i];
      else tr[i] = Math.max(high[i] - low[i], Math.abs(high[i] - close[i - 1]), Math.abs(low[i] - close[i - 1]));
    }
    var atr = rmaArr(tr, o.atrLen);
    var atrAvg = smaArr(atr, 50);
    var ema = emaArr(close, o.emaLen);
    var momEma = emaArr(close, 8);
    var volRef = smaArr(vol, o.volLen);
    var emaSlope = new Array(n).fill(null);
    for (var s = o.slopeLen; s < n; s++) {
      if (isNum(ema[s]) && isNum(ema[s - o.slopeLen])) emaSlope[s] = ema[s] - ema[s - o.slopeLen];
    }

    // HTF EMA (اختياري)
    var htfOK = false;
    var htfEmaAtBar = new Array(n).fill(null);
    if (o.useHTF && htfKlines && htfKlines.length) {
      var htfSec = tfSeconds(o.htfTF);
      var chartSec = o.chartSeconds || 60;
      htfOK = htfSec > 0 && htfSec < chartSec;
      if (htfOK) {
        var HK = htfKlines.map(function (k) {
          return Array.isArray(k) ? { t: +k[0], close: +k[4], closeTime: +k[6] } : k;
        });
        var htfEmaSeries = emaArr(HK.map(function (x) { return x.close; }), o.emaLen);
        var j = 0;
        for (var b = 0; b < n; b++) {
          while (j + 1 < HK.length && HK[j + 1].closeTime <= K[b].t) j++;
          if (HK[j].closeTime <= K[b].t && isNum(htfEmaSeries[j])) htfEmaAtBar[b] = htfEmaSeries[j];
        }
      }
    }

    var nearHi = rollingMax(high, 60);
    var nearLo = rollingMin(low, 60);
    var fullHi = rollingMax(high, o.tpStructLook);
    var fullLo = rollingMin(low, o.tpStructLook);

    // Pivots
    var phArr = new Array(n).fill(null), plArr = new Array(n).fill(null);
    var L = o.structLen, R = o.structLen;
    for (var p = L + R; p < n; p++) {
      var c = p - R, isPH = true, isPL = true;
      for (var k = c - L; k <= c + R; k++) {
        if (k === c) continue;
        if (high[k] >= high[c]) isPH = false;
        if (low[k] <= low[c]) isPL = false;
      }
      if (isPH) phArr[p] = high[c];
      if (isPL) plArr[p] = low[c];
    }

    // حالة السوينغ
    var lastPH = null, lastPHBar = null, lastPL = null, lastPLBar = null;
    var waitRetUp = false, waitRetDn = false, retLvlUp = null, retLvlDn = null, retBarUp = null, retBarDn = null;

    // حالة الصفقة
    var lastSigBar = null, inTrade = false, side = '—', startBar = null;
    var tEntry = null, tSL = null, tTP1 = null, tTP2 = null, tRisk = null, tp1Done = false, beOn = false;
    var lastScore = null;

    var signals = [];
    var tfMin = Math.max((o.chartSeconds || 60) / 60, 1);
    var barsHold = Math.round((o.holdMin1m || 75) / tfMin);
    var usePartialTP1 = true, tp1PartPct = 50, useBEProtect = true, useTrailATR = true, trailAtrMult = 1.0;
    var btSlipATR = 0.05;

    function scBase(isB) {
      var rrVal = isB ? buyRR : sellRR;
      var trVal = isB ? trUp : trDn;
      var stVal = isB ? stUp : stDn;
      var rtVal = isB ? retUpHit : retDnHit;
      var mmVal = isB ? (momEma[i] > momEma[i - 1]) : (momEma[i] < momEma[i - 1]);
      var znVal = isB ? zoneBuyOK : zoneSellOK;
      var s1 = rng >= atrI * 1.1 ? 2 : (rng >= atrI * 0.75 ? 1 : 0);
      var s2 = trVal ? 3 : 0;
      var s3 = stVal ? 2 : 0;
      var s4 = rtVal ? 1 : 0;
      var s5 = rrVal >= 2.0 ? 2 : (rrVal >= 1.3 ? 1 : 0);
      var s6 = mmVal ? 1 : 0;
      var s7 = fomoOK ? 0 : -2;
      var s8 = stretchOK ? 0 : -2;
      var s9 = znVal ? 0 : -2;
      return Math.max(0, Math.min(10, s1 + s2 + s3 + s4 + s5 + s6 + s7 + s8 + s9));
    }

    for (var b = 0; b < n; b++) {
      // متغيرات تُستخدم داخل scBase
      var i = b;

      if (phArr[b] !== null) { lastPH = phArr[b]; lastPHBar = b - o.structLen; }
      if (plArr[b] !== null) { lastPL = plArr[b]; lastPLBar = b - o.structLen; }

      // حالة BOS وإعادة الاختبار تُحدَّث كل شمعة كما في باين حتى قبل اكتمال المؤشرات
      var bosUpRawEarly = lastPH !== null && close[b] > lastPH;
      var bosDnRawEarly = lastPL !== null && close[b] < lastPL;
      if (bosUpRawEarly && !waitRetUp) { waitRetUp = true; retLvlUp = lastPH; retBarUp = b; waitRetDn = false; }
      if (bosDnRawEarly && !waitRetDn) { waitRetDn = true; retLvlDn = lastPL; retBarDn = b; waitRetUp = false; }
      if (waitRetUp && retBarUp !== null && b - retBarUp > o.retestMaxBars) waitRetUp = false;
      if (waitRetDn && retBarDn !== null && b - retBarDn > o.retestMaxBars) waitRetDn = false;

      var atrI = atr[b], emaV = ema[b], slopeV = emaSlope[b], atrAvgV = atrAvg[b];
      if (!isNum(atrI) || !isNum(emaV) || !isNum(slopeV) || !isNum(atrAvgV) ||
          nearHi[b] === null || nearLo[b] === null || fullHi[b] === null || fullLo[b] === null ||
          momEma[b] === null || momEma[b - 1] === null || b < 2) {
        continue;
      }

      var oI = open[b], hI = high[b], lI = low[b], cI = close[b];
      var rng = hI - lI;
      var body = Math.abs(cI - oI);
      var bodyPct = rng > 0 ? body / rng : 0;
      var volRefV = volRef[b];
      var atrAvgOK = !isNum(atrAvgV) || atrAvgV <= 0 || atrI / atrAvgV >= 0.75;

      var rangeOK = atrI > 0 && rng >= atrI * o.minRangeAtr;
      var fomoOK = atrI <= 0 || rng <= atrI * o.maxRangeAtr;
      var newsOK = atrI <= 0 || rng <= atrI * o.newsRangeMult;
      var atrGateOK = atrAvgOK;
      var volOK = (!o.useVolFilter) || !isNum(volRefV) || volRefV <= 0 || vol[b] >= volRefV * o.volMinMult;
      var slopeOK = atrI <= 0 || Math.abs(slopeV) / atrI >= o.minSlopeATR;
      var distOK = atrI <= 0 || Math.abs(cI - emaV) / atrI >= o.minDistEmaATR;
      var stretchOK = atrI <= 0 || Math.abs(cI - momEma[b]) / atrI <= o.maxStretchAtr;

      var bosUpRaw = bosUpRawEarly;
      var bosDnRaw = bosDnRawEarly;
      var bosUpOK = lastPHBar !== null && (b - lastPHBar <= o.bosMaxBars);
      var bosDnOK = lastPLBar !== null && (b - lastPLBar <= o.bosMaxBars);

      var prevO = open[b - 1], prevC = close[b - 1];
      var bullEngulf = rangeOK && cI > oI && prevC < prevO && oI <= prevC && cI >= prevO && bodyPct >= o.bodyStrength;
      var bearEngulf = rangeOK && cI < oI && prevC > prevO && oI >= prevC && cI <= prevO && bodyPct >= o.bodyStrength;
      var bullPin = rangeOK && cI > oI && (Math.min(oI, cI) - lI) > body * o.pinWickRatio;
      var bearPin = rangeOK && cI < oI && (hI - Math.max(oI, cI)) > body * o.pinWickRatio;
      var buyPat = bullEngulf || bullPin;
      var sellPat = bearEngulf || bearPin;

      var tol = atrI * o.retestTolATR;
      var retUpHit = waitRetUp && retLvlUp !== null && lI <= retLvlUp + tol && cI > retLvlUp && buyPat;
      var retDnHit = waitRetDn && retLvlDn !== null && hI >= retLvlDn - tol && cI < retLvlDn && sellPat;
      if (retUpHit) waitRetUp = false;
      if (retDnHit) waitRetDn = false;

      var htfPassUp = !htfOK || (htfEmaAtBar[b] !== null && cI > htfEmaAtBar[b]);
      var htfPassDn = !htfOK || (htfEmaAtBar[b] !== null && cI < htfEmaAtBar[b]);

      var trUp = (!o.trendOnly) || (cI > emaV && slopeV > 0 && slopeOK && distOK && atrGateOK && htfPassUp);
      var trDn = (!o.trendOnly) || (cI < emaV && slopeV < 0 && slopeOK && distOK && atrGateOK && htfPassDn);

      var stUp = (!o.useStructure) || (o.requireRetest ? retUpHit : (bosUpRaw && bosUpOK));
      var stDn = (!o.useStructure) || (o.requireRetest ? retDnHit : (bosDnRaw && bosDnOK));

      var zoneBuyOK = atrI <= 0 || nearHi[b] === null || nearHi[b] <= cI || (nearHi[b] - cI) / atrI >= o.minDistResAtr;
      var zoneSellOK = atrI <= 0 || nearLo[b] === null || nearLo[b] >= cI || (cI - nearLo[b]) / atrI >= o.minDistResAtr;

      // الستوب والأهداف
      var entry = cI;
      var swBuyRecent = lastPL !== null && lastPLBar !== null && b - lastPLBar <= o.swingMaxBars;
      var swSelRecent = lastPH !== null && lastPHBar !== null && b - lastPHBar <= o.swingMaxBars;

      var rawBuySL = (o.slMode === 'swing' && swBuyRecent) ? (lastPL - atrI * o.swingBufAtr) : (lI - atrI * 0.15);
      var rawSelSL = (o.slMode === 'swing' && swSelRecent) ? (lastPH + atrI * o.swingBufAtr) : (hI + atrI * 0.15);
      rawBuySL = Math.min(rawBuySL, lI - atrI * 0.15);
      rawSelSL = Math.max(rawSelSL, hI + atrI * 0.15);
      if (rawBuySL >= entry) rawBuySL = entry - atrI * o.minRiskAtr;
      if (rawSelSL <= entry) rawSelSL = entry + atrI * o.minRiskAtr;

      var buySL = entry - atrI * Math.max(o.minRiskAtr, Math.min(o.maxRiskAtr, (entry - rawBuySL) / Math.max(atrI, 1e-9)));
      var sellSL = entry + atrI * Math.max(o.minRiskAtr, Math.min(o.maxRiskAtr, (rawSelSL - entry) / Math.max(atrI, 1e-9)));
      var buyRisk = Math.max(entry - buySL, 1e-9);
      var sellRisk = Math.max(sellSL - entry, 1e-9);

      var wave = (lastPH !== null && lastPL !== null) ? Math.max(lastPH - lastPL, atrI * 0.5) : atrI * 2.0;
      var buNear = fMinN(fMinN(nearHi[b] > entry ? nearHi[b] : null, lastPH !== null && lastPH > entry ? lastPH : null), entry + wave);
      var buT1 = Math.max(Math.min(buNear, entry + atrI * 2.5), entry + atrI * 0.9);
      var buT2 = Math.min(Math.max(buT1 + atrI * 0.7, fMaxN(fullHi[b] > entry ? fullHi[b] : null, entry + wave * 1.4)), entry + atrI * 4.2);

      var seNear = fMaxN(fMaxN(nearLo[b] < entry ? nearLo[b] : null, lastPL !== null && lastPL < entry ? lastPL : null), entry - wave);
      var seT1 = Math.min(Math.max(seNear, entry - atrI * 2.5), entry - atrI * 0.9);
      var seT2 = Math.max(Math.min(seT1 - atrI * 0.7, fMinN(fullLo[b] < entry ? fullLo[b] : null, entry - wave * 1.4)), entry - atrI * 4.2);

      var buyRR = (buT2 - entry) / buyRisk;
      var sellRR = (entry - seT2) / sellRisk;

      var coolOK = o.cooldown === 0 || lastSigBar === null || (b - lastSigBar >= o.cooldown);
      var allowNew = (!inTrade) && coolOK;

      var buyBase = buyPat && trUp && stUp && volOK && newsOK && fomoOK && stretchOK && zoneBuyOK;
      var sellBase = sellPat && trDn && stDn && volOK && newsOK && fomoOK && stretchOK && zoneSellOK;
      var buyValid = buyBase && rng >= atrI * o.minRangeAtr && buyRR >= o.validMinRR2;
      var sellValid = sellBase && rng >= atrI * o.minRangeAtr && sellRR >= o.validMinRR2;

      var finalBuy = allowNew && (o.showOnlyValid ? buyValid : buyBase);
      var finalSell = allowNew && (o.showOnlyValid ? sellValid : sellBase);

      var scoreNow;
      if (finalBuy) scoreNow = scBase(true);
      else if (finalSell) scoreNow = scBase(false);
      else scoreNow = scBase(cI >= emaV);

      if (finalBuy || finalSell) {
        lastSigBar = b;
        lastScore = scoreNow;
        inTrade = true;
        side = finalBuy ? 'BUY' : 'SELL';
        startBar = b;
        tEntry = entry;
        tSL = finalBuy ? buySL : sellSL;
        tTP1 = finalBuy ? buT1 : seT1;
        tTP2 = finalBuy ? buT2 : seT2;
        tRisk = finalBuy ? buyRisk : sellRisk;
        tp1Done = false;
        beOn = false;
        signals.push({
          bar: b,
          time: K[b].t,
          closeTime: K[b].closeTime,
          side: finalBuy ? 'BUY' : 'SELL',
          score: scoreNow,
          entry: entry,
          sl: tSL,
          tp1: tTP1,
          tp2: tTP2,
          rr: finalBuy ? buyRR : sellRR,
          symbol: o.symbol || ''
        });
      }

      // إدارة الصفقة (مطابقة للترتيب في باين)
      var canExit = inTrade && startBar !== null && b > startBar;
      if (canExit) {
        var hitSL = (side === 'BUY' && lI <= tSL) || (side === 'SELL' && hI >= tSL);
        var hitTP1 = (side === 'BUY' && hI >= tTP1) || (side === 'SELL' && lI <= tTP1);
        var hitTP2 = (side === 'BUY' && hI >= tTP2) || (side === 'SELL' && lI <= tTP2);
        var timeUp = barsHold > 0 && (b - startBar >= barsHold);
        if (!tp1Done && hitTP1 && !hitSL) {
          tp1Done = true;
          if (useBEProtect) { beOn = true; tSL = tEntry; }
        }
        if (inTrade && (hitSL || hitTP2 || timeUp)) {
          inTrade = false;
          side = '—';
          startBar = null;
          tEntry = null; tSL = null; tTP1 = null; tTP2 = null;
          tp1Done = false; beOn = false;
        }
      }
      if (inTrade && beOn && useTrailATR && atrI > 0) {
        tSL = side === 'BUY' ? Math.max(tSL, cI - atrI * trailAtrMult) : Math.min(tSL, cI + atrI * trailAtrMult);
      }
    }

    return {
      signals: signals,
      ready: true,
      lastBar: n - 1,
      lastTime: K[n - 1].t,
      lastState: { inTrade: inTrade, side: side, lastScore: lastScore, lastSigBar: lastSigBar }
    };
  }

  var api = { DEFAULTS: DEFAULTS, computeSignals: computeSignals, tfSeconds: tfSeconds, parseKlines: parseKlines };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else global.AldahiyaCore = api;
})(typeof window !== 'undefined' ? window : globalThis);
