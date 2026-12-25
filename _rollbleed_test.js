/* Pin the 2026-12-23 miss: ZhanLangChuanS_2062, $5.37 -> $1.82 at a frozen
   bet 5, 1,369 shots, and the coach called no leave at all.

   Two gates were shut:
     1. flatTableCall() ended with `paceBrake() < 1.01` and the pace brake never
        engaged on a slow grind at one stake, so the rule never spoke.
     2. earlySessionRead() needed RTP <= 0.80; this visit held RTP 0.93-0.95 the
        whole way, so it read 'neutral' while the roll fell 66%.

   The rows below are the recorded ones (exports/hub/hs_my11tmkm_rpgcya.jsonl),
   trimmed to the fields replay reads. */
const fs = require('fs');
const path = require('path');

let SRC = fs.readFileSync(path.join(__dirname, 'coach_v8.js'), 'utf8');
if (SRC.charCodeAt(0) === 0xFEFF) SRC = SRC.slice(1);
SRC = SRC.replace(/\r\n/g, '\n');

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

let fails = 0;
function eq(label, got, want) {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (!ok) fails++;
  console.log((ok ? 'ok   ' : 'FAIL ') + label + '  got=' + JSON.stringify(got) +
    (ok ? '' : ' want=' + JSON.stringify(want)));
}

/* shots, balance, bet, paid, spent - from the recorded advice/checkpoint rows */
const RAW = [
  [19, 537, 5, 448, 500],
  [300, 567, 5, 567, 567],
  [466, 482, 5, 950, 982],
  [500, 417, 5, 995, 1052],
  [850, 357, 5, 1795, 1885],
  [1057, 192, 5, 2171, 2327],
  [1214, 257, 5, 2417, 2601],
  [1369, 182, 5, 2737, 2971],
];
const cps = RAW.map(([shots, bal, bet, paid, spent]) => ({
  balance: bal, shots, bet, paid, spent, kills: 0, durMs: shots * 200, tierMe: {},
}));

const api = boot(SRC);
const out = api.replay(cps);
const leaves = out.steps.filter((s) => s.verdict.indexOf('leave') === 0);
const start = cps[0].balance, end = cps[cps.length - 1].balance;

console.log('\n--- 1. the visit really did bleed past both bars ---');
eq('start $5.37', start, 537);
eq('end $1.82', end, 182);
eq('rode down more than 35% of the roll', (end - start) / start <= -0.35, true);

console.log('\n--- 2. earlyRead now calls it weak on the ROLL, at healthy RTP ---');
const er = out.steps[out.steps.length - 1].early;
eq('RTP is still healthy (>= 0.80)', er.rtp >= 0.8, true);
eq('but the read is weak', er.kind, 'weak');

console.log('\n--- 3. the flat rule now speaks first, then early_weak takes over ---');
eq('at least one leave call', leaves.length > 0, true);
eq('first call is flat_table (the gate that was shut)', leaves.length ? leaves[0].verdict : null,
  'leave:flat_table');
eq('and early_weak appears later in the visit',
  leaves.some((s2) => s2.verdict === 'leave:early_weak'), true);

console.log('\n--- 4. obeying it beat riding to $1.82 ---');
const first = leaves[0];
eq('exit wallet above the visit end', first.balance > end, true);
console.log('     call at $' + (first.balance / 100).toFixed(2) +
  ', actual end $' + (end / 100).toFixed(2) +
  ', saved ' + (first.balance - end) + 'c');

console.log('\n--- 5. a healthy visit is still not called ---');
const good = [[0, 500], [200, 520], [500, 610], [900, 640], [1300, 700]]
  .map(([shots, bal]) => ({ balance: bal, shots, bet: 5, paid: shots * 2, spent: shots,
    kills: 0, durMs: shots * 200, tierMe: {} }));
const g = boot(SRC).replay(good);
eq('no leave on a winning visit',
  g.steps.filter((s) => s.verdict.indexOf('leave') === 0).length, 0);

console.log('\n' + (fails ? fails + ' FAILED' : 'ALL PASS'));
process.exit(fails ? 1 : 0);
