const express = require('express'), crypto = require('crypto'), path = require('path');
let nodemailer = null; try { nodemailer = require('nodemailer'); } catch (e) {}
const app = express();
app.use(express.json({ limit: '2mb' }));
const PUB = ['index.html','login.html','register.html','app.html','admin.html','style.css','bg.js','robot.jpg','ProfitReaperBridge.mq5'];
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
const TSECRET = String(process.env.TOKEN_SECRET || process.env.OWNER_PASSWORD || rnd(16)).trim();
const WEEK = 604800000, weekNo = () => Math.floor(Date.now() / WEEK);
const mkTok = (email, w, salt) => 'PR-' + crypto.createHmac('sha256', TSECRET).update(email + ':' + w + ':' + (salt || 0)).digest('hex').slice(0, 24);
function syncTokens(u) { // this week's token + last week's token both work
  const cur = mkTok(u.email, weekNo(), u.salt), prev = mkTok(u.email, weekNo() - 1, u.salt);
  for (const t of [u.eaToken, u.prevToken]) if (t && t !== cur && t !== prev) byToken.delete(t);
  u.eaToken = cur; u.prevToken = prev; byToken.set(cur, u); byToken.set(prev, u);
}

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
const SYMBOLS = ['EURUSD','GBPUSD','USDJPY','XAUUSD','XAUUSDMICRO','BTCUSD',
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
// ---------- analysis (SMC style) ----------
function analyze(c) {
  const n = c.length, sw = [], d = dp(c[n-1].c);
  for (let i = 2; i < n - 2; i++) {
    if ([-2,-1,1,2].every(k => c[i].h > c[i+k].h)) sw.push({ i, t: 'H', p: c[i].h });
    if ([-2,-1,1,2].every(k => c[i].l < c[i+k].l)) sw.push({ i, t: 'L', p: c[i].l });
  }
  const hs = sw.filter(x => x.t === 'H'), ls = sw.filter(x => x.t === 'L'), H = hs.slice(-2), L = ls.slice(-2);
  const last = c[n-1].c, atr = c.slice(-14).reduce((a, x) => a + (x.h - x.l), 0) / 14, f2 = v => v.toFixed(d);
  const F = { BOS:null, CHOCH:null, SMC:null, Supply:null, Demand:null, 'Order Block':null, FVG:null, 'Liquidity Sweep':null, Breaker:null, 'HH/HL':null, 'LH/LL':null, Trend:null, Range:null, 'S/R':null };
  const ann = { sw: [], zones: [], bos: null, sweep: null };
  hs.forEach((x, k) => ann.sw.push({ i: x.i, p: x.p, t: 'H', l: k ? (x.p > hs[k-1].p ? 'HH' : 'LH') : 'H' }));
  ls.forEach((x, k) => ann.sw.push({ i: x.i, p: x.p, t: 'L', l: k ? (x.p > ls[k-1].p ? 'HL' : 'LL') : 'L' }));
  let score = 0, hh = false, hl = false, lh = false, ll = false; const why = [];
  if (H.length === 2 && L.length === 2) {
    hh = H[1].p > H[0].p; hl = L[1].p > L[0].p; lh = !hh; ll = !hl;
    if (hh && hl) { F['HH/HL'] = 'Higher High + Higher Low'; score += 2; why.push('Higher High', 'Higher Low'); }
    else if (lh && ll) { F['LH/LL'] = 'Lower High + Lower Low'; score -= 2; why.push('Lower High', 'Lower Low'); }
    else if (hh) { score += 1; why.push('Higher High'); } else if (ll) { score -= 1; why.push('Lower Low'); }
  }
  const trend = score >= 2 ? 'Uptrend' : score <= -2 ? 'Downtrend' : 'Range';
  F.Trend = trend; if (trend === 'Range') F.Range = 'Price ranging between swing levels';
  const lH = H[H.length-1], lL = L[L.length-1];
  if (lH && last > lH.p) { F.BOS = 'Bullish'; score += 2; why.push('BOS Bullish'); ann.bos = { dir: 'Bullish', p: lH.p, i0: lH.i, i1: n-1 };
    if (trend === 'Downtrend' || (lh && ll)) { F.CHOCH = 'Bullish'; score += 1; why.push('CHOCH Bullish'); }
    if (last - lH.p < 0.6 * atr) { F.Breaker = 'Bullish (retest of broken supply)'; why.push('Breaker retest'); } }
  if (lL && last < lL.p) { F.BOS = 'Bearish'; score -= 2; why.push('BOS Bearish'); ann.bos = { dir: 'Bearish', p: lL.p, i0: lL.i, i1: n-1 };
    if (trend === 'Uptrend' || (hh && hl)) { F.CHOCH = 'Bearish'; score -= 1; why.push('CHOCH Bearish'); }
    if (lL.p - last < 0.6 * atr) { F.Breaker = 'Bearish (retest of broken demand)'; why.push('Breaker retest'); } }
  if (lL && last >= lL.p && last - lL.p < 1.5 * atr) { F.Demand = 'Demand respected near ' + f2(lL.p); score += 1; why.push('Demand respected'); ann.zones.push({ type: 'Demand', i: lL.i, lo: lL.p, hi: lL.p + 0.5 * atr }); }
  if (lH && last <= lH.p && lH.p - last < 1.5 * atr) { F.Supply = 'Supply respected near ' + f2(lH.p); score -= 1; why.push('Supply respected'); ann.zones.push({ type: 'Supply', i: lH.i, lo: lH.p - 0.5 * atr, hi: lH.p }); }
  for (let i = n - 2; i > n - 30; i--) {
    if (Math.abs(c[i+1].c - c[i+1].o) > 1.5 * atr && (c[i].c > c[i].o) !== (c[i+1].c > c[i+1].o)) {
      const bull = c[i+1].c > c[i+1].o; F['Order Block'] = (bull ? 'Bullish' : 'Bearish') + ' OB ' + f2(c[i].l) + ' - ' + f2(c[i].h);
      ann.zones.push({ type: 'OB', i, lo: c[i].l, hi: c[i].h, dir: bull ? 'Bullish' : 'Bearish' }); break; } }
  for (let i = n - 1; i > n - 20; i--) {
    if (c[i-2].h < c[i].l) { F.FVG = 'Bullish gap ' + f2(c[i-2].h) + ' - ' + f2(c[i].l); ann.zones.push({ type: 'FVG', i: i-2, lo: c[i-2].h, hi: c[i].l }); break; }
    if (c[i-2].l > c[i].h) { F.FVG = 'Bearish gap ' + f2(c[i].h) + ' - ' + f2(c[i-2].l); ann.zones.push({ type: 'FVG', i: i-2, lo: c[i].h, hi: c[i-2].l }); break; } }
  for (let i = n - 4; i < n; i++) {
    if (lL && c[i].l < lL.p && last > lL.p) { F['Liquidity Sweep'] = 'Sell-side liquidity swept, bullish'; score += 1; why.push('Liquidity sweep (sell-side)'); ann.sweep = { i, p: c[i].l, dir: 'Bullish' }; break; }
    if (lH && c[i].h > lH.p && last < lH.p) { F['Liquidity Sweep'] = 'Buy-side liquidity swept, bearish'; score -= 1; why.push('Liquidity sweep (buy-side)'); ann.sweep = { i, p: c[i].h, dir: 'Bearish' }; break; } }
  const sup = lL ? lL.p : Math.min(...c.slice(-30).map(x => x.l)), res = lH ? lH.p : Math.max(...c.slice(-30).map(x => x.h));
  F['S/R'] = 'Support ' + f2(sup) + ' / Resistance ' + f2(res); ann.levels = [{ p: sup, t: 'S' }, { p: res, t: 'R' }];
  if (F.BOS || F.CHOCH || F['Order Block'] || F.FVG || F['Liquidity Sweep']) F.SMC = 'Smart-money structure present';
  return { F, score, why, trend, atr, last, H, L, ann };
}
function makeSignal(sym, cs, live, tf) {
  const FZ = tf === '1m' ? 5 : 3;
  const c = cs, a = analyze(c), d = dp(a.last);
  const h = []; for (let i = 0; i + FZ - 1 < c.length; i += FZ) { const g = c.slice(i, i + FZ); h.push({ o: g[0].o, c: g[g.length-1].c, h: Math.max(...g.map(x => x.h)), l: Math.min(...g.map(x => x.l)) }); }
  const htf = h.length > 20 ? Math.sign(analyze(h).score) : 0;
  let side = a.score > 0 ? 'BUY' : a.score < 0 ? 'SELL' : null, mom = false;
  if (!side) { const sma = c.slice(-20).reduce((s, x) => s + x.c, 0) / 20; side = a.last >= sma ? 'BUY' : 'SELL'; mom = true; a.why.push(side === 'BUY' ? 'Price above 20 SMA (momentum)' : 'Price below 20 SMA (momentum)'); }
  const dir = side === 'BUY' ? 1 : -1, conf = Math.abs(a.score);
  if (htf === dir) a.why.push((tf === '1m' ? '5m' : '15m') + ' trend agrees'); else if (htf) a.why.push('Warning: ' + (tf === '1m' ? '5m' : '15m') + ' trend disagrees');
  const grade = !mom && conf >= 3 && htf === dir ? 'A' : !mom && conf >= 2 ? 'B' : 'C';
  const entry = a.last; let sl;
  if (side === 'BUY') { const sp = a.L.length ? a.L[a.L.length-1].p : entry - 1.5 * a.atr; sl = Math.min(sp - 0.1 * a.atr, entry - 0.8 * a.atr); }
  else { const rp = a.H.length ? a.H[a.H.length-1].p : entry + 1.5 * a.atr; sl = Math.max(rp + 0.1 * a.atr, entry + 0.8 * a.atr); }
  let r = Math.abs(entry - sl); r = Math.min(1.5 * a.atr, Math.max(0.8 * a.atr, r)); sl = entry - dir * r; // tight scalping stop
  const sma20 = c.slice(-20).reduce((q, x) => q + x.c, 0) / 20, ext = (a.last - sma20) / a.atr, chase = dir > 0 ? ext > 1.5 : ext < -1.5;
  return { symbol: sym, side, grade, confidence: conf, risk: +r.toFixed(d), chase, ext: +ext.toFixed(2), tf: tf || '5m', entry: +entry.toFixed(d), sl: +sl.toFixed(d), tp1: +(entry + dir * r).toFixed(d), tp2: +(entry + dir * 2 * r).toFixed(d),
    why: a.why.length ? a.why : ['No strong structure, momentum bias'], trend: a.trend, found: a.F, ann: a.ann,
    source: 'LIVE candles from your MT5', time: new Date().toISOString() };
}
function chartData(sig, cs) { const n = cs.length, off = Math.max(0, n - 90), sh = i => i - off;
  const ann = JSON.parse(JSON.stringify(sig.ann)); ann.sw = ann.sw.map(x => ({ ...x, i: sh(x.i) })).filter(x => x.i >= 0); ann.zones.forEach(z => z.i = Math.max(0, sh(z.i)));
  if (ann.bos) { ann.bos.i0 = Math.max(0, sh(ann.bos.i0)); ann.bos.i1 = sh(ann.bos.i1); } if (ann.sweep) ann.sweep.i = sh(ann.sweep.i);
  return { candles: cs.slice(off).map(x => ({ o: x.o, h: x.h, l: x.l, c: x.c })), ann }; }

// ---------- MetaApi cloud connection (login + password, no EA) ----------
let MetaApi = null; try { const m = require('metaapi.cloud-sdk'); MetaApi = m.default || m; } catch (e) {}
let mapi = null; const conns = new Map();
const getApi = () => (!MetaApi || !process.env.METAAPI_TOKEN) ? null : (mapi = mapi || new MetaApi(process.env.METAAPI_TOKEN));
function blog(u, t) { u.botLog.unshift(new Date().toISOString().slice(11, 19) + '  ' + t); u.botLog.length = Math.min(u.botLog.length, 60); }
async function brokerConnect(u, d) {
  const api = getApi(); u.broker = { status: 'connecting', msg: 'Logging in to your broker... this can take 1-3 minutes.', broker: d.broker, server: d.server, login: d.login, type: d.type };
  try {
    const old = conns.get(u.email); if (old) { try { await old.conn.close(); } catch (e) {} conns.delete(u.email); }
    const list = await api.metatraderAccountApi.getAccountsWithInfiniteScrollPagination();
    let acc = list.find(a => String(a.login) === d.login && a.server === d.server);
    if (acc) await acc.update({ password: d.password, name: 'PR ' + u.email, server: d.server });
    else acc = await api.metatraderAccountApi.createAccount({ name: 'PR ' + u.email, type: 'cloud', login: d.login, password: d.password, server: d.server, platform: 'mt5', magic: 770077, application: 'MetaApi' });
    d.password = null; u.broker.accountId = acc.id;
    await acc.deploy(); await acc.waitConnected({ timeoutInSeconds: 300 });
    const conn = acc.getRPCConnection(); await conn.connect(); await conn.waitSynchronized({ timeoutInSeconds: 180 });
    conns.set(u.email, { account: acc, conn, syms: null });
    u.broker.status = 'connected'; u.broker.msg = 'Connected'; push(u, 'MT5 account connected: ' + d.server + ' / ' + d.login);
  } catch (e) { u.broker = { ...u.broker, status: 'error', msg: String((e && e.message) || e).slice(0, 400) }; }
}
async function restoreBroker(u) {
  const api = getApi(); if (!api || !u.broker || !u.broker.accountId) return;
  try { u.broker.status = 'connecting'; u.broker.msg = 'Reconnecting after restart...';
    const acc = await api.metatraderAccountApi.getAccount(u.broker.accountId); if (acc.state !== 'DEPLOYED') await acc.deploy();
    await acc.waitConnected({ timeoutInSeconds: 300 }); const conn = acc.getRPCConnection(); await conn.connect(); await conn.waitSynchronized({ timeoutInSeconds: 180 });
    conns.set(u.email, { account: acc, conn, syms: null }); u.broker.status = 'connected'; u.broker.msg = 'Connected'; blog(u, 'RECONNECTED after server restart');
  } catch (e) { u.broker.status = 'error'; u.broker.msg = 'Reconnect failed: ' + String(e.message || e).slice(0, 200); }
}
async function symFor(u, base) {
  const c = conns.get(u.email); if (!c) return base; if (!c.syms) c.syms = await c.conn.getSymbols();
  if (c.syms.includes(base)) return base; const k = x => x.replace(/[ ._-]/g, '').toLowerCase(), b = k(base);
  return c.syms.filter(x => k(x).startsWith(b)).sort((x, y) => x.length - y.length)[0] || null;
}
async function getCandles(u, sym, tf) {
  tf = ['1m', '5m', '15m'].includes(tf) ? tf : '1m'; const c = conns.get(u.email);
  if (c) { try { const bs = await symFor(u, sym); if (bs) { const r = await c.account.getHistoricalCandles(bs, tf, undefined, 150);
    if (r && r.length > 40) { const a = r.slice().sort((x, y) => new Date(x.time) - new Date(y.time)), all = a.map(x => ({ o: x.open, h: x.high, l: x.low, c: x.close }));
      return { c: all, closed: all.slice(0, -1), ct: new Date(a[a.length - 2].time).getTime(), live: true }; } } } catch (e) {} }
  const nk2 = x => x.replace(/[ ._-]/g, '').toLowerCase(); let l = candles.get(sym);
  if (!l) for (const [key, v] of candles) if (nk2(key).startsWith(nk2(sym)) && nk2(key).length - nk2(sym).length <= 3) { l = v; break; }
  if (l && Date.now() - l.t < 600000) return { c: l.c, closed: l.c.slice(0, -1), ct: null, live: true };
  return { c: null, live: false };
}
async function placeOrder(u, o) {
  const c = conns.get(u.email);
  if (!c) { u.queue.push({ id: rnd(4), symbol: o.symbol, side: o.side, sl: o.sl, tp: o.tp, riskPct: o.riskPct, lotMode: o.lotMode || 'risk', lot: o.lot || 0, growEvery: o.growEvery || 100, baseBal: o.baseBal || 0 }); return 'queued for EA'; }
  const bs = await symFor(u, o.symbol); if (!bs) throw new Error('Symbol not offered by your broker: ' + o.symbol);
  const spec = await c.conn.getSymbolSpecification(bs), pr = await c.conn.getSymbolPrice(bs), buy = o.side === 'BUY', px = buy ? pr.ask : pr.bid;
  const dg = spec.digits != null ? spec.digits : 5, sl = +(o.slDist ? (buy ? px - o.slDist : px + o.slDist) : o.sl).toFixed(dg), tp = +(o.tpDist ? (buy ? px + o.tpDist : px - o.tpDist) : o.tp).toFixed(dg);
  if (buy ? (sl >= px || tp <= px) : (sl <= px || tp >= px)) throw new Error('SL/TP no longer valid vs price');
  const info = await c.conn.getAccountInformation(), perLot = Math.abs(px - sl) * (spec.contractSize || 100000), step = spec.volumeStep || 0.01;
  const mn = spec.minVolume || 0.01, mx = spec.maxVolume || 100; let lot;
  if (o.lotMode === 'fixed') lot = +o.lot || mn;
  else if (o.lotMode === 'auto') { // smallest lot, +1 step for every growEvery $ of profit since START
    lot = mn + step * Math.max(0, Math.floor((info.balance - (o.baseBal || info.balance)) / (o.growEvery || 100))); const cap = info.balance * 0.10;
    if (perLot * lot > cap) { lot = Math.floor(cap / perLot / step) * step; if (lot < mn) throw new Error('Account too small: even the minimum lot risks over 10% on ' + bs); }
  } else lot = perLot > 0 ? info.balance * o.riskPct / 100 / perLot : mn;
  const dec = Math.max(2, (String(step).split('.')[1] || '').length);
  lot = +Math.max(mn, Math.min(o.lotMode ? mx : Math.min(mx, 5), Math.floor(lot / step + 1e-9) * step)).toFixed(dec);
  const r = buy ? await c.conn.createMarketBuyOrder(bs, lot, sl, tp, { comment: 'ProfitReaper' }) : await c.conn.createMarketSellOrder(bs, lot, sl, tp, { comment: 'ProfitReaper' });
  return `${o.side} ${bs} lot ${lot} @ ${px} (${r.stringCode || 'ok'})`;
}
setInterval(async () => {
  for (const [email, c] of conns) { const u = users.get(email); if (!u) continue;
    try { const [i, p] = await Promise.all([c.conn.getAccountInformation(), c.conn.getPositions()]); u.positions = p.map(x => ({ ...x, ageSec: x.time ? (Date.now() - new Date(x.time).getTime()) / 1000 : null }));
      u.ea = { lastBeat: Date.now(), balance: i.balance, equity: i.equity, currency: i.currency, server: u.broker.server, company: i.broker || u.broker.broker, login: i.login || u.broker.login, demo: u.broker.type === 'Demo', trades: p.length };
    } catch (e) {} }
}, 5000);

// ---------- helpers ----------
function auth(req, res, next) {
  const u = sessions.get(req.get('x-auth')); if (!u) return res.status(401).json({ error: 'Not logged in' });
  req.user = users.get(u); next();
}
function push(u, text) { if (!u.notify) return; u.notes.unshift({ id: rnd(4), text, time: new Date().toISOString(), read: false }); u.notes.length = Math.min(u.notes.length, 50); }
const connected = u => u.ea.lastBeat && Date.now() - u.ea.lastBeat < 30000;
function newUser(email, pw, prof = {}) {
  const u = { email, pass: hash(pw), name: prof.name || '', surname: prof.surname || '', phone: prof.phone || '', country: prof.country || '', owner: !!prof.owner, broker: null, positions: [], botLog: [], custom: [], closeQ: [], closing: {}, cool: {}, salt: 0, eaToken: '', prevToken: '', ea: {}, autoTrading: true, notify: true, notes: [], queue: [],
    bot: { running: false, sendToMT5: false, maxOpen: 3, seconds: 5, target: 0.5, scaleTarget: true, tf: '1m', rescan: false, seen: {}, risk: 1, lotMode: 'auto', lot: 0.01, growEvery: 100, baseBal: 0, symbols: ['EURUSD','GBPUSD','USDJPY','XAUUSD','BTCUSD'], grades: 'A', exit: 'quick', pMin: 3, pMax: 5, lMin: 4, lMax: 6, cursor: 0, last: 0 } };
  users.set(email, u); syncTokens(u); return u;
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
const okSym = (u, x) => SYMBOLS.includes(x) || (u && u.custom.includes(x));
app.get('/api/symbols', (req, res) => { const u = users.get(sessions.get(req.get('x-auth'))); res.json({ symbols: [...SYMBOLS, ...(u ? u.custom : [])] }); });
app.post('/api/symbols/add', auth, (req, res) => {
  const n = String(req.body.name || '').trim();
  if (!/^[A-Za-z0-9 ._#-]{2,30}$/.test(n)) return res.status(400).json({ error: 'Type the symbol exactly as it appears in your MT5 (letters/numbers only).' });
  if (!okSym(req.user, n)) req.user.custom.push(n); res.json({ symbols: [...SYMBOLS, ...req.user.custom] });
});
app.post('/api/signal', auth, async (req, res) => {
  const sym = req.body.symbol; if (!okSym(req.user, sym)) return res.status(400).json({ error: 'Unknown symbol' });
  try { const tf = ['1m', '5m', '15m'].includes(req.body.tf) ? req.body.tf : '1m', cd = await getCandles(req.user, sym, tf); if (!cd.c) return res.status(409).json({ error: 'No live prices yet. Open the Connect MT5 tab and connect your account first. This app never shows made-up prices.' });
    const sig = makeSignal(sym, cd.c, true, tf);
    if (!req.body.scan) push(req.user, `${sig.side} ${sym} @ ${sig.entry} (grade ${sig.grade})`);
    res.json({ ...sig, ...chartData(sig, cd.c) }); } catch (e) { res.status(500).json({ error: 'Analysis failed: ' + e.message }); }
});

// ---------- EA ----------
app.post('/api/ea/register', auth, (req, res) => { // regenerate token
  req.user.salt++; syncTokens(req.user); req.user.ea = {}; res.json({ token: req.user.eaToken });
});
app.post('/api/ea/heartbeat', (req, res) => {
  const u = byToken.get(req.body.token); if (!u) return res.status(401).json({ error: 'Bad token' });
  const b = req.body; u.ea = { lastBeat: Date.now(), balance: +b.balance, equity: +b.equity, currency: b.currency, server: b.server, company: b.company, login: b.login, demo: !!b.demo, trades: +b.trades || 0 };
  if (Array.isArray(b.positions)) u.positions = b.positions.slice(0, 40).map(p => ({ id: String(p.id), symbol: String(p.symbol), type: String(p.type), volume: +p.volume, profit: +p.profit, ageSec: +p.age, comment: String(p.comment || '') }));
  if (Array.isArray(b.candles) && b.symbol && b.candles.length > 30) candles.set(String(b.symbol).replace(/[^A-Za-z0-9 ().]/g, ''), { t: Date.now(), c: b.candles });
  res.json({ ok: true, autoTrading: u.autoTrading, exitOn: u.bot.running && u.bot.exit === 'timed', pMin: u.bot.pMin, pMax: u.bot.pMax, lMin: u.bot.lMin, lMax: u.bot.lMax });
});
app.get('/api/ea/status', auth, (req, res) => {
  const u = req.user; res.json({ connected: !!connected(u), ...u.ea, token: u.eaToken, tokenExpires: (weekNo() + 1) * WEEK, autoTrading: u.autoTrading, bot: u.bot, queued: u.queue.length, broker: u.broker, cloud: !!getApi(), botLog: u.botLog, positions: (u.positions || []).map(p => ({ id: p.id, symbol: p.symbol, type: String(p.type).replace('POSITION_TYPE_', ''), volume: p.volume, profit: p.profit })) });
});
app.post('/api/ea/settings', auth, (req, res) => {
  const u = req.user, b = req.body;
  if (typeof b.autoTrading === 'boolean') u.autoTrading = b.autoTrading;
  if (b.bot) { const k = u.bot, x = b.bot;
    if (x.running === true && !connected(u)) return res.status(400).json({ error: 'Connect your MT5 account first (Connect MT5 tab).' });
    if (typeof x.running === 'boolean') { k.running = x.running; if (x.running) { k.last = 0; k.baseBal = u.ea.balance || 0; blog(u, 'SERVER CONNECTED'); blog(u, 'BOT RUNNING'); blog(u, 'ALLOWED: ' + k.symbols.length + ' symbols'); } else blog(u, 'BOT STOPPED'); }
    if (Array.isArray(x.symbols)) { k.symbols = x.symbols.filter(z => okSym(u, z)).slice(0, 80); k.cursor = 0; if (k.running) blog(u, 'ALLOWED: ' + k.symbols.length + ' symbols (updated)'); }
    if (['A', 'AB'].includes(x.grades)) k.grades = x.grades;
    if (['fixed', 'auto', 'risk'].includes(x.lotMode)) k.lotMode = x.lotMode;
    if (x.lot != null) k.lot = Math.max(0.001, Math.min(100, +x.lot || k.lot));
    if (x.growEvery != null) k.growEvery = Math.max(1, Math.min(1000000, +x.growEvery || k.growEvery));
    if (['quick', 'timed', 'sltp'].includes(x.exit)) k.exit = x.exit;
    if (x.target != null) k.target = Math.max(0.05, Math.min(100000, +x.target || k.target));
    if (typeof x.scaleTarget === 'boolean') k.scaleTarget = x.scaleTarget;
    if (['1m', '5m'].includes(x.tf)) { k.tf = x.tf; k.seen = {}; }
    const mm = (v, d) => Math.max(0.2, Math.min(120, +v || d));
    if (x.pMin != null) { k.pMin = mm(x.pMin, k.pMin); k.pMax = Math.max(k.pMin, mm(x.pMax, k.pMax)); k.lMin = mm(x.lMin, k.lMin); k.lMax = Math.max(k.lMin, mm(x.lMax, k.lMax)); }
    if (typeof x.sendToMT5 === 'boolean') k.sendToMT5 = x.sendToMT5;
    k.maxOpen = Math.max(1, Math.min(50, +x.maxOpen || k.maxOpen)); k.seconds = Math.max(5, Math.min(86400, +x.seconds || k.seconds)); k.risk = Math.max(0.1, Math.min(10, +x.risk || k.risk)); }
  res.json({ autoTrading: u.autoTrading, bot: u.bot });
});
app.get('/api/ea/order', (req, res) => { // EA polling queue
  const u = byToken.get(req.query.token); if (!u) return res.status(401).json({ error: 'Bad token' });
  const orders = u.autoTrading ? u.queue.splice(0, 5) : []; res.json({ orders, closes: u.closeQ.splice(0) });
});
app.post('/api/ea/order', (req, res) => {
  if (req.body.token) { // EA reporting a result
    const u = byToken.get(req.body.token); if (!u) return res.status(401).json({ error: 'Bad token' });
    const m = String(req.body.msg || '').slice(0, 120); blog(u, (req.body.ok ? 'EA ' : 'EA FAILED ') + m); push(u, m.startsWith('TIME EXIT') ? m : `${req.body.ok ? 'Order placed' : 'Order FAILED'}: ${m}`); return res.json({ ok: true });
  }
  auth(req, res, () => { // user queuing an order
    const u = req.user, b = req.body;
    if (!connected(u)) return res.status(400).json({ error: 'MT5 EA is not connected.' });
    if (!u.autoTrading) return res.status(400).json({ error: 'Auto-Trading is OFF.' });
    if (!okSym(u, b.symbol) || !['BUY','SELL'].includes(b.side)) return res.status(400).json({ error: 'Bad order' });
    placeOrder(u, { symbol: b.symbol, side: b.side, sl: +b.sl, tp: +b.tp, riskPct: Math.max(0.1, Math.min(10, +b.riskPct || 1)) })
      .then(m => { push(u, 'Order: ' + m); blog(u, 'MANUAL ' + m); res.json({ ok: true, msg: m }); }).catch(e => res.status(400).json({ error: e.message }));
  });
});

// ---------- broker routes ----------
app.post('/api/broker/connect', auth, (req, res) => {
  if (!getApi()) return res.status(503).json({ error: 'Account connection is not enabled yet. The owner must add METAAPI_TOKEN in Render.' });
  const b = req.body, d = { broker: clean(b.broker, 30), server: clean(b.server, 60), type: b.type === 'Real' ? 'Real' : 'Demo', login: String(b.login || '').replace(/\D/g, ''), password: String(b.password || '') };
  if (!d.login || !d.server || !d.password) return res.status(400).json({ error: 'Server, login and password are required.' });
  brokerConnect(req.user, d); res.json({ ok: true });
});
app.post('/api/broker/disconnect', auth, async (req, res) => {
  const u = req.user, c = conns.get(u.email); if (c) { try { await c.conn.close(); await c.account.undeploy(); } catch (e) {} conns.delete(u.email); }
  u.broker = null; u.ea = {}; u.bot.running = false; res.json({ ok: true });
});

app.post('/api/bot/closeall', auth, async (req, res) => {
  const u = req.user, c = conns.get(u.email); if (!c) return res.status(400).json({ error: 'Connect your MT5 account first.' });
  try { let n = 0; for (const p of await c.conn.getPositions()) { await c.conn.closePosition(p.id); n++; } blog(u, 'CLOSED ALL TRADES (' + n + ')'); res.json({ ok: true, closed: n }); }
  catch (e) { res.status(400).json({ error: e.message }); }
});

async function closePos(u, p) { const c = conns.get(u.email); u.closing[p.id] = Date.now(); if (c) await c.conn.closePosition(p.id); else u.closeQ.push(p.id); }
const nk = x => String(x).replace(/[ ._-]/g, '').toLowerCase();
const hsh = t => { let h = 0; for (const ch of String(t)) h = (h * 31 + ch.charCodeAt(0)) >>> 0; return h; };
const minLot = async (u, sym) => { const c = conns.get(u.email); if (!c) return 0.01; c.mins = c.mins || {};
  if (c.mins[sym] == null) { try { c.mins[sym] = (await c.conn.getSymbolSpecification(sym)).minVolume || 0.01; } catch (e) { c.mins[sym] = 0.01; } } return c.mins[sym]; };
let exitBusy = false;
setInterval(async () => { // fast exit manager (every 1.5s): quick profit target / timed exit
  if (exitBusy) return; exitBusy = true;
  try { for (const u of users.values()) {
    const k = u.bot; if (!k.running || k.exit === 'sltp' || !connected(u) || !u.autoTrading) continue;
    const c = conns.get(u.email); if (!c && k.exit !== 'quick') continue; // EA users in timed mode: the EA closes trades itself
    if (c) { try { u.positions = (await c.conn.getPositions()).map(x => ({ ...x, ageSec: x.time ? (Date.now() - new Date(x.time).getTime()) / 1000 : null })); } catch (e) { continue; } }
    for (const p of u.positions || []) {
      if (!(/ProfitReaper/i.test(p.comment || '') || Number(p.magic) === 770077) || p.ageSec == null || (u.closing[p.id] && Date.now() - u.closing[p.id] < 8000)) continue;
      const win = p.profit > 0; let why = null;
      if (k.exit === 'quick') {
        const tgt = k.target * (k.scaleTarget ? Math.max(1, p.volume / await minLot(u, p.symbol)) : 1);
        if (p.profit >= tgt) why = 'PROFIT TARGET $' + tgt.toFixed(2);
        else if (!win && p.ageSec >= (k.lMin + (hsh(p.id) % 1000 / 1000) * (k.lMax - k.lMin)) * 60) why = 'LOSS TIME-STOP';
      } else { const a = win ? k.pMin : k.lMin, b = win ? k.pMax : k.lMax; if (p.ageSec >= (a + (hsh(p.id) % 1000 / 1000) * (b - a)) * 60) why = 'TIMED EXIT'; }
      if (!why) continue;
      try { await closePos(u, p); u.cool[nk(p.symbol)] = Date.now() + (win ? 3000 : 20000); k.rescan = true;
        blog(u, `${why} - closed ${p.symbol} ${win ? 'in profit' : 'in loss'} ${(+p.profit).toFixed(2)} after ${p.ageSec < 120 ? Math.round(p.ageSec) + 's' : (p.ageSec / 60).toFixed(1) + ' min'} - rescanning`); }
      catch (e) { blog(u, 'CLOSE FAILED ' + p.symbol + ': ' + e.message); }
    } } } finally { exitBusy = false; }
}, 1500);

// ---------- bot loop (multi-symbol auto trader) ----------
const PRESETS = { majors: ['EURUSD','GBPUSD','USDJPY','XAUUSD','BTCUSD'], synthetics: SYMBOLS.filter(x => /Volatility|Boom|Crash|Step|Range|Gain|Pain|FX/.test(x)), all: SYMBOLS };
let botBusy = false;
setInterval(async () => {
  if (botBusy) return; botBusy = true;
  try { for (const u of users.values()) {
    const k = u.bot; if (k.running && !connected(u) && Date.now() - (k.offLog || 0) > 60000) { k.offLog = Date.now(); blog(u, 'WAITING: MT5 is offline (laptop/EA/connection). The bot resumes by itself when it is back.'); }
    if (!k.running || !connected(u) || !u.autoTrading) continue;
    const forced = !!k.rescan; if (!forced && Date.now() - k.last < k.seconds * 1000) continue; k.last = Date.now(); k.rescan = false; k.seen = k.seen || {};
    const list = k.symbols; if (!list.length) { blog(u, 'No symbols selected - pick symbols'); continue; }
    const n = Math.min(list.length, forced ? 10 : 6), win = []; for (let j = 0; j < n; j++) win.push(list[(k.cursor + j) % list.length]); k.cursor = (k.cursor + n) % list.length;
    if (forced || Date.now() - (k.scanLog || 0) > 30000) { k.scanLog = Date.now(); blog(u, (forced ? 'RESCAN ' : 'SCAN ') + win.join(', ').slice(0, 70)); }
    let open = (u.ea.trades || 0) + u.queue.filter(q => !q.action).length; const held = (u.positions || []).map(p => nk(p.symbol));
    for (const sym of win) {
      if (open >= k.maxOpen) { if (forced) blog(u, 'MAX OPEN reached (' + k.maxOpen + ')'); break; }
      try { const cd = await getCandles(u, sym, k.tf); if (!cd.live) continue;
        if (cd.ct && !forced && k.seen[sym] === cd.ct) continue; if (cd.ct) k.seen[sym] = cd.ct; // one decision per closed candle
        const sg = makeSignal(sym, cd.closed, true, k.tf);
        if (k.grades === 'AB' ? sg.grade === 'C' : sg.grade !== 'A') continue;
        if (sg.chase) { k.sk = k.sk || {}; if (Date.now() - (k.sk[sym] || 0) > 60000) { k.sk[sym] = Date.now(); blog(u, `SKIP ${sg.side} ${sym}: price already stretched (no chasing)`); } continue; }
        if (Object.keys(u.cool).some(q => u.cool[q] > Date.now() && (q.startsWith(nk(sym)) || nk(sym).startsWith(q)))) continue; if (held.some(h => h.startsWith(nk(sym)))) continue;
        if (!k.sendToMT5) { blog(u, `SIGNAL ${sg.side} ${sym} (orders OFF)`); continue; }
        const m = await placeOrder(u, { symbol: sym, side: sg.side, sl: sg.sl, tp: sg.tp1, slDist: sg.risk, tpDist: sg.risk, riskPct: k.risk, lotMode: k.lotMode || 'auto', lot: k.lot, growEvery: k.growEvery, baseBal: k.baseBal || u.ea.balance }); open++;
        blog(u, `OPEN ${m} SL ${sg.risk} away, TP ${sg.risk} away`); push(u, `Bot opened ${sg.side} ${sym}`);
      } catch (e) { blog(u, 'FAILED ' + sym + ': ' + e.message); }
    } } } finally { botBusy = false; }
}, 5000);

setInterval(() => { for (const u of users.values()) syncTokens(u); }, 3600000);
if (process.env.RENDER_EXTERNAL_URL) setInterval(() => { if ([...users.values()].some(u => u.bot.running)) fetch(process.env.RENDER_EXTERNAL_URL + '/api/health').catch(() => {}); }, 600000);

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
// ---------- optional persistence (free Upstash Redis): keeps accounts, bot settings and broker links across restarts ----------
const UP = { url: envv('UPSTASH_REDIS_REST_URL').replace(/\/$/, ''), tok: envv('UPSTASH_REDIS_REST_TOKEN') };
const upCmd = async arr => (await fetch(UP.url, { method: 'POST', headers: { Authorization: 'Bearer ' + UP.tok }, body: JSON.stringify(arr) })).json();
async function saveState() {
  if (!UP.url) return;
  const snap = { users: [...users.values()].map(u => ({ email: u.email, pass: u.pass, name: u.name, surname: u.surname, phone: u.phone, country: u.country, owner: u.owner, custom: u.custom, salt: u.salt, autoTrading: u.autoTrading, notify: u.notify, bot: u.bot,
    broker: u.broker && u.broker.accountId ? { broker: u.broker.broker, server: u.broker.server, login: u.broker.login, type: u.broker.type, accountId: u.broker.accountId } : null })), keys: [...keys], sessions: [...sessions] };
  try { await upCmd(['SET', 'pr_state', JSON.stringify(snap)]); } catch (e) { console.log('Save failed:', e.message); }
}
async function loadState() {
  if (!UP.url) { console.log('NOTE: no UPSTASH_REDIS_REST_URL set - data is lost when Render restarts.'); return; }
  try { const r = await upCmd(['GET', 'pr_state']); if (!r.result) return; const st = JSON.parse(r.result);
    for (const d of st.users) { const u = newUser(d.email, 'x'); Object.assign(u, d); u.bot.last = 0; syncTokens(u); }
    st.keys.forEach(([c, k]) => keys.set(c, k)); st.sessions.forEach(([t, e]) => sessions.set(t, e)); console.log('State restored:', users.size, 'users');
  } catch (e) { console.log('State load failed:', e.message); }
}
function seedOwner() {
  if (!(OWNER_EMAIL && OWNER_PASSWORD)) return console.log('WARNING: set OWNER_EMAIL and OWNER_PASSWORD in Render to enable the owner login.');
  let u = users.get(OWNER_EMAIL); if (!u) u = newUser(OWNER_EMAIL, OWNER_PASSWORD, { name: 'Founder', owner: true }); else { u.pass = hash(OWNER_PASSWORD); u.owner = true; u.name = 'Founder'; }
  console.log('Owner account ready:', OWNER_EMAIL);
}
app.get('/api/health', (req, res) => res.json({ version: 'v4', ownerConfigured: !!users.get(OWNER_EMAIL), persistent: !!UP.url, cloud: !!getApi(),
  ownerEmail: OWNER_EMAIL ? OWNER_EMAIL.replace(/^(.).*(@.*)$/, '$1***$2') : null, passwordLength: OWNER_PASSWORD.length }));
process.on('SIGTERM', async () => { await saveState(); process.exit(0); });
(async () => { await loadState(); seedOwner(); app.listen(PORT, () => console.log('PROFIT REAPER AI running on port ' + PORT));
  for (const u of users.values()) if (u.broker && u.broker.accountId) restoreBroker(u);
  if (UP.url) setInterval(saveState, 15000); })();
