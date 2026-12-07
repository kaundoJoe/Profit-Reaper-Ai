const express = require('express'), crypto = require('crypto'), path = require('path');
let nodemailer = null; try { nodemailer = require('nodemailer'); } catch (e) {}
const app = express();
app.use(express.json({ limit: '2mb' }));
const PUB = ['index.html','login.html','register.html','app.html','admin.html','style.css','bg.js','ProfitReaperBridge.mq5'];
const sendPub = f => (q, r) => r.sendFile(path.join(__dirname, f));
app.get('/', sendPub('index.html'));
['login','register','app','admin'].forEach(p => app.get('/' + p, sendPub(p + '.html')));
app.get('/:f', (q, r, next) => PUB.includes(q.params.f) ? r.sendFile(path.join(__dirname, q.params.f)) : next());
const PORT = process.env.PORT || 3000;

// ---------- in-memory storage (resets on restart) ----------
const users = new Map(), sessions = new Map(), byToken = new Map(), keys = new Map(), candles = new Map();
const rnd = (n = 16) => crypto.randomBytes(n).toString('hex');
const hash = (p, s = rnd(8)) => s + ':' + crypto.scryptSync(p, s, 32).toString('hex');
const checkPw = (p, h) => hash(p, h.split(':')[0]) === h;
const keyCode = pre => pre + '-' + crypto.randomBytes(8).toString('hex').toUpperCase().match(/.{4}/g).join('-');
const norm = e => String(e || '').trim().toLowerCase();

// ---------- email ----------
async function sendMail(to, subject, text) {
  if (!nodemailer || !process.env.SMTP_HOST) { console.log('[MAIL not configured]', to, subject, '\n' + text); return false; }
  try {
    const t = nodemailer.createTransport({ host: process.env.SMTP_HOST, port: +(process.env.SMTP_PORT || 587),
      secure: process.env.SMTP_SECURE === 'true', auth: { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS } });
    await t.sendMail({ from: process.env.MAIL_FROM || process.env.SMTP_USER, to, subject, text });
    return true;
  } catch (e) { console.log('Mail error:', e.message); return false; }
}

// ---------- symbols ----------
const SYMBOLS = ['EURUSD','GBPUSD','USDJPY','XAUUSD','BTCUSD',
 ...[10,25,50,75,100,150,250,300].map(n => `Volatility ${n} Index`),
 ...[10,25,50,75,100].map(n => `Volatility ${n} (1s) Index`),
 'GainX 400','GainX 600','GainX 800','GainX 999','PainX 400','PainX 600','PainX 800','PainX 999',
 'Boom 300 Index','Boom 500 Index','Boom 600 Index','Boom 900 Index','Boom 1000 Index',
 'Crash 300 Index','Crash 500 Index','Crash 600 Index','Crash 900 Index','Crash 1000 Index',
 'Range Break 100 Index','Range Break 200 Index','Range Break 300 Index','Range Break Index',
 'Step Index','Step Index 100','Step Index 200','Step Index 300',
 'FX Vol 20','FX Vol 40','FX Vol 60','FX Vol 80','FX Vol 99','FX 10','FX 25','FX 50','FX 100',
 'AUDUSD','USDCAD','USDCHF','NZDUSD','EURGBP','EURJPY','GBPJPY','XAGUSD','US30','NAS100','SPX500','ETHUSD'];
const BASE = { EURUSD:1.085, GBPUSD:1.27, USDJPY:150, XAUUSD:2650, BTCUSD:95000, AUDUSD:.66, USDCAD:1.36, USDCHF:.88, NZDUSD:.6, EURGBP:.85, EURJPY:162, GBPJPY:190, XAGUSD:31, US30:43000, NAS100:20500, SPX500:6000, ETHUSD:3400 };
function priceOf(sym) {
  if (BASE[sym]) return BASE[sym];
  const n = +(sym.match(/\d+/) || [100])[0]; let h = 0; for (const ch of sym) h = (h * 31 + ch.charCodeAt(0)) % 9973;
  return 500 + (h % 8000) + n;
}
const dp = p => p > 1000 ? 2 : p > 20 ? 3 : 5;
function simCandles(sym) { // SIMULATED fallback when no live EA candles exist
  let seed = 0; for (const ch of sym) seed = (seed * 131 + ch.charCodeAt(0)) >>> 0;
  seed = (seed + Math.floor(Date.now() / 300000)) >>> 0;
  const rand = () => (seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296;
  let p = priceOf(sym); const vol = p * 0.0012, out = [];
  for (let i = 0; i < 150; i++) {
    const o = p, c = o + (rand() - 0.5) * vol * 2 + Math.sin(i / 14) * vol * 0.3;
    out.push({ o, c, h: Math.max(o, c) + rand() * vol, l: Math.min(o, c) - rand() * vol }); p = c;
  }
  return out;
}

// ---------- analysis (SMC style) ----------
function analyze(c) {
  const n = c.length, sw = [];
  for (let i = 2; i < n - 2; i++) {
    if ([-2,-1,1,2].every(k => c[i].h > c[i+k].h)) sw.push({ i, t: 'H', p: c[i].h });
    if ([-2,-1,1,2].every(k => c[i].l < c[i+k].l)) sw.push({ i, t: 'L', p: c[i].l });
  }
  const H = sw.filter(s => s.t === 'H').slice(-2), L = sw.filter(s => s.t === 'L').slice(-2);
  const last = c[n-1].c, atr = c.slice(-14).reduce((a, x) => a + (x.h - x.l), 0) / 14;
  const F = { BOS:null, CHOCH:null, SMC:null, Supply:null, Demand:null, 'Order Block':null, FVG:null, 'Liquidity Sweep':null, Breaker:null, 'HH/HL':null, 'LH/LL':null, Trend:null, Range:null, 'S/R':null };
  let score = 0; const why = [];
  let hh = false, hl = false, lh = false, ll = false;
  if (H.length === 2 && L.length === 2) {
    hh = H[1].p > H[0].p; hl = L[1].p > L[0].p; lh = !hh; ll = !hl;
    if (hh && hl) { F['HH/HL'] = 'Higher High + Higher Low'; score += 2; why.push('Higher High', 'Higher Low'); }
    else if (lh && ll) { F['LH/LL'] = 'Lower High + Lower Low'; score -= 2; why.push('Lower High', 'Lower Low'); }
    else if (hh) { score += 1; why.push('Higher High'); } else if (ll) { score -= 1; why.push('Lower Low'); }
  }
  const trend = score >= 2 ? 'Uptrend' : score <= -2 ? 'Downtrend' : 'Range';
  F.Trend = trend; if (trend === 'Range') F.Range = 'Price ranging between swing levels';
  if (H.length && last > H[H.length-1].p) { F.BOS = 'Bullish'; score += 2; why.push('BOS Bullish');
    if (trend === 'Downtrend' || (lh && ll)) { F.CHOCH = 'Bullish'; score += 1; why.push('CHOCH Bullish'); }
    if (last - H[H.length-1].p < 0.6 * atr) { F.Breaker = 'Bullish (retest of broken supply)'; why.push('Breaker retest'); } }
  if (L.length && last < L[L.length-1].p) { F.BOS = 'Bearish'; score -= 2; why.push('BOS Bearish');
    if (trend === 'Uptrend' || (hh && hl)) { F.CHOCH = 'Bearish'; score -= 1; why.push('CHOCH Bearish'); }
    if (L[L.length-1].p - last < 0.6 * atr) { F.Breaker = 'Bearish (retest of broken demand)'; why.push('Breaker retest'); } }
  if (L.length && last >= L[L.length-1].p && last - L[L.length-1].p < 1.5 * atr) { F.Demand = 'Demand respected near ' + L[L.length-1].p.toFixed(dp(last)); score += 1; why.push('Demand respected'); }
  if (H.length && last <= H[H.length-1].p && H[H.length-1].p - last < 1.5 * atr) { F.Supply = 'Supply respected near ' + H[H.length-1].p.toFixed(dp(last)); score -= 1; why.push('Supply respected'); }
  for (let i = n - 2; i > n - 30; i--) {
    const b = Math.abs(c[i+1].c - c[i+1].o);
    if (b > 1.5 * atr && (c[i].c > c[i].o) !== (c[i+1].c > c[i+1].o)) {
      const bull = c[i+1].c > c[i+1].o; F['Order Block'] = (bull ? 'Bullish' : 'Bearish') + ' OB ' + c[i].l.toFixed(dp(last)) + ' - ' + c[i].h.toFixed(dp(last)); break; } }
  for (let i = n - 1; i > n - 20; i--) {
    if (c[i-2].h < c[i].l) { F.FVG = 'Bullish gap ' + c[i-2].h.toFixed(dp(last)) + ' - ' + c[i].l.toFixed(dp(last)); break; }
    if (c[i-2].l > c[i].h) { F.FVG = 'Bearish gap ' + c[i].h.toFixed(dp(last)) + ' - ' + c[i-2].l.toFixed(dp(last)); break; } }
  for (const x of c.slice(-4)) {
    if (L.length && x.l < L[L.length-1].p && last > L[L.length-1].p) { F['Liquidity Sweep'] = 'Sell-side liquidity swept, bullish'; score += 1; why.push('Liquidity sweep (sell-side)'); break; }
    if (H.length && x.h > H[H.length-1].p && last < H[H.length-1].p) { F['Liquidity Sweep'] = 'Buy-side liquidity swept, bearish'; score -= 1; why.push('Liquidity sweep (buy-side)'); break; } }
  F['S/R'] = 'Support ' + (L.length ? L[L.length-1].p : Math.min(...c.slice(-30).map(x => x.l))).toFixed(dp(last)) + ' / Resistance ' + (H.length ? H[H.length-1].p : Math.max(...c.slice(-30).map(x => x.h))).toFixed(dp(last));
  if (F.BOS || F.CHOCH || F['Order Block'] || F.FVG || F['Liquidity Sweep']) F.SMC = 'Smart-money structure present';
  return { F, score, why, trend, atr, last, H, L };
}
function makeSignal(sym) {
  const live = candles.get(sym), data = live && Date.now() - live.t < 600000 ? live.c : null;
  const c = data || simCandles(sym), a = analyze(c), d = dp(a.last);
  let side = a.score > 0 ? 'BUY' : a.score < 0 ? 'SELL' : null;
  if (!side) { const sma = c.slice(-20).reduce((s, x) => s + x.c, 0) / 20; side = a.last >= sma ? 'BUY' : 'SELL'; a.why.push(side === 'BUY' ? 'Price above 20 SMA (momentum)' : 'Price below 20 SMA (momentum)'); }
  const entry = a.last; let sl;
  if (side === 'BUY') { const sup = a.L.length ? a.L[a.L.length-1].p : entry - 1.5 * a.atr; sl = Math.min(sup - 0.1 * a.atr, entry - 0.8 * a.atr); }
  else { const res = a.H.length ? a.H[a.H.length-1].p : entry + 1.5 * a.atr; sl = Math.max(res + 0.1 * a.atr, entry + 0.8 * a.atr); }
  const r = Math.abs(entry - sl), dir = side === 'BUY' ? 1 : -1;
  return { symbol: sym, side, entry: +entry.toFixed(d), sl: +sl.toFixed(d), tp1: +(entry + dir * r).toFixed(d), tp2: +(entry + dir * 2 * r).toFixed(d),
    why: a.why.length ? a.why : ['No strong structure, momentum bias'], trend: a.trend, found: a.F,
    source: data ? 'LIVE candles from your MT5' : 'SIMULATED data (open the EA on this symbol chart for live candles)', time: new Date().toISOString() };
}

// ---------- helpers ----------
function auth(req, res, next) {
  const u = sessions.get(req.get('x-auth')); if (!u) return res.status(401).json({ error: 'Not logged in' });
  req.user = users.get(u); next();
}
function push(u, text) { if (!u.notify) return; u.notes.unshift({ id: rnd(4), text, time: new Date().toISOString(), read: false }); u.notes.length = Math.min(u.notes.length, 50); }
const connected = u => u.ea.lastBeat && Date.now() - u.ea.lastBeat < 30000;
function newUser(email, pw, prof = {}) {
  const u = { email, pass: hash(pw), name: prof.name || '', surname: prof.surname || '', phone: prof.phone || '', country: prof.country || '', owner: !!prof.owner, eaToken: 'PR-' + rnd(12), ea: {}, autoTrading: true, notify: true, notes: [], queue: [],
    bot: { running: false, sendToMT5: false, maxOpen: 3, seconds: 60, risk: 1, symbol: 'EURUSD', last: 0 } };
  users.set(email, u); byToken.set(u.eaToken, u); return u;
}

// ---------- auth ----------
const clean = (v, n = 60) => String(v || '').trim().slice(0, n);
app.post('/api/register', (req, res) => {
  const email = norm(req.body.email), { password, license, activation } = req.body;
  const name = clean(req.body.name, 40), surname = clean(req.body.surname, 40);
  if (!name || !surname) return res.status(400).json({ error: 'Name and surname are required.' });
  if (!/^\S+@\S+\.\S+$/.test(email) || !password || password.length < 8) return res.status(400).json({ error: 'Valid email and a password of 8+ characters required.' });
  if (users.has(email)) return res.status(400).json({ error: 'Email already registered. Please log in.' });
  const lk = keys.get(String(license || '').trim().toUpperCase()), ak = keys.get(String(activation || '').trim().toUpperCase());
  if (!lk || lk.type !== 'license' || lk.used || lk.email !== email) return res.status(400).json({ error: 'Invalid license key for this email.' });
  if (!ak || ak.type !== 'activation' || ak.used || ak.email !== email) return res.status(400).json({ error: 'Invalid activation key for this email.' });
  lk.used = ak.used = true;
  const u = newUser(email, password, { name, surname, phone: clean(req.body.phone, 30), country: clean(req.body.country, 40) });
  push(u, 'Welcome to PROFIT REAPER AI. Connect MT5 to get started.');
  const t = rnd(24); sessions.set(t, u.email); res.json({ token: t, name: u.name, owner: false });
});
const fails = new Map();
app.post('/api/login', (req, res) => {
  const email = norm(req.body.email), f = fails.get(email) || { n: 0, t: Date.now() };
  if (Date.now() - f.t > 900000) { f.n = 0; f.t = Date.now(); }
  if (f.n >= 8) return res.status(429).json({ error: 'Too many attempts. Try again in 15 minutes.' });
  const u = users.get(email);
  if (!u || !checkPw(String(req.body.password || ''), u.pass)) { f.n++; fails.set(email, f); return res.status(400).json({ error: 'Wrong email or password.' }); }
  fails.delete(email); const t = rnd(24); sessions.set(t, u.email);
  res.json({ token: t, name: u.owner ? 'Founder' : u.name, owner: u.owner });
});
app.get('/api/me', auth, (req, res) => res.json({ email: req.user.email, name: req.user.owner ? 'Founder' : req.user.name, owner: req.user.owner }));

// ---------- signals / analyst ----------
app.get('/api/symbols', (req, res) => res.json({ symbols: SYMBOLS }));
app.post('/api/signal', auth, (req, res) => {
  const s = req.body.symbol; if (!SYMBOLS.includes(s)) return res.status(400).json({ error: 'Unknown symbol' });
  const sig = makeSignal(s); if (!req.body.scan) push(req.user, `${sig.side} ${s} @ ${sig.entry}`); res.json(sig);
});

// ---------- EA ----------
app.post('/api/ea/register', auth, (req, res) => { // regenerate token
  byToken.delete(req.user.eaToken); req.user.eaToken = 'PR-' + rnd(12); byToken.set(req.user.eaToken, req.user);
  req.user.ea = {}; res.json({ token: req.user.eaToken });
});
app.post('/api/ea/heartbeat', (req, res) => {
  const u = byToken.get(req.body.token); if (!u) return res.status(401).json({ error: 'Bad token' });
  const b = req.body; u.ea = { lastBeat: Date.now(), balance: +b.balance, equity: +b.equity, currency: b.currency, server: b.server, company: b.company, login: b.login, demo: !!b.demo, trades: +b.trades || 0 };
  if (Array.isArray(b.candles) && b.symbol && b.candles.length > 30) candles.set(String(b.symbol).replace(/[^A-Za-z0-9 ().]/g, ''), { t: Date.now(), c: b.candles });
  res.json({ ok: true, autoTrading: u.autoTrading });
});
app.get('/api/ea/status', auth, (req, res) => {
  const u = req.user; res.json({ connected: !!connected(u), ...u.ea, token: u.eaToken, autoTrading: u.autoTrading, bot: u.bot, queued: u.queue.length });
});
app.post('/api/ea/settings', auth, (req, res) => {
  const u = req.user, b = req.body;
  if (typeof b.autoTrading === 'boolean') u.autoTrading = b.autoTrading;
  if (b.bot) { const k = u.bot, x = b.bot;
    if (typeof x.running === 'boolean') { k.running = x.running; if (x.running) k.last = 0; }
    if (typeof x.sendToMT5 === 'boolean') k.sendToMT5 = x.sendToMT5;
    if (SYMBOLS.includes(x.symbol)) k.symbol = x.symbol;
    k.maxOpen = Math.max(1, Math.min(50, +x.maxOpen || k.maxOpen)); k.seconds = Math.max(10, Math.min(86400, +x.seconds || k.seconds)); k.risk = Math.max(0.1, Math.min(10, +x.risk || k.risk)); }
  res.json({ autoTrading: u.autoTrading, bot: u.bot });
});
app.get('/api/ea/order', (req, res) => { // EA polling queue
  const u = byToken.get(req.query.token); if (!u) return res.status(401).json({ error: 'Bad token' });
  if (!u.autoTrading) return res.json({ orders: [] });
  const orders = u.queue.splice(0, 5); res.json({ orders });
});
app.post('/api/ea/order', (req, res) => {
  if (req.body.token) { // EA reporting a result
    const u = byToken.get(req.body.token); if (!u) return res.status(401).json({ error: 'Bad token' });
    push(u, `${req.body.ok ? 'Order placed' : 'Order FAILED'}: ${String(req.body.msg || '').slice(0, 120)}`); return res.json({ ok: true });
  }
  auth(req, res, () => { // user queuing an order
    const u = req.user, b = req.body;
    if (!connected(u)) return res.status(400).json({ error: 'MT5 EA is not connected.' });
    if (!u.autoTrading) return res.status(400).json({ error: 'Auto-Trading is OFF.' });
    if (!SYMBOLS.includes(b.symbol) || !['BUY','SELL'].includes(b.side)) return res.status(400).json({ error: 'Bad order' });
    u.queue.push({ id: rnd(4), symbol: b.symbol, side: b.side, sl: +b.sl, tp: +b.tp, riskPct: Math.max(0.1, Math.min(10, +b.riskPct || 1)) });
    push(u, `Order queued: ${b.side} ${b.symbol}`); res.json({ ok: true });
  });
});

// ---------- bot loop ----------
setInterval(() => {
  for (const u of users.values()) {
    const k = u.bot; if (!k.running || !k.sendToMT5 || !connected(u) || !u.autoTrading) continue;
    if (Date.now() - k.last < k.seconds * 1000) continue;
    if ((u.ea.trades || 0) + u.queue.length >= k.maxOpen) continue;
    k.last = Date.now(); const s = makeSignal(k.symbol);
    if (!s.source.startsWith('LIVE')) { push(u, 'Bot skipped: no live candles for ' + k.symbol + '. Attach the EA to that symbol chart.'); continue; }
    u.queue.push({ id: rnd(4), symbol: s.symbol, side: s.side, sl: s.sl, tp: s.tp2, riskPct: k.risk });
    push(u, `Bot signal: ${s.side} ${s.symbol}`);
  }
}, 5000);

// ---------- calendar (sample schedule, not a live feed) ----------
app.get('/api/calendar', auth, (req, res) => {
  const T = [['USD','Non-Farm Payrolls','High','13:30'],['USD','CPI m/m','High','13:30'],['USD','FOMC Statement','High','19:00'],['EUR','ECB Rate Decision','High','12:15'],['GBP','BoE Rate Decision','High','12:00'],
    ['USD','Unemployment Claims','Medium','13:30'],['EUR','German ZEW','Medium','10:00'],['GBP','GDP m/m','Medium','07:00'],['JPY','BoJ Press Conference','Medium','06:30'],['AUD','Employment Change','Medium','00:30'],
    ['USD','ISM Services PMI','Low','15:00'],['CAD','Trade Balance','Low','13:30'],['CHF','SNB Chairman Speaks','Low','09:00'],['NZD','Business Confidence','Low','23:00'],['EUR','Retail Sales','Low','10:00']];
  const out = []; const now = new Date();
  for (let d = 0; d < 7; d++) for (let k = 0; k < 3; k++) {
    const t = T[(d * 3 + k + now.getUTCDate()) % T.length], day = new Date(now.getTime() + d * 86400000);
    const [hh, mm] = t[3].split(':'); const dt = new Date(Date.UTC(day.getUTCFullYear(), day.getUTCMonth(), day.getUTCDate(), +hh, +mm));
    if (dt > now - 3600000) out.push({ date: dt.toISOString().slice(0, 10), time: t[3] + ' UTC', ts: dt.getTime(), currency: t[0], event: t[1], impact: t[2] });
  }
  out.sort((a, b) => a.ts - b.ts); res.json({ sample: true, events: out });
});

// ---------- notifications ----------
app.get('/api/notifications', auth, (req, res) => res.json({ enabled: req.user.notify, unread: req.user.notes.filter(n => !n.read).length, list: req.user.notes }));
app.post('/api/notifications', auth, (req, res) => {
  const u = req.user; if (typeof req.body.enabled === 'boolean') u.notify = req.body.enabled;
  if (req.body.read) u.notes.forEach(n => n.read = true); if (req.body.clear) u.notes = [];
  res.json({ enabled: u.notify });
});

// ---------- admin ----------
const admin = (req, res, next) => { const u = users.get(sessions.get(req.get('x-auth'))); return u && u.owner ? next() : res.status(401).json({ error: 'Owner login required' }); };
app.post('/api/admin/keys', admin, async (req, res) => {
  const email = norm(req.body.email), mode = req.body.mode || 'full';
  if (!/^\S+@\S+\.\S+$/.test(email)) return res.status(400).json({ error: 'Valid email required' });
  const made = [];
  if (mode === 'full' || mode === 'license') { const c = keyCode('LIC'); keys.set(c, { type: 'license', email, used: false, created: new Date().toISOString() }); made.push(['License Key', c]); }
  if (mode === 'full' || mode === 'activation') { const c = keyCode('ACT'); keys.set(c, { type: 'activation', email, used: false, created: new Date().toISOString() }); made.push(['Activation Key', c]); }
  const text = `Thank you for choosing PROFIT REAPER AI.\n\nRegister with THIS email (${email}) and enter:\n\n` + made.map(m => `${m[0]}: ${m[1]}`).join('\n') + `\n\nTrading carries a high risk of loss. Not financial advice.`;
  const emailed = await sendMail(email, 'Your PROFIT REAPER AI keys', text);
  res.json({ emailed, keys: made.map(m => ({ label: m[0], code: m[1] })) });
});
app.get('/api/admin/keys', admin, (req, res) => res.json({ keys: [...keys].map(([code, k]) => ({ code, ...k })).reverse() }));

const envv = k => String(process.env[k] || '').trim().replace(/^["']|["']$/g, '').trim();
const OWNER_EMAIL = norm(envv('OWNER_EMAIL')), OWNER_PASSWORD = envv('OWNER_PASSWORD');
if (OWNER_EMAIL && OWNER_PASSWORD) {
  newUser(OWNER_EMAIL, OWNER_PASSWORD, { name: 'Founder', owner: true });
  console.log('Owner account ready:', OWNER_EMAIL);
} else console.log('WARNING: set OWNER_EMAIL and OWNER_PASSWORD in Render to enable the owner login.');
app.get('/api/health', (req, res) => res.json({ version: 'v3', ownerConfigured: !!users.get(OWNER_EMAIL),
  ownerEmail: OWNER_EMAIL ? OWNER_EMAIL.replace(/^(.).*(@.*)$/, '$1***$2') : null, passwordLength: OWNER_PASSWORD.length }));
app.listen(PORT, () => console.log('PROFIT REAPER AI running on port ' + PORT));
