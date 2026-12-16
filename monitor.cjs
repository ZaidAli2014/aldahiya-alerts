/* منبه الداهية السحابي: يراقب Binance Spot على فريم 1m ويرسل تنبيهات Telegram + ntfy */
'use strict';
const fs = require('fs');
const path = require('path');
const core = require('./aldahiya-core.cjs');

const CFG = JSON.parse(fs.readFileSync(path.join(__dirname, 'config.json'), 'utf8'));
const TG_TOKEN = CFG.useTelegram ? (process.env.TELEGRAM_BOT_TOKEN || '') : '';
const GH_TOKEN = process.env.GITHUB_TOKEN || '';
const DISPATCH_TOKEN = process.env.DISPATCH_TOKEN || '';
const REPO = process.env.GITHUB_REPOSITORY || '';
const RUN_ONCE = process.argv.includes('--once') || process.env.RUN_ONCE === '1';
const ISSUE_TITLE = 'aldahiya-state';
const LOCAL_STATE = path.join(__dirname, '.state.local.json');

let stateIssueNumber = null;
let lastSavedSerialized = '';

const sleep = (ms) => new Promise(r => setTimeout(r, Math.max(0, ms)));

function nowIso() { return new Date().toISOString(); }
function log(...a) { console.log(`[${nowIso()}]`, ...a); }
function errLog(...a) { console.error(`[${nowIso()}]`, ...a); }

function fmtPrice(v) {
  if (v === null || v === undefined || !isFinite(v)) return '—';
  const a = Math.abs(v);
  const d = a >= 1000 ? 2 : a >= 100 ? 3 : a >= 1 ? 4 : a >= 0.01 ? 6 : 8;
  return Number(v).toFixed(d);
}
function esc(s) {
  return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/* ===== حالة مشتركة عبر GitHub Issue (لمنع التكرار بين التشغيلات) ===== */
function defaultState() { return { alerted: [], chatId: null, welcomeSent: false }; }
function wrapState(obj) {
  return `<!--ALDAHIYA_STATE\n${JSON.stringify(obj)}\nALDAHIYA_STATE-->`;
}
function parseState(body) {
  const s = defaultState();
  if (!body) return s;
  const m = String(body).match(/<!--ALDAHIYA_STATE\s*([\s\S]*?)\s*ALDAHIYA_STATE-->/);
  if (!m) return s;
  try {
    const o = JSON.parse(m[1]);
    s.alerted = Array.isArray(o.alerted) ? o.alerted : [];
    s.chatId = o.chatId || null;
    s.welcomeSent = !!o.welcomeSent;
  } catch (e) {}
  return s;
}

async function ghApi(apiPath, method = 'GET', body = null) {
  const res = await fetch('https://api.github.com' + apiPath, {
    method,
    headers: {
      'Authorization': `Bearer ${GH_TOKEN}`,
      'Accept': 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
      'User-Agent': 'aldahiya-monitor',
      ...(body ? { 'Content-Type': 'application/json' } : {})
    },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(15000)
  });
  if (!res.ok) {
    const t = await res.text().catch(() => '');
    throw new Error(`GitHub API ${method} ${apiPath} -> ${res.status} ${t.slice(0, 200)}`);
  }
  const txt = await res.text();
  return txt ? JSON.parse(txt) : null;
}

async function loadState() {
  if (!GH_TOKEN || !REPO) {
    // تشغيل محلي فقط بدون GitHub
    try { return parseState(fs.readFileSync(LOCAL_STATE, 'utf8')); } catch (e) { return defaultState(); }
  }
  try {
    const issues = await ghApi(`/repos/${REPO}/issues?state=all&per_page=100`);
    let issue = Array.isArray(issues) ? issues.find(i => i && !i.pull_request && i.title === ISSUE_TITLE) : null;
    if (!issue) {
      issue = await ghApi(`/repos/${REPO}/issues`, 'POST', {
        title: ISSUE_TITLE,
        body: wrapState(defaultState()),
        labels: []
      });
      log('created state issue #' + issue.number);
    }
    stateIssueNumber = issue.number;
    const st = parseState(issue.body);
    lastSavedSerialized = JSON.stringify({ alerted: st.alerted, chatId: st.chatId, welcomeSent: !!st.welcomeSent });
    return st;
  } catch (e) {
    errLog('loadState failed:', e.message);
    return defaultState();
  }
}

async function saveState(state, force = false) {
  const clean = { alerted: state.alerted, chatId: state.chatId, welcomeSent: !!state.welcomeSent };
  const serialized = JSON.stringify(clean);
  if (!force && serialized === lastSavedSerialized) return true;
  lastSavedSerialized = serialized;
  const body = wrapState(clean);
  if (!GH_TOKEN || !REPO) {
    try { fs.writeFileSync(LOCAL_STATE, body, 'utf8'); return true; } catch (e) { return false; }
  }
  try {
    if (!stateIssueNumber) {
      const issues = await ghApi(`/repos/${REPO}/issues?state=all&per_page=100`);
      const issue = Array.isArray(issues) ? issues.find(i => i && !i.pull_request && i.title === ISSUE_TITLE) : null;
      if (issue) stateIssueNumber = issue.number;
    }
    if (!stateIssueNumber) {
      const created = await ghApi(`/repos/${REPO}/issues`, 'POST', { title: ISSUE_TITLE, body });
      stateIssueNumber = created.number;
    } else {
      await ghApi(`/repos/${REPO}/issues/${stateIssueNumber}`, 'PATCH', { body, state: 'open' });
    }
    return true;
  } catch (e) {
    errLog('saveState failed:', e.message);
    return false;
  }
}

function isAlerted(state, key) {
  return state.alerted.some(x => x && x.k === key);
}
function addAlerted(state, key) {
  state.alerted.push({ k: key, t: Date.now() });
  if (state.alerted.length > 200) state.alerted.splice(0, state.alerted.length - 200);
}

/* ===== Telegram ===== */
async function tg(method, payload) {
  if (!TG_TOKEN) return null;
  try {
    const res = await fetch(`https://api.telegram.org/bot${TG_TOKEN}/${method}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(15000)
    });
    return await res.json().catch(() => null);
  } catch (e) {
    errLog('telegram request failed:', method, e.message);
    return null;
  }
}

let lastChatDiscoveryTry = 0;
async function ensureChatId(state) {
  if (state.chatId) return true;
  if (!TG_TOKEN) return false;
  const now = Date.now();
  if (now - lastChatDiscoveryTry < 15000) return false;
  lastChatDiscoveryTry = now;
  try {
    const j = await tg('getUpdates', { limit: 100, allowed_updates: ['message'], timeout: 0 });
    if (j && j.ok && Array.isArray(j.result) && j.result.length) {
      for (let i = j.result.length - 1; i >= 0; i--) {
        const msg = j.result[i].message;
        const chat = msg && msg.chat;
        if (chat && chat.id) {
          state.chatId = chat.id;
          log('telegram chat discovered and saved');
          break;
        }
      }
    }
  } catch (e) {}
  if (state.chatId && !state.welcomeSent) {
    const j = await tg('sendMessage', {
      chat_id: state.chatId,
      text: '🔔 <b>تم تفعيل تنبيهات الداهية السحابية</b>\nستصلك تنبيهات الشراء/البيع على فريم 1m هنا فوراً حتى لو كان الجوال أو الكمبيوتر مغلقاً.',
      parse_mode: 'HTML'
    });
    if (j && j.ok) {
      state.welcomeSent = true;
      log('telegram welcome message sent');
    }
  }
  if (state.chatId) await saveState(state);
  return !!state.chatId;
}

async function sendTelegram(state, title, lines) {
  if (!TG_TOKEN) return false;
  if (!state.chatId) await ensureChatId(state);
  if (!state.chatId) return false;
  const text = `<b>${esc(title)}</b>\n${lines.map(esc).join('\n')}`;
  const j = await tg('sendMessage', {
    chat_id: state.chatId,
    text,
    parse_mode: 'HTML',
    disable_web_page_preview: true
  });
  if (!j || !j.ok) {
    errLog('telegram send failed:', j && j.description ? j.description : 'unknown');
    // إذا حُظر البوت أو تغيّر الشات نعيد اكتشافه لاحقاً
    if (j && (j.error_code === 403 || j.error_code === 400)) {
      state.chatId = null; state.welcomeSent = false;
      await saveState(state);
    }
    return false;
  }
  return true;
}

/* ===== ntfy.sh ===== */
async function sendNtfy(title, message, tags) {
  if (!CFG.ntfyTopic) return false;
  try {
    const res = await fetch('https://ntfy.sh', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        topic: CFG.ntfyTopic,
        title,
        message,
        priority: 4,
        tags: tags || ['bell'],
        click: CFG.siteUrl || 'https://aldahiya-mobile.vercel.app'
      }),
      signal: AbortSignal.timeout(15000)
    });
    return res.ok;
  } catch (e) {
    errLog('ntfy failed:', e.message);
    return false;
  }
}

/* ===== Binance ===== */
const BINANCE_BASES = [
  'https://data-api.binance.vision/api/v3/klines',
  'https://api.binance.com/api/v3/klines'
];
async function fetchKlines(symbol, interval, limit = 1000) {
  let lastErr = null;
  for (const base of BINANCE_BASES) {
    try {
      const url = base + '?symbol=' + encodeURIComponent(symbol) + '&interval=' + encodeURIComponent(interval) + '&limit=' + limit;
      const res = await fetch(url, { signal: AbortSignal.timeout(15000), cache: 'no-store' });
      if (!res.ok) { lastErr = new Error('HTTP ' + res.status); continue; }
      const data = await res.json();
      if (!Array.isArray(data) || data.length === 0) { lastErr = new Error('empty data'); continue; }
      return data;
    } catch (e) { lastErr = e; }
  }
  throw lastErr || new Error('fetch failed');
}

/* ===== الفحص ===== */
let cycleNo = 0;
async function checkOnce(state) {
  const now = Date.now();
  cycleNo++;
  for (const symbol of CFG.symbols) {
    try {
      const raw = await fetchKlines(symbol, CFG.interval, 1000);
      // الشموع المغلقة فقط (closeTime < الآن)
      const closedRaw = raw.filter(k => Number(k[6]) < now);
      if (closedRaw.length < 250) { errLog(symbol, 'not enough bars', closedRaw.length); continue; }
      const lastRaw = closedRaw[closedRaw.length - 1];
      const lastCloseTime = Number(lastRaw[6]);
      const ageMs = now - lastCloseTime;
      const bars = core.parseKlines(closedRaw);
      const opts = Object.assign({}, core.DEFAULTS, {
        chartSeconds: 60,
        symbol,
        holdMin1m: CFG.holdMin1m || 75
      });
      const res = core.computeSignals(bars, opts, null);
      if (!res.ready) continue;
      const lastIdx = bars.length - 1;
      const cur = res.signals.find(s => s.bar === lastIdx) || null;

      if (cycleNo === 1 || cycleNo % 15 === 0) {
        log(`check ${symbol}: closedBar=${new Date(lastRaw[0]).toISOString()} age=${Math.round(ageMs / 1000)}s signal=${cur ? cur.side + ' ' + cur.score + '/10' : 'none'}`);
      }

      if (cur && cur.score >= CFG.minScore && ageMs <= (CFG.alertFreshSec || 90) * 1000) {
        const key = `${symbol}_${bars[lastIdx].t}_${cur.side}`;
        if (isAlerted(state, key)) continue;

        const sideAr = cur.side === 'BUY' ? 'شراء' : 'بيع';
        const title = `${cur.side === 'BUY' ? '🟢' : '🔴'} إشارة ${sideAr} — ${symbol} (1m)`;
        const timeStr = new Date(lastCloseTime).toISOString().replace('T', ' ').slice(0, 19) + ' UTC';
        const lines = [
          `السكور: ${cur.score}/10`,
          `السعر: ${fmtPrice(cur.entry)}`,
          `الستوب: ${fmtPrice(cur.sl)}`,
          `هدف 1: ${fmtPrice(cur.tp1)}`,
          `هدف 2: ${fmtPrice(cur.tp2)}`,
          `R:R: ${cur.rr.toFixed(2)}`,
          `إغلاق الشمعة: ${timeStr}`
        ];
        const plain = `${title}\n${lines.join('\n')}`;

        // أرسل أولاً ثم سجّل لمنع ضياع التنبيه عند فشل الإرسال
        const tOk = await sendTelegram(state, title, lines);
        const nOk = await sendNtfy(title, plain, cur.side === 'BUY' ? ['bell', 'green_circle'] : ['bell', 'red_circle']);
        log(`ALERT ${key} score=${cur.score} telegram=${tOk} ntfy=${nOk}`);
        if (tOk || nOk) {
          addAlerted(state, key);
          await saveState(state);
        }
      }
    } catch (e) {
      errLog('check error', symbol, e.message);
    }
  }
}

/* ===== سلسلة التشغيل الذاتي (workflow_dispatch) ===== */
async function dispatchNextRun() {
  if (!DISPATCH_TOKEN || !REPO) return false;
  try {
    const res = await fetch(`https://api.github.com/repos/${REPO}/actions/workflows/monitor.yml/dispatches`, {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${DISPATCH_TOKEN}`,
        'Accept': 'application/vnd.github+json',
        'X-GitHub-Api-Version': '2022-11-28',
        'User-Agent': 'aldahiya-monitor',
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({ ref: 'main', inputs: { once: '0' } }),
      signal: AbortSignal.timeout(20000)
    });
    if (res.status === 204 || res.ok) { log('next run dispatched successfully'); return true; }
    const t = await res.text().catch(() => '');
    errLog('dispatch failed:', res.status, t.slice(0, 200));
    return false;
  } catch (e) {
    errLog('dispatch error:', e.message);
    return false;
  }
}

/* ===== التشغيل ===== */
(async () => {
  const state = await loadState();
  log(`start symbols=${CFG.symbols.join(',')} interval=${CFG.interval} minScore=${CFG.minScore} once=${RUN_ONCE} gh=${!!GH_TOKEN} tg=${!!TG_TOKEN} dispatch=${!!DISPATCH_TOKEN}`);
  if (!state.chatId) await ensureChatId(state);

  if (RUN_ONCE) {
    await checkOnce(state);
    await saveState(state, true);
    return;
  }

  const envLoop = Number(process.env.LOOP_MINUTES);
  const loopMinutes = (isFinite(envLoop) && envLoop > 0) ? envLoop : (CFG.loopMinutes || 345);
  log('loop minutes =', loopMinutes);
  const deadline = Date.now() + loopMinutes * 60 * 1000;
  // جدولة التشغيل التالي قبل نهاية المهلة بقليل لضمان استمرارية بلا انقطاع
  let dispatched = false;
  const dispatchAt = deadline - 30000;
  while (Date.now() < deadline) {
    if (!state.chatId) await ensureChatId(state);
    await checkOnce(state);
    const now = Date.now();
    if (!dispatched && now >= dispatchAt) {
      dispatched = await dispatchNextRun();
    }
    const remaining = deadline - now;
    if (remaining <= 0) break;
    await sleep(Math.min(CFG.pollMs || 8000, remaining));
  }
  await saveState(state, true);
  log('loop finished');
})().catch(e => { errLog('FATAL', e); process.exit(1); });
