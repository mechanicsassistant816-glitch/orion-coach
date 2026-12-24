/* Trace ratchetUpdate step by step for a synthetic visit shape.
   Reports the wallet, latched start, remembered high, gain and verdict at each
   sample, for two variants of the rebase branch. */
const fs = require('fs');
let SRC = fs.readFileSync('coach_v8.js', 'utf8').replace(/\r\n/g, '\n');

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

/* start 314.21 -> peak 404.21 -> dip 344.21 -> bounce 404.11 -> collapse */
const seq = [[0, 31421], [152, 40421], [222, 34421], [300, 40411],
  [358, 30896], [477, 30920], [1293, 16955], [1595, 19778]];
const cps = seq.map(([shots, bal]) => ({
  balance: bal, spent: shots * 100, paid: shots * 90, shots, kills: 0,
  bet: 100, durMs: shots * 1000, tierMe: {},
}));

const VARIANTS = [
  ['A shipped (rebase to max(c,st) when below start)', SRC],
  ['B never rebase (keep remembered peak)', SRC.replace('    } else if (c <= +st) {', '    } else if (false) {')],
];

for (const [label, src] of VARIANTS) {
  const api = boot(src);
  const out = api.replay(cps);
  console.log('\n=== ' + label + ' ===');
  for (const s of out.steps) {
    const r = s.ratchet || {};
    console.log('  i=' + s.i + ' bal=' + String(s.balance).padStart(6) +
      ' high=' + String(r.high).padStart(6) + ' gain=' + String(r.gain).padStart(6) +
      ' gave=' + String(r.gaveBack).padStart(6) + ' armed=' + (r.armed ? 'Y' : 'n') +
      ' -> ' + s.verdict);
  }
}
