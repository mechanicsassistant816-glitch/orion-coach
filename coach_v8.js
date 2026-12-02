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
  var LS_S_LEGACY = 'orion_sessions_v1', LS_A_LEGACY = 'orion_agg_v1', LS_BET_LEGACY = 'orion_bet_agg_v1';
  var LS_HIST_LEGACY = 'orion_hist_import_v2';
  var LS_UI = 'orion_hud_ui_v1';
  var LS_BETUI = 'orion_bet_ui_v1';
  var LS_PRIORS = 'orion_record_priors_v1';
  var LS_LIVE_WORTH = 'orion_live_type_worth_v1';
  var LS_R42 = 'orion_route42_v1';
  var ORION_PRIORS_EMBED = {"generated_from": "tiger/record_*.txt", "fish_worth_map": {"973": 170, "553": 60, "408": 25, "499": 25, "307": 20, "332": 20, "406": 20, "497": 20, "833": 20, "737": 20, "592": 18, "551": 15, "1104": 12, "433": 12, "453": 12, "512": 12, "505": 12, "474": 12, "622": 12, "837": 12, "816": 12, "1180": 10, "1215": 10, "333": 10, "413": 10, "500": 10, "583": 10, "599": 10, "621": 10, "763": 10, "831": 10, "888": 10, "1064": 10, "1053": 10, "1109": 9, "765": 9, "789": 9, "791": 9, "857": 9, "892": 8, "1214": 8, "297": 8, "311": 8, "434": 8, "657": 8, "652": 8, "659": 8, "1160": 7, "498": 7, "517": 7, "504": 7, "658": 7, "740": 7, "908": 7, "1129": 6, "1006": 6, "1033": 6, "1130": 6, "1096": 6, "503": 6, "554": 6, "597": 6, "660": 6, "841": 6, "1015": 6, "980": 6, "998": 6, "970": 6, "1059": 6, "1050": 6, "1068": 6, "1042": 6, "1077": 6, "989": 6, "753": 6, "780": 6, "793": 6, "926": 6, "936": 6, "954": 6, "945": 6, "1139": 5, "306": 5, "355": 5, "354": 5, "353": 5, "472": 5, "502": 5, "510": 5, "506": 5, "507": 5, "542": 5, "546": 5, "600": 5, "720": 5, "832": 5, "796": 5, "863": 4, "862": 4, "977": 4, "1027": 4, "1032": 4, "1085": 4, "974": 4, "992": 4, "997": 4, "1056": 4, "1115": 4, "1204": 4, "1229": 4, "1183": 4, "1226": 4, "1228": 4, "1227": 4, "1236": 4, "1172": 4, "1248": 4, "1249": 4, "1250": 4, "1251": 4, "1252": 4, "1253": 4, "461": 4, "469": 4, "483": 4, "484": 4, "485": 4, "527": 4, "552": 4, "610": 4, "754": 4, "766": 4, "771": 4, "811": 4, "860": 4, "903": 4, "925": 4, "1007": 4, "983": 4, "1003": 4, "1047": 4, "1051": 4, "1080": 4, "988": 4, "1012": 4, "1071": 4, "1076": 4, "1101": 4, "1061": 4, "1065": 4, "1073": 4, "1083": 4, "1087": 4, "1114": 4, "718": 4, "878": 4, "930": 4, "933": 4, "944": 4, "1018": 4, "1036": 4, "1041": 4, "939": 4, "948": 4, "1021": 4, "953": 4, "963": 4, "93": 4, "1060": 3, "1086": 3, "1095": 3, "324": 3, "330": 3, "370": 3, "371": 3, "368": 3, "369": 3, "416": 3, "467": 3, "466": 3, "465": 3, "464": 3, "468": 3, "471": 3, "509": 3, "523": 3, "524": 3, "566": 3, "755": 3, "764": 3, "759": 3, "760": 3, "882": 3, "894": 3, "893": 3, "896": 3, "898": 3, "971": 3, "984": 3, "990": 3, "1100": 3, "1097": 3, "887": 3, "885": 3, "964": 3, "995": 3, "999": 3, "1004": 3, "1008": 3, "937": 3, "942": 3, "946": 3, "1028": 3, "949": 3, "951": 3, "1039": 3, "1118": 2, "1084": 2, "1119": 2, "1203": 2, "1206": 2, "1207": 2, "1209": 2, "378": 2, "394": 2, "414": 2, "409": 2, "444": 2, "424": 2, "448": 2, "441": 2, "473": 2, "460": 2, "511": 2, "508": 2, "490": 2, "491": 2, "488": 2, "489": 2, "516": 2, "582": 2, "588": 2, "404": 2, "403": 2, "589": 2, "593": 2, "617": 2, "624": 2, "632": 2, "629": 2, "744": 2, "785": 2, "781": 2, "850": 2, "844": 2, "847": 2, "921": 2, "911": 2, "923": 2, "1089": 2, "1067": 2, "1122": 2, "1128": 2, "1125": 2, "786": 2, "779": 2, "865": 2}, "coach_hints": {"tail_fish_min_v": 20, "high_value_ids": [973, 553, 408, 499, 307, 332, 406, 497, 833, 737], "bet_10_efficiency_note": "bet 10 kills pay ~6x mean addC vs bet 1 at same fish tiers (see bet_stats)"}, "bet_stats": [{"bet": 1, "kills": 103, "addC_total": 656, "addC_mean": 6.37, "addC_max": 42}, {"bet": 2, "kills": 48, "addC_total": 426, "addC_mean": 8.88, "addC_max": 20}, {"bet": 5, "kills": 7, "addC_total": 130, "addC_mean": 18.57, "addC_max": 50}, {"bet": 10, "kills": 58, "addC_total": 2280, "addC_mean": 39.31, "addC_max": 100}, {"bet": 25, "kills": 8, "addC_total": 1275, "addC_mean": 159.38, "addC_max": 500}], "inter_kill_shots": {"n": 209, "mean": 29.14, "median": 13.0, "p90": 71.0, "min": 1.0, "max": 731.0}, "payout": {"formula": "addC = totalVal * value (bet)", "normal_kills": 212, "formula_matches": 212, "formula_rate": 1.0}};
  var ORION_TYPE_WORTH_EMBED = null;
  var OBS_MS = 20000, OBS_K = 3, OBS_MAX = 90000;
  var MIN_N = 40;              // min observations before colouring
  var MIN_N_RING = 12;         // looser threshold — rings only
  var COLD_SHOTS_BASE = 120;   // shot budget at reference bet before cold streak call
  var COLD_REF_BET = 1;
  var SESS_SAVE_MS = 30000;
  var RING_HZ = 20;            // max ring position updates per second
  var MAX_RINGS = 22;          // cap DOM rings (every fish = heavy Cocos reads)
  var OBSERVE_RINGS = true;    // show faint rings during observe; bright when advising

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
    ringPos: {}, started: false, rafId: 0,
    lastWireBet: null,
    lastCBySeat: {}, wireTableKills: 0, wireTablePaid: 0,
    paidSession: 0, spentSession: 0, serverShotState: null,
    _wirePlayId: null, _seatSource: '', _seatCalibrated: false, _seatLocked: false,
    _awaitDebitUntil: 0, _lastOutboundAt: 0,
    gameId: null, gameKey: 'unknown',
    priorsReady: false, priorsSrc: '',
    tailSpawnN: 0, lastKillTip: '', lastKillTipAt: 0,
    liveTypeWorth: {}
  };
  w.__coachS = S;
  var PRIORS = {
    map: {},
    tailMin: 20,
    tailIds: {},
    highValueIds: [],
    betStats: [],
    interKillMedian: null,
    payoutFormula: 'addC = totalVal * bet'
  };

  function load(k, df) { try { var v = w.localStorage.getItem(k); return v ? JSON.parse(v) : df; } catch (e) { return df; } }
  function save(k, v) { try { w.localStorage.setItem(k, JSON.stringify(v)); } catch (e) {} }

  function coachAssetBases() {
    var out = [];
    function add(u) {
      if (!u) return;
      u = String(u);
      if (u.indexOf('http') !== 0 && u.indexOf('file:') !== 0) return;
      if (u.slice(-1) !== '/') u += '/';
      if (out.indexOf(u) < 0) out.push(u);
    }
    try { if (w.__ORION_COACH_BASE) add(w.__ORION_COACH_BASE); } catch (e) {}
    try {
      var m = d.querySelector('meta[name="orion-coach-base"]');
      if (m && m.content) add(m.content);
    } catch (e) {}
    try {
      if (w.parent && w.parent !== w) {
        var m2 = w.parent.document && w.parent.document.querySelector('meta[name="orion-coach-base"]');
        if (m2 && m2.content) add(m2.content);
      }
    } catch (e) {}
    add('file:///android_asset/orion/');
    return out;
  }

  function applyTypeWorthBlob(blob) {
    if (!blob || typeof blob !== 'object') return false;
    var m = blob.type_worth || blob.fish_worth_map;
    if (m && typeof m === 'object') {
      for (var k in m) if (Object.prototype.hasOwnProperty.call(m, k)) PRIORS.map[String(k)] = +m[k];
    }
    if (blob.tail_min_v != null) PRIORS.tailMin = +blob.tail_min_v;
    return !!m;
  }

  function applyPriorsBlob(blob) {
    if (!blob || typeof blob !== 'object') return false;
    var m = blob.fish_worth_map || blob.type_worth || blob.map;
    if (m && typeof m === 'object') {
      for (var pk in m) if (Object.prototype.hasOwnProperty.call(m, pk)) PRIORS.map[String(pk)] = +m[pk];
    }
    var h = blob.coach_hints || {};
    if (h.tail_fish_min_v != null) PRIORS.tailMin = +h.tail_fish_min_v;
    if (h.high_value_ids && h.high_value_ids.length) {
      PRIORS.highValueIds = h.high_value_ids.slice();
      for (var i = 0; i < PRIORS.highValueIds.length; i++) {
        var id = PRIORS.highValueIds[i];
        var wv = PRIORS.map[String(id)];
        if (wv != null) PRIORS.tailIds[String(id)] = +wv;
      }
    }
    if (blob.bet_stats) PRIORS.betStats = blob.bet_stats;
    if (blob.payout && blob.payout.formula) PRIORS.payoutFormula = blob.payout.formula;
    var ik = blob.inter_kill_shots;
    if (ik && ik.median != null) PRIORS.interKillMedian = +ik.median;
    S.priorsReady = Object.keys(PRIORS.map).length > 0;
    if (S.priorsReady) save(LS_PRIORS, blob);
    return S.priorsReady;
  }

  function priorWorth(fishId) {
    if (fishId == null) return null;
    var k = String(fishId);
    if (S.liveTypeWorth[k] != null) return +S.liveTypeWorth[k];
    var v = PRIORS.map[k];
    return v != null ? +v : null;
  }

  function worthForType(type) {
    return priorWorth(type);
  }

  function rememberKillWorth(dt) {
    var fishes = dt.fishes || [];
    for (var i = 0; i < fishes.length; i++) {
      var f = fishes[i];
      if (f.id != null && f.v != null) S.liveTypeWorth[String(f.id)] = +f.v;
    }
    try { save(LS_LIVE_WORTH, S.liveTypeWorth); } catch (e) {}
  }

  function logRoute42(dt) {
    if (dt.fishId == null || dt.fishId === 0) return;
    var log = load(LS_R42, []);
    log.push({ t: Date.now(), fishId: +dt.fishId, playId: dt.playId, angle: dt.angle });
    if (log.length > 800) log = log.slice(-800);
    save(LS_R42, log);
  }

  function isTailWorth(v) {
    if (v == null || isNaN(v)) return false;
    return +v >= PRIORS.tailMin;
  }

  function formatKillTip(dt) {
    var parts = [];
    var fishes = dt.fishes || [];
    var tail = false;
    for (var i = 0; i < fishes.length; i++) {
      var f = fishes[i];
      var id = f.id;
      var v = f.v != null ? +f.v : priorWorth(id);
      if (v == null && id != null) v = priorWorth(id);
      if (v != null && isTailWorth(v)) tail = true;
      var line = 'id' + (id != null ? id : '?') + ' v' + (v != null ? v : '?');
      var pv = id != null ? priorWorth(id) : null;
      if (pv != null && v != null && pv !== v) line += ' (prior ' + pv + ')';
      parts.push(line);
    }
    var add = dt.addC != null ? (' +' + dt.addC) : '';
    var bet = dt.value != null ? (' @bet' + dt.value) : '';
    var flag = tail ? ' TAIL' : '';
    return (parts.join(', ') || 'kill') + add + bet + flag;
  }

  function loadRecordPriors() {
    S.liveTypeWorth = load(LS_LIVE_WORTH, {});
    if (ORION_TYPE_WORTH_EMBED) applyTypeWorthBlob(ORION_TYPE_WORTH_EMBED);
    if (ORION_PRIORS_EMBED && applyPriorsBlob(ORION_PRIORS_EMBED)) {
      S.priorsSrc = 'embed';
    }
    var cached = load(LS_PRIORS, null);
    if (cached && applyPriorsBlob(cached)) S.priorsSrc = S.priorsSrc || 'cache';

    var bases = coachAssetBases();
    if (!bases.length) return;

    function tryOne(base, files, fi) {
      if (fi >= files.length) {
        var ni = bases.indexOf(base) + 1;
        if (ni < bases.length) tryOne(bases[ni], ['record_priors.json', 'record_stats.json'], 0);
        return;
      }
      var url = base + files[fi];
      fetch(url, { credentials: 'omit', cache: 'default' })
        .then(function (r) { if (!r.ok) throw new Error(String(r.status)); return r.json(); })
        .then(function (j) {
          if (j && j.type_worth) applyTypeWorthBlob(j);
          if (applyPriorsBlob(j)) S.priorsSrc = url;
          else if (j && (j.type_worth || j.fish_worth_map)) S.priorsSrc = S.priorsSrc || url;
          else tryOne(base, files, fi + 1);
        })
        .catch(function () { tryOne(base, files, fi + 1); });
    }
    tryOne(bases[0], ['record_priors.json', 'fish_type_worth.json', 'record_stats.json'], 0);
  }

  function sanitizeGameKey(id) {
    var s = String(id == null ? '' : id).replace(/[^a-zA-Z0-9_-]/g, '_');
    return s || 'unknown';
  }

  function lsKeys() {
    var g = S.gameKey || 'unknown';
    return {
      s: 'orion_sessions_v1_' + g,
      a: 'orion_agg_v1_' + g,
      bet: 'orion_bet_agg_v1_' + g,
      hist: 'orion_hist_import_v2_' + g
    };
  }

  function saveAggStore() {
    var k = lsKeys();
    save(k.a, AGG);
    save(k.bet, BET_AGG);
  }

  function migrateLegacyIntoScope() {
    if (S.gameKey === 'unknown') return;
    if (Object.keys(AGG).length > 3) return;
    if (load('orion_legacy_migrated_v1', false)) return;
    var legA = load(LS_A_LEGACY, {});
    var legB = load(LS_BET_LEGACY, {});
    var had = false;
    if (Object.keys(legA).length) {
      mergeAggMax(AGG, legA);
      had = true;
    }
    if (Object.keys(legB).length) {
      for (var b in legB) {
        var bk = String(b);
        var h = BET_AGG[bk] || (BET_AGG[bk] = { shots: 0, kills: 0 });
        h.shots += legB[b].shots || 0;
        h.kills += legB[b].kills || 0;
      }
      had = true;
    }
    if (had) {
      saveAggStore();
      save('orion_legacy_migrated_v1', true);
    }
  }

  function switchGameScope(newKey) {
    newKey = sanitizeGameKey(newKey);
    if (!newKey || newKey === S.gameKey) return;
    if (S.gameKey && S.gameKey !== 'unknown') saveAggStore();
    S.gameKey = newKey;
    S.gameId = newKey;
    var k = lsKeys();
    AGG = load(k.a, {});
    BET_AGG = load(k.bet, {});
    median = null;
    S._aggFolded = {};
    S._killIngestedIdx = 0;
    w.__orionHistImported = false;
    migrateLegacyIntoScope();
    bootstrapAggFromSessions();
    recomputeMedian();
  }

  function gameIdFromCfg() {
    try {
      var g = w.GameCfg;
      if (!g) return null;
      if (g.gameId !== undefined && g.gameId !== null) return sanitizeGameKey(g.gameId);
      var lg = g.login;
      if (lg) {
        if (lg.gameId !== undefined && lg.gameId !== null) return sanitizeGameKey(lg.gameId);
        if (lg.gameType !== undefined) return sanitizeGameKey(lg.gameType);
      }
    } catch (e) {}
    return null;
  }

  function captureGameMeta(dt) {
    if (!dt) return;
    if (dt.gameId !== undefined && dt.gameId !== null) {
      switchGameScope(dt.gameId);
    }
  }

  function refreshGameScopeFromCfg() {
    var id = gameIdFromCfg();
    if (id) switchGameScope(id);
  }

  var AGG = load(lsKeys().a, {});
  var BET_AGG = load(lsKeys().bet, {});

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

  /* WS `value` is often bullet cost (10 @ stake 1, 20 @ 2), not the UI tier. */
  function stakeFromWireValue(v) {
    var n = +v;
    if (!n || isNaN(n)) return 1;
    if (BETS.indexOf(n) >= 0) return n;
    if (n >= 10 && n % 10 === 0) {
      var tier = n / 10;
      if (BETS.indexOf(tier) >= 0) return tier;
      return normBet(tier);
    }
    if (n < 10) return normBet(n);
    return normBet(n / 10);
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
    return S.sinceKill;
  }

  function userFiringRecently(ms) {
    ms = ms || 6000;
    return !!(S.lastShotAt && (Date.now() - S.lastShotAt) < ms);
  }

  function creditToDisplayCents(v) {
    if (v === null || v === undefined || isNaN(+v)) return null;
    var n = +v;
    if (n < 0) return 0;
    /* tiger record_*.txt: route 47 `c` steps like 329→328 (wallet credits, not dollars) */
    if (n < 10000) return Math.round(n);
    return Math.round(n);
  }

  function maybeResetTableSession() {
    try {
      var key = (w.location ? String(w.location.href) : '') + '|' + (S.gameKey || '?');
      if (S._tableKey === key) return;
      S._tableKey = key;
      S._wirePlayId = null;
      S._seatSource = '';
      S._seatCalibrated = false;
      S._seatLocked = false;
      S._awaitDebitUntil = 0;
      S.myShots = 0;
      S.kills = 0;
      S.myDeaths = 0;
      S.shots = 0;
      S.sinceKill = 0;
      S.tableKills = 0;
      S.tableShots = 0;
      S.wireTableKills = 0;
      S.wireTablePaid = 0;
      S.paidSession = 0;
      S.spentSession = 0;
      S.lastShotAt = 0;
      S.intervals = [];
      S.liveKills = [];
      S.liveShots = [];
      S.phaseStart = Date.now();
      S.t0 = Date.now();
    } catch (e) {}
  }

  function mySeatId() {
    if (S._seatLocked && S._wirePlayId != null) return S._wirePlayId;
    if (S._wirePlayId != null) return S._wirePlayId;
    if (S._seatCalibrated && S.mySeat != null) return S.mySeat;
    var a = authSeat();
    if (a !== null) return a;
    return S.mySeat;
  }

  function lockMySeat(pid, source) {
    pid = +pid;
    if (!pid || isNaN(pid)) return;
    S._wirePlayId = pid;
    S.mySeat = pid;
    S._seatLocked = true;
    S._seatCalibrated = true;
    S._seatSource = source || 'lock';
  }

  function isMyPlayId(playId) {
    if (playId === undefined || playId === null) return false;
    var me = mySeatId();
    if (me === null) return false;
    return +playId === +me;
  }

  function captureMyPlayId(dt, outbound) {
    if (!outbound) return;
    if (!dt || dt.playId === undefined || dt.playId === null) return;
    var pid = +dt.playId;
    if (!pid || isNaN(pid)) return;
  var r = +dt.route;
    if (r === 36 || r === 42 || r === 37 || r === 39) {
      S._lastOutboundAt = Date.now();
      S._awaitDebitUntil = S._lastOutboundAt + 2500;
    }
    if (S._seatLocked && S._wirePlayId === pid) return;
    if (!S._seatLocked) lockMySeat(pid, 'send');
    else if (S._wirePlayId !== pid) { /* locked to another seat — keep lock */ }
  }

  function creditMatchCents(wireC, panelCents) {
    if (wireC === null || wireC === undefined || isNaN(+wireC)) return false;
    var c = +wireC;
    var tries = [Math.round(c), Math.round(c * 100), Math.round(c * 10)];
    for (var i = 0; i < tries.length; i++) {
      if (Math.abs(tries[i] - panelCents) <= 2) return true;
    }
    return false;
  }

  function calibrateSeatFromCredit(p) {
    if (S._seatLocked) return;
    if (S._seatSource === 'credit' || S._seatSource === 'send' || S._seatSource === '47sync') return;
    var bal = readBal();
    if (bal === null || isNaN(bal)) return;
    var target = Math.round(bal * 100);
    var matches = [];
    for (var sid in S.lastCBySeat) {
      if (!Object.prototype.hasOwnProperty.call(S.lastCBySeat, sid)) continue;
      if (creditMatchCents(S.lastCBySeat[sid], target)) matches.push(+sid);
    }
    if (matches.length !== 1) return;
    S.mySeat = matches[0];
    if (!S._wirePlayId) S._wirePlayId = matches[0];
    S._seatCalibrated = true;
    S._seatSource = 'credit';
  }

  function refreshMySeat(p) {
    if (S._seatLocked) {
      S.mySeat = S._wirePlayId;
      return;
    }
    captureMyPlayIdFromCfg();
    if (S._wirePlayId != null) {
      S.mySeat = S._wirePlayId;
      return;
    }
    calibrateSeatFromCredit(p);
    if (S._seatCalibrated) return;
    var a = authSeat();
    if (a !== null) S.mySeat = a;
  }

  function captureMyPlayIdFromCfg() {
    if (S._seatLocked) return;
    try {
      var lg = w.GameCfg && w.GameCfg.login;
      if (!lg) return;
      if (lg.playId !== undefined && lg.playId !== null && !S._wirePlayId) {
        S._wirePlayId = +lg.playId;
        S.mySeat = S._wirePlayId;
        S._seatSource = 'cfg-playId';
        S._seatCalibrated = true;
      } else if (!S._wirePlayId && lg.seatID !== undefined) {
        S.mySeat = lg.seatID + 1;
        S._seatSource = 'cfg-seat';
      }
    } catch (e) {}
  }

  function notePeerShot(playId, betVal) {
    var b = stakeFromWireValue(betVal);
    bumpBetStake(b, 'shots', 1);
    S.peerShotsRecent.push({ b: b, t: Date.now(), pid: playId });
    if (S.peerShotsRecent.length > 240) S.peerShotsRecent.splice(0, 80);
  }

  function noteMyShot(betVal) {
    var now = Date.now();
    if (S.lastShotAt && now - S.lastShotAt < 35) return;
    var b = stakeFromWireValue(betVal);
    bumpBetStake(b, 'shots', 1);
    S.myShots++;
    S.shots = S.myShots;
    S.sinceKill++;
    S.liveShots.push(now);
    if (S.lastShotAt) S.intervals.push(now - S.lastShotAt);
    if (S.intervals.length > 40) S.intervals.shift();
    S.lastShotAt = now;
    S.lastWireBet = b;
    var cost = +betVal;
    if (cost > 0) S.spentSession += cost;
  }

  function noteKill(playId, betVal) {
    var b = stakeFromWireValue(betVal || S.bet);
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
    saveAggStore();
  }

  function absorbBalance(dt) {
    if (!dt) return;
    if (dt.playId !== undefined && !isMyPlayId(dt.playId)) return;
    var r = dt.route !== undefined ? +dt.route : -1;
    if (r === 47 || r === 51) {
      if (typeof dt.c === 'number') {
        var cc = creditToDisplayCents(dt.c);
        if (cc !== null) S.balance = cc;
      }
    }
  }

  function readBetAuthority() {
    try {
      var lg = w.GameCfg && w.GameCfg.login;
      if (lg && lg.betList && lg.betIndex !== undefined) {
        var bi = +lg.betIndex;
        if (bi >= 0 && bi < lg.betList.length) {
          var raw = +lg.betList[bi];
          if (!isNaN(raw)) return stakeFromWireValue(raw);
        }
      }
    } catch (e) {}
    return null;
  }

  function noteWireFishDeath(dt) {
    var ft = dt.fishType;
    if (ft !== undefined && ft !== null) bump('t' + ft, 'deaths', 1);
    var fishes = dt.fishes || [];
    for (var j = 0; j < fishes.length; j++) {
      if (fishes[j].v != null) bump('w' + fishes[j].v, 'deaths', 1);
    }
  }

  function handleRoute47(dt) {
    if (dt.playId === undefined) return;
    var seat = +dt.playId;
    if (typeof dt.c !== 'number') return;
    var prev = S.lastCBySeat[seat];
    var val = typeof dt.val === 'number' ? dt.val : 0;
    if (prev !== undefined && prev !== null) {
      var shotCost = val < 0 ? -val : 0;
      if (shotCost > 0) {
        var now = Date.now();
        if (!S._seatLocked && S._awaitDebitUntil && now <= S._awaitDebitUntil) {
          lockMySeat(seat, '47sync');
          S._awaitDebitUntil = 0;
        }
        if (isMyPlayId(seat)) noteMyShot(shotCost);
        else S.tableShots++;
      }
      var extra = (dt.c - prev) - val;
      if (extra > 0) {
        S.wireTablePaid += extra;
        if (isMyPlayId(seat)) S.paidSession += extra;
      }
    }
    S.lastCBySeat[seat] = dt.c;
    if (isMyPlayId(seat)) absorbBalance(dt);
  }

  function handleKillRoute(dt) {
    if (!dt.fishes || !dt.fishes.length) return;
    S.tableKills++;
    S.wireTableKills++;
    S.liveTableKills.push(Date.now());
    noteWireFishDeath(dt);
    if (typeof dt.addC === 'number' && dt.addC > 0) {
      S.wireTablePaid += dt.addC;
      if (isMyPlayId(dt.playId)) {
        S.paidSession += dt.addC;
      }
    }
    noteKill(dt.playId, dt.value);
    rememberKillWorth(dt);
    if (isMyPlayId(dt.playId)) {
      S.lastKillTip = formatKillTip(dt);
      S.lastKillTipAt = Date.now();
    }
  }

  function handleRoute54(dt) {
    if (dt.state === undefined || dt.state === null) return;
    var st = +dt.state;
    if (isNaN(st)) return;
    S.serverShotState = st;
    try {
      var lg = w.GameCfg && w.GameCfg.login;
      if (lg && lg.betList && lg.betList[st] !== undefined) {
        S.bet = stakeFromWireValue(lg.betList[st]);
        return;
      }
    } catch (e) {}
    if (BETS.indexOf(st) >= 0) S.bet = st;
  }

  function tryShotFromWire(dt, outbound) {
    if (!dt || dt.route === undefined) return;
    var r = +dt.route;
    var mine = outbound || (dt.playId !== undefined && dt.playId !== null && isMyPlayId(dt.playId));
    if (!mine) return;
    if (r === 36 && dt.value != null) {
      noteMyShot(dt.value);
      return;
    }
    if (r === 42) {
      logRoute42(dt);
      var bv = dt.bulletVal != null ? dt.bulletVal : dt.value;
      if (bv != null) noteMyShot(bv);
    }
  }

  function onWsSendData(x) {
    if (typeof x !== 'string' || x.indexOf('route') < 0) return;
    var j2;
    try { j2 = JSON.parse(x); } catch (e) { return; }
    var payload = (j2 && j2.data) ? j2.data : j2;
    if (!payload || payload.route === undefined) return;
    captureMyPlayId(payload, true);
    tryShotFromWire(payload, true);
  }

  function patchWsProto() {
    if (w.__orionWsProto) return;
    var N = w.WebSocket;
    if (!N || !N.prototype) return;
    var orig = N.prototype.send;
    if (!orig || orig.__orionPatch) return;
    function patchedSend(data) {
      try { onWsSendData(data); } catch (e) {}
      return orig.apply(this, arguments);
    }
    patchedSend.__orionPatch = true;
    N.prototype.send = patchedSend;
    w.__orionWsProto = true;
  }

  function onWirePayload(dt) {
    if (!dt || dt.route === undefined) return;
    var r = +dt.route;
    if (r === 33 || r === 34) captureGameMeta(dt);
    if ((r === 37 || r === 38) && dt.fishes && dt.fishes.length) {
      handleKillRoute(dt);
      return;
    }
    if (r === 47) {
      handleRoute47(dt);
      return;
    }
    if (r === 54) {
      handleRoute54(dt);
      return;
    }
    if (r === 52 && dt.id !== undefined) {
      if (typeof dt.value === 'number' && isTailWorth(dt.value)) S.tailSpawnN++;
      if (dt.fishId != null) {
        var pv = priorWorth(dt.fishId);
        if (pv != null && isTailWorth(pv)) S.tailSpawnN++;
      }
      if (dt.playId !== undefined && !isMyPlayId(dt.playId)) {
        notePeerShot(dt.playId, dt.value);
        S.tableShots++;
      }
      return;
    }
    tryShotFromWire(dt, false);
    absorbBalance(dt);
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
    refreshMySeat(p);
    return mySeatId();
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
        if (mySeatId() !== null && sid === mySeatId()) S.seatKills[sid] = (S.seatKills[sid] || 0) + 1;
        else if (mySeatId() !== null) S.othersKills++;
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
      var v = parseFloat(s);
      if (!isNaN(v)) return v;
      return 0;
    } catch (e) { return null; }
  }

  function readBetFromPanel(p) {
    try {
      var game = p.mp.getChildByName('game');
      if (!game) return null;
      var pp = game.getChildByName('playerPanel');
      if (!pp) return null;
      var Label = w.cc && w.cc.Label;
      if (!Label) return null;
      var primary = null;
      var fallback = null;
      function walk(n, depth) {
        var nm = String(n.name || '').toLowerCase();
        var betish = /(bet|power|gun|multiple|stake|pao|cannon)/.test(nm);
        var lb = n.getComponent && n.getComponent(Label);
        if (lb && lb.string) {
          var raw = String(lb.string).trim();
          var b = +raw;
          if (BETS.indexOf(b) >= 0) {
            if (betish) primary = b;
            else if (depth < 6 && fallback === null) fallback = b;
          }
        }
        for (var i = 0; i < n.children.length; i++) walk(n.children[i], depth + 1);
      }
      walk(pp, 0);
      if (primary !== null) return primary;
      try {
        var lg = w.GameCfg && w.GameCfg.login;
        if (lg && lg.betList && lg.betIndex !== undefined) {
          var bi = +lg.betIndex;
          if (bi >= 0 && bi < lg.betList.length) {
            var gb = +lg.betList[bi];
            if (!isNaN(gb)) return stakeFromWireValue(gb);
          }
        }
      } catch (e) {}
      return fallback;
    } catch (e) { return null; }
  }

  /* ---------- statistical colour + history-backed thresholds ---------- */
  var median = null;

  function histStrength() {
    var types = 0, shots = 0, deaths = 0, sess = load(lsKeys().s, []).length;
    for (var t in AGG) {
      var a = AGG[t];
      if (!a) continue;
      types++;
      shots += a.shots || 0;
      deaths += a.deaths || 0;
    }
    return { types: types, shots: shots, deaths: deaths, sess: sess };
  }

  function effMinCls() {
    var h = histStrength();
    if (h.shots >= 3500 || h.sess >= 35) return 10;
    if (h.shots >= 1200 || h.sess >= 15) return 18;
    if (h.shots >= 400 || h.sess >= 6) return 26;
    if (h.shots >= 80 || h.sess >= 2) return 32;
    return MIN_N;
  }

  function effMinRing() {
    var h = histStrength();
    if (h.shots >= 2000 || h.sess >= 20) return 5;
    if (h.shots >= 700 || h.sess >= 8) return 8;
    if (h.shots >= 200 || h.sess >= 3) return 10;
    return MIN_N_RING;
  }

  function recomputeMedian() {
    var need = effMinCls();
    var rs = [];
    for (var t in AGG) {
      var a = AGG[t];
      if (a.shots >= need && a.deaths > 0) rs.push(a.deaths / a.shots);
    }
    if (!rs.length) { median = null; return; }
    rs.sort(function (x, y) { return x - y; });
    median = rs[Math.floor(rs.length / 2)];
  }

  function clsFor(type) {
    var a = AGG[type];
    var need = effMinCls();
    if (!a || a.shots < need || median === null) return 'unk';
    var r = a.deaths / a.shots;
    if (r >= median * 1.5) return 'hot';
    if (r <= median * 0.5) return 'cold';
    return 'mid';
  }

  function sessionMedianRate() {
    var rs = [];
    for (var t in S.stats) {
      var st = S.stats[t];
      if (st.seen >= 20 && st.deaths > 0) rs.push(st.deaths / st.seen);
    }
    if (rs.length < 2) return null;
    rs.sort(function (x, y) { return x - y; });
    return rs[Math.floor(rs.length / 2)];
  }

  function ringMedianRate() {
    var needR = effMinRing();
    var rs = [];
    for (var t in AGG) {
      var a = AGG[t];
      if (a.shots >= needR && a.deaths > 0) rs.push(a.deaths / a.shots);
    }
    if (rs.length < 2) return sessionMedianRate();
    rs.sort(function (x, y) { return x - y; });
    return rs[Math.floor(rs.length / 2)];
  }

  function clsForRing(type) {
    var wv = worthForType(type);
    if (wv != null && isTailWorth(wv)) return 'tail';
    var st = S.stats[type];
    var a = AGG[type];
    var needR = effMinRing();
    var sessMin = Math.max(22, needR * 2);

    if (st && st.seen >= sessMin) {
      if (st.deaths === 0) return 'cold';
      var sr = st.deaths / st.seen;
      var sm = sessionMedianRate();
      if (sm !== null) {
        if (sr >= sm * 1.35) return 'hot';
        if (sr <= sm * 0.5) return 'cold';
      }
    }

    if (a && a.shots >= needR) {
      var rm = ringMedianRate();
      var r = a.deaths / Math.max(a.shots, 1);
      if (a.deaths === 0 && a.shots >= needR * 2) return 'cold';
      if (rm !== null) {
        if (r >= rm * 1.3) return 'hot';
        if (r <= rm * 0.6) return 'cold';
        if (a.shots >= effMinCls()) return 'mid';
      }
    }

    if (st && st.seen >= needR) return 'watch';
    if (a && a.shots >= needR) return 'watch';
    return 'watch';
  }

  function observeThresholds() {
    var h = histStrength();
    var ms = OBS_MS;
    var kills = OBS_K;
    if (h.sess >= 20 || h.shots >= 2500) { ms = 6000; kills = 2; }
    else if (h.sess >= 8 || h.shots >= 900) { ms = 12000; kills = 2; }
    else if (h.sess >= 3 || h.shots >= 250) { ms = 15000; kills = 3; }
    return { ms: ms, kills: kills };
  }

  function advising() {
    var th = observeThresholds();
    var e = Date.now() - S.phaseStart;
    if (e >= OBS_MAX) return true;
    if (e >= th.ms && S.tableKills >= th.kills) return true;
    if (e >= th.ms && S.wireTableKills >= th.kills) return true;
    if (e >= Math.max(6000, th.ms - 4000) && S.wireTablePaid > 5) return true;
    return false;
  }

  function sessionSnapshotsDeduped() {
    var sess = load(lsKeys().s, []);
    var pick = {};
    for (var i = 0; i < sess.length; i++) {
      var r = sess[i];
      var bucket = Math.floor((r.t || i * 120000) / 480000);
      if (!pick[bucket] || (r.durMs || 0) >= (pick[bucket].durMs || 0)) pick[bucket] = r;
    }
    var out = [];
    for (var b in pick) out.push(pick[b]);
    return out;
  }

  function mergeAggMax(into, from) {
    for (var k in from) {
      if (!Object.prototype.hasOwnProperty.call(from, k)) continue;
      var s = into[k] || (into[k] = { shots: 0, deaths: 0 });
      var f = from[k];
      if ((f.shots || 0) > s.shots) s.shots = f.shots;
      if ((f.deaths || 0) > s.deaths) s.deaths = f.deaths;
    }
  }

  function ingestKillSeriesTail(fromIdx) {
    fromIdx = fromIdx || 0;
    for (var j = fromIdx; j < S.killSeries.length; j++) {
      var ev = S.killSeries[j];
      var tp = ev.type != null ? String(ev.type) : '';
      if (!/^[0-9]+$/.test(tp) && !/^t/.test(tp) && !/^w/.test(tp)) continue;
      var a2 = AGG[tp] || (AGG[tp] = { shots: 0, deaths: 0 });
      a2.deaths += 1;
      a2.shots += Math.max(1, ev.gap || 1);
    }
    S._killIngestedIdx = S.killSeries.length;
  }

  function bootstrapAggFromSessions() {
    var keys = lsKeys();
    var sess = load(keys.s, []);
    var mark = load(keys.hist, { full: false, sessLen: 0 });
    if (mark.full && sess.length === mark.sessLen) return;
    mergeAggMax(AGG, load(keys.a, {}));
    if (mark.full) return;
    var snaps = sessionSnapshotsDeduped();
    for (var i = 0; i < snaps.length; i++) {
      var rec = snaps[i];
      if (rec.fish) {
        for (var typ in rec.fish) {
          var a = AGG[typ] || (AGG[typ] = { shots: 0, deaths: 0 });
          a.shots += rec.fish[typ].s || 0;
          a.deaths += rec.fish[typ].d || 0;
        }
      }
      if (rec.killSeries) {
        for (var j = 0; j < rec.killSeries.length; j++) {
          var ev = rec.killSeries[j];
          var tp = ev.type != null ? String(ev.type) : '';
          if (!/^[0-9]+$/.test(tp) && !/^t/.test(tp) && !/^w/.test(tp)) continue;
          var a2 = AGG[tp] || (AGG[tp] = { shots: 0, deaths: 0 });
          a2.deaths += 1;
          a2.shots += Math.max(1, ev.gap || 1);
        }
      }
      if (rec.betAgg) {
        for (var b in rec.betAgg) {
          var bk = String(b);
          var h = BET_AGG[bk] || (BET_AGG[bk] = { shots: 0, kills: 0 });
          h.shots += rec.betAgg[bk].shots || 0;
          h.kills += rec.betAgg[bk].kills || 0;
        }
      }
    }
    saveAggStore();
    save(keys.hist, { full: true, sessLen: sess.length, at: Date.now(), game: S.gameKey });
    recomputeMedian();
  }

  function foldStatsIntoAgg() {
    S._aggFolded = S._aggFolded || {};
    for (var k in S.stats) {
      var st = S.stats[k];
      var prev = S._aggFolded[k] || { seen: 0, deaths: 0 };
      var ds = Math.max(0, st.seen - prev.seen);
      var dd = Math.max(0, st.deaths - prev.deaths);
      if (ds) bump(k, 'shots', ds);
      if (dd) bump(k, 'deaths', dd);
      S._aggFolded[k] = { seen: st.seen, deaths: st.deaths };
    }
    saveAggStore();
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
      phase: S.phase,
      gameId: S.gameId,
      gameKey: S.gameKey
    };
    for (var k in S.stats) if (S.stats[k].seen > 0) rec.fish[k] = { s: S.stats[k].seen, d: S.stats[k].deaths };
    var keys = lsKeys();
    var a = load(keys.s, []); a.push(rec);
    if (a.length > 400) a = a.slice(-400);
    save(keys.s, a);
    foldStatsIntoAgg();
    ingestKillSeriesTail(S._killIngestedIdx || 0);
    saveAggStore();
    var mark = load(keys.hist, { full: false, sessLen: 0 });
    mark.sessLen = a.length;
    mark.at = Date.now();
    mark.game = S.gameKey;
    save(keys.hist, mark);
    S.lastSessSave = Date.now();
  }

  /* aggregate every stored session into intervals / clustering insight */
  function backAnalyse() {
    var all = load(lsKeys().s, []);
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
    return { sessions: load(lsKeys().s, []).length, median: median, fish: r, gameKey: S.gameKey };
  };
  w.__orionReset = function () {
    var keys = lsKeys();
    save(keys.s, []); save(keys.a, {}); save(keys.bet, {}); save(keys.hist, { sessLen: 0, full: false });
    AGG = {}; BET_AGG = {}; median = null;
    return 'reset ' + S.gameKey;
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
    var id = '__orion_ring_css_v3';
    if (d.getElementById(id)) return;
    var old = d.getElementById('__orion_ring_css');
    if (old) old.remove();
    var s = d.createElement('style');
    s.id = id;
    s.textContent =
      '@keyframes orionHotGlow{0%,100%{opacity:.88}50%{opacity:1}}' +
      '@keyframes orionColdGlow{0%,100%{opacity:.82}50%{opacity:1}}' +
      '.orion-ring{position:absolute;left:0;top:0;width:64px;height:64px;border-radius:50%;' +
      'pointer-events:none;box-sizing:border-box;contain:strict;transform-origin:center center;will-change:transform}' +
      '.orion-ring.orion-tail{width:82px;height:82px;border:5px solid rgba(255,210,80,1);' +
      'box-shadow:0 0 26px rgba(255,180,40,.9),0 0 52px rgba(255,140,20,.4);' +
      'animation:orionHotGlow .45s ease-in-out infinite}' +
      '.orion-ring.orion-hot{width:76px;height:76px;border:5px solid rgba(80,255,160,1);' +
      'box-shadow:0 0 24px rgba(50,230,120,.85),0 0 48px rgba(50,230,120,.35),inset 0 0 12px rgba(130,255,190,.35);' +
      'animation:orionHotGlow .5s ease-in-out infinite}' +
      '.orion-ring.orion-cold{width:72px;height:72px;border:5px solid rgba(255,40,70,1);' +
      'box-shadow:0 0 28px rgba(255,30,80,.95),0 0 50px rgba(255,20,60,.45),inset 0 0 10px rgba(255,80,120,.4);' +
      'animation:orionColdGlow .55s ease-in-out infinite}' +
      '.orion-ring.orion-mid{border:4px solid rgba(120,210,255,.95);box-shadow:0 0 16px rgba(80,170,255,.55)}' +
      '.orion-ring.orion-watch{border:3px dashed rgba(255,220,100,.55);opacity:.55}' +
      '.orion-ring.orion-unk{border:2px solid rgba(160,180,200,.45);opacity:.35}' +
      '.orion-ring.dim{opacity:.35!important;filter:saturate(.7)}';
    (d.head || d.documentElement).appendChild(s);
  }

  function ringPriority(c) {
    if (c === 'tail') return 6;
    if (c === 'hot') return 5;
    if (c === 'cold') return 4;
    if (c === 'mid') return 2;
    if (c === 'watch') return 1;
    return 0;
  }

  /* Cocos canvas is centred; map world → HTML canvas pixels (coach_learn pct). */
  function canvasViewport(p) {
    var cv = p.cv;
    var canvasEl = p.cc.game && p.cc.game.canvas;
    var rect;
    if (canvasEl && canvasEl.getBoundingClientRect) {
      rect = canvasEl.getBoundingClientRect();
    } else {
      rect = { left: 0, top: 0, width: w.innerWidth, height: w.innerHeight };
    }
    return {
      rect: rect,
      left: cv.x - cv.width / 2,
      bottom: cv.y - cv.height / 2,
      cw: cv.width,
      ch: cv.height
    };
  }

  function syncRingLayer(p, layer) {
    var vp = canvasViewport(p);
    layer.style.position = 'fixed';
    layer.style.left = vp.rect.left + 'px';
    layer.style.top = vp.rect.top + 'px';
    layer.style.width = vp.rect.width + 'px';
    layer.style.height = vp.rect.height + 'px';
    layer.style.right = 'auto';
    layer.style.bottom = 'auto';
    return vp;
  }

  function fishToLayerLocal(p, node, vp) {
    var wp = node.convertToWorldSpaceAR(p.cc.v2(0, 0));
    var nx = (wp.x - vp.left) / vp.cw;
    var ny = 1 - (wp.y - vp.bottom) / vp.ch;
    var lw = vp.rect.width;
    var lh = vp.rect.height;
    return { px: nx * lw, py: ny * lh, nx: nx, ny: ny };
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
      var showRings = adv || userFiringRecently(12000) || OBSERVE_RINGS;
      if (!showRings) {
        for (var hk in S.rings) S.rings[hk].style.display = 'none';
        return;
      }
      var vp = syncRingLayer(p, layer);
      var fish = fishList(p);
      var lw = vp.rect.width;
      var lh = vp.rect.height;
      var ranked = [];
      for (var i = 0; i < fish.length; i++) {
        var fo = fish[i];
        var loc = fishToLayerLocal(p, fo.node, vp);
        var on = (loc.nx > 0.04 && loc.nx < 0.96 && loc.ny > 0.06 && loc.ny < 0.94);
        if (!on) continue;
        var c = adv ? clsForRing(fo.type) : clsForRing(fo.type);
        if (c === 'unk') c = 'watch';
        if (!adv && (c === 'unk' || c === 'watch')) c = 'watch';
        var wv = worthForType(fo.type);
        var cx = 0.5 - Math.abs(loc.nx - 0.5);
        var cy = 0.5 - Math.abs(loc.ny - 0.5);
        var wbonus = wv != null ? Math.min(3, wv / 12) : 0;
        ranked.push({ fo: fo, px: loc.px, py: loc.py, c: c, pr: ringPriority(c) + cx + cy + wbonus, wv: wv });
      }
      ranked.sort(function (a, b) { return b.pr - a.pr; });
      var hot = [], cold = [], rest = [];
      for (var ri = 0; ri < ranked.length; ri++) {
        var rc = ranked[ri].c;
        if (rc === 'tail' && hot.length < 12) hot.push(ranked[ri]);
        else if (rc === 'hot' && hot.length < 10) hot.push(ranked[ri]);
        else if (rc === 'cold' && cold.length < 8) cold.push(ranked[ri]);
        else rest.push(ranked[ri]);
      }
      var draw = hot.concat(cold).concat(rest).slice(0, MAX_RINGS);
      var alive = {};
      for (var j = 0; j < draw.length; j++) {
        var it = draw[j];
        var id = it.fo.id;
        alive[id] = 1;
        var e = S.rings[id];
        if (!e) {
          e = d.createElement('div');
          e.className = 'orion-ring orion-watch';
          layer.appendChild(e);
          S.rings[id] = e;
          S.ringPos[id] = {};
        }
        e.style.display = 'block';
        var cls = 'orion-' + it.c;
        var dim = !adv && it.c !== 'hot' && it.c !== 'cold' && it.c !== 'tail';
        var wantCls = 'orion-ring ' + cls + (dim ? ' dim' : '');
        if (e.className !== wantCls) e.className = wantCls;
        var sz = (it.c === 'tail') ? 82 : (it.c === 'hot') ? 76 : (it.c === 'cold') ? 72 : 64;
        if (it.wv != null) e.title = 'type ' + it.fo.type + ' v' + it.wv;
        else e.title = 'type ' + it.fo.type;
        var st = S.ringPos[id];
        var tx = (it.px - sz / 2) | 0;
        var ty = (it.py - sz / 2) | 0;
        if (!st || st.x !== tx || st.y !== ty || st.sz !== sz) {
          e.style.width = sz + 'px';
          e.style.height = sz + 'px';
          e.style.transform = 'translate3d(' + tx + 'px,' + ty + 'px,0)';
          st.x = tx; st.y = ty; st.sz = sz;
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
    root.style.minWidth = ui.collapsed ? '0' : '148px';
    root.style.maxWidth = ui.collapsed ? '120px' : 'min(42vw, 192px)';
    root.style.maxHeight = ui.collapsed ? 'none' : '38vh';
    root.style.overflow = ui.collapsed ? 'visible' : 'auto';
    root.style.padding = ui.collapsed ? '6px 8px' : '8px 10px';
  }

  function betUiLoad() {
    return load(LS_BETUI, { x: null, y: null });
  }

  function betUiSave(patch) {
    var ui = betUiLoad();
    for (var k in patch) if (Object.prototype.hasOwnProperty.call(patch, k)) ui[k] = patch[k];
    save(LS_BETUI, ui);
    return ui;
  }

  function applyBetLayout(root) {
    if (!root) return;
    var ui = betUiLoad();
    root.style.pointerEvents = 'auto';
    root.style.touchAction = 'none';
    root.style.zIndex = '2147483646';
    if (ui.x != null && ui.y != null) {
      root.style.left = Math.max(0, ui.x) + 'px';
      root.style.top = Math.max(0, ui.y) + 'px';
      root.style.bottom = 'auto';
      root.style.right = 'auto';
      root.style.transform = 'none';
    } else {
      root.style.left = '50%';
      root.style.bottom = '96px';
      root.style.top = 'auto';
      root.style.right = 'auto';
      root.style.transform = 'translateX(-50%)';
    }
  }

  function installBetDrag(root) {
    if (root.dataset.orionBetDrag) return;
    root.dataset.orionBetDrag = '1';
    root.title = 'Drag to move bet hint';
    var drag = { on: false, ox: 0, oy: 0 };
    function pt(ev) {
      var t = (ev.touches && ev.touches[0]) || (ev.changedTouches && ev.changedTouches[0]);
      if (t) return { x: t.clientX, y: t.clientY };
      return { x: ev.clientX, y: ev.clientY };
    }
    function begin(ev) {
      var p = pt(ev);
      if (!p.x && !p.y) return;
      var r = root.getBoundingClientRect();
      drag.on = true;
      drag.ox = p.x - r.left;
      drag.oy = p.y - r.top;
      root.style.cursor = 'grabbing';
      root.style.transform = 'none';
      root.style.left = r.left + 'px';
      root.style.top = r.top + 'px';
      root.style.bottom = 'auto';
      if (ev.type === 'touchstart') ev.preventDefault();
    }
    function move(ev) {
      if (!drag.on) return;
      var p = pt(ev);
      var nx = Math.max(4, Math.min(w.innerWidth - root.offsetWidth - 4, p.x - drag.ox));
      var ny = Math.max(4, Math.min(w.innerHeight - (root.offsetHeight || 36) - 4, p.y - drag.oy));
      root.style.left = nx + 'px';
      root.style.top = ny + 'px';
      betUiSave({ x: Math.round(nx), y: Math.round(ny) });
      if (ev.type === 'touchmove') ev.preventDefault();
    }
    function end() {
      if (!drag.on) return;
      drag.on = false;
      root.style.cursor = 'grab';
    }
    root.style.cursor = 'grab';
    root.addEventListener('mousedown', begin);
    root.addEventListener('touchstart', begin, { passive: false });
    w.addEventListener('mousemove', move);
    w.addEventListener('touchmove', move, { passive: false });
    w.addEventListener('mouseup', end);
    w.addEventListener('touchend', end);
    w.addEventListener('touchcancel', end);
  }

  function warnCss() {
    if (d.getElementById('__orion_warn_css')) return;
    var s = d.createElement('style');
    s.id = '__orion_warn_css';
    s.textContent =
      '#__orion_warn{display:none;text-align:center;max-width:min(92vw,520px);' +
      'background:linear-gradient(180deg,rgba(32,48,82,.48),rgba(14,22,38,.55));' +
      'border:1px solid rgba(170,200,255,.38);color:#f4f0ff;' +
      'text-shadow:0 1px 4px rgba(0,0,0,.7),0 0 12px rgba(80,140,220,.35);' +
      'box-shadow:0 10px 32px rgba(0,0,0,.45),inset 0 1px 0 rgba(255,255,255,.1),inset 0 0 28px rgba(90,60,160,.12);' +
      'backdrop-filter:blur(12px);-webkit-backdrop-filter:blur(12px)}' +
      '#__orion_warn.orion-w-starved{border-color:rgba(255,120,130,.42);color:#ffe8ec;' +
      'background:linear-gradient(180deg,rgba(72,20,36,.52),rgba(28,14,24,.58));' +
      'text-shadow:0 1px 4px rgba(0,0,0,.75),0 0 14px rgba(255,80,100,.28)}' +
      '#__orion_warn.orion-w-dry{border-color:rgba(255,200,120,.4);color:#fff4d4;' +
      'background:linear-gradient(180deg,rgba(58,42,18,.5),rgba(30,22,12,.56));' +
      'text-shadow:0 1px 4px rgba(0,0,0,.7),0 0 12px rgba(255,180,60,.25)}' +
      '#__orion_warn.orion-w-leave{border-color:rgba(255,140,150,.45);color:#ffe0e6;' +
      'background:linear-gradient(180deg,rgba(62,18,28,.52),rgba(24,12,18,.58))}' +
      '#__orion_warn.orion-w-reduce{border-color:rgba(255,210,130,.42);color:#fff0c8;' +
      'background:linear-gradient(180deg,rgba(48,34,16,.5),rgba(26,18,10,.56))}';
    (d.head || d.documentElement).appendChild(s);
  }

  function installHudChrome(root) {
    if (root.dataset.orionChrome === '3') return;
    root.dataset.orionChrome = '3';
    root.innerHTML =
      '<div id="__ohd" title="Drag to move" style="display:flex;align-items:center;gap:6px;margin-bottom:4px;' +
      'cursor:grab;user-select:none;-webkit-user-select:none;touch-action:none">' +
      '<span style="font-size:9px;letter-spacing:1.2px;color:#7fd9ff;flex:1">COACH</span>' +
      '<button type="button" id="__ohc" aria-label="Collapse HUD" style="pointer-events:auto;cursor:pointer;' +
      'border:1px solid rgba(120,200,255,.45);background:rgba(20,40,60,.92);color:#cfe8ff;border-radius:6px;' +
      'width:26px;height:22px;font-size:14px;line-height:1;padding:0">\u2212</button></div>' +
      '<div id="__ohb">' +
      '<div id="__oph" style="font-size:10px;font-weight:800;letter-spacing:.4px;margin:0 0 3px"></div>' +
      '<div style="font-size:17px;font-weight:700;color:#fff;line-height:1.2" id="__ob">$0.00</div>' +
      '<div style="font-size:10px;line-height:1.35">you <b id="__os">0</b>s <b id="__ok" style="color:#8dffa8">0</b>k ' +
      'tbl <b id="__otbl">0</b>/<b id="__otblk">0</b> fish <b id="__of">0</b></div>' +
      '<div id="__osk" style="font-size:10px;line-height:1.3;margin-top:2px;word-break:break-word"></div>' +
      '<div id="__ocad" style="margin-top:4px;font-size:11px;font-weight:800;letter-spacing:.4px;min-height:14px"></div>' +
      '<div id="__oseat" style="margin-top:2px;font-size:9px;color:#93b0c8;line-height:1.25"></div>' +
      '<div id="__oprior" style="margin-top:3px;font-size:9px;color:#a8c8e6;line-height:1.3;word-break:break-word"></div></div>';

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
    var e = el(HUD, 'position:fixed;right:8px;top:8px;' +
      'font:500 11px/1.35 system-ui,sans-serif;color:#eaf6ff;background:rgba(10,20,32,.88);' +
      'border:1px solid rgba(120,200,255,.35);border-radius:8px;min-width:148px;max-width:min(42vw,192px);' +
      'max-height:38vh;overflow:auto;padding:8px 10px;box-shadow:0 3px 14px rgba(0,0,0,.45)');
    if (!d.getElementById('__ohb')) installHudChrome(e);
    applyHudLayout(e);
    return e;
  }

  function warn() {
    warnCss();
    return el(WARN, 'position:fixed;left:50%;transform:translateX(-50%);top:11%;z-index:2147483645;' +
      'pointer-events:none;font:800 15px/1.35 system-ui,sans-serif;letter-spacing:.65px;' +
      'padding:12px 28px;border-radius:16px');
  }

  function cad() {
    if (!userFiringRecently(8000)) return { t: '', c: '150,180,200' };
    if (S.intervals.length < 4) {
      if (S.tableIntervals && S.tableIntervals.length >= 4) {
        var lt = S.tableIntervals.slice(-8);
        var at = lt.reduce(function (x, y) { return x + y; }, 0) / lt.length;
        if (at < 110) return { t: 'SLOW DOWN', c: '255,205,120' };
        if (at > 380) return { t: 'SPEED UP', c: '140,200,255' };
        return { t: 'GOOD (tbl)', c: '141,255,168' };
      }
      return { t: '', c: '150,180,200' };
    }
    var l = S.intervals.slice(-8);
    var a = l.reduce(function (x, y) { return x + y; }, 0) / l.length;
    if (a < 110) return { t: 'SLOW DOWN', c: '255,205,120' };
    if (a > 380) return { t: 'SPEED UP', c: '140,200,255' };
    return { t: 'GOOD', c: '141,255,168' };
  }

  function betP() {
    var e = el(BET, 'position:fixed;' +
      'font:700 17px/1.35 system-ui,sans-serif;color:#f2f8ff;' +
      'background:linear-gradient(180deg,rgba(30,55,92,.7),rgba(12,26,48,.76));' +
      'border:1px solid rgba(175,215,255,.4);border-radius:14px;' +
      'padding:9px 22px;box-shadow:0 6px 22px rgba(0,0,0,.38),inset 0 1px 0 rgba(255,255,255,.12);' +
      'backdrop-filter:blur(8px);-webkit-backdrop-filter:blur(8px);user-select:none;-webkit-user-select:none');
    if (!e.dataset.orionBetChrome) {
      e.dataset.orionBetChrome = '1';
      installBetDrag(e);
    }
    applyBetLayout(e);
    return e;
  }
  function maxAffordableBet() {
    var cents = S.balance;
    var bal = cents > 200 ? cents / 100 : cents;
    if (bal < 0.5) {
      var p = panels();
      if (p) {
        var rb = readBal();
        if (rb !== null) {
          bal = rb;
          S.balance = Math.round(rb * 100);
        }
      }
    }
    var pick = 1;
    for (var i = 0; i < BETS.length; i++) if (BETS[i] * 0.01 * 35 <= bal) pick = BETS[i];
    return pick;
  }

  function betEfficiency(b) {
    var k = String(normBet(b));
    var h = BET_AGG[k] || { shots: 0, kills: 0 };
    var lv = S.betLive[k] || { shots: 0, kills: 0 };
    var hist = (h.kills + 0.4) / (h.shots + 40);
    var live = (lv.kills + 0.25) / (lv.shots + 18);
    if (normBet(b) === normBet(S.bet) && S.spentSession > 0.01) {
      var roi = S.paidSession / S.spentSession;
      live = live * 0.55 + Math.min(1.8, Math.max(0.05, roi)) * 0.45;
    }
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
    if (S.tailSpawnN > 0 && effectiveSinceKill() < lim * 0.85) {
      var tailPick = Math.min(cap, 10);
      if (tailPick > pick && tailPick > S.bet && S.balance >= tailPick * 35) pick = tailPick;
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
      var b = readBal();
      if (b !== null) S.balance = Math.round(b * 100);
      var g = function (id) { return d.getElementById(id); };
      if (!g('__ob')) return;
      var el2 = Date.now() - S.phaseStart, adv = advising();
      S.phase = adv ? 'advise' : 'observe';
      var th = observeThresholds();
      var left = Math.max(0, Math.ceil((th.ms - el2) / 1000));
      var need = Math.max(0, th.kills - Math.max(S.tableKills, S.wireTableKills));
      var ph = g('__oph');
      ph.textContent = adv ? 'ADVISING' : ('OBSERVE ' + left + 's / ' + need + 'k');
      ph.style.color = adv ? '#8dffa8' : '#ffd98d';

      g('__ob').textContent = '$' + (S.balance / 100).toFixed(2);
      g('__os').textContent = String(S.myShots);
      g('__ok').textContent = String(S.kills);
      var gt = g('__otbl');
      if (gt) gt.textContent = String(S.tableShots);
      var gtk = g('__otblk');
      if (gtk) gtk.textContent = String(S.wireTableKills || S.tableKills);
      var se = g('__oseat');
      if (se) {
        var idle = userFiringRecently(8000) ? '' : ' idle';
        var src = S._seatSource ? ' ' + S._seatSource : '';
        var hs = histStrength();
        var gid = (S.gameId && S.gameId !== 'unknown') ? (' gid:' + S.gameId) : '';
        var lk = S._seatLocked ? ' locked' : '';
        se.textContent = 'playId ' + (mySeatId() || '?') + src + lk + idle + gid +
          ' mem ' + Math.round(hs.shots / 1000) + 'k/' + hs.sess + ' ring@' + effMinRing();
      }
      var limBet = coldLimitForBet(S.bet);
      g('__osk').textContent = 'dry ' + effectiveSinceKill() + '/' + limBet + ' @' + S.bet;
      if (g('__of')) g('__of').textContent = n;
      var pr = g('__oprior');
      if (pr) {
        var pmap = Object.keys(PRIORS.map).length;
        var base = S.priorsReady
          ? ('priors ' + pmap + ' types v\u2265' + PRIORS.tailMin + ' tail watch')
          : 'priors loading\u2026';
        if (S.tailSpawnN > 0) base += ' \u00b7 tail on wire +' + S.tailSpawnN;
        if (PRIORS.interKillMedian != null) {
          base += ' \u00b7 ~' + PRIORS.interKillMedian + ' shots/kill (hist)';
        }
        if (S.lastKillTip && Date.now() - S.lastKillTipAt < 12000) {
          base = S.lastKillTip + ' \u00b7 ' + base;
        }
        pr.textContent = base;
      }

      var c = cad(), gc = g('__ocad');
      gc.textContent = c.t; gc.style.color = 'rgb(' + c.c + ')';

      recomputeMedian();
      var hotN = 0, coldN = 0;
      for (var t in AGG) { var k = clsFor(t); if (k === 'hot') hotN++; else if (k === 'cold') coldN++; }
      rollWindow();

      var authBet = readBetAuthority();
      if (authBet !== null) S.bet = authBet;
      var sug = suggestBetAdvanced();
      var bp = betP();
      var tailHint = (adv && S.tailSpawnN > 0)
        ? ' <span style="font-size:11px;color:#ffe7a0">tail fish</span>' : '';
      bp.innerHTML = adv
        ? ('BET <span style="color:#9dffc4;text-shadow:0 0 10px rgba(90,220,140,.45)">' + sug + '</span>' +
           ' <span style="font-weight:500;font-size:12px;color:#b8d4ea">now ' + S.bet +
           (sug < S.bet ? ' \u2193' : (sug > S.bet ? ' \u2191' : '')) + '</span>' + tailHint)
        : '<span style="font-weight:500;font-size:13px;color:#ffd98d;text-shadow:0 0 8px rgba(255,200,80,.25)">observing\u2026</span>';

      /* cold-table call */
      var we = warn();
      var firing = userFiringRecently(8000);
      var st = starvationCall();
      var cold = adv && firing ? coldStreakCall() : null;
      we.className = '';
      if (adv && firing && st.state === 'starved') {
        we.style.display = 'block';
        we.className = 'orion-w-starved';
        we.textContent = st.txt;
        S.starved = true;
      } else if (adv && firing && st.state === 'dry') {
        we.style.display = 'block';
        we.className = 'orion-w-dry';
        we.textContent = st.txt;
      } else if (adv && cold) {
        we.style.display = 'block';
        we.className = cold.mode === 'leave' ? 'orion-w-leave' : 'orion-w-reduce';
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
    if (S.tailSpawnN > 0) {
      S.tailSpawnN = Math.max(0, S.tailSpawnN - 1);
    }
  }

  /* starvation: many shots, no kills for a while at this bet */
  function starvationCall() {
    rollWindow();
    var shots = S.liveShots.length;
    var kills = S.liveKills.length;
    if (shots < 5 && S.myShots > 0) shots = S.liveShots.length;
    if (shots < 8 && S.tableIntervals && S.tableIntervals.length >= 8) {
      shots = Math.min(S.tableShots, S.tableIntervals.length * 2);
      kills = S.liveKills.length;
    }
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
    maybeResetTableSession();
    refreshGameScopeFromCfg();
    var fish = fishList(p);

    refreshMySeat(p);
    trackSeatPays(p);

    /* bullet layer = all seats (table volatility / observation) */
    var bn = bulletCount(p);
    if (bn > S.lastBulletN) {
      var add = bn - S.lastBulletN;
      S.tableShots += add;
      S.bulletShots += add;
      if (!S.tableIntervals) S.tableIntervals = [];
      var tnow = Date.now();
      if (S.lastTableShotAt) S.tableIntervals.push(tnow - S.lastTableShotAt);
      if (S.tableIntervals.length > 40) S.tableIntervals.shift();
      S.lastTableShotAt = tnow;
    }
    S.lastBulletN = bn;
    var authBet = readBetAuthority();
    if (authBet !== null) S.bet = authBet;
    else {
      var rb = readBetFromPanel(p);
      if (rb !== null) S.bet = rb;
      else if (S.lastWireBet != null) S.bet = S.lastWireBet;
    }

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
          /* kills credited only from wire route 37/38 (noteKill), not fish despawn */
          saveAggStore();
        }
      }
    }
    prevIds = cur;
  }

  function wrapWS() {
    hookJsonParse();
    patchWsProto();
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
    if (!d.getElementById(RING)) {
      el(RING, 'position:fixed;left:0;top:0;width:100px;height:100px;pointer-events:none;' +
        'z-index:2147483600;overflow:visible');
    }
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
    loadRecordPriors();
    bootstrapAggFromSessions();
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
    kick: function () { hookJsonParse(); patchWsProto(); wrapWS(); ensure(); paint(); return 'kicked'; },
    state: S, analyse: w.__orionAnalyse,
    refreshHistory: function () {
      var keys = lsKeys();
      save(keys.hist, { sessLen: 0, full: false });
      bootstrapAggFromSessions();
      recomputeMedian();
      return { gameKey: S.gameKey, hist: histStrength() };
    },
    refreshPriors: function () {
      loadRecordPriors();
      return { ready: S.priorsReady, src: S.priorsSrc, types: Object.keys(PRIORS.map).length };
    },
    priorWorth: priorWorth,
    setGameKey: function (id) {
      switchGameScope(id);
      return S.gameKey;
    },
    unlockSeat: function () {
      S._seatLocked = false;
      S._wirePlayId = null;
      S._seatSource = '';
      S._seatCalibrated = false;
      return mySeatId();
    },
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
      if (o.resetBetPos) betUiSave({ x: null, y: null });
      applyHudLayout(d.getElementById(HUD));
      applyBetLayout(d.getElementById(BET));
      return { hud: hudUiLoad(), bet: betUiLoad() };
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
  function gameReady() {
    try { return !!(w.cc && w.cc.director); } catch (e) { return false; }
  }
  function bootGame() {
    wrapWS(); start(); paint();
    return 'booted v9';
  }
  w.__orionBoot.kick = function () {
    hookJsonParse();
    patchWsProto();
    wrapWS();
    if (gameReady()) {
      if (!S.started) bootGame();
      else { try { ensure(); paint(); } catch (e) {} }
      return 'kicked';
    }
    return 'wait-cocos';
  };
  return gameReady() ? bootGame() : 'coach-wait-cocos';
})();
