/* ORION coach v9 - seat-gated kills, GameCfg seat, parent reinstall hook.
 *
 * v9 over v8:
 * - Authoritative seat: GameCfg.login.seatID (+1 => UI seat / playId).
 * - trackSeatPays() wires highCreditLayer -> lastPayAt per seat.
 * - Kills / live rate / session series count only when OUR seat paid.
 * - Table-wide fish vanishes still feed hot/cold rings and observation.
 * - Shots/kills from decoded JSON plane: 36 Shot (out), 52 OnShot (in), 37 ShotFish (kill).
 * - Session snapshots every 30s with table data even if you never fire (observe-only).
 *
 * Fixes over v7:
 *
 * 1. LAG: rings were CSS-transitioned (`transition:opacity .15s` + left/top in
 *    %), which forces layout every frame. Now each ring is a single element
 *    moved with `transform: translate3d()` in px, which the compositor handles
 *    without layout, and the transition is gone.
 *
 * 2. COLOUR: v7 marked a type green the moment deaths>0, and every type has
 *    deaths, so everything went green. Colour is now driven by the measured
 *    DEATH RATE against the median for this table, with a minimum sample:
 *      green  rate >= 1.5x median   (kills more than its share)
 *      red    rate <= 0.5x median   (soaks shots, rarely dies)
 *      grey   in between / too few samples
 *
 * 3. COLD TABLE: tracks shots since the last kill and the recent kill rate; if
 *    the table stops paying it shows a LEAVE THE TABLE banner.
 *
 * 4. PERSISTENCE: the parent window holds the source and reinstalls into the
 *    iframe whenever it reloads (table re-entry), so the overlay returns by
 *    itself.
 */
(function () {
  var w = window, d = document;
  if (w.__orionBoot) { try { w.__orionBoot.kick(); } catch (e) {} return 'already'; }

  var HUD = '__orion_hud2', RING = '__orion_rings', BET = '__orion_bet', WARN = '__orion_warn';
  var BETS = [1, 2, 5, 10, 25, 50, 100, 200, 300, 500];
  var LS_S = 'orion_sessions_v1', LS_A = 'orion_agg_v1', LS_BET = 'orion_bet_agg_v1';
  var LS_UI = 'orion_hud_ui_v1';
  var OBS_MS = 20000, OBS_K = 3, OBS_MAX = 90000;
  var MIN_N = 40;              // min observations before colouring
  var COLD_SHOTS_BASE = 120;   // shot budget at reference bet before cold streak call
  var COLD_REF_BET = 1;
  var SESS_SAVE_MS = 30000;
  var RING_HZ = 20;            // max ring position updates per second
  var MAX_RINGS = 18;          // cap DOM rings (every fish = heavy Cocos reads)
  var OBSERVE_RINGS = false;   // skip rings during observation phase

  var S = {
    phase: 'observe', phaseStart: Date.now(),
    shots: 0, kills: 0, bet: 1, cold: 0, balance: 0,
    lastShotAt: 0, intervals: [], stats: {}, rings: {}, saved: false,
    sinceKill: 0, killTimes: [], coldCall: false,
    lastBulletN: 0, bulletShots: 0, liveKills: [], liveShots: [], liveTableKills: [],
    starved: false, aliveStreak: 0,
    killSeries: [], gapHist: {}, betHist: {}, lastKillShot: 0, t0: Date.now(),
    betLive: {}, peerShotsRecent: [], tableShotsAtKill: 0, lastSessSave: 0,
    lastWireKillAt: 0,
    seatPays: {}, mySeat: null, seatKills: {}, othersKills: 0,
    lastPayAt: {}, myDeaths: 0, seatPayouts: {}, prevPays: {},
    tableKills: 0, tableShots: 0, myShots: 0,
    ringPos: {}, started: false, rafId: 0
  };
  w.__coachS = S;

  function load(k, df) { try { var v = w.localStorage.getItem(k); return v ? JSON.parse(v) : df; } catch (e) { return df; } }
  function save(k, v) { try { w.localStorage.setItem(k, JSON.stringify(v)); } catch (e) {} }
  var AGG = load(LS_A, {});
  var BET_AGG = load(LS_BET, {});

  function bump(n, k, c) { var a = AGG[n] || (AGG[n] = { shots: 0, deaths: 0 }); a[k] += c || 1; }

  function normBet(v) {
    var b = +v;
    if (!b || isNaN(b)) return 1;
    for (var i = 0; i < BETS.length; i++) if (BETS[i] === b) return b;
    var best = BETS[0], d = Math.abs(b - best);
    for (var j = 1; j < BETS.length; j++) {
      var dd = Math.abs(b - BETS[j]);
      if (dd < d) { d = dd; best = BETS[j]; }
    }
    return best;
  }

  function betBucket(b, create) {
    var k = String(normBet(b));
    if (!BET_AGG[k] && create) BET_AGG[k] = { shots: 0, kills: 0 };
    return BET_AGG[k];
  }

  function betLiveBucket(b) {
    var k = String(normBet(b));
    if (!S.betLive[k]) S.betLive[k] = { shots: 0, kills: 0 };
    return S.betLive[k];
  }

  function bumpBetStake(b, field, n) {
    var h = betBucket(b, true);
    h[field] = (h[field] || 0) + (n || 1);
    var lv = betLiveBucket(b);
    lv[field] = (lv[field] || 0) + (n || 1);
  }

  /* Higher stake => fewer shots before we call a dry streak (same coin exposure). */
  function coldLimitForBet(bet) {
    var b = Math.max(1, normBet(bet));
    var lim = Math.round(COLD_SHOTS_BASE * Math.pow(COLD_REF_BET / b, 0.62));
    return Math.max(10, Math.min(COLD_SHOTS_BASE, lim));
  }

  function effectiveSinceKill() {
    if (S.myShots > 0) return S.sinceKill;
    var tbl = S.tableShots - (S.tableShotsAtKill || 0);
    return tbl > 0 ? tbl : S.sinceKill;
  }

  function isMyPlayId(playId) {
    if (playId === undefined || playId === null) return false;
    if (S.mySeat !== null) return +playId === +S.mySeat;
    try {
      var lg = w.GameCfg && w.GameCfg.login;
      if (lg && lg.seatID !== undefined) return +playId === lg.seatID + 1;
    } catch (e) {}
    return false;
  }

  function notePeerShot(playId, betVal) {
    var b = normBet(betVal);
    bumpBetStake(b, 'shots', 1);
    S.peerShotsRecent.push({ b: b, t: Date.now(), pid: playId });
    if (S.peerShotsRecent.length > 240) S.peerShotsRecent.splice(0, 80);
  }

  function noteMyShot(betVal) {
    var b = normBet(betVal);
    bumpBetStake(b, 'shots', 1);
    S.myShots++;
    S.shots = S.myShots;
    S.sinceKill++;
    var now = Date.now();
    S.liveShots.push(now);
    if (S.lastShotAt) S.intervals.push(now - S.lastShotAt);
    if (S.intervals.length > 40) S.intervals.shift();
    S.lastShotAt = now;
    if (typeof betVal === 'number') S.bet = b;
  }

  function noteKill(playId, betVal) {
    var b = normBet(betVal || S.bet);
    bumpBetStake(b, 'kills', 1);
    S.liveTableKills.push(Date.now());
    if (!isMyPlayId(playId)) return;
    S.lastWireKillAt = Date.now();
    var gap = S.myShots - S.lastKillShot;
    S.killSeries.push({ t: Date.now() - S.t0, bet: b, gap: gap, type: 'wire37' });
    if (S.killSeries.length > 400) S.killSeries.shift();
    var gb = gap <= 5 ? gap : (gap <= 20 ? '6-20' : (gap <= 60 ? '21-60' : '60+'));
    S.gapHist[gb] = (S.gapHist[gb] || 0) + 1;
    S.betHist[b] = (S.betHist[b] || 0) + 1;
    S.lastKillShot = S.myShots;
    S.kills++;
    S.sinceKill = 0;
    S.tableShotsAtKill = S.tableShots;
    S.killTimes.push(Date.now());
    S.liveKills.push(Date.now());
    if (S.killTimes.length > 20) S.killTimes.shift();
    save(LS_BET, BET_AGG);
  }

  function onWirePayload(dt) {
    if (!dt || dt.route === undefined) return;
    var r = +dt.route;
    if (r === 37 && dt.fishes && dt.fishes.length) {
      noteKill(dt.playId, dt.value);
      return;
    }
    if (r === 52) {
      if (isMyPlayId(dt.playId)) return;
      notePeerShot(dt.playId, dt.value);
      return;
    }
    if (typeof dt.score === 'number') S.balance = dt.score;
  }

  function hookJsonParse() {
    if (w.__orionParseHook) return;
    var orig = JSON.parse;
    JSON.parse = function (s) {
      var o = orig.apply(this, arguments);
      try {
        onWirePayload(o);
        if (o && o.data) onWirePayload(o.data);
      } catch (e) {}
      return o;
    };
    w.__orionParseHook = true;
  }

  function el(id, css) {
    var e = d.getElementById(id); if (e) return e;
    e = d.createElement('div'); e.id = id; e.style.cssText = css;
    d.body.appendChild(e); return e;
  }

  function panels() {
    try {
      var c = w.cc; if (!c || !c.director) return null;
      var sc = c.director.getScene(); if (!sc) return null;
      var cv = sc.getChildByName('Canvas'); if (!cv) return null;
      var mp = cv.getChildByName('common_mainPanel');
      return mp ? { cc: c, cv: cv, mp: mp } : null;
    } catch (e) { return null; }
  }
  function box(p) {
    var g = p.mp.getChildByName('game'); if (!g) return null;
    var fp = g.getChildByName('fishPanel'); if (!fp) return null;
    var wx = fp.getChildByName('worldXY'); if (!wx) return null;
    var lv = wx.getChildByName('level'); if (!lv) return null;
    return lv.getChildByName('swim2');
  }
  function fishList(p) {
    var b = box(p); if (!b) return [];
    var o = [];
    for (var i = 0; i < b.children.length; i++) {
      var n = b.children[i];
      if (!n.active) continue;
      var t = String(n.name).split('_')[0];
      if (!/^[0-9]+$/.test(t)) continue;
      o.push({ type: t, id: n.name, node: n });
    }
    return o;
  }

  function bulletCount(p) {
    try {
      var pp = p.mp.getChildByName('game').getChildByName('playerPanel');
      if (!pp) return 0;
      var bl = pp.getChildByName('bulletLayer');
      if (!bl) return 0;
      var n = 0;
      for (var i = 0; i < bl.children.length; i++) if (bl.children[i].active) n++;
      return n;
    } catch (e) { return 0; }
  }

  /* Per-seat payout attribution.
     creditTipLayer/highCreditLayer/highCreditN holds the payout that seat just
     won, as digit sprites. Seeing which seat lights up tells us WHO killed,
     which is the only way to separate our kills from other players' on a
     shared table. Verified values: seat1 ["0","4","2"], seat4 ["0","2","7"]. */
  function seatPay(p) {
    try {
      var pp = p.mp.getChildByName('game').getChildByName('playerPanel');
      if (!pp) return {};
      var ctl = pp.getChildByName('creditTipLayer');
      if (!ctl) return {};
      var hrl = ctl.getChildByName('highCreditLayer');
      if (!hrl) return {};
      var out = {};
      for (var i = 0; i < hrl.children.length; i++) {
        var h = hrl.children[i];
        var m = /highCredit(\d+)/i.exec(h.name || '');
        var sid = m ? +m[1] : (i + 1);
        if (!h.children.length) { out[sid] = null; continue; }
        var digits = '';
        (function walk(x) {
          var sp = x.getComponent && x.getComponent(p.cc.Sprite);
          if (sp && sp.spriteFrame) {
            var nm = sp.spriteFrame.name || sp.spriteFrame._name || '';
            if (/^[0-9]$/.test(nm)) digits += nm;
            else if (nm === 'A') digits += '.';
          }
          x.children.forEach(walk);
        })(h.children[0]);
        out[sid] = digits;
      }
      return out;
    } catch (e) { return {}; }
  }

  /* Authoritative local seat: GameCfg.login.seatID is 0-based; UI / playId is +1. */
  function authSeat() {
    try {
      var lg = w.GameCfg && w.GameCfg.login;
      if (lg && lg.seatID !== undefined) return lg.seatID + 1;
      if (lg && lg.simulateSeatID !== undefined) return lg.simulateSeatID + 1;
    } catch (e) {}
    return null;
  }

  function resolveMySeat(p) {
    var a = authSeat();
    if (a !== null) return a;
    return ownSeatHint(p);
  }

  function trackSeatPays(p) {
    var pays = seatPay(p);
    var now = Date.now();
    for (var i = 0; i < 4; i++) {
      var sid = i + 1;
      var val = pays[sid] || null;
      if (val === S.prevPays[sid]) continue;
      if (val) {
        S.seatPays[sid] = val;
        S.lastPayAt[sid] = now;
        S.seatPayouts[sid] = (S.seatPayouts[sid] || 0) + 1;
        if (S.mySeat === null) S.mySeat = resolveMySeat(p);
        if (S.mySeat !== null && sid === S.mySeat) S.seatKills[sid] = (S.seatKills[sid] || 0) + 1;
        else if (S.mySeat !== null) S.othersKills++;
      } else {
        S.seatPays[sid] = null;
      }
      S.prevPays[sid] = val;
    }
  }

  /* Own seat: the game anchors our seat under playerPanel/pos and tags the
     creditBoard with our account id. Falls back to payout inference. */
  function ownSeatHint(p) {
    try {
      var pp = p.mp.getChildByName('game').getChildByName('playerPanel');
      if (!pp) return null;
      var pos = pp.getChildByName('pos');
      if (pos) {
        for (var i = 0; i < pos.children.length; i++) {
          var m = /seat(\d)/i.exec(pos.children[i].name);
          if (m) return m[1];
        }
        if (pos.children.length) {
          var nm = String(pos.children[0].name);
          var d0 = /(\d+)/.exec(nm);
          if (d0) return d0[1];
        }
      }
      return null;
    } catch (e) { return null; }
  }

  function readBal() {
    try {
      var p = panels(); if (!p) return null;
      var pp = p.mp.getChildByName('game').getChildByName('playerPanel'); if (!pp) return null;
      var cb = pp.getChildByName('creditBoard'); if (!cb) return null;
      var sg = cb.getChildByName('single'); if (!sg || !sg.active) return null;
      var zc = sg.getChildByName('zoomCredit'); if (!zc) return null;
      var s = '';
      (function walk(n) {
        var sp = n.getComponent && n.getComponent(p.cc.Sprite);
        var fr = sp && sp.spriteFrame;
        if (fr) {
          var nm = fr.name || fr._name || '';
          if (/^[0-9]$/.test(nm)) s += nm;
          else if (nm === 'A' || nm === '.') s += '.';
        }
        n.children.forEach(walk);
      })(zc);
      var v = parseFloat(s); return isNaN(v) ? null : v;
    } catch (e) { return null; }
  }

  /* ---------- statistical colour ---------- */
  var median = null;
  function recomputeMedian() {
    var rs = [];
    for (var t in AGG) {
      var a = AGG[t];
      if (a.shots >= MIN_N && a.deaths > 0) rs.push(a.deaths / a.shots);
    }
    if (!rs.length) { median = null; return; }
    rs.sort(function (x, y) { return x - y; });
    median = rs[Math.floor(rs.length / 2)];
  }

  function clsFor(type) {
    var a = AGG[type];
    if (!a || a.shots < MIN_N || median === null) return 'unk';
    var r = a.deaths / a.shots;
    if (r >= median * 1.5) return 'hot';
    if (r <= median * 0.5) return 'cold';
    return 'mid';
  }

  function advising() {
    var e = Date.now() - S.phaseStart;
    if (e >= OBS_MAX) return true;
    return e >= OBS_MS && S.tableKills >= OBS_K;
  }

  /* Rich session record. Totals alone cannot show the pattern the operator
     described ("fish die for a while then nothing dies"), so we keep the
     event series:
       kills[]  { t (ms since session start), bet, gap (shots since prev kill),
                  type }
       bursts[] { start, len, kills }   - runs of shots that contained kills
       gaps     histogram of shots-between-kills
     plus per-type totals as before. */
  function saveSess() {
    var elapsed = Date.now() - S.t0;
    var sinceSave = Date.now() - (S.lastSessSave || 0);
    var hasData = S.tableKills > 0 || S.tableShots > 8 || elapsed >= 45000;
    if (!hasData || sinceSave < SESS_SAVE_MS) return;
    var rec = {
      t: Date.now(),
      durMs: elapsed,
      fired: S.myShots > 0,
      shots: S.myShots,
      tableShots: S.tableShots,
      kills: S.kills,
      betNow: S.bet,
      bets: S.betHist,
      betLive: S.betLive,
      betAgg: BET_AGG,
      killSeries: S.killSeries,
      gaps: S.gapHist,
      fish: {},
      mySeat: S.mySeat,
      myDeaths: S.myDeaths,
      othersKills: S.othersKills,
      tableKills: S.tableKills,
      seatKills: S.seatKills,
      phase: S.phase
    };
    for (var k in S.stats) if (S.stats[k].seen > 0) rec.fish[k] = { s: S.stats[k].seen, d: S.stats[k].deaths };
    var a = load(LS_S, []); a.push(rec);
    if (a.length > 400) a = a.slice(-400);
    save(LS_S, a);
    save(LS_BET, BET_AGG);
    S.lastSessSave = Date.now();
  }

  /* aggregate every stored session into intervals / clustering insight */
  function backAnalyse() {
    var all = load(LS_S, []);
    var gaps = [], byBet = {}, killTimesAll = [], typesPerKill = {};
    for (var i = 0; i < all.length; i++) {
      var r = all[i];
      if (r.gaps) for (var g in r.gaps) {
        var n = +g;
        gaps.push({ n: n, c: r.gaps[g] });
      }
      if (r.killSeries) for (var j = 0; j < r.killSeries.length; j++) {
        var e = r.killSeries[j];
        if (typeof e.gap === 'number') gaps.push({ n: e.gap, c: 1 });
        if (e.bet) byBet[e.bet] = (byBet[e.bet] || 0) + 1;
        if (e.type) typesPerKill[e.type] = (typesPerKill[e.type] || 0) + 1;
        killTimesAll.push(e.t || 0);
      }
    }
    /* histogram of shots-between-kills */
    var hist = {};
    for (var q = 0; q < gaps.length; q++) {
      var bucket = gaps[q].n <= 5 ? gaps[q].n : (gaps[q].n <= 20 ? '6-20' : (gaps[q].n <= 60 ? '21-60' : '60+'));
      hist[bucket] = (hist[bucket] || 0) + gaps[q].c;
    }
    /* clustering: fraction of kills that had another kill within 3 shots */
    var near = 0, tot = 0;
    for (var z = 1; z < gaps.length; z++) {
      tot++;
      if (gaps[z].n <= 3) near++;
    }
    return {
      sessions: all.length,
      gapHistogram: hist,
      killsByBet: byBet,
      killsByType: typesPerKill,
      clusteredPct: tot ? +(100 * near / tot).toFixed(1) : 0,
      totalKillEvents: tot
    };
  }
  w.__orionBackAnalyse = backAnalyse;

  w.__orionAnalyse = function () {
    recomputeMedian();
    var r = [];
    for (var n in AGG) {
      var a = AGG[n];
      r.push({ type: n, observed: a.shots, deaths: a.deaths,
               rate: a.shots ? +(a.deaths / a.shots).toFixed(4) : 0,
               cls: clsFor(n) });
    }
    r.sort(function (x, y) { return y.rate - x.rate; });
    return { sessions: load(LS_S, []).length, median: median, fish: r };
  };
  w.__orionReset = function () {
    save(LS_S, []); save(LS_A, {}); save(LS_BET, {});
    AGG = {}; BET_AGG = {}; median = null;
    return 'reset';
  };

  w.__orionBetAnalyse = function () {
    var rows = [];
    for (var i = 0; i < BETS.length; i++) {
      var b = BETS[i];
      var k = String(b);
      var h = BET_AGG[k] || { shots: 0, kills: 0 };
      var lv = S.betLive[k] || { shots: 0, kills: 0 };
      rows.push({
        bet: b,
        coldLimit: coldLimitForBet(b),
        histShots: h.shots,
        histKills: h.kills,
        liveShots: lv.shots,
        liveKills: lv.kills,
        eff: +betEfficiency(b).toFixed(5)
      });
    }
    return { suggest: suggestBetAdvanced(), peerBet: dominantPeerBet(), rows: rows };
  };

  /* ---------- rings: low-cost (throttled, capped, CSS pulse) ---------- */
  var lastRingTick = 0;
  var RING_MS = Math.max(16, Math.floor(1000 / RING_HZ));

  function ringCss() {
    if (d.getElementById('__orion_ring_css')) return;
    var s = d.createElement('style');
    s.id = '__orion_ring_css';
    s.textContent =
      '@keyframes orionPulse{0%,100%{opacity:.5;transform:scale(1)}50%{opacity:1;transform:scale(1.06)}}' +
      '.orion-ring{position:absolute;left:0;top:0;width:52px;height:52px;border-radius:50%;' +
      'pointer-events:none;box-sizing:border-box;contain:layout style paint;transform-origin:center center}' +
      '.orion-ring.orion-hot{border:3px solid rgba(141,255,168,.9);animation:orionPulse .55s ease-in-out infinite}' +
      '.orion-ring.orion-cold{border:2px solid rgba(255,141,141,.88);animation:orionPulse .7s ease-in-out infinite}' +
      '.orion-ring.orion-mid{border:2px solid rgba(150,200,225,.55);opacity:.75}' +
      '.orion-ring.orion-unk{border:1px solid rgba(120,140,160,.4);opacity:.35}';
    (d.head || d.documentElement).appendChild(s);
  }

  function ringPriority(c) {
    if (c === 'hot') return 3;
    if (c === 'cold') return 2;
    if (c === 'mid') return 1;
    return 0;
  }

  function frame() {
    S.rafId = w.requestAnimationFrame(frame);
    if (w.__orionRingsOff) return;
    var now = Date.now();
    if (now - lastRingTick < RING_MS) return;
    lastRingTick = now;
    try {
      var p = panels(); if (!p) return;
      var layer = d.getElementById(RING); if (!layer) return;
      ringCss();
      var adv = advising();
      if (!adv && !OBSERVE_RINGS) {
        for (var hk in S.rings) S.rings[hk].style.display = 'none';
        return;
      }
      var fish = fishList(p);
      var cw = p.cv.width, ch = p.cv.height;
      var lw = layer.clientWidth, lh = layer.clientHeight;
      var ranked = [];
      for (var i = 0; i < fish.length; i++) {
        var fo = fish[i];
        var wp = fo.node.convertToWorldSpaceAR(p.cc.v2(0, 0));
        var px = (wp.x / cw) * lw;
        var py = (1 - wp.y / ch) * lh;
        var on = (px > -20 && px < lw + 20 && py > -20 && py < lh + 20);
        if (!on) continue;
        var c = clsFor(fo.type);
        if (!adv && c === 'unk') continue;
        ranked.push({ fo: fo, px: px, py: py, c: c, pr: ringPriority(c) });
      }
      ranked.sort(function (a, b) { return b.pr - a.pr; });
      var draw = ranked.slice(0, MAX_RINGS);
      var alive = {};
      var sz = 52;
      for (var j = 0; j < draw.length; j++) {
        var it = draw[j];
        var id = it.fo.id;
        alive[id] = 1;
        var e = S.rings[id];
        if (!e) {
          e = d.createElement('div');
          e.className = 'orion-ring orion-unk';
          layer.appendChild(e);
          S.rings[id] = e;
          S.ringPos[id] = {};
        }
        e.style.display = 'block';
        var cls = 'orion-' + it.c;
        if (e.className !== 'orion-ring ' + cls) e.className = 'orion-ring ' + cls;
        var st = S.ringPos[id];
        var tx = (it.px - sz / 2) | 0;
        var ty = (it.py - sz / 2) | 0;
        if (!st || st.x !== tx || st.y !== ty) {
          e.style.transform = 'translate3d(' + tx + 'px,' + ty + 'px,0)';
          st.x = tx; st.y = ty;
          S.ringPos[id] = st;
        }
      }
      for (var kk in S.rings) {
        if (!alive[kk]) S.rings[kk].style.display = 'none';
      }
    } catch (err) {}
  }

  function hudUiLoad() {
    return load(LS_UI, { x: null, y: null, collapsed: false });
  }

  function hudUiSave(patch) {
    var ui = hudUiLoad();
    for (var k in patch) if (Object.prototype.hasOwnProperty.call(patch, k)) ui[k] = patch[k];
    save(LS_UI, ui);
    return ui;
  }

  function applyHudLayout(root) {
    if (!root) return;
    var ui = hudUiLoad();
    root.style.pointerEvents = 'auto';
    root.style.touchAction = 'none';
    root.style.zIndex = '2147483647';
    if (ui.x != null && ui.y != null) {
      root.style.right = 'auto';
      root.style.left = Math.max(0, ui.x) + 'px';
      root.style.top = Math.max(0, ui.y) + 'px';
    } else {
      root.style.left = 'auto';
      root.style.right = '10px';
      root.style.top = '10px';
    }
    var body = d.getElementById('__ohb');
    var btn = d.getElementById('__ohc');
    if (body) body.style.display = ui.collapsed ? 'none' : 'block';
    if (btn) btn.textContent = ui.collapsed ? '+' : '\u2212';
    root.style.minWidth = ui.collapsed ? '0' : '216px';
    root.style.padding = ui.collapsed ? '6px 10px' : '10px 14px';
  }

  function installHudChrome(root) {
    if (root.dataset.orionChrome) return;
    root.dataset.orionChrome = '1';
    root.innerHTML =
      '<div id="__ohd" title="Drag to move" style="display:flex;align-items:center;gap:8px;margin-bottom:6px;' +
      'cursor:grab;user-select:none;-webkit-user-select:none;touch-action:none">' +
      '<span style="font-size:10px;letter-spacing:1.6px;color:#7fd9ff;flex:1">ORION COACH</span>' +
      '<button type="button" id="__ohc" aria-label="Collapse HUD" style="pointer-events:auto;cursor:pointer;' +
      'border:1px solid rgba(120,200,255,.45);background:rgba(20,40,60,.92);color:#cfe8ff;border-radius:6px;' +
      'width:28px;height:24px;font-size:15px;line-height:1;padding:0">\u2212</button></div>' +
      '<div id="__ohb">' +
      '<div id="__oph" style="font-size:11px;font-weight:800;letter-spacing:.6px;margin:2px 0 5px"></div>' +
      '<div style="font-size:21px;font-weight:700;color:#fff" id="__ob">$0.00</div>' +
      '<div>shots <b id="__os">0</b> kills <b id="__ok" style="color:#8dffa8">0</b></div>' +
      '<div>since kill <b id="__osk">0</b> fish <b id="__of">0</b></div>' +
      '<div id="__ocad" style="margin-top:6px;font-size:13px;font-weight:800;letter-spacing:.6px"></div>' +
      '<div id="__oseat" style="margin-top:4px;font-size:10px;color:#93b0c8"></div>' +
      '<div id="__ohist" style="margin-top:3px;font-size:10px;color:#7f97a8"></div>' +
      '<div id="__olive" style="margin-top:3px;font-size:11px;font-weight:700"></div></div>';

    var handle = d.getElementById('__ohd');
    var collapseBtn = d.getElementById('__ohc');
    collapseBtn.addEventListener('click', function (ev) {
      ev.preventDefault();
      ev.stopPropagation();
      var ui = hudUiLoad();
      hudUiSave({ collapsed: !ui.collapsed });
      applyHudLayout(root);
    });
    collapseBtn.addEventListener('mousedown', function (ev) { ev.stopPropagation(); });
    collapseBtn.addEventListener('touchstart', function (ev) { ev.stopPropagation(); }, { passive: true });

    var drag = { on: false, ox: 0, oy: 0 };
    function pt(ev) {
      var t = (ev.touches && ev.touches[0]) || (ev.changedTouches && ev.changedTouches[0]);
      if (t) return { x: t.clientX, y: t.clientY };
      return { x: ev.clientX, y: ev.clientY };
    }
    function begin(ev) {
      if (ev.target === collapseBtn) return;
      if (hudUiLoad().collapsed && ev.target !== handle && !handle.contains(ev.target)) return;
      var p = pt(ev);
      if (!p.x && !p.y) return;
      var r = root.getBoundingClientRect();
      drag.on = true;
      drag.ox = p.x - r.left;
      drag.oy = p.y - r.top;
      handle.style.cursor = 'grabbing';
      if (ev.type === 'touchstart') ev.preventDefault();
    }
    function move(ev) {
      if (!drag.on) return;
      var p = pt(ev);
      var nx = Math.max(4, Math.min(w.innerWidth - root.offsetWidth - 4, p.x - drag.ox));
      var ny = Math.max(4, Math.min(w.innerHeight - (root.offsetHeight || 40) - 4, p.y - drag.oy));
      root.style.right = 'auto';
      root.style.left = nx + 'px';
      root.style.top = ny + 'px';
      hudUiSave({ x: Math.round(nx), y: Math.round(ny) });
      if (ev.type === 'touchmove') ev.preventDefault();
    }
    function end() {
      if (!drag.on) return;
      drag.on = false;
      handle.style.cursor = 'grab';
    }
    handle.addEventListener('mousedown', begin);
    handle.addEventListener('touchstart', begin, { passive: false });
    w.addEventListener('mousemove', move);
    w.addEventListener('touchmove', move, { passive: false });
    w.addEventListener('mouseup', end);
    w.addEventListener('touchend', end);
    w.addEventListener('touchcancel', end);
  }

  function hud() {
    var e = el(HUD, 'position:fixed;right:10px;top:10px;' +
      'font:600 13px/1.45 system-ui,sans-serif;color:#eaf6ff;background:rgba(10,20,32,.86);' +
      'border:1px solid rgba(120,200,255,.35);border-radius:10px;min-width:216px;padding:10px 14px;' +
      'box-shadow:0 4px 18px rgba(0,0,0,.45)');
    if (!d.getElementById('__ohb')) installHudChrome(e);
    applyHudLayout(e);
    return e;
  }

  function warn() {
    return el(WARN, 'position:fixed;left:50%;transform:translateX(-50%);top:88px;z-index:2147483645;' +
      'pointer-events:none;font:800 16px/1.3 system-ui,sans-serif;letter-spacing:.8px;' +
      'padding:10px 26px;border-radius:12px;display:none');
  }

  function cad() {
    if (S.intervals.length < 4) return { t: '', c: '150,180,200' };
    var l = S.intervals.slice(-8);
    var a = l.reduce(function (x, y) { return x + y; }, 0) / l.length;
    if (a < 110) return { t: 'SLOW DOWN', c: '255,205,120' };
    if (a > 380) return { t: 'SPEED UP', c: '140,200,255' };
    return { t: 'GOOD', c: '141,255,168' };
  }

  function betP() {
    return el(BET, 'position:fixed;left:50%;transform:translateX(-50%);bottom:96px;z-index:2147483646;' +
      'pointer-events:none;font:700 18px/1.3 system-ui,sans-serif;color:#fff;' +
      'background:rgba(10,20,32,.88);border:1px solid rgba(120,200,255,.45);border-radius:10px;' +
      'padding:8px 22px;box-shadow:0 4px 18px rgba(0,0,0,.5)');
  }
  function maxAffordableBet() {
    var bal = S.balance / 100, pick = 1;
    for (var i = 0; i < BETS.length; i++) if (BETS[i] * 0.01 * 35 <= bal) pick = BETS[i];
    return pick;
  }

  function betEfficiency(b) {
    var k = String(normBet(b));
    var h = BET_AGG[k] || { shots: 0, kills: 0 };
    var lv = S.betLive[k] || { shots: 0, kills: 0 };
    var hist = (h.kills + 0.4) / (h.shots + 40);
    var live = (lv.kills + 0.25) / (lv.shots + 18);
    return hist * 0.35 + live * 0.65;
  }

  function dominantPeerBet() {
    var now = Date.now(), best = null, bestN = 0, counts = {};
    for (var i = 0; i < S.peerShotsRecent.length; i++) {
      var e = S.peerShotsRecent[i];
      if (now - e.t > 25000) continue;
      counts[e.b] = (counts[e.b] || 0) + 1;
      if (counts[e.b] > bestN) { bestN = counts[e.b]; best = e.b; }
    }
    return best;
  }

  function suggestBetAdvanced() {
    var cap = maxAffordableBet();
    var peer = dominantPeerBet();
    var pick = cap, pickScore = -1;
    for (var i = 0; i < BETS.length; i++) {
      var b = BETS[i];
      if (b > cap) break;
      var score = betEfficiency(b);
      if (peer && b === peer) score *= 1.12;
      if (b === S.bet && effectiveSinceKill() > coldLimitForBet(S.bet)) score *= 0.45;
      if (score > pickScore) { pickScore = score; pick = b; }
    }
    var lim = coldLimitForBet(S.bet);
    if (effectiveSinceKill() > lim && pick >= S.bet && S.bet > BETS[0]) {
      for (var j = BETS.length - 1; j >= 0; j--) {
        if (BETS[j] < S.bet && BETS[j] <= cap) { pick = BETS[j]; break; }
      }
    }
    return pick;
  }

  function suggestBet() { return suggestBetAdvanced(); }

  /* Leave vs reduce: bet-scaled dry streak + table still paying other seats. */
  function coldStreakCall() {
    var bet = Math.max(1, normBet(S.bet));
    var lim = coldLimitForBet(bet);
    var sk = effectiveSinceKill();
    if (sk < lim) return null;
    var sug = suggestBetAdvanced();
    var now = Date.now();
    var tblK = 0;
    for (var i = 0; i < S.liveTableKills.length; i++) if (now - S.liveTableKills[i] < 28000) tblK++;
    var exp = (bet / COLD_REF_BET);
    if (tblK >= 2 && sk >= lim) {
      return {
        mode: 'reduce',
        txt: 'COLD FOR YOU @ bet ' + bet + ' · ' + sk + '/' + lim +
          ' shots · TRY bet ' + sug + ' (table still paying)'
      };
    }
    if (tblK === 0 && sk >= Math.round(lim * 1.15)) {
      return {
        mode: 'leave',
        txt: 'TABLE DRY · ' + sk + ' shots @ bet ' + bet + ' (≈' + Math.round(exp) + '× ref) · LEAVE OR bet ' + sug
      };
    }
    if (sk >= Math.round(lim * 1.35)) {
      return {
        mode: 'leave',
        txt: 'COLD STREAK · ' + sk + '/' + lim + ' @ bet ' + bet + ' · LEAVE TABLE OR bet ' + sug
      };
    }
    return {
      mode: 'reduce',
      txt: 'SLOW STREAK @ bet ' + bet + ' · ' + sk + '/' + lim + ' · lower to ' + sug
    };
  }

  function paint() {
    try {
      hud();
      var p = panels(), n = 0;
      if (p) n = fishList(p).length;
      var b = readBal(); if (b !== null) S.balance = Math.round(b * 100);
      var g = function (id) { return d.getElementById(id); };
      if (!g('__ob')) return;
      var el2 = Date.now() - S.phaseStart, adv = advising();
      S.phase = adv ? 'advise' : 'observe';
      var left = Math.max(0, Math.ceil((OBS_MS - el2) / 1000));
      var need = Math.max(0, OBS_K - S.tableKills);
      var ph = g('__oph');
      ph.textContent = adv ? 'ADVISING' : ('OBSERVE ' + left + 's / ' + need + 'k');
      ph.style.color = adv ? '#8dffa8' : '#ffd98d';

      g('__ob').textContent = '$' + (S.balance / 100).toFixed(2);
      g('__os').textContent = S.myShots + ' (tbl ' + S.tableShots + ')';
      g('__ok').textContent = S.kills;
      var se = g('__oseat');
      if (se) {
        se.textContent = 'seat ' + (S.mySeat || '?') + ' \u00b7 mine ' + S.kills +
          'k \u00b7 table ' + S.tableKills + 'k \u00b7 others ' + S.othersKills + 'k';
      }
      var limBet = coldLimitForBet(S.bet);
      g('__osk').textContent = effectiveSinceKill() + '/' + limBet + ' @' + S.bet;
      g('__of').textContent = n;

      var c = cad(), gc = g('__ocad');
      gc.textContent = c.t; gc.style.color = 'rgb(' + c.c + ')';

      recomputeMedian();
      var hotN = 0, coldN = 0;
      for (var t in AGG) { var k = clsFor(t); if (k === 'hot') hotN++; else if (k === 'cold') coldN++; }
      g('__ohist').textContent = load(LS_S, []).length + ' sess · ' + hotN + ' hot / ' + coldN + ' cold';
      var gv = g('__olive');
      rollWindow();
      var lk = S.liveKills.length, ls = S.liveShots.length;
      var lr = ls ? (lk / ls) : 0;
      gv.textContent = 'live ' + lk + 'k/' + ls + 's ' + (ls ? (lr * 100).toFixed(1) : '0.0') + '%';
      gv.style.color = (lk === 0 && ls > 40) ? '#ff8d8d' : (lr > (median || 0.006) * 1.5 ? '#8dffa8' : '#9fb8cc');

      var sug = suggestBetAdvanced();
      betP().innerHTML = adv
        ? ('BET <span style="color:#8dffa8">' + sug + '</span>' +
           ' <span style="font-weight:400;font-size:12px;color:#9fb8cc">now ' + S.bet +
           (sug < S.bet ? ' \u2193' : (sug > S.bet ? ' \u2191' : '')) + '</span>')
        : '<span style="font-weight:400;font-size:13px;color:#ffd98d">observing\u2026</span>';

      /* cold-table call */
      var we = warn();
      var st = starvationCall();
      var cold = adv ? coldStreakCall() : null;
      if (adv && st.state === 'starved') {
        we.style.display = 'block';
        we.style.background = 'rgba(140,20,20,.94)';
        we.style.color = '#ffd7d7';
        we.style.border = '1px solid rgba(255,120,120,.7)';
        we.textContent = st.txt;
        S.starved = true;
      } else if (adv && st.state === 'dry') {
        we.style.display = 'block';
        we.style.background = 'rgba(120,70,15,.92)';
        we.style.color = '#ffeec2';
        we.style.border = '1px solid rgba(255,180,90,.6)';
        we.textContent = st.txt;
      } else if (adv && cold) {
        we.style.display = 'block';
        if (cold.mode === 'leave') {
          we.style.background = 'rgba(120,20,20,.92)';
          we.style.color = '#ffd7d7';
          we.style.border = '1px solid rgba(255,120,120,.6)';
        } else {
          we.style.background = 'rgba(90,55,12,.93)';
          we.style.color = '#ffe8b8';
          we.style.border = '1px solid rgba(255,175,80,.55)';
        }
        we.textContent = cold.txt;
      } else if (adv) {
        we.style.display = 'none';
        S.starved = false;
      }
    } catch (e) {}
  }

  var prevIds = {};
  var ROLL_KILLS = 20, ROLL_SHOTS = 200;

  function rollWindow() {
    var now = Date.now();
    S.liveKills = S.liveKills.filter(function (t) { return now - t < ROLL_KILLS * 1000; });
    S.liveShots = S.liveShots.filter(function (t) { return now - t < ROLL_SHOTS * 1000; });
    S.liveTableKills = S.liveTableKills.filter(function (t) { return now - t < 35000; });
  }

  /* starvation: many shots, no kills for a while at this bet */
  function starvationCall() {
    rollWindow();
    var shots = S.liveShots.length;
    var kills = S.liveKills.length;
    if (shots < 25) return { state: 'unk', txt: '' };
    var rate = kills / shots;
    var med = median || 0.006;
    var lim = coldLimitForBet(S.bet);
    if (kills === 0 && shots >= Math.max(25, Math.round(lim * 0.35))) {
      return { state: 'starved', txt: 'NOTHING DYING @ bet ' + S.bet + ' \u00b7 try ' + suggestBetAdvanced() };
    }
    if (rate < med * 0.4 && shots >= Math.max(35, Math.round(lim * 0.5))) {
      return { state: 'dry', txt: 'DRYING UP @ bet ' + S.bet + ' \u00b7 ' + kills + 'k / ' + shots + 's' };
    }
    if (rate > med * 1.6) return { state: 'rich', txt: 'TABLE PAYING \u00b7 ' + kills + ' kills / ' + shots + ' shots' };
    return { state: 'ok', txt: '' };
  }

  function watch() {
    var p = panels(); if (!p) return;
    var fish = fishList(p);

    if (S.mySeat === null) S.mySeat = resolveMySeat(p);
    trackSeatPays(p);

    /* bullet layer = all seats (table volatility / observation) */
    var bn = bulletCount(p);
    if (bn > S.lastBulletN) {
      var add = bn - S.lastBulletN;
      S.tableShots += add;
      S.bulletShots += add;
    }
    S.lastBulletN = bn;

    var cur = {};
    for (var i = 0; i < fish.length; i++) {
      var fo = fish[i];
      cur[fo.id] = 1;
      var st = S.stats[fo.type] || (S.stats[fo.type] = { seen: 0, deaths: 0 });
      st.seen++;
      bump(fo.type, 'shots', 1);
    }
    /* a death only counts for US if our seat also paid out in this window.
       other seats' kills still update the global per-type tallies but must not
       inflate our live rate or our ring confidence. */
    var oursPaid = (S.mySeat !== null) &&
                   (Date.now() - (S.lastPayAt[S.mySeat] || 0) < 2800);
    for (var id in prevIds) {
      if (!cur[id]) {
        var t = String(id).split('_')[0];
        if (/^[0-9]+$/.test(t)) {
          var s2 = S.stats[t] || (S.stats[t] = { seen: 0, deaths: 0 });
          s2.deaths++;
          S.tableKills++;
          S.liveTableKills.push(Date.now());
          bump(t, 'deaths', 1);
          if (oursPaid) {
            S.sinceKill = 0;
            S.tableShotsAtKill = S.tableShots;
            var wireDup = S.lastWireKillAt && (Date.now() - S.lastWireKillAt < 800);
            if (!wireDup) {
              var gap = S.myShots - S.lastKillShot;
              S.killSeries.push({ t: Date.now() - S.t0, bet: S.bet, gap: gap, type: t });
              if (S.killSeries.length > 400) S.killSeries.shift();
              var gb = gap <= 5 ? gap : (gap <= 20 ? '6-20' : (gap <= 60 ? '21-60' : '60+'));
              S.gapHist[gb] = (S.gapHist[gb] || 0) + 1;
              S.betHist[S.bet] = (S.betHist[S.bet] || 0) + 1;
              S.lastKillShot = S.myShots;
              S.kills++;
              S.myDeaths++;
              S.killTimes.push(Date.now());
              S.liveKills.push(Date.now());
              if (S.killTimes.length > 20) S.killTimes.shift();
            }
            bumpBetStake(S.bet, 'kills', 1);
          }
          save(LS_A, AGG);
        }
      }
    }
    prevIds = cur;
  }

  function wrapWS() {
    hookJsonParse();
    if (w.__v8ws) return;
    var N = w.WebSocket; if (!N) return;
    function Wrap(u, p) {
      var s = (p === undefined) ? new N(u) : new N(u, p);
      try {
        s.addEventListener('message', function (ev) {
          if (typeof ev.data !== 'string') return;
          var j; try { j = JSON.parse(ev.data); } catch (e) { return; }
          var dt = j && j.data;
          if (dt) onWirePayload(dt);
          else if (j) onWirePayload(j);
        });
        var sd = s.send.bind(s);
        s.send = function (x) {
          try {
            if (typeof x === 'string') {
              var j2 = JSON.parse(x), d2 = j2 && j2.data;
              if (d2) {
                onWirePayload(d2);
                /* PROTOCOL_DECODED: 36=Shot (out), legacy builds mis-labeled 42 RoomBroadCast */
                if (d2.route === 36 || (d2.route === 42 && d2.value != null)) {
                  noteMyShot(d2.value);
                }
              }
            }
          } catch (e2) {}
          return sd(x);
        };
      } catch (e3) {}
      return s;
    }
    Wrap.prototype = N.prototype;
    Wrap.CONNECTING = 0; Wrap.OPEN = 1; Wrap.CLOSING = 2; Wrap.CLOSED = 3;
    try { w.WebSocket = Wrap; w.__v8ws = true; } catch (e4) {}
  }

  var R = null, W = null, Wt = null, Ws = null;
  function ensure() {
    if (!d.getElementById(HUD)) hud();
    if (!d.getElementById(RING)) el(RING, 'position:fixed;left:0;top:0;right:0;bottom:0;pointer-events:none;z-index:2147483600;overflow:hidden');
    if (!d.getElementById(BET)) betP();
    if (!d.getElementById(WARN)) warn();
    var layer = d.getElementById(RING);
    if (layer && Object.keys(S.rings).length) {
      var fk = Object.keys(S.rings)[0], fe = S.rings[fk];
      if (fe && fe.parentNode !== layer) S.rings = {};
    }
  }
  function start() {
    if (S.started) return;
    S.started = true;
    if (R) clearInterval(R);
    if (W) clearInterval(W);
    if (Wt) clearInterval(Wt);
    if (Ws) clearInterval(Ws);
    R = setInterval(paint, 500);
    W = setInterval(function () { try { ensure(); } catch (e) {} }, 1500);
    Wt = setInterval(function () { try { watch(); } catch (e) {} }, 250);
    Ws = setInterval(function () { try { saveSess(); } catch (e) {} }, 30000);
    if (!S.rafId) frame();
  }

  w.__orionRingsOff = false;
  w.__orionBoot = {
    /* kick must NOT restart rAF / timers — parent watchdog calls this often */
    kick: function () { hookJsonParse(); wrapWS(); ensure(); paint(); return 'kicked'; },
    state: S, analyse: w.__orionAnalyse,
    setPerf: function (o) {
      if (o.maxRings) MAX_RINGS = o.maxRings;
      if (o.ringHz) { RING_HZ = o.ringHz; RING_MS = Math.max(16, Math.floor(1000 / RING_HZ)); }
      if (o.observeRings !== undefined) OBSERVE_RINGS = !!o.observeRings;
      if (o.ringsOff !== undefined) w.__orionRingsOff = !!o.ringsOff;
      return { maxRings: MAX_RINGS, ringHz: RING_HZ, observeRings: OBSERVE_RINGS, ringsOff: w.__orionRingsOff };
    },
    setHud: function (o) {
      if (o.collapsed !== undefined) hudUiSave({ collapsed: !!o.collapsed });
      if (o.resetPos) hudUiSave({ x: null, y: null });
      applyHudLayout(d.getElementById(HUD));
      return hudUiLoad();
    },
    destroy: function () {
      if (R) clearInterval(R); if (W) clearInterval(W);
      if (Wt) clearInterval(Wt); if (Ws) clearInterval(Ws);
      if (S.rafId) { cancelAnimationFrame(S.rafId); S.rafId = 0; }
      S.started = false;
      [HUD, RING, BET, WARN].forEach(function (id) { var e = d.getElementById(id); if (e) e.remove(); });
      S.rings = {}; S.ringPos = {};
    }
  };
  wrapWS(); start(); paint();
  return 'booted v9';
})();
