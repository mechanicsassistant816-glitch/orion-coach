/* The 2026-12-22 shape: a visit banks a real peak, gives part of it back, is
   called out by giveback, and is then ignored live until it collapses below
   the session start.

   The bug this pins down: ratchetRebase() clamped the remembered high down to
   the session START once the wallet crossed under it, which set gain = 0. The
   arm bar is 25% of the roll, so givebackCall() could never fire again and the
   rest of the visit rode unprotected.

   Live numbers (MuNaiYi_2070 / hs_mxzml4c3, 2026-12-22 20:21-20:29):
     start latched 31,421c   peak 40,421c (+9,000)   dip 34,421c   bounce 40,411c
     then 30,896c -> 16,955c -> 19,778c, no leave call after the first dip. */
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

const seq = [[0, 31421], [152, 40421], [222, 34421], [300, 40411],
  [358, 30896], [477, 30920], [1293, 16955], [1595, 19778]];
const cps = seq.map(([shots, bal]) => ({
  balance: bal, spent: shots * 100, paid: shots * 90, shots, kills: 0,
  bet: 100, durMs: shots * 1000, tierMe: {},
}));

const api = boot(SRC);
const out = api.replay(cps);
const at = (i) => out.steps[i];
const leaves = out.steps.filter((s) => s.verdict.indexOf('leave') === 0);

console.log('\n--- 1. the start latch is the first NON-ZERO balance ---');
eq('visit start latched from 31,421 not the peak', at(0).startBal, 31421);

console.log('\n--- 2. the peak arms the ratchet ---');
eq('armed at the peak', at(1).ratchet.armed, true);
eq('arm gain is the real 9,000c', at(1).ratchet.armGain, 9000);

console.log('\n--- 3. the dip is called out ---');
eq('giveback at 34,421 (67% of gain gone)', at(2).verdict, 'leave:giveback');

console.log('\n--- 4. THE FIX: still armed after the bounce and the fall ---');
eq('armed after the wallet drops under start', at(4).ratchet.armed, true);
eq('arm gain survives the rebase', at(4).ratchet.armGain, 9000);
eq('display high still rebases to the wallet floor', at(4).ratchet.high, 31421);
eq('the collapsing visit is still called out', at(4).verdict, 'leave:giveback');
eq('and stays called out at 16,955', at(6).verdict, 'leave:giveback');
eq('and at the last sample', at(7).verdict, 'leave:giveback');

console.log('\n--- 5. the exit it offers is better than riding to the end ---');
const first = leaves[0];
const best = leaves.reduce((m, s2) => Math.max(m, s2.balance), -Infinity);
eq('more than one leave call this visit', leaves.length > 1, true);
eq('the first call exits above the visit end', first.balance > at(7).balance, true);
eq('a later call is still available to exit on', best >= first.balance, true);
console.log('     first exit ' + first.balance + 'c, best available ' + best +
  'c, actual end ' + at(7).balance + 'c');

console.log('\n--- 6. a flat visit still has nothing to protect ---');
const flat = [[0, 2000], [80, 1990], [160, 1975], [240, 1960], [320, 1950], [400, 1940]]
  .map(([shots, bal]) => ({ balance: bal, spent: shots * 10, paid: shots * 9, shots,
    kills: 0, bet: 5, durMs: shots * 1000, tierMe: {} }));
const fo = boot(SRC).replay(flat);
eq('no armed ratchet when the visit never climbs', fo.steps[fo.steps.length - 1].ratchet.armed, false);

console.log('\n' + (fails ? fails + ' FAILED' : 'ALL PASS'));
process.exit(fails ? 1 : 0);
