/* Where do variant C's extra leave calls land, and does 35% of the roll hold up
   as the earlyRead threshold? Sweeps the roll-loss bar over the corpus. */
const fs = require('fs');
const path = require('path');

const BASE = fs.readFileSync('coach_v8.js', 'utf8').replace(/\r\n/g, '\n');
const flatNoBrake = BASE.replace(
  '    if (paceBrake() < 1.01 && !rollIsThin()) return null;',
  '    /* paceBrake gate removed */');

function withRollBar(bar) {
  return flatNoBrake.replace(
    `    var netWeak = (sessionWalletNet() == null) || (sessionWalletNet() < 0);
    if (confident && rtp <= EARLY_WEAK_RTP && netWeak) kind = 'weak';`,
    `    var netWeak = (sessionWalletNet() == null) || (sessionWalletNet() < 0);
    var rollDeep = false;
    try {
      var st0 = S.sessionStartBal, wnet = sessionWalletNet();
      if (st0 != null && +st0 > 0 && wnet != null) rollDeep = (wnet / +st0) <= -${bar};
    } catch (eRD) {}
    if (confident && rollDeep && netWeak) kind = 'weak';
    else if (confident && rtp <= EARLY_WEAK_RTP && netWeak) kind = 'weak';`);
}

function boot(src) {
  const noop = () => {};
  const fakeEl = () => ({ style: {}, className: '', id: '', children: [], parentNode: null,
    appendChild: noop, remove: noop, setAttribute: noop, getAttribute: () => null,
    addEventListener: noop, removeEventListener: noop, contains: () => false,
    getElementsByTagName: () => [], querySelector: () => null,
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 800, height: 600 }),
    textContent: '', title: '', innerHTML: '', offsetWidth: 0, offsetHeight: 0 });
  const store = {};
  const win = { localStorage: { getItem: (k) => (k in store ? store[k] : null),
      setItem: (k, v) => { store[k] = String(v); }, removeItem: (k) => { delete store[k]; } },
    document: { getElementById: () => null, createElement: fakeEl, body: fakeEl(),
      head: fakeEl(), documentElement: fakeEl(), addEventListener: noop,
      removeEventListener: noop, getElementsByTagName: () => [], querySelector: () => null,
      querySelectorAll: () => [] },
    requestAnimationFrame: () => 1, cancelAnimationFrame: noop, addEventListener: noop,
    removeEventListener: noop, location: { href: 'http://x/', search: '', hash: '' },
    frames: [], innerWidth: 800, innerHeight: 600, devicePixelRatio: 2,
    setTimeout, clearTimeout, setInterval, clearInterval, console,
    performance: { now: () => Date.now() } };
  win.window = win; win.top = win; win.parent = win; win.self = win;
  const sb = { window: win, self: win, top: win, document: win.document,
    atob: (s) => Buffer.from(s, 'base64').toString('binary'),
    requestAnimationFrame: win.requestAnimationFrame, cancelAnimationFrame: noop,
    setInterval, clearInterval, setTimeout, clearTimeout, console,
    navigator: { userAgent: 'replay' }, location: win.location,
    performance: win.performance, devicePixelRatio: 2 };
  return new Function(...Object.keys(sb), src + '\n;return window.__orionBoot;')(...Object.values(sb));
}

const DIR = 'data/coach_sessions';
function walk(d, o) {
  for (const e of fs.readdirSync(d, { withFileTypes: true })) {
    const p = path.join(d, e.name);
    if (e.isDirectory()) walk(p, o);
    else if (e.name.endsWith('.jsonl') && !e.name.startsWith('_')) o.push(p);
  }
  return o;
}
function visits(f) {
  const cps = [];
  for (const line of fs.readFileSync(f, 'utf8').split('\n')) {
    if (!line.trim()) continue;
    let r; try { r = JSON.parse(line); } catch (e) { continue; }
    const pl = r.payload || {};
    if (pl.balance == null || pl.shots == null) continue;
    cps.push({ balance: +pl.balance, spent: +pl.spentSession || 0, paid: +pl.paidSession || 0,
      shots: +pl.shots, kills: +pl.kills || 0, bet: +pl.betNow || 1,
      durMs: +pl.durMs || 0, tierMe: pl.tierMe });
  }
  const eps = []; let cur = [], prev = -1;
  for (const c of cps) {
    if (prev > 5 && c.shots < prev - 2 && cur.length) { eps.push(cur); cur = []; }
    cur.push(c); prev = c.shots;
  }
  if (cur.length) eps.push(cur);
  return eps;
}

const corpus = [];
for (const f of walk(DIR, [])) {
  for (const ep0 of visits(f)) {
    const f0 = ep0.findIndex((c) => c.balance > 0);
    if (f0 < 0) continue;
    const ep = ep0.slice(f0);
    if (ep.length < 6 || ep[ep.length - 1].shots < 100) continue;
    corpus.push(ep);
  }
}

console.log('visits: ' + corpus.length + '\n');
const rows = [];
for (const bar of [0.25, 0.30, 0.35, 0.40, 0.45, 0.50]) {
  const api = boot(withRollBar(bar));
  let calls = 0, exit = 0, better = 0, worse = 0, first = 0, firstN = 0;
  for (const ep of corpus) {
    const start = ep[0].balance, end = ep[ep.length - 1].balance;
    let out; try { out = api.replay(ep); } catch (e) { continue; }
    const leaves = out.steps.filter((s) => s.verdict.indexOf('leave') === 0);
    if (!leaves.length) continue;
    calls += leaves.length;
    if (leaves.length) { firstN++; first += leaves[0].balance - end; }
    const best = leaves.reduce((m, s) => Math.max(m, s.balance), -Infinity);
    const d = best - end;
    exit += d;
    if (d > 0) better++; else if (d < 0) worse++;
  }
  console.log('roll bar -' + (bar * 100).toFixed(0) + '%: calls=' + calls +
    '  first-call=' + first + 'c  best-exit-vs-end=' + exit + 'c  better/worse=' + better + '/' + worse);
}

/* The delta vs shipped, on the visits that changed. */
const a = boot(flatNoBrake);
for (const ep of corpus) {
  let o1, o2;
  try { o1 = a.replay(ep); } catch (e) { continue; }
  const l1 = o1.steps.filter((s) => s.verdict.indexOf('leave') === 0);
  if (!l1.length) continue;
  const kind1 = l1[0].verdict;
  // shipped-equivalent: same file but without the roll rule
  const shipped = boot(BASE);
  let o0; try { o0 = shipped.replay(ep); } catch (e) { continue; }
  const l0 = o0.steps.filter((s) => s.verdict.indexOf('leave') === 0);
  if (!l0.length) {
    console.log('  NEW call on a visit that had none: ' + kind1 +
      ' at ' + l1[0].balance + 'c vs end ' + ep[ep.length - 1].balance + 'c');
  }
}
