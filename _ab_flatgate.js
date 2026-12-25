/* Which gate is actually hiding the leave? A/B three variants of the coach over
   every recorded visit, scored on what a leave call would have been WORTH.

   The two suspects, both seen on 2026-12-23 (ZhanLangChuanS_2062, $5.37 -> $1.82,
   bet 5 the whole visit, zero leave calls):

     flatTableCall()   ends with `if (paceBrake() < 1.01 && !rollIsThin()) return null;`
                       so a slow steady bleed never lets the flat rule speak.
     earlySessionRead() needs RTP <= 0.80 to say 'weak', so a visit that loses
                       66% of a $5.37 roll still reads 'neutral' at RTP 0.95.

   Variants:
     A  shipped
     B  flat_table with the paceBrake gate removed
     C  B + earlyRead treats a deep roll loss (< -35% of the roll) as weak

   Score: the first leave call's exit wallet vs where the visit actually ended.
   That is the money the coach would have saved if its advice had been obeyed. */
const fs = require('fs');
const path = require('path');

const BASE = fs.readFileSync('coach_v8.js', 'utf8').replace(/\r\n/g, '\n');

const flatNoBrake = BASE.replace(
  '    if (paceBrake() < 1.01 && !rollIsThin()) return null;',
  '    /* paceBrake gate removed: a slow bleed at a frozen stake must still speak */');

const earlyRollAware = flatNoBrake.replace(
  `    var netWeak = (sessionWalletNet() == null) || (sessionWalletNet() < 0);
    if (confident && rtp <= EARLY_WEAK_RTP && netWeak) kind = 'weak';`,
  `    var netWeak = (sessionWalletNet() == null) || (sessionWalletNet() < 0);
    /* A deep loss of the ROLL is weak even when RTP still reads healthy: the
       roll is what is actually being spent down. Measured live 2026-12-23:
       $5.37 -> $1.82 (-66%) with RTP 0.95 at every sample, earlyRead 'neutral'
       the whole visit, so no leave rule could fire. */
    var rollDeep = false;
    try {
      var st0 = S.sessionStartBal, wnet = sessionWalletNet();
      if (st0 != null && +st0 > 0 && wnet != null) rollDeep = (wnet / +st0) <= -0.35;
    } catch (eRD) {}
    if (confident && rollDeep && netWeak) kind = 'weak';
    else if (confident && rtp <= EARLY_WEAK_RTP && netWeak) kind = 'weak';`);

const VARIANTS = [
  ['A shipped', BASE],
  ['B flat_table unbraked', flatNoBrake],
  ['C B + roll-deep earlyRead', earlyRollAware],
];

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
    corpus.push({ ep, file: path.basename(f) });
  }
}
const frozen = corpus.filter((v) => {
  const bets = new Set(v.ep.map((c) => c.bet));
  const start = v.ep[0].balance, end = v.ep[v.ep.length - 1].balance;
  return bets.size === 1 && end / start - 1 <= -0.5;
});
console.log('visits: ' + corpus.length + '   frozen-stake losers (<=-50%): ' + frozen.length + '\n');

function score(vs, label) {
  const api = boot(srcOf(label));
  let ride = 0, first = 0, calls = 0, better = 0, worse = 0, sum = 0;
  const lost = [];
  for (const v of vs) {
    const start = v.ep[0].balance, end = v.ep[v.ep.length - 1].balance;
    ride += end - start;
    let out; try { out = api.replay(v.ep); } catch (e) { continue; }
    const fl = out.steps.find((s) => s.verdict.indexOf('leave') === 0);
    if (!fl) continue;
    calls++;
    const d = fl.balance - end;
    first += d; sum += d;
    if (d > 0) better++; else if (d < 0) worse++;
    if (vs === corpus && d !== 0) lost.push(d);
  }
  console.log(label.padEnd(26) + ' calls=' + String(calls).padStart(4) +
    '  exit-vs-end=' + String(first).padStart(9) + 'c  better/worse=' + better + '/' + worse);
  return { calls, sum, better, worse };
}

function srcOf(label) {
  if (label.startsWith('A')) return BASE;
  if (label.startsWith('B')) return flatNoBrake;
  return earlyRollAware;
}

console.log('=== all visits ===');
for (const [label, src] of VARIANTS) score(corpus, label);
console.log('\n=== frozen-stake losers only (the shape that was missed) ===');
for (const [label, src] of VARIANTS) score(frozen, label);
