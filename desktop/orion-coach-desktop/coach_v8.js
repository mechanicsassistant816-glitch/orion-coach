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
  /* HUD DOM lives on the inject frame; Cocos may be in a child iframe. */
  var SHELL_W = w, SHELL_D = d;
  if (w.__orionBoot) { try { w.__orionBoot.kick(); } catch (e) {} return 'already'; }

  var HUD = '__orion_hud2', RING = '__orion_rings', BET = '__orion_bet', WARN = '__orion_warn',
      TICK = '__orion_tick', GLOW = '__orion_glow';
  /* Minimal UI: one pace orb only (full guide HUD when false). */
  var UI_MINIMAL = false;
  var BETS = [1, 2, 5, 10, 25, 50, 100, 200, 300, 500];
  var LS_S_LEGACY = 'orion_sessions_v1', LS_A_LEGACY = 'orion_agg_v1', LS_BET_LEGACY = 'orion_bet_agg_v1';
  var LS_HIST_LEGACY = 'orion_hist_import_v2';
  var LS_UI = 'orion_hud_ui_v1';
  var LS_SETTINGS = 'orion_coach_settings_v1';
  var LS_TABLE_LEDGER = 'orion_coach_table_ledger_v1';
  /* Payback thresholds used to be absolute (1.0 = "break even"). That is only
     right if realised RTP is 1.0, and measurement says it is not: 300 tier-
     samples pool to ~0.68, and the payout formula (addC = totalVal * bet,
     verified rate 1.0) makes RTP tier-independent, so no tier reliably clears
     1.0. A `>= 1.0` raise gate almost never fired and the coach camped on the
     bottom tier and ground. paybackTarget() supplies the live comparison. */
  var TABLE_PAYBACK_RAISE_MIN = 1.0;
  var PAYBACK_BASELINE_DEFAULT = 0.72;   /* observed pooled mean before we learn */
  var RAISE_MARGIN = 0.15;               /* raise needs base*(1-0.15) */
  var KEEP_MARGIN = 0.30;                /* holding needs base*(1-0.30) */
  var STEPDOWN_MARGIN = 0.10;            /* below base*0.90 -> drop a tier */
  var _paybackBaseline = null;
  var TABLE_PAYBACK_BOSS_FIRE = 0.92;
  var TABLE_LEDGER_MIN_SPENT = 12;
  /* State×bet matrix gates: only override the bankroll floor when the measured
     tier in *this* table state clears a real payback bar and beats the current
     tier by a real margin, and never recommend a whale tier automatically. */
  var STATE_TIER_MIN_RTP = 0.95;
  var STATE_TIER_URGENT_RTP = 1.05;
  var STATE_TIER_MIN_GAIN = 1.15;
  var MAX_STATE_TIER_BET = 25;
  /* Support gates for the state×bet matrix: a cell needs real shots before its
     RTP can move the stake, and thin cells get their RTP discounted when ranked. */
  var MIN_STATE_CELL_SHOTS = 40;
  var STATE_TIER_THIN_PENALTY = 0.12;
  /* Peer-bet signal: a tier needs this many peer shots in 25s before it can
     influence anything, otherwise one stray whale shot moves the stake. */
  var PEER_PUSH_MIN_SHOTS = 12;
  /* Wallet swing / crisis gates (cents on route-47 wallet).

     The crisis floor was a fixed 1,200c ceiling with a 0.30 start floor. On a
     2,202c session that put the floor at 661c and treated any dip below
     1,200c as crisis - and betRaisePermitted() returns false outright in
     crisis, so EVERY raise was blocked and the coach ground at 1-2c for the
     whole session however the table paid. Scale to the session instead. */
  var CRISIS_START_FRACTION = 0.30;    /* crisis below 30% of the session start */
  var CRISIS_WALLET_FLOOR_CENTS = 150; /* absolute floor when start is unknown */
  var CRISIS_DRAWDOWN_CENTS = 15000;
  var CRISIS_DRAWDOWN_PCT = 0.35;
  var CRISIS_RELEASE_MS = 10000;   /* must stay out this long before releasing */
  var AUTO_RAISE_PAUSE_DD_PCT = 0.22;
  var EMERGENCY_RUNWAY_SHOTS = 3;
  var LS_POLICY_LOG = 'orion_policy_log_v1';
  var LS_ADVICE_OUTCOMES = 'orion_advice_outcomes_v1';
  var LS_ADVICE_PENDING = 'orion_advice_pending_v1';
  var LS_LEAVE_PENDING = 'orion_leave_pending_v1';
  var ADVICE_HORIZON_SHOTS = 30;
  var ADVICE_HORIZON_MS = 130000;
  var LS_BETUI = 'orion_bet_ui_v1';
  var LS_PRIORS = 'orion_record_priors_v1';
  var LS_LIVE_WORTH = 'orion_live_type_worth_v1';
  var LS_R42 = 'orion_route42_v1';
  var ORION_PRIORS_EMBED = null;
  var ORION_BOSS_HINTS_EMBED = null;
  var ORION_TYPE_WORTH_EMBED = null;
  var OBS_MS = 20000, OBS_K = 3, OBS_MAX = 90000;
  var MIN_N = 40;              // min observations before colouring
  var MIN_N_RING = 12;         // looser threshold - rings only
  var COLD_SHOTS_BASE = 120;   // shot budget at reference bet before cold streak call
  var COLD_REF_BET = 1;
  var TIER_COLD_SPEND_REF = 20;   // min stake-units at bet 1 before tier RTP "cold"
  var TIER_COLD_SPEND_TBL = 40;
  var TIER_COLD_MIN_SHOTS_ME = 18;
  var TIER_COLD_MIN_SHOTS_TBL = 25;

  /* ---- solve constants (tiger/record_*.txt, 11 443 events) ----------------
     212 solo kills took 2042 route-47 spends -> 10.1 bullets per kill, and the
     count is flat in fish worth (corr +0.074 over 141 kills): a 170-worth fish
     costs the same ~10 bullets as a 2-worth one. So `addC / bet` is the fish's
     WORTH, not its return rate -- the kill also burned ~10 bullets of bet.
     9 school kills (ctrlKind 104/108/109, one bullet takes the shoal) took 43
     -> 4.78 bullets, i.e. 7.30 worth per bullet vs 0.549 solo.               */
  var BULLETS_SOLO = 10.1;
  var BULLETS_SCHOOL = 4.78;
  var SCHOOL_CTRL = { 104: 1, 108: 1, 109: 1 };
  var SESS_SAVE_MS = 30000;
  var RING_HZ = 11;            // max ring position updates per second (was 14; raise in settings)
  var MAX_RINGS = 2;           // SHOOT + optional SKIP marker
  var OBSERVE_RINGS = true;    // show aim ring whenever you are firing
  /* Rings: single canvas arc (see __frameBody). Toggle at runtime with
     __orionBoot.setPerf({ringsOff:true}). */
  var RINGS_DEFAULT_OFF = false;
  var NATIVE_FX_STRICT_RE = /^(ring|circle|lock|aim|select|kuang|quan|target)$/i;

  var S = {
    entVal: {},          /* entity id -> route-52 `value` (kill-probability weight) */
    entValMeta: {},      /* id -> {ev,t,fishId} for live spawn hints */
    coachRingTarget: null,
    coachSkipTarget: null,
    nativeMarkOk: false, fishFxSample: null, _coachFxMarks: {}, ringDiag: null,
    phase: 'observe', phaseStart: Date.now(),
    shots: 0, kills: 0, bet: 1, cold: 0, balance: 0,
    lastShotAt: 0, intervals: [], stats: {}, rings: {}, saved: false,
    sinceKill: 0, killTimes: [], coldCall: false,
    lastBulletN: 0, bulletShots: 0, liveKills: [], liveShots: [], liveTableKills: [],
    starved: false, aliveStreak: 0,
    killSeries: [], gapHist: {}, betHist: {}, lastKillShot: 0, t0: Date.now(),
    shotGeomLog: [], geomSessionAgg: null, _geomByShot: {},
    killAgg: null, trendLog: [], ratchetHigh: null, ratchetArmHigh: null, _ratchet: null, _firePattern: null,
    _pilotPendingGeom: null, _pilotLastShootPack: null,
    betLive: {}, peerShotsRecent: [], tableShotsAtKill: 0, lastSessSave: 0,
    lastWireKillAt: 0,
    seatPays: {}, mySeat: null, seatKills: {}, othersKills: 0,
    lastPayAt: {}, myDeaths: 0, seatPayouts: {}, prevPays: {},
    tableKills: 0, tableShots: 0, myShots: 0,
    ringPos: {}, started: false, rafId: 0,
    lastWireBet: null,
    lastCBySeat: {}, wireStoreBySeat: {}, wireTableKills: 0, wireTablePaid: 0,
    paidSession: 0, paidKill: 0, spentSession: 0, sessionStartBal: null,
    serverShotState: null,
    /* payLog attributes every payout to the route that carried it, so a win can
       be told apart as a kill credit (route 37/38 addC) or a wallet jump
       (route 47/51 re-sync). paidSession follows the wallet only; paidKill is
       kept alongside it for per-fish attribution and reconciliation. */
    payLog: [], hubSeqN: 0, lastMsgId: null,
    balBase: null, paidBase: 0, spentBase: 0,
    _wirePlayId: null, _seatSource: '', _seatCalibrated: false, _seatLocked: false,
    _awaitDebitUntil: 0, _lastOutboundAt: 0,
    gameId: null, gameKey: 'unknown',
    priorsReady: false, priorsSrc: '',
    tailSpawnN: 0, lastKillTip: '', lastKillTipAt: 0, lastSchoolSpawnAt: 0,
    liveTypeWorth: {},
    callLog: [], hubInsightVersion: null, hubLastErr: '', hubLastOkAt: 0,
    remoteDryLimit: null, remotePreferredBet: null, remoteNarrative: '',
    remoteOperatorBrief: null, remoteTuning: null, remoteOutliers: null,
    remoteFishWorth: null, remotePolicyTuning: null,
    remotePatternRules: null, remoteSessionPhaseRtpBins: null, remoteGapRtp: null,
    tableState: null, _starvationState: '',
    remotePatternConfidence: null, _patternSchoolBoost: false,
    remoteTableHints: null,
    remoteStateSupport: null,
    liveAdvisorNudge: null, liveAdvisorBrief: '', liveAdvisorLastPost: 0, liveAdvisorBusy: false,
    hubSessionId: null, hubSessionReused: false, hubFlushBackoff: 0,
    _betSugMem: null, _betChangeAt: 0, _betWriteAt: 0, _betWriteTier: null,
    /* external decision policy: a controller outside the coach (CDP, an operator
       script, a replay agent) publishes what it wants and the pilot's existing
       timing - dwell, burst pacing, lock handling, leave dwell - executes it.
       Kept separate from `act` so the coach's own policy stays inspectable. */
    _policyOverride: null, _policyOverrideAt: 0, _policyOverrideHits: 0,
    _policyOverrideLog: [],
    pilotOn: false, pilotLastFire: 0, pilotBurst: 0, pilotLockedId: null,
    pilotDiag: null, pilotAutoLeave: true,
    _pilotBetBusy: 0, _pilotLeaveSince: 0, _pilotLastKillAt: 0,
    _pilotLockSpend: {}, _pilotLockFails: {}, _leaveSentAt: 0, _leaveRetries: 0,
    _policyDiag: null, _pilotHudWhy: '', _adviceLog: [],
    bossId: null, tableScene: 'unknown', _policyLogAt: 0, _lastTableOutcomeAt: 0,
    _lobbyEnterBusy: 0, _lobbyDiag: null, _skillDiag: null, _skillLastAt: 0,
    _pilotFrameAt: 0, _policyCache: null, _rankCache: null, _swimBoxNode: null
  };
  var BOSS_HINTS = { map: {}, ready: false };
  try { if (w.__ORION_PILOT) S.pilotOn = true; } catch (eP0) {}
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
  function save(k, v) {
    try {
      w.localStorage.setItem(k, JSON.stringify(v));
    } catch (e) {
      if (e && (e.name === 'QuotaExceededError' || e.code === 22)) {
        coachStorageRelief(true);
        try { w.localStorage.setItem(k, JSON.stringify(v)); } catch (e2) {}
      }
    }
  }

  /* Fish WebView shares localStorage with Cocos. Coach session/agg/hub keys can
     fill the quota; then the game cannot cache music_* and aborts to hall
     (QuitReason 1 in logcat). */
  function coachStorageRelief(aggressive) {
    var stats = { removed: 0, bytes: 0, music: 0 };
    try {
      var ls = w.localStorage;
      if (!ls) return stats;
      var keepExact = {
        orion_coach_settings_v1: 1,
        orion_coach_table_ledger_v1: 1,
        orion_hub_client_v1: 1,
        orion_hub_last_v1: 1,
        orion_hub_insights_v1: 1,
        orion_bet_ui_v1: 1,
        orion_hud_ui_v1: 1
      };
      var dropRe = /^orion_(sessions|agg|bet_agg|hist_import|route42|policy_log|advice_|live_type|record_priors|leave_pending|legacy)/;
      var keys = [];
      for (var i = 0; i < ls.length; i++) keys.push(ls.key(i));
      for (var ki = 0; ki < keys.length; ki++) {
        var key = keys[ki];
        if (!key || keepExact[key]) continue;
        if (key.indexOf('orion_') === 0 && dropRe.test(key)) {
          var raw = ls.getItem(key) || '';
          stats.bytes += raw.length;
          ls.removeItem(key);
          stats.removed++;
        }
      }
      var q = load(LS_HUB_QUEUE, []);
      if (q.length > (aggressive ? 12 : 40)) {
        save(LS_HUB_QUEUE, q.slice(aggressive ? -12 : -40));
      }
      if (aggressive) {
        var music = [];
        for (var mj = 0; mj < keys.length; mj++) {
          var mk = keys[mj];
          if (mk && mk.indexOf('music_') === 0) music.push(mk);
        }
        if (music.length > 6) {
          music.sort();
          for (var mi = 0; mi < music.length - 4; mi++) {
            try { ls.removeItem(music[mi]); stats.music++; } catch (eM) {}
          }
        }
      }
      if (stats.removed > 0 || stats.music > 0) {
        try {
          console.warn('ORION_STORAGE_RELIEF ' + JSON.stringify({
            removed: stats.removed, bytes: stats.bytes, music: stats.music, v: COACH_VERSION
          }));
        } catch (eLog) {}
      }
    } catch (e0) {}
    return stats;
  }
  var LS_HUB_CLIENT = 'orion_hub_client_v1', LS_HUB_QUEUE = 'orion_hub_queue_v1', LS_HUB_INSIGHTS = 'orion_hub_insights_v1';
  var LS_HUB_LAST = 'orion_hub_last_v1';
  /* Every client points at the same ledger regardless of which host served
     this file. Order: window global -> meta tag -> this constant -> asset base. */
  var ORION_HUB_DEFAULT = 'https://abliterated.tail426e74.ts.net/coach';
  var COACH_VERSION = 'v9.48-audit';
  var TIER_RECENT_MS = 30000;
  var TIER_RECENT_SHOTS = 42;
  var ADVISOR_INTERVAL_MS = 20000;
  var HUB_QUEUE_MAX = 120;
  var HUB_SESSION_REUSE_MS = 15 * 60 * 1000;
  var REMOTE_HINTS = {};

  function coachHubToken() {
    try { if (w.__ORION_COACH_TOKEN) return String(w.__ORION_COACH_TOKEN); } catch (e) {}
    try {
      var m = d.querySelector('meta[name="orion-coach-token"]');
      if (m && m.content) return String(m.content);
    } catch (e2) {}
    return '';
  }

  function coachHubBase() {
    try {
      if (w.__ORION_COACH_HUB) return String(w.__ORION_COACH_HUB).replace(/\/+$/, '');
    } catch (e) {}
    try {
      var m = d.querySelector('meta[name="orion-coach-hub"]');
      if (m && m.content) return String(m.content).replace(/\/+$/, '');
    } catch (e2) {}
    if (ORION_HUB_DEFAULT) return ORION_HUB_DEFAULT;
    var bases = coachAssetBases();
    for (var i = 0; i < bases.length; i++) {
      var u = bases[i];
      if (u.indexOf('http') === 0) return u.replace(/\/+$/, '');
    }
    return null;
  }

  function hubClientId() {
    var id = load(LS_HUB_CLIENT, null);
    if (id && id.id) return id.id;
    id = 'c_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 10);
    save(LS_HUB_CLIENT, { id: id, at: Date.now() });
    return id;
  }

  function hubSessionId() {
    if (S.hubSessionId) return S.hubSessionId;
    /* Table re-entries must not fragment one sitting into ten sessions: if the
       last checkpoint was under 15 min ago, keep the previous id even though
       sessionStorage was cleared by the reload. */
    var last = load(LS_HUB_LAST, null);
    if (last && last.sessionId && last.at && (Date.now() - last.at) < HUB_SESSION_REUSE_MS) {
      S.hubSessionId = String(last.sessionId);
      S.hubSessionReused = true;
      try { w.sessionStorage.setItem('orion_hub_sess', S.hubSessionId); } catch (e0) {}
      return S.hubSessionId;
    }
    try {
      var ss = w.sessionStorage.getItem('orion_hub_sess');
      if (ss) { S.hubSessionId = ss; return ss; }
    } catch (e) {}
    S.hubSessionId = 'hs_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 8);
    try { w.sessionStorage.setItem('orion_hub_sess', S.hubSessionId); } catch (e2) {}
    return S.hubSessionId;
  }

  function hubTouchSession() {
    try {
      save(LS_HUB_LAST, { sessionId: hubSessionId(), at: Date.now() });
    } catch (e) {}
  }

  function hubQueuePush(item) {
    var q = load(LS_HUB_QUEUE, []);
    q.push(item);
    if (q.length > HUB_QUEUE_MAX) q = q.slice(-HUB_QUEUE_MAX);
    save(LS_HUB_QUEUE, q);
  }

  function hubPost(path, obj, cb) {
    var base = coachHubBase();
    if (!base || !w.fetch) {
      S.hubLastErr = 'no_hub';
      if (cb) cb(false, 'no_hub');
      return;
    }
    var url = base + path;
    var hdrs = { 'Content-Type': 'application/json' };
    var tok = coachHubToken();
    if (tok) hdrs.Authorization = 'Bearer ' + tok;
    w.fetch(url, { method: 'POST', headers: hdrs, body: JSON.stringify(obj), credentials: 'omit' })
      .then(function (r) { return r.json().then(function (j) { return { ok: r.ok, status: r.status, j: j }; }); })
      .then(function (x) {
        if (x.ok) {
          S.hubLastOkAt = Date.now();
          S.hubLastErr = '';
        } else {
          S.hubLastErr = 'HTTP ' + x.status + (x.j && x.j.error ? ' ' + x.j.error : '');
        }
        if (cb) cb(x.ok, x.j);
      })
      .catch(function (e) {
        S.hubLastErr = 'net:' + ((e && e.message) ? e.message : 'fail');
        if (cb) cb(false, null);
      });
  }

  function hubPushSidecar(kind, extra) {
    var body = buildHubPayload(kind || 'event');
    S.hubSeqN = (S.hubSeqN || 0) + 1;
    body.seq = S.hubSeqN;
  if (extra && typeof extra === 'object') {
      for (var ek in extra) {
        if (Object.prototype.hasOwnProperty.call(extra, ek)) body.payload[ek] = extra[ek];
      }
    }
    body.chain = hubChain(S.hubSeqN, body.payload);
    hubTouchSession();
    hubQueuePush(body);
    try { hubFlushQueue(); } catch (eF) {}
  }

  function hubFlushQueue() {
    var q = load(LS_HUB_QUEUE, []);
    if (!q.length) return;
    if (S.hubFlushBackoff && Date.now() < S.hubFlushBackoff) return;
    var base = coachHubBase();
    if (!base) return;
    var head = q[0];
    hubPost('/api/sessions/ingest', head, function (ok) {
      if (!ok) {
        S.hubFlushBackoff = Date.now() + 12000;
        return;
      }
      S.hubFlushBackoff = 0;
      q.shift();
      save(LS_HUB_QUEUE, q);
      if (q.length) hubFlushQueue();
    });
  }

  function hubFlushQueueAggressive(maxSteps) {
    S.hubFlushBackoff = 0;
    var steps = 0;
    var limit = maxSteps || 18;
    function tick() {
      if (steps++ >= limit) return;
      var q = load(LS_HUB_QUEUE, []);
      if (!q.length) {
        try { hubPullInsights(); } catch (eI) {}
        return;
      }
      hubFlushQueue();
      setTimeout(tick, 380);
    }
    tick();
  }

  function applyRemoteInsights(blob) {
    if (!blob) return;
    save(LS_HUB_INSIGHTS, blob);
    S.hubInsightVersion = blob.version || null;
    var h = blob.coach_hints || {};
    REMOTE_HINTS = h;
    if (h.inter_kill_shots_median != null && !isNaN(+h.inter_kill_shots_median)) {
      PRIORS.interKillMedian = +h.inter_kill_shots_median;
    }
    if (h.preferred_bet_by_history != null) S.remotePreferredBet = +h.preferred_bet_by_history;
    if (h.preferred_bet_kill_rate != null) S.remotePreferredKillRate = +h.preferred_bet_kill_rate;
    if (h.preferred_bet_small != null && !isNaN(+h.preferred_bet_small)) {
      S.remotePreferredBetSmall = +h.preferred_bet_small;
    }
    if (blob.narrative) S.remoteNarrative = String(blob.narrative);
    /* Per-bet dry budget learned from history: consumed by coldLimitForBet(). */
    var dl = h.dry_limit_by_bet || (h.dryLimitByBet) || null;
    if (dl && typeof dl === 'object') {
      var clean = {};
      for (var k in dl) if (Object.prototype.hasOwnProperty.call(dl, k)) {
        var v = +dl[k];
        if (!isNaN(v) && v > 0) clean[String(k)] = v;
      }
      S.remoteDryLimit = clean;
    }
    if (blob.advice_effect) {
      S.remoteAdviceEffect = normalizeAdviceEffect(blob.advice_effect);
    }
    if (h.table_hints_by_boss && typeof h.table_hints_by_boss === 'object') {
      S.remoteTableHints = h.table_hints_by_boss;
    }
    if (blob.operator_brief) S.remoteOperatorBrief = blob.operator_brief;
    if (blob.tuning_suggestions) S.remoteTuning = blob.tuning_suggestions;
    if (h.outliers) S.remoteOutliers = h.outliers;
    if (h.fish_worth_overlay && typeof h.fish_worth_overlay === 'object') {
      S.remoteFishWorth = h.fish_worth_overlay;
    }
    if (h.policy_tuning && typeof h.policy_tuning === 'object') {
      S.remotePolicyTuning = h.policy_tuning;
    }
    if (h.pattern_rules && h.pattern_rules.length) {
      S.remotePatternRules = h.pattern_rules;
    } else {
      S.remotePatternRules = null;
    }
    if (h.gap_rtp && typeof h.gap_rtp === 'object') {
      S.remoteGapRtp = h.gap_rtp;
    }
    if (h.session_phase_rtp_bins && typeof h.session_phase_rtp_bins === 'object') {
      S.remoteSessionPhaseRtpBins = h.session_phase_rtp_bins;
    }
    if (h.session_length_ms != null && +h.session_length_ms > 0) {
      S.remoteSessionLengthMs = +h.session_length_ms;
    }
    if (h.session_dur_median_ms != null && +h.session_dur_median_ms > 0) {
      S.remoteSessionDurMedianMs = +h.session_dur_median_ms;
    }
    if (h.session_state_rtp && typeof h.session_state_rtp === 'object') {
      S.remoteSessionStateRtp = h.session_state_rtp;
    }
    if (h.session_phase_rtp_by_bet && typeof h.session_phase_rtp_by_bet === 'object') {
      S.remotePhaseRtpByBet = h.session_phase_rtp_by_bet;
    }
    if (h.gap_rtp_by_bet && typeof h.gap_rtp_by_bet === 'object') {
      S.remoteGapRtpByBet = h.gap_rtp_by_bet;
    }
    if (h.table_state_rtp_by_bet && typeof h.table_state_rtp_by_bet === 'object') {
      S.remoteStateRtpByBet = h.table_state_rtp_by_bet;
    }
    if (h.table_state_support && typeof h.table_state_support === 'object') {
      S.remoteStateSupport = h.table_state_support;
    }
    if (h.context_tier_hints && typeof h.context_tier_hints === 'object') {
      S.remoteContextTierHints = h.context_tier_hints;
    }
    if (h.geom_angle_rtp_by_bet && typeof h.geom_angle_rtp_by_bet === 'object') {
      S.remoteGeomAngleRtpByBet = h.geom_angle_rtp_by_bet;
    }
    if (h.geom_range_rtp_by_bet && typeof h.geom_range_rtp_by_bet === 'object') {
      S.remoteGeomRangeRtpByBet = h.geom_range_rtp_by_bet;
    }
    if (h.spawn_rtp_by_bet && typeof h.spawn_rtp_by_bet === 'object') {
      S.remoteSpawnRtpByBet = h.spawn_rtp_by_bet;
    }
    if (h.spawn_tier_hints && typeof h.spawn_tier_hints === 'object') {
      S.remoteSpawnTierHints = h.spawn_tier_hints;
    }
    if (h.recent_tier_payback_pooled && typeof h.recent_tier_payback_pooled === 'object') {
      S.remoteRecentTierPayback = h.recent_tier_payback_pooled;
    }
    if (h.near_kill_shot_rtp && typeof h.near_kill_shot_rtp === 'object') {
      S.remoteNearKillRtp = h.near_kill_shot_rtp;
    }
    if (h.boss_key_source) S.remoteBossKeySource = String(h.boss_key_source);
    if (h.pattern_confidence) S.remotePatternConfidence = String(h.pattern_confidence);
    if (h.drawdown_recovery_rate != null) S.remoteDrawdownRecoveryRate = +h.drawdown_recovery_rate;
    if (h.pattern_findings && h.pattern_findings.length) {
      S.remotePatternFindings = h.pattern_findings.slice(0, 6);
    }
  }

  function liveAdvisorEnabled() {
    var st = coachSettingsLoad();
    return st.liveAdvisorOn !== false && !!coachHubBase();
  }

  function liveAdvisorActive() {
    var n = S.liveAdvisorNudge;
    if (!n || !n.expiresAt || Date.now() > n.expiresAt) return null;
    if ((n.confidence || 0) < 0.52) return null;
    return n;
  }

  function buildAdvisorSnapshot() {
    var V = verdict();
    var met = tierRtp('me');
    var pc = null;
    var act = null;
    try { pc = paceCall(); } catch (eP) {}
    try { act = coachAction(advising()); } catch (eA) {}
    return {
      gameKey: S.gameKey || 'unknown',
      bossId: S.bossId,
      tableScene: S.tableScene,
      phase: S.phase,
      advising: advising(),
      observeOnly: !advising(),
      shots: S.myShots,
      kills: S.kills,
      tableKills: S.tableKills,
      wireTableKills: S.wireTableKills,
      betNow: S.bet,
      balance: S.balance,
      paidSession: sessionPaid(),
      spentSession: S.spentSession,
      net: V.net,
      tierMe: TIER.me,
      tierTbl: TIER.tbl,
      seatRtp: met.rtp,
      seatSpent: met.spent,
      paceLocal: pc ? pc.mode : null,
      policyMode: act ? act.mode : null,
      policyConf: act ? act.confidence : null,
      pilotOn: pilotEnabled(),
      lastCalls: hubCallLogSlim().slice(-8),
      killSeriesTail: (S.killSeries || []).slice(-12)
    };
  }

  function applyLiveAdvisor(adv) {
    if (!adv) return;
    var ttl = (+adv.ttlSec || 25) * 1000;
    S.liveAdvisorNudge = {
      pace: adv.pace || null,
      suggestLeave: !!adv.suggest_leave,
      confidence: +adv.confidence || 0,
      brief: String(adv.brief || ''),
      expiresAt: Date.now() + ttl
    };
    if (adv.brief) S.liveAdvisorBrief = String(adv.brief);
  }

  function hubAdvisorTick() {
    if (!liveAdvisorEnabled() || !S.started || !coachMasterOn()) return;
    if (S.liveAdvisorBusy) return;
    var st = coachSettingsLoad();
    var iv = Math.max(15000, Math.min(45000, (+st.liveAdvisorSec || 20) * 1000));
    if (Date.now() - (S.liveAdvisorLastPost || 0) < iv) return;
  /* Observe phase: still sample table motion for hub LLM (no seat shots required). */
    if (!advising() && S.myShots < 1 && (S.tableKills || 0) < 1 && (S.wireTableKills || 0) < 1) return;
    S.liveAdvisorBusy = true;
    var snap = buildAdvisorSnapshot();
    var body = {
      gameKey: S.gameKey || 'unknown',
      sessionId: hubSessionId(),
      clientId: hubClientId(),
      coachVersion: COACH_VERSION,
      snapshot: snap,
      policy: {
        phase: S.phase,
        advising: advising(),
        insightVersion: S.hubInsightVersion || null
      }
    };
    hubPost('/api/advisor/live', body, function (ok, j) {
      S.liveAdvisorBusy = false;
      if (!ok) return;
      S.liveAdvisorLastPost = Date.now();
      if (j && j.advisor) applyLiveAdvisor(j.advisor);
    });
  }

  function adviceOutcomesDefault() {
    return {
      leave: { n: 0, helped: 0 },
      reduce: { n: 0, helped: 0 },
      bet_change: { n: 0, helped: 0 },
      starved: { n: 0, helped: 0 }
    };
  }

  function adviceOutcomeBucket(kind) {
    if (kind === 'leave' || kind === 'leave_downgrade') return 'leave';
    if (kind === 'reduce') return 'reduce';
    if (kind === 'bet_change' || kind === 'bet_up' || kind === 'bet_down') return 'bet_change';
    if (kind === 'starved') return 'starved';
    return null;
  }

  function normalizeAdviceEffect(ae) {
    if (!ae || typeof ae !== 'object') return {};
    var out = {};
    for (var k in ae) {
      if (Object.prototype.hasOwnProperty.call(ae, k)) out[k] = ae[k];
    }
    if (out.leave_helped_rate == null) {
      var impL = +(out.improvedByKind && (out.improvedByKind.leave || out.improvedByKind.banner) || 0);
      var worL = +(out.worsenedByKind && (out.worsenedByKind.leave || out.worsenedByKind.banner) || 0);
      if (impL + worL > 0) out.leave_helped_rate = impL / (impL + worL);
    }
    if (out.reduce_helped_rate == null) {
      var impR = +(out.improvedByKind && out.improvedByKind.reduce || 0);
      var worR = +(out.worsenedByKind && out.worsenedByKind.reduce || 0);
      if (impR + worR > 0) out.reduce_helped_rate = impR / (impR + worR);
    }
    if (out.bet_change_helped_rate == null) {
      var impB = +(out.improvedByKind && (out.improvedByKind.pill || out.improvedByKind.bet_change) || 0);
      var worB = +(out.worsenedByKind && (out.worsenedByKind.pill || out.worsenedByKind.bet_change) || 0);
      if (impB + worB > 0) out.bet_change_helped_rate = impB / (impB + worB);
    }
    return out;
  }

  function adviceRateFromHist(hist, key) {
    if (!hist || !hist[key] || !hist[key].n) return null;
    return hist[key].helped / hist[key].n;
  }

  function blendAdviceRate(remote, local) {
    if (remote == null) return local;
    if (local == null) return remote;
    return remote * 0.55 + local * 0.45;
  }

  function hubPullInsights() {
    var base = coachHubBase();
    if (!base || !w.fetch) return;
    var gk = S.gameKey || 'unknown';
    hubPullOne(base, gk, function (ok) {
      /* A new table has no history yet: fall back to the cross-table rollup so
         the first sitting still gets HIST lines instead of nothing. */
      if (!ok && gk !== '_global') hubPullOne(base, '_global', null);
    });
  }

  function hubPullOne(base, gk, done) {
    var url = base + '/api/insights/' + encodeURIComponent(gk);
    var hdrs = {};
    var tok = coachHubToken();
    if (tok) hdrs.Authorization = 'Bearer ' + tok;
    w.fetch(url, { headers: hdrs, credentials: 'omit' })
      .then(function (r) {
        if (!r.ok) { if (r.status !== 404) S.hubLastErr = 'insights HTTP ' + r.status; return null; }
        return r.json();
      })
      .then(function (j) {
        if (j && j.insights) {
          applyRemoteInsights(j.insights);
          S.hubLastOkAt = Date.now();
          if (done) done(true);
        } else if (done) done(false);
      })
      .catch(function (e) {
        S.hubLastErr = 'insights net:' + ((e && e.message) ? e.message : 'fail');
        if (done) done(false);
      });
  }

  var HUB_SEQ = 0;
  function hubCall(kind, txt, bet, sug) {
    S.callLog = S.callLog || [];
    txt = String(txt == null ? '' : txt).slice(0, 120);
    var last = S.callLog[S.callLog.length - 1];
    if (last && last.kind === kind && last.txt === txt && last.bet === bet) return;
    S.callLog.push({ t: Date.now() - S.t0, kind: kind, txt: txt, bet: bet, sug: sug });
    if (S.callLog.length > 40) S.callLog.shift();
  }

  function hubMsgId() {
    HUB_SEQ = (HUB_SEQ + 1) % 1e6;
    return 'm_' + Date.now().toString(36) + '_' + HUB_SEQ.toString(36) + '_' +
      Math.random().toString(36).slice(2, 6);
  }

  function hubKillSeriesSlim() {
    var ks = S.killSeries || [];
    return ks.length > 150 ? ks.slice(-150) : ks;
  }

  function hubFishSlim() {
    var rows = [];
    for (var k in S.stats) {
      if (!Object.prototype.hasOwnProperty.call(S.stats, k)) continue;
      var st = S.stats[k];
      if (!st || !(st.seen > 0)) continue;
      rows.push({ t: String(k), s: st.seen, d: st.deaths });
    }
    rows.sort(function (a, b) { return b.s - a.s; });
    var out = {};
    for (var i = 0; i < rows.length && i < 60; i++) {
      out[rows[i].t] = { s: rows[i].s, d: rows[i].d };
    }
    return out;
  }

  function hubCallLogSlim() {
    var log = S.callLog || [];
    return log.length > 40 ? log.slice(-40) : log;
  }

  function hubPayLogSlim() {
    var log = S.payLog || [];
    return log.length > 80 ? log.slice(-80) : log;
  }

  function hubLiveWorthSlim() {
    var out = {};
    var n = 0;
    for (var k in S.liveTypeWorth) {
      if (!Object.prototype.hasOwnProperty.call(S.liveTypeWorth, k)) continue;
      out[k] = S.liveTypeWorth[k];
      if (++n >= 80) break;
    }
    return out;
  }

  function gunAngleDeg(gun) {
    if (!gun || typeof gun.getAngle !== 'function') return null;
    try {
      var a = +gun.getAngle();
      return isFinite(a) ? Math.round(a) : null;
    } catch (eA) { return null; }
  }

  function screenQuad(nx, ny) {
    if (nx == null || ny == null || !isFinite(nx) || !isFinite(ny)) return null;
    return (nx < 0.5 ? 'L' : 'R') + (ny < 0.5 ? 'B' : 'T');
  }

  function angBucket16(deg) {
    if (deg == null || !isFinite(deg)) return null;
    var a = ((deg % 360) + 360) % 360;
    return Math.floor(a / 22.5);
  }

  /* World units; ~150 matches typical fish-table scale in Cocos convertToWorldSpaceAR. */
  var SHOT_RANGE_BAND_W = 150;
  var MUZZLE_CENTER_BAND_W = 200;

  function muzzleWorldXY(gun) {
    if (!gun || !gun.getShotWorldXYPos) return null;
    try {
      var o = {};
      gun.getShotWorldXYPos(o);
      var mx = o.x != null ? +o.x : (o.mx != null ? +o.mx : null);
      var my = o.y != null ? +o.y : (o.my != null ? +o.my : null);
      if (mx == null || my == null || !isFinite(mx) || !isFinite(my)) return null;
      return { mx: Math.round(mx), my: Math.round(my) };
    } catch (eM) { return null; }
  }

  function targetWorldXY(player, node) {
    if (!player || !node || !player.cc || !node.convertToWorldSpaceAR) return null;
    try {
      var wp = node.convertToWorldSpaceAR(player.cc.v2(0, 0));
      return { tx: Math.round(wp.x), ty: Math.round(wp.y) };
    } catch (eT) { return null; }
  }

  function shotRangeBands(mx, my, tx, ty) {
    if (mx == null || my == null || tx == null || ty == null) return { rng: null, rb: null };
    var dx = tx - mx;
    var dy = ty - my;
    var d = Math.sqrt(dx * dx + dy * dy);
    if (!isFinite(d)) return { rng: null, rb: null };
    var rng = Math.round(d);
    return { rng: rng, rb: Math.min(15, Math.floor(rng / SHOT_RANGE_BAND_W)) };
  }

  function muzzleCenterBand(player, mx, my) {
    if (mx == null || my == null || !player) return null;
    var refs = geomRefs(player);
    var vp = refs.cc ? canvasViewportOf(refs.cc, refs.cv) : null;
    if (!vp) return null;
    var cx = vp.left + vp.cw / 2;
    var cy = vp.bottom + vp.ch / 2;
    var d = Math.sqrt((mx - cx) * (mx - cx) + (my - cy) * (my - cy));
    if (!isFinite(d)) return null;
    return Math.min(7, Math.floor(d / MUZZLE_CENTER_BAND_W));
  }

  /* Canvas geometry needs the Cocos scene (panels), but packShotGeometry is
     called with a *Player*. Passing the player made p.cv undefined and threw,
     which is why every shotGeom row had nx/ny/q/rng = null and quad + range
     mining produced nothing. Resolve both shapes here. */
  function geomRefs(player) {
    var pn = null;
    try { pn = panels(); } catch (eP) {}
    var cc = (pn && pn.cc) || null;
    var cvNode = (pn && pn.cv) || null;
    if (!cc && player && player.cc) cc = player.cc;
    if (!cvNode && player && player.cv && player.cv.x != null) cvNode = player.cv;
    return { cc: cc, cv: cvNode, panel: pn };
  }

  function canvasViewportOf(cc, cvNode) {
    var rect;
    var canvasEl = cc && cc.game && cc.game.canvas;
    if (canvasEl && canvasEl.getBoundingClientRect) {
      rect = canvasEl.getBoundingClientRect();
    } else {
      rect = { left: 0, top: 0, width: w.innerWidth, height: w.innerHeight };
    }
    var wCv = (cvNode && isFinite(cvNode.width)) ? cvNode.width : (cc && cc.winSize ? cc.winSize.width : w.innerWidth);
    var hCv = (cvNode && isFinite(cvNode.height)) ? cvNode.height : (cc && cc.winSize ? cc.winSize.height : w.innerHeight);
    var xCv = (cvNode && isFinite(cvNode.x)) ? cvNode.x : wCv / 2;
    var yCv = (cvNode && isFinite(cvNode.y)) ? cvNode.y : hCv / 2;
    return {
      rect: rect,
      left: xCv - wCv / 2,
      bottom: yCv - hCv / 2,
      cw: wCv,
      ch: hCv
    };
  }

  function worldToNorm(cc, node, vp) {
    var v2 = cc && cc.v2;
    var wp = node.convertToWorldSpaceAR(v2 ? v2(0, 0) : { x: 0, y: 0 });
    return {
      nx: (wp.x - vp.left) / vp.cw,
      ny: 1 - (wp.y - vp.bottom) / vp.ch
    };
  }

  function packShotGeometry(player, shoot) {
    if (!player) return null;
    var gun = player.weapon && player.weapon.curGun;
    var ang = gunAngleDeg(gun);
    var nx = null;
    var ny = null;
    var tag = null;
    var tw = null;
    var refs = geomRefs(player);
    var vp = refs.cc ? canvasViewportOf(refs.cc, refs.cv) : null;
    if (shoot && shoot.fo && shoot.fo.node && vp) {
      try {
        var loc = worldToNorm(refs.cc, shoot.fo.node, vp);
        if (isFinite(loc.nx) && isFinite(loc.ny)) {
          nx = Math.round(loc.nx * 1000) / 1000;
          ny = Math.round(loc.ny * 1000) / 1000;
        }
        tag = aimTagForTarget(shoot).short;
        var wpt = shoot.fo.node.convertToWorldSpaceAR(refs.cc.v2 ? refs.cc.v2(0, 0) : { x: 0, y: 0 });
        tw = { tx: Math.round(wpt.x), ty: Math.round(wpt.y) };
      } catch (eG) {}
    }
    var ab = angBucket16(ang);
    var muzzle = muzzleWorldXY(gun);
    var rngPack = muzzle && tw ? shotRangeBands(muzzle.mx, muzzle.my, tw.tx, tw.ty) : { rng: null, rb: null };
    var out = {
      ang: ang,
      ab: ab,
      nx: nx,
      ny: ny,
      q: screenQuad(nx, ny),
      tag: tag,
      seat: player.seatID != null ? +player.seatID : null
    };
    /* The spawn value class of the target (10 sweet, 5 trap, 2 good, 25 tail).
       It was only ever counted for the HUD, never scored, so there was no way
       to learn whether sweet spawns actually pay more per bullet. Recording it
       per shot lets the geometry aggregator answer that in one session. */
    if (shoot && shoot.fo) {
      try {
        var evS = entValForFish(shoot.fo);
        if (evS != null) out.ev = +evS;
      } catch (eEv) {}
    }
    if (muzzle) {
      out.mx = muzzle.mx;
      out.my = muzzle.my;
      out.mcb = muzzleCenterBand(player, muzzle.mx, muzzle.my);
    }
    if (rngPack.rng != null) {
      out.rng = rngPack.rng;
      out.rb = rngPack.rb;
    }
    return out;
  }

  function _bumpGeomAggInto(agg, geom, kind, payCents) {
    if (!geom || !agg) return;
    if (geom.ab != null) {
      var ka = String(geom.ab);
      var a = agg.ang[ka] || { shots: 0, kills: 0, paid: 0 };
      if (kind === 'shot') a.shots++;
      else { a.kills++; a.paid += payCents || 0; }
      agg.ang[ka] = a;
    }
    if (geom.q) {
      var q = agg.quad[geom.q] || { shots: 0, kills: 0, paid: 0 };
      if (kind === 'shot') q.shots++;
      else { q.kills++; q.paid += payCents || 0; }
      agg.quad[geom.q] = q;
    }
    if (geom.tag) {
      var tg = agg.tag[geom.tag] || { shots: 0, kills: 0, paid: 0 };
      if (kind === 'shot') tg.shots++;
      else { tg.kills++; tg.paid += payCents || 0; }
      agg.tag[geom.tag] = tg;
    }
    /* spawn value class: the pending question from the session analysis */
    if (geom.ev != null && agg.ev) {
      var ke = String(geom.ev);
      var e = agg.ev[ke] || { shots: 0, kills: 0, paid: 0 };
      if (kind === 'shot') e.shots++;
      else { e.kills++; e.paid += payCents || 0; }
      agg.ev[ke] = e;
    }
    if (geom.rb != null) {
      var rk = String(geom.rb);
      var rg = agg.range[rk] || { shots: 0, kills: 0, paid: 0, rng_sum: 0 };
      if (kind === 'shot') {
        rg.shots++;
        if (geom.rng != null) rg.rng_sum += geom.rng;
      } else {
        rg.kills++;
        rg.paid += payCents || 0;
      }
      agg.range[rk] = rg;
    }
  }

  function bumpGeomSessionAgg(geom, kind, payCents, bet) {
    if (!geom) return;
    if (!S.geomSessionAgg) S.geomSessionAgg = { ang: {}, quad: {}, tag: {}, range: {}, ev: {} };
    _bumpGeomAggInto(S.geomSessionAgg, geom, kind, payCents);
    var nb = normBet(bet != null ? bet : S.bet);
    if (!S.geomByBetAgg) S.geomByBetAgg = {};
    var bag = S.geomByBetAgg[nb] || (S.geomByBetAgg[nb] = { ang: {}, quad: {}, tag: {}, range: {}, ev: {} });
    _bumpGeomAggInto(bag, geom, kind, payCents);
  }

  function recordShotGeometryRow(bet, geom) {
    if (!geom) return;
    var row = {
      t: Date.now() - S.t0,
      shot: S.myShots,
      bet: bet,
      ang: geom.ang,
      ab: geom.ab,
      nx: geom.nx,
      ny: geom.ny,
      q: geom.q,
      tag: geom.tag,
      /* filled in later by noteKill when a route 37 lands on this shot */
      pay: 0
    };
    if (geom.mx != null) { row.mx = geom.mx; row.my = geom.my; }
    if (geom.mcb != null) row.mcb = geom.mcb;
    if (geom.rng != null) { row.rng = geom.rng; row.rb = geom.rb; }
    S.shotGeomLog = S.shotGeomLog || [];
    S.shotGeomLog.push(row);
    if (S.shotGeomLog.length > 400) S.shotGeomLog.shift();
    S._geomByShot[S.myShots] = geom;
    bumpGeomSessionAgg(geom, 'shot', 0, bet);
  }

  function hubShotGeomSlim() {
    var log = S.shotGeomLog || [];
    return log.length > 80 ? log.slice(-80) : log;
  }

  /* ---- live EV: units per shot, by (tag, tier) -------------------------
   * This is the number the bet decision actually needs. Verified on the wire:
   * addC == fishMultiplier * bet, so a kill at tier T pays mult*T. EV per shot
   * is therefore payout/stake per tier, and the tag split says whether a BOSS
   * target at that tier is worth the lower hit rate.
   *
   * Source is shotGeomLog (last 400 shots), which now carries `pay` on each
   * row. Falls back to the running geom aggregate when the log is short.
   */
  function markShotPay(shotNo, pay) {
    var log = S.shotGeomLog || [];
    for (var i = log.length - 1; i >= 0; i--) {
      if (log[i].shot === shotNo) {
        log[i].pay = (log[i].pay || 0) + (pay || 0);
        return;
      }
    }
  }

  var EV_MIN_N = 12;      /* shots at a (tag,tier) before we report it */

  function evByTagTier() {
    var log = S.shotGeomLog || [];
    var agg = {};         /* "tag|bet" -> {n, pay, kills} */
    var byTier = {};      /* bet -> {n, pay, kills} */
    for (var i = 0; i < log.length; i++) {
      var r = log[i];
      if (r.bet == null) continue;
      var tag = r.tag || 'NULL';
      var key = tag + '|' + r.bet;
      var a = agg[key] || (agg[key] = { n: 0, pay: 0, kills: 0 });
      a.n++;
      if (r.pay) { a.pay += r.pay; a.kills++; }
      var t = byTier[r.bet] || (byTier[r.bet] = { n: 0, pay: 0, kills: 0 });
      t.n++;
      if (r.pay) { t.pay += r.pay; t.kills++; }
    }
    return { byTagTier: agg, byTier: byTier };
  }

  /* Best tier by measured units-per-shot, tag-aware.
   * Returns null when nothing has enough observations, so callers can fall
   * back explicitly instead of silently using a thin bucket. */
  function evBestTier(tag) {
    var ev = evByTagTier();
    var pick = null;
    var minN = EV_MIN_N;
    if (tag) {
      for (var k in ev.byTagTier) {
        if (!Object.prototype.hasOwnProperty.call(ev.byTagTier, k)) continue;
        var parts = k.split('|');
        if (parts[0] !== tag) continue;
        var a = ev.byTagTier[k];
        if (a.n < minN) continue;
        var r = a.pay / a.n;
        if (!pick || r > pick.ev) pick = { bet: +parts[1], ev: r, n: a.n, src: tag };
      }
    }
    if (!pick) {
      for (var b in ev.byTier) {
        if (!Object.prototype.hasOwnProperty.call(ev.byTier, b)) continue;
        var t = ev.byTier[b];
        if (t.n < minN) continue;
        var rt = t.pay / t.n;
        if (!pick || rt > pick.ev) pick = { bet: +b, ev: rt, n: t.n, src: 'tier' };
      }
    }
    /* NOTE: the tier-level figure is the MIXED average across tags (pay/n),
       which is what you actually realised. evLine reports the tag split
       separately. */
    return pick;
  }

  /* One compact line for the HUD: EV at the current tier and the best tier. */
  function evLine() {
    var ev = evByTagTier();
    var bet = normBet(S.bet);
    var cur = ev.byTier[bet];
    var best = evBestTier(null);
    var parts = [];
    if (cur && cur.n >= EV_MIN_N) {
      parts.push('now ' + bet + 'c: ' + (cur.pay / cur.n).toFixed(1) +
                 'u/shot (' + cur.kills + '/' + cur.n + ')');
    } else if (cur) {
      parts.push('now ' + bet + 'c: ' + cur.n + ' shots (need ' + EV_MIN_N + ')');
    } else {
      parts.push('now ' + bet + 'c: no data');
    }
    if (best && best.bet !== bet) {
      parts.push('best ' + best.bet + 'c: ' + best.ev.toFixed(1) + 'u (' + best.src + ')');
    }
    /* tag split, only when both sides have volume */
    var bB = ev.byTagTier['BOSS|' + bet];
    var bO = ev.byTagTier['OK|' + bet];
    if (bB && bO && bB.n >= EV_MIN_N && bO.n >= EV_MIN_N) {
      parts.push('BOSS ' + (bB.pay / bB.n).toFixed(1) + ' vs OK ' + (bO.pay / bO.n).toFixed(1));
    }
    return parts.join(' \u00b7 ');
  }

  function hubGeomAggSlim() {
    return S.geomSessionAgg || { ang: {}, quad: {}, tag: {}, range: {}, ev: {} };
  }

  function hubGeomAggByBetSlim() {
    var src = S.geomByBetAgg || {};
    var out = {};
    for (var bk in src) {
      if (!Object.prototype.hasOwnProperty.call(src, bk)) continue;
      var bag = src[bk];
      if (!bag) continue;
      out[String(bk)] = { ang: bag.ang || {}, range: bag.range || {}, ev: bag.ev || {} };
    }
    return out;
  }

  function hubSpawnMixSlim() {
    var w = liveWireTargets();
    return {
      sweet: w.sweet || 0,
      trap: w.trap || 0,
      tails: w.tails || 0,
      entities: w.entities || 0
    };
  }

  function spawnMixClass(sm) {
    sm = sm || hubSpawnMixSlim();
    var sweet = +(sm.sweet || 0);
    var trap = +(sm.trap || 0);
    if (trap >= 3 && sweet === 0) return 'trap_heavy';
    if (sweet >= 2) return 'sweet_heavy';
    if (sweet >= 1) return 'sweet_present';
    return 'sparse';
  }

  /* Cheap 32-bit FNV-1a over the record body. Each record carries the hash of
     its own content plus its predecessor's, so the hub can detect an edited or
     spliced checkpoint without trusting the client. Not a signature: a forger
     with the token and the algorithm can still mint a consistent chain, but a
     casual hand-edit or a replayed record no longer passes. */
  function hubHash(str) {
    var h = 0x811c9dc5;
    for (var i = 0; i < str.length; i++) {
      h ^= str.charCodeAt(i);
      h = (h + ((h << 1) + (h << 4) + (h << 7) + (h << 8) + (h << 24))) >>> 0;
    }
    return ('0000000' + h.toString(16)).slice(-8);
  }

  function hubChain(seq, body) {
    var prev = S.lastMsgId || '';
    var digest = hubHash(prev + '|' + seq + '|' + JSON.stringify(body));
    S.lastMsgId = digest;
    return digest;
  }

  function buildHubPayload(kind) {
    return {
      msgId: hubMsgId(),
      kind: kind,
      ts: Date.now(),
      sessionId: hubSessionId(),
      clientId: hubClientId(),
      gameKey: S.gameKey || 'unknown',
      gameId: S.gameId,
      coachVersion: COACH_VERSION,
      insightVersion: S.hubInsightVersion || null,
      payload: {
        durMs: Date.now() - S.t0,
        fired: S.myShots > 0,
        shots: S.myShots,
        tableShots: S.tableShots,
        kills: S.kills,
        betNow: S.bet,
        bets: S.betHist,
        betLive: S.betLive,
        betAgg: BET_AGG,
        killSeries: hubKillSeriesSlim(),
        gaps: S.gapHist,
        fish: hubFishSlim(),
        mySeat: S.mySeat,
        myDeaths: S.myDeaths,
        othersKills: S.othersKills,
        tableKills: S.tableKills,
        seatKills: S.seatKills,
        /* per-seat balance and payout counts, so the hub can answer "is this
           table feeding one seat and starving the rest". lastCBySeat is already
           maintained from route 47/33 credits; it was simply never shipped. */
        seatBal: seatBalSlim(),
        seatRtp: seatRtpSlim(),
        phase: S.phase,
        paidSession: sessionPaid(),
        paidKill: S.paidKill || 0,
        spentSession: S.spentSession,
        balance: (function () {
          var wc = walletCredits();
          return wc != null ? Math.round(wc * 100) : S.balance;
        })(),
        walletCredits: walletCredits(),
        tierMe: TIER.me,
        tierMeRecent: tierMeRecentHubSnapshot(),
        tierTbl: TIER.tbl,
        /* intra-session trend: a compact series of (t, spent, paid, shots) so
           the session's shape is recoverable. Every checkpoint already carried
           the running totals but nothing read the SEQUENCE, so there was no way
           to tell "improving" from "decaying" - the early read above uses total
           coverage only. Kept small: 24 points, evenly thinned. */
        trend: hubTrendSlim(),
        killAgg: S.killAgg ? JSON.parse(JSON.stringify(S.killAgg)) : null,
        earlyRead: (function () {
          try { return earlySessionRead(); } catch (e) { return null; }
        })(),
        insightVersion: S.hubInsightVersion || null,
        coachVersion: COACH_VERSION,
        lastCalls: hubCallLogSlim(),
        payLog: hubPayLogSlim(),
        liveTypeWorth: hubLiveWorthSlim(),
        schoolKills: S.schoolKills || 0,
        bossId: S.bossId,
        hubSessionReused: !!S.hubSessionReused,
        shotGeom: hubShotGeomSlim(),
        geomAgg: hubGeomAggSlim(),
        geomAggByBet: hubGeomAggByBetSlim(),
        spawnMix: hubSpawnMixSlim(),
        tableState: S.tableState || null,
        policyMode: S._lastPolicyMode || null,
        tableBusyness: (function () { try { return tableBusyness(); } catch (e) { return null; } })(),
        maxAutoBetSetting: maxAutoBetSetting(),
        effectiveMaxAutoBet: effectiveMaxAutoBet(),
        bankrollProbeFloor: bankrollProbeFloor(),
        pilotRaiseCap: pilotAutoRaiseCap()
      }
    };
  }

  function hubSyncCheckpoint(kind) {
    var body = buildHubPayload(kind || 'checkpoint');
    /* seq + chain are computed over the body without itself, so the hub can
       recompute both with the same rules. */
    S.hubSeqN = (S.hubSeqN || 0) + 1;
    body.seq = S.hubSeqN;
    body.chain = hubChain(S.hubSeqN, body.payload);
    hubTouchSession();
    hubQueuePush(body);
    hubFlushQueue();
  }

  /* Rolling intra-session series. Each point is cheap and captures the shape,
     not just the total. Thinned to TREND_MAX so a long sit does not bloat the
     payload. */
  var TREND_MAX = 24;

  function noteTrendPoint() {
    var t = S.trendLog || (S.trendLog = []);
    var sp = +S.spentSession || 0;
    var pa = sessionPaid();
    var last = t.length ? t[t.length - 1] : null;
    /* only record when spend has meaningfully moved */
    if (last && (sp - last.sp) < Math.max(10, Math.round(last.sp * 0.05))) return;
    t.push({
      t: Date.now() - (S.t0 || Date.now()),
      sp: sp,
      pa: pa != null ? pa : 0,
      sh: S.myShots || 0,
      k: S.kills || 0,
      bet: normBet(S.bet),
      net: sessionWalletNet()
    });
    while (t.length > TREND_MAX) {
      /* thin from the middle so both the opening and the latest survive */
      t.splice(1, 1);
    }
  }

  function hubTrendSlim() {
    noteTrendPoint();
    var t = S.trendLog || [];
    var out = [];
    for (var i = 0; i < t.length; i++) {
      var p = t[i];
      out.push({
        t: p.t, sp: p.sp, pa: p.pa, sh: p.sh, k: p.k, bet: p.bet, net: p.net,
        rtp: (p.sp > 0) ? Math.round((p.pa / p.sp) * 1000) / 1000 : null
      });
    }
    return out;
  }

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
    try {
      var origin = w.location && w.location.protocol;
      if (origin !== 'https:' && origin !== 'http:') add('file:///android_asset/orion/');
    } catch (eF) { add('file:///android_asset/orion/'); }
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
    if (S.priorsReady && !ORION_PRIORS_EMBED) save(LS_PRIORS, blob);
    return S.priorsReady;
  }

  function priorWorth(fishId) {
    if (fishId == null) return null;
    var k = String(fishId);
    if (S.liveTypeWorth[k] != null) return +S.liveTypeWorth[k];
    if (S.remoteFishWorth && S.remoteFishWorth[k] != null) return +S.remoteFishWorth[k];
    var v = PRIORS.map[k];
    return v != null ? +v : null;
  }

  function worthForType(type) {
    return priorWorth(type);
  }

  /* Measured worth per BULLET for a fish type: prior worth x its observed kill
     rate. Ranking on `wv` alone let a busy low-value type outrank a rare
     high-value one, because it ignored how often the type actually dies.

     From 256,856 sightings:
       type 1  worth 120.00  kill% 2.0  -> high
       type 7  worth   5.25  kill% 1.6  -> medium
       type 3  worth  13.67  kill% 1.1  -> ~0.15/bullet, the busy-but-poor type
     The kill-rate-only view picked type 3 because it is everywhere. */
  function worthPerShotForType(type) {
    var wv = worthForType(type);
    if (wv == null) return null;
    var st = S.stats[type];
    var a = AGG[type];
    var rate = null;
    if (st && st.seen >= 40) rate = st.deaths / st.seen;
    else if (a && a.shots >= 60) rate = a.deaths / Math.max(a.shots, 1);
    if (rate == null) rate = 0.02;          /* observed mean kill rate */
    if (rate <= 0) rate = 0.005;
    return wv * rate;
  }

  /* ---- per-bullet economics ---------------------------------------------- */
  function isSchoolCtrl(ctrlKind) {
    if (ctrlKind === undefined || ctrlKind === null) return false;
    return !!SCHOOL_CTRL[+ctrlKind];
  }

  function route52CtrlKind(dt) {
    if (!dt) return null;
    if (dt.ctrlKind != null && !isNaN(+dt.ctrlKind)) return +dt.ctrlKind;
    if (dt.controlKind != null && !isNaN(+dt.controlKind)) return +dt.controlKind;
    if (dt.ctrl != null && !isNaN(+dt.ctrl)) return +dt.ctrl;
    return null;
  }

  function rememberRoute52Spawn(dt) {
    var ck = route52CtrlKind(dt);
    var id = dt.id;
    if (id === undefined || id === null) return;
    var mk = String(id);
    var meta = S.entValMeta[mk] || {
      ev: dt.value != null ? +dt.value : 0,
      t: Date.now(),
      fishId: dt.fishId != null ? +dt.fishId : 0
    };
    meta.t = Date.now();
    if (dt.value != null) meta.ev = +dt.value;
    if (dt.fishId != null) meta.fishId = +dt.fishId;
    if (ck != null) meta.ctrlKind = ck;
    S.entValMeta[mk] = meta;
    if (typeof dt.value === 'number') S.entVal[mk] = dt.value;
    var ek = fishEntityKey(id);
    if (ek && ek !== mk) {
      S.entValMeta[ek] = meta;
      if (typeof dt.value === 'number') S.entVal[ek] = dt.value;
    }
    if (ck != null && isSchoolCtrl(ck)) {
      S.lastSchoolAt = Date.now();
      S.lastSchoolSpawnAt = S.lastSchoolAt;
    }
  }

  function bulletsFor(school) {
    return school ? BULLETS_SCHOOL : BULLETS_SOLO;
  }

  /* The number the HUD should show: what a fish returns per bullet fired at it,
     against the flat ~10-bullet solo cost. A v8 fish is NOT 800% -- it is ~0.79. */
  function worthPerBullet(worth, school) {
    if (worth === null || worth === undefined || isNaN(+worth)) return null;
    return (+worth) / bulletsFor(school);
  }

  /* Return-rate label from worth-per-bullet, e.g. "79%" or "168%". */
  function rtpLabel(worth, school) {
    var r = worthPerBullet(worth, school);
    if (r === null) return '';
    return Math.round(r * 100) + '%';
  }

  /* Short 'is this fish worth shooting' tag for the HUD/kill tip. */
  function worthTag(worth, school) {
    var r = worthPerBullet(worth, school);
    if (r === null) return '';
    if (r >= 1) return 'w' + worth + ' paying ' + Math.round(r * 100) + '%';
    return 'w' + worth + ' sub-breakeven ' + Math.round(r * 100) + '%';
  }

  /* Did this kill come from a shoal? Used to teach the coach that a multi-fish
     kill at the same bet is worth ~13x a solo one. */
  function killIsSchool(dt) {
    if (isSchoolCtrl(dt && dt.ctrlKind)) return true;
    var f = (dt && dt.fishes) || [];
    return f.length > 1;
  }

  function rememberKillWorth(dt) {
    var fishes = dt.fishes || [];
    for (var i = 0; i < fishes.length; i++) {
      var f = fishes[i];
      if (f.id != null && f.v != null) S.liveTypeWorth[String(f.id)] = +f.v;
    }
    if (tableInGame()) try { save(LS_LIVE_WORTH, S.liveTypeWorth); } catch (e) {}
  }

  function logRoute42(dt) {
    if (dt.fishId == null || dt.fishId === 0) return;
    var log = load(LS_R42, []);
    log.push({ t: Date.now(), fishId: +dt.fishId, playId: dt.playId, angle: dt.angle });
    if (!tableInGame()) return;
    if (log.length > 200) log = log.slice(-200);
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
    var school = killIsSchool(dt);
    /* Show the real return against the flat bullet cost, not the raw worth. */
    if (school) flag += ' SCHOOL';
    var firstWorth = fishes.length && fishes[0] && fishes[0].v != null ? +fishes[0].v : null;
    var econ = firstWorth != null ? worthTag(firstWorth, school) : '';
    return (parts.join(', ') || 'kill') + add + bet + flag + (econ ? ' | ' + econ : '');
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
    loadBossHints(bases);
  }

  function applyBossHintsBlob(blob) {
    if (!blob || typeof blob !== 'object') return false;
    var m = blob.map;
    if (!m || typeof m !== 'object') return false;
    BOSS_HINTS.map = m;
    BOSS_HINTS.ready = Object.keys(m).length > 0;
    return BOSS_HINTS.ready;
  }

  function loadBossHints(bases) {
    if (ORION_BOSS_HINTS_EMBED && applyBossHintsBlob(ORION_BOSS_HINTS_EMBED)) return;
    if (!bases || !bases.length) bases = coachAssetBases();
    for (var i = 0; i < bases.length; i++) {
      (function (base) {
        var url = base + 'boss_hints.json';
        fetch(url, { credentials: 'omit', cache: 'default' })
          .then(function (r) { if (!r.ok) throw new Error(String(r.status)); return r.json(); })
          .then(function (j) { applyBossHintsBlob(j); })
          .catch(function () {});
      })(bases[i]);
    }
  }

  function bossIdFromCfg() {
    try {
      /* The table identity that actually WORKS on this build is the one derived
         from the page URL - gameIdFromCfg() uses tableKeyFromUrl() and it
         populates gameKey correctly (MuNaiYi_2070, ZhanLangChuanS_2062...).
         bossIdFromCfg() never consulted the URL, so it read GameCfg keys that do
         not exist here and returned null on EVERY checkpoint (verified: 4000+
         recorded checkpoints, bossId all None).

         The consequence was remoteTableHintForBoss() always null and
         table_hints_by_boss collapsing to a single "boss 0" entry, so per-table
         history was pooled rather than per-table. */
      var urlKey = tableKeyFromUrl();
      if (urlKey) {
        /* The URL key is "MuNaiYi_2070" - the trailing number is the table id.
           Extract it so the hub's boss-hint map keys on a stable integer, and
           fall back to a hash of the full key if there is no trailing id. */
        var m = /_(\d{3,6})$/.exec(String(urlKey));
        if (m) return +m[1];
        var h = 0;
        var ks = String(urlKey);
        for (var q = 0; q < ks.length; q++) h = (h * 31 + ks.charCodeAt(q)) & 0x7fffffff;
        return h;
      }
      /* tableKeyFromUrl() only matches "<name>_<3-4 digits>", so a differently
         shaped table URL yields nothing. Read the last path segment and hash it
         so every distinct table still gets a distinct, stable id - but skip
         bare hostnames, where there is no table segment to speak of. */
      try {
        var href = (w.location && w.location.href) ? String(w.location.href) : '';
        var bare = href.replace(/^[a-z]+:\/\//i, '').split('?')[0];
        var parts = bare.split('/').filter(Boolean);
        if (parts.length > 1) {
          var seg = parts[parts.length - 1];
          if (seg && seg.indexOf('.html') < 0 && seg !== 'index') {
            var hh = 0;
            for (var z = 0; z < seg.length; z++) hh = (hh * 31 + seg.charCodeAt(z)) & 0x7fffffff;
            if (hh) return hh;
          }
        }
      } catch (eU) {}
      var g = w.GameCfg;
      if (!g) return null;
      var lg = g.login;
      var bags = [g, lg];
      var tableKeys = ['tableId', 'tableid', 'roomId', 'roomid', 'gameTableId',
                       'serverId', 'serverid', 'table', 'gameId', 'gameid'];
      for (var b = 0; b < bags.length; b++) {
        var bag = bags[b];
        if (!bag) continue;
        for (var i = 0; i < tableKeys.length; i++) {
          var tv = bag[tableKeys[i]];
          if (tv != null && tv !== '' && !isNaN(+tv)) return +tv;
        }
      }
      /* bossid/parentId/agentId are the *agent* id and identical on every table,
         so they are the last resort, not the first. */
      var keys = ['bossid', 'bossId', 'BOSSID', 'parentId', 'agentId', 'ParentId'];
      for (var b2 = 0; b2 < bags.length; b2++) {
        var bag2 = bags[b2];
        if (!bag2) continue;
        for (var j = 0; j < keys.length; j++) {
          if (bag2[keys[j]] != null && bag2[keys[j]] !== '') return +bag2[keys[j]];
        }
      }
    } catch (e) {}
    return null;
  }

  function refreshBossId() {
    var id = bossIdFromCfg();
    if (id != null && !isNaN(id)) S.bossId = id;
    return S.bossId;
  }

  function bossHintFor(id) {
    if (id == null || !BOSS_HINTS.ready) return null;
    return BOSS_HINTS.map[String(id)] || null;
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
    S._swimBoxNode = null;
    S._policyCache = null;
    S._rankCache = null;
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

  /* The table you are actually sitting in is named in the iframe URL, e.g.
     /hot_play/MuNaiYi_2070/index.html. GameCfg.login.gameId is the *hall*
     login record (876905 here) and never changes as you move tables, so
     preferring it tagged every table with the same stale key. */
  function tableKeyFromUrl() {
    try {
      var h = (w.location && w.location.href) ? String(w.location.href) : '';
      var m = /hot_play\/([A-Za-z][A-Za-z0-9]*_[0-9]{3,4})/i.exec(h);
      if (m) return sanitizeGameKey(m[1]);
      m = /([A-Za-z][A-Za-z0-9]*_[0-9]{3,4})\//.exec(h);
      if (m) return sanitizeGameKey(m[1]);
    } catch (e) {}
    return null;
  }

  function gameIdFromCfg() {
    var urlKey = tableKeyFromUrl();
    if (urlKey) return urlKey;
    try {
      var g = w.GameCfg;
      if (!g) return null;
      if (g.tableId !== undefined && g.tableId !== null) return sanitizeGameKey(g.tableId);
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

  function handleRoute33(dt) {
    if (!dt || dt.playId == null) return;
    if (dt.credit !== undefined && dt.credit !== null && !isNaN(+dt.credit)) {
      S.lastCBySeat[+dt.playId] = +dt.credit;
      if (dt.store !== undefined && dt.store !== null && !isNaN(+dt.store)) {
        S.wireStoreBySeat[+dt.playId] = +dt.store;
      }
    }
    if (dt.credit == null || isNaN(+dt.credit)) return;
    var panel = readBal(false);
    var pid = myCreditSeatId();
    var cfgPl = null;
    try {
      var lg = w.GameCfg && w.GameCfg.login;
      if (lg && lg.playId != null) cfgPl = +lg.playId;
    } catch (eL) {}
    var auth = authSeat();
    var mine = (pid != null && +pid === +dt.playId) ||
      (auth != null && +auth === +dt.playId);
    if (!mine && S._seatLocked && S._wirePlayId != null &&
        +S._wirePlayId === +dt.playId) {
      mine = true;
    }
    if (!mine && panel != null && creditMatchCents(+dt.credit, Math.round(panel * 100))) {
      lockMySeat(+dt.playId, 'route33-credit');
      mine = true;
    } else if (!mine && cfgPl != null && cfgPl === +dt.playId &&
               auth != null && cfgPl === auth) {
      mine = true;
    }
    if (mine && panel != null && creditMatchCents(+dt.credit, Math.round(panel * 100))) {
      if (!S._seatLocked) lockMySeat(+dt.playId, 'route33-credit');
      var cents = wireCreditToPanelCents(+dt.credit, panel);
      if (cents != null) S.balance = cents;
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

  /* ---- per-seat RTP ----------------------------------------------------
     Pooling every seat's credits into one number hides the only thing that
     matters on a shared table: who is up and who is down. Track spend and
     payback per playId, then report each seat plus the median across seats
     (the median is the honest "is this table paying" figure, because one hot
     seat cannot drag it up the way a pooled total can). */
  var SEAT = {};

  function seatBalSlim() {
    var out = {};
    for (var k in S.lastCBySeat) {
      if (!Object.prototype.hasOwnProperty.call(S.lastCBySeat, k)) continue;
      var v = S.lastCBySeat[k];
      if (v == null || isNaN(+v)) continue;
      var st = (S.wireStoreBySeat && S.wireStoreBySeat[k] != null) ? +S.wireStoreBySeat[k] : 0;
      out[k] = Math.round((+v + st));
    }
    return out;
  }

  /* Per-seat payback from the SEAT ledger: this is the figure that answers
     "who is the table paying right now". Only seats with real spend are kept. */
  function seatRtpSlim() {
    var out = {};
    for (var k in SEAT) {
      if (!Object.prototype.hasOwnProperty.call(SEAT, k)) continue;
      var s = SEAT[k];
      if (!s || !(s.spent > 0)) continue;
      out[k] = { spent: Math.round(s.spent), won: Math.round(s.won),
                 shots: s.shots || 0, kills: s.kills || 0,
                 rtp: s.spent > 0 ? +(s.won / s.spent).toFixed(3) : null };
    }
    return out;
  }

  function seatStat(pid) {
    var k = String(pid);
    var s = SEAT[k];
    if (!s) s = SEAT[k] = { spent: 0, won: 0, shots: 0, kills: 0, seen: 0 };
    return s;
  }

  function seatBump(pid, spent, won) {
    if (pid === undefined || pid === null) return;
    var s = seatStat(pid);
    s.seen = Date.now();
    if (spent) { s.spent += spent; s.shots++; }
    if (won) { s.won += won; s.kills++; }
  }

  function seatRows(minSpent) {
    var out = [];
    for (var k in SEAT) {
      var s = SEAT[k];
      if (s.spent < (minSpent || 1)) continue;
      out.push({ pid: +k, spent: s.spent, won: s.won, shots: s.shots,
                 kills: s.kills, rtp: s.won / s.spent });
    }
    out.sort(function (a, b) { return b.rtp - a.rtp; });
    return out;
  }

  function medianRtp(minSpent) {
    var rows = seatRows(minSpent || 10);
    if (!rows.length) return null;
    var v = [];
    for (var i = 0; i < rows.length; i++) v.push(rows[i].rtp);
    v.sort(function (a, b) { return a - b; });
    var n = v.length;
    return n % 2 ? v[(n - 1) / 2] : (v[n / 2 - 1] + v[n / 2]) / 2;
  }

  var TIER = { tbl: {}, me: {} };

  function tierBump(side, bet, spent, won) {
    var b = normBet(bet);
    var t = TIER[side][b] || (TIER[side][b] = { spent: 0, won: 0, kills: 0, shots: 0 });
    if (spent) { t.spent += spent; t.shots++; }
    if (won) { t.won += won; t.kills++; }
    if (side === 'me' && (spent || won)) tierRecentNote(b, spent || 0, won || 0);
  }

  function tierRecentNote(bet, spent, won) {
    S._tierRecentLog = S._tierRecentLog || [];
    S._tierRecentLog.push({
      t: Date.now(), bet: normBet(bet), sp: spent || 0, wo: won || 0, shot: S.myShots || 0
    });
    var cutoff = Date.now() - TIER_RECENT_MS;
    var minShot = Math.max(0, (S.myShots || 0) - TIER_RECENT_SHOTS);
    while (S._tierRecentLog.length > 0) {
      var head = S._tierRecentLog[0];
      if (head.t < cutoff || head.shot < minShot) S._tierRecentLog.shift();
      else if (S._tierRecentLog.length > 160) S._tierRecentLog.shift();
      else break;
    }
  }

  function tierMeRecentSnapshot() {
    var agg = {};
    if (!S._tierRecentLog || !S._tierRecentLog.length) return agg;
    var cutoff = Date.now() - TIER_RECENT_MS;
    var minShot = Math.max(0, (S.myShots || 0) - TIER_RECENT_SHOTS);
    for (var i = 0; i < S._tierRecentLog.length; i++) {
      var ev = S._tierRecentLog[i];
      if (ev.t < cutoff && ev.shot < minShot) continue;
      var k = String(ev.bet);
      var row = agg[k] || (agg[k] = { spent: 0, won: 0, shots: 0 });
      row.spent += ev.sp;
      row.won += ev.wo;
      if (ev.sp > 0) row.shots++;
      agg[k] = row;
    }
    return agg;
  }

  function tierMeRecentHubSnapshot() {
    var snap = tierMeRecentSnapshot();
    var out = {};
    for (var k in snap) {
      if (!Object.prototype.hasOwnProperty.call(snap, k)) continue;
      var t = snap[k];
      if (!(t.spent > 0)) continue;
      out[k] = { spent: +t.spent, won: +t.won, shots: +(t.shots || 0) };
    }
    return out;
  }

  function tierPaybackRecent(bet) {
    var nb = normBet(bet);
    var snap = tierMeRecentSnapshot();
    var t = snap[String(nb)];
    /* gate on shots, not on money: at tier 25 `spent >= 18` is one shot */
    if (!t || (+t.shots || 0) < 10) return null;
    return { spent: t.spent, won: t.won, rtp: t.won / t.spent, shots: t.shots || 0 };
  }

  function bestTierRecent(minSpent) {
    var snap = tierMeRecentSnapshot();
    var best = null;
    var floor = minSpent || 20;
    for (var k in snap) {
      var t = snap[k];
      if ((t.spent || 0) < floor) continue;
      var r = t.won / t.spent;
      if (!best || r > best.rtp) {
        best = { bet: +k, rtp: r, spent: t.spent, shots: t.shots || 0 };
      }
    }
    return best;
  }

  function tierRtp(side) {
    var src = TIER[side] || {};
    var spent = 0, won = 0;
    for (var k in src) { spent += src[k].spent || 0; won += src[k].won || 0; }
    return { spent: spent, won: won, rtp: spent > 0 ? won / spent : null };
  }

  function tierLine(side) {
    var src = TIER[side] || {};
    var parts = [];
    for (var k in src) {
      var t = src[k];
      if (!t.spent) continue;
      parts.push(k + ':' + Math.round(t.won / t.spent * 100) + '%');
    }
    return parts;
  }

  function tableScopeKey() {
    try { refreshBossId(); } catch (eBk) {}
    return String(S.gameKey || 'unknown') + '|' + String(S.bossId != null ? S.bossId : 0);
  }

  function tierMeSnapshot() {
    var out = {};
    for (var k in TIER.me) {
      if (!Object.prototype.hasOwnProperty.call(TIER.me, k)) continue;
      var t = TIER.me[k];
      if (!t) continue;
      if (!(t.spent > 0 || t.shots > 0)) continue;
      out[k] = {
        spent: +(t.spent || 0), won: +(t.won || 0),
        shots: +(t.shots || 0), kills: +(t.kills || 0)
      };
    }
    return out;
  }

  function tableLedgerLoad() {
    return load(LS_TABLE_LEDGER, {});
  }

  function tableLedgerSave(store) {
    save(LS_TABLE_LEDGER, store);
  }

  function tableLedgerMergeEpisode(scopeKey, tierSnap, net) {
    if (!scopeKey || !tierSnap) return;
    var store = tableLedgerLoad();
    var row = store[scopeKey] || { tiers: {}, episodes: 0, netSum: 0 };
    row.episodes = (row.episodes || 0) + 1;
    if (net != null && !isNaN(+net)) row.netSum = (row.netSum || 0) + (+net);
    row.t = Date.now();
    for (var bk in tierSnap) {
      if (!Object.prototype.hasOwnProperty.call(tierSnap, bk)) continue;
      var snap = tierSnap[bk];
      var acc = row.tiers[bk] || { spent: 0, won: 0, shots: 0, kills: 0 };
      acc.spent += +(snap.spent || 0);
      acc.won += +(snap.won || 0);
      acc.shots += +(snap.shots || 0);
      acc.kills += +(snap.kills || 0);
      row.tiers[bk] = acc;
    }
    store[scopeKey] = row;
    var keys = Object.keys(store);
    if (keys.length > 48) {
      keys.sort(function (a, b) { return (store[b].t || 0) - (store[a].t || 0); });
      for (var i = 48; i < keys.length; i++) delete store[keys[i]];
    }
    tableLedgerSave(store);
  }

  function combinedTierMoney(bet) {
    var nb = normBet(bet);
    var k = String(nb);
    var spent = 0, won = 0, shots = 0;
    var live = TIER.me[nb];
    if (live) {
      spent += live.spent || 0;
      won += live.won || 0;
      shots += live.shots || 0;
    }
    var scope = tableScopeKey();
    var store = tableLedgerLoad();
    var row = store[scope];
    if (row && row.tiers && row.tiers[k]) {
      var acc = row.tiers[k];
      spent += acc.spent || 0;
      won += acc.won || 0;
      shots += acc.shots || 0;
    }
    return { spent: spent, won: won, shots: shots };
  }

  /* Minimum evidence before a tier's payback is quoted at all.

     The old gates measured SUFFICIENCY IN MONEY (TABLE_LEDGER_MIN_SPENT = 12c),
     which is meaningless at a high tier: 12c is 6 shots at 2c but a fraction of
     one shot at 25c. A tier with one or two kills could therefore publish a
     payback of 0.000 and out-rank (or under-rank) a tier with real history.
     Counting SHOTS is the only scale-free measure, so every gate that reasons
     about reliability uses tierShotsAt() now. */
  var TIER_MIN_SHOTS = 12;

  /* Shots actually fired at one tier, from the shot log + live accumulators. */
  function tierShotsAt(bet) {
    var nb = normBet(bet);
    var k = String(nb);
    var n = 0;
    var live = TIER.me[nb];
    if (live) n += (+live.shots || 0);
    var m = combinedTierMoney(nb);
    if (m && m.shots) n = Math.max(n, +m.shots || 0);
    var snap = tierMeRecentSnapshot();
    if (snap && snap[k]) n = Math.max(n, +(snap[k].shots || 0));
    return n;
  }

  function tierPaybackForBet(bet) {
    var nb = normBet(bet);
    var recent = tierPaybackRecent(nb);
    if (recent && (recent.shots || 0) >= TIER_MIN_SHOTS) return recent.rtp;
    var live = TIER.me[nb];
    if (live && (live.shots || 0) >= TIER_MIN_SHOTS && (live.spent || 0) > 0) {
      return live.won / live.spent;
    }
    var m = combinedTierMoney(bet);
    /* money gate AND a shot gate: 12c of spend is not evidence at 25c */
    if (m.spent && m.spent >= TABLE_LEDGER_MIN_SPENT &&
        (m.shots || 0) >= TIER_MIN_SHOTS) return m.won / m.spent;
    var rh = remoteTableHintForBoss();
    if (rh && rh.tier_payback) {
      var bk = String(nb);
      if (Object.prototype.hasOwnProperty.call(rh.tier_payback, bk)) {
        var remotePb = +rh.tier_payback[bk];
        if (!isNaN(remotePb)) return remotePb;
      }
    }
    return null;
  }

  function walletCredits() {
    /* Model first: the wire score lags the table by a second or more, and using
       it here made every affordability gate disagree with the HUD and with the
       player model. Falls back to wire, then balance, then a fresh panel read. */
    var pm = playerModelLocal();
    if (pm && pm.cents != null && !isNaN(pm.cents)) {
      var st = (pm.store != null && !isNaN(pm.store)) ? +pm.store : 0;
      var total = (+pm.cents + st) / 100;
      if (total > 0) return total;
    }
    var wc = wireBalanceCents();
    if (wc != null && wc > 0) return wc / 100;
    if (S.balance != null && !isNaN(+S.balance) && +S.balance > 0) return +S.balance / 100;
    try {
      var rb = readBal();
      if (rb !== null && !isNaN(+rb) && +rb > 0 && !panelBalanceLooksLikeStake(rb)) return +rb;
    } catch (eW) {}
    return null;
  }

  function maxAutoBetSetting() {
    var st = coachSettingsLoad();
    var n = +st.maxAutoBet;
    if (isNaN(n) || n < 1) n = 10;
    /* Slider index 1 = 1¢ tier was stored literally; that caps the whole ladder
       at min bet even on a $300 stack (see hub hs_mxjji47c @ 30k¢ still bet 1). */
    if (n === 1) n = 10;
    return Math.min(500, Math.max(1, normBet(n)));
  }

  function remoteTableHintForBoss() {
    if (!S.remoteTableHints || S.bossId == null) return null;
    return S.remoteTableHints[String(S.bossId)] || null;
  }

  function effectiveMaxAutoBet() {
    var cap = maxAutoBetSetting();
    cap = Math.min(cap, maxAffordableBet());
    var rh = remoteTableHintForBoss();
    if (rh && rh.max_recommended_bet != null && !isNaN(+rh.max_recommended_bet)) {
      var hubMax = Math.max(1, normBet(+rh.max_recommended_bet));
      /* Hub leaves this at 1 when no mined tier ever hit payback>=1.0. That is
         "no proven warm tier", not "cannon must stay at 1¢". Applying 1 here
         made every table yank 5¢ down to 1¢ and blocked every auto-raise. */
      if (hubMax > 1) cap = Math.min(cap, hubMax);
    }
    /* Never let the derived ceilings sit BELOW a stake the player already chose
       (or that is already in the cannon). maxAffordableBet() answers "what can
       the bankroll sustain" and should gate RAISES, not veto the current bet:
       at a 664c balance it computes 10c, which used to walk a hand-raised 25c
       back down a step at a time. Honour the held stake while the stack still
       covers a few shots of it, so a genuinely unaffordable bet still drops. */
    var holding = normBet(pilotFireStake() || S.bet);
    if (holding > cap && holding <= maxAutoBetSetting()) {
      var bal = walletCredits();
      if (bal != null && !isNaN(+bal) && holding * 0.01 * (BET_RUNWAY_SHOTS * 0.6) <= +bal) {
        cap = holding;
      }
    }
    return cap;
  }

  /* Bankroll-appropriate probe floor — shared by probe stake, recovery, and
     pay-starve step-down so a stack is not parked at 1¢ after one bad minute.
     Absolute cut-offs ("$15 buys 5¢") left a $7 roll pinned at 2¢ regardless of
     the ladder: 2¢ * 130 shots = $2.60, so it had 270 shots of runway while the
     user saw a 2¢ cannon. Scale off runway instead — pick the highest tier that
     still buys a reasonable probe.

     The runway was a flat 130 shots, which assumes the stake must survive a
     very long cold run. At 1,221c that yields 5¢ and, because the raise cap
     clamps to the probe floor, it becomes a hard ceiling on the whole session.
     Shorter runway for higher tiers is correct - a 25¢ probe does not need 130
     shots to prove itself, and requiring it kept the cannon at 1-2¢. */
  var PROBE_RUNWAY_SHOTS = 60;

  function bankrollProbeFloor() {
    var afford = maxAffordableBet();
    var w = walletCredits();
    if (w == null || isNaN(+w)) return 1;
    var cents = Math.round(+w * 100);
    var floor = 1;
    for (var i = 0; i < BETS.length; i++) {
      if (BETS[i] * PROBE_RUNWAY_SHOTS <= cents) floor = BETS[i];
    }
    return Math.min(floor, afford);
  }

  /* Boss-shot cap and other defensive clamps must not walk the cannon below the
     current stake or bankroll probe floor (hub hs_mxjji47c: HUD fire@25¢ while
     stakeCapForBossFire stepped 5→2→1 between single-step raises). */
  function stakeBossCapGuard(tier) {
    tier = normBet(tier);
    var cap = effectiveMaxAutoBet();
    tier = Math.min(tier, cap, maxAffordableBet());
    if (allowBelowProbeFloor()) return tier;
    var cur = normBet(pilotFireStake() || S.bet);
    var pf = bankrollProbeFloor();
    var minTier = Math.min(pf, cur, cap);
    if (tier < minTier) tier = minTier;
    return tier;
  }

  /* When may the coach pin below bankrollProbeFloor() (1–2¢ on a ~$5+ stack)? */
  function allowBelowProbeFloor() {
    if (policyInCrisis()) return true;
    var wn = sessionWalletNet();
    var start = S.sessionStartBal;
    if (wn !== null && start != null && !isNaN(+start) && +start > 0 &&
        wn <= -Math.max(50, Math.round(+start * 0.42))) return true;
    if (wn !== null && (start == null || !(+start > 0)) && wn <= -55) return true;
    return false;
  }

  function stakeClampTarget(want) {
    want = normBet(want);
    var floor = bankrollProbeFloor();
    if (want < floor && !allowBelowProbeFloor()) return floor;
    return want;
  }

  function stakeRecoveryPermitted(targetBet) {
    targetBet = normBet(targetBet);
    var cur = normBet(pilotFireStake() || S.bet);
    if (targetBet <= cur) return true;
    if (policyInCrisis()) return false;
    if (targetBet > effectiveMaxAutoBet() || targetBet > maxAffordableBet()) return false;
    var floor = bankrollProbeFloor();
    var wn = sessionWalletNet();
    var autoCap = effectiveMaxAutoBet();
  /* Ladder back toward probe floor after an unlucky streak — do not require hub RTP≥1. */
    if (cur < floor && targetBet >= floor && targetBet <= autoCap && !policyInCrisis()) {
      if (wn == null || wn >= -58) return true;
    }
    if (cur >= floor) return false;
    if (wn !== null && wn < -45) return false;
    return targetBet <= floor || targetBet <= cur * 2;
  }

  /* Ceiling for pilot auto-raises — tighter than suggestion cap when down / off peak. */
  function pilotAutoRaiseCap() {
    var cap = effectiveMaxAutoBet();
    var cur = normBet(pilotFireStake() || S.bet);
    if (policyInCrisis()) {
      /* Crisis pinned the ceiling at the current stake, so crossing into crisis at
         1¢ locked the session there. Always leave room for the probe floor. */
      var cf = bankrollProbeFloor();
      return Math.max(Math.min(cap, cur), Math.min(cf, cap));
    }
    var wn = sessionWalletNet();
    /* Down 2¢ is not "off peak" — only hold the ceiling once the session loss is
       real relative to the bankroll (or a flat 25¢ when the start is unknown). */
    if (wn !== null && wn < 0) {
      var start = S.sessionStartBal;
      var limit = (start != null && !isNaN(+start) && +start > 0)
        ? Math.max(25, Math.round(+start * 0.25)) : 25;
      /* 25% of the roll is a very early freeze on a small stack ($1.75 on $7).
         Freezing at a stake below the probe floor is what made "back to 1¢"
         permanent, so the floor always survives the freeze. */
      if (wn <= -limit && cur >= bankrollProbeFloor()) cap = Math.min(cap, cur);
    }
    walletSwingSample();
    var ws = S.walletSwing;
    var c = walletCentsSnap();
    if (ws && c != null && ws.peak > 0 && ws.peak > c) {
      var ddPct = (ws.peak - c) / ws.peak;
      /* The swing peak is a short-window high, so a 22% dip from it is ordinary
         variance during a cold patch, not evidence the stake is wrong. Both
         gates now also require the dip to be material in absolute credits, and
         the pause tier keeps a rung of headroom instead of pinning to cur. */
      var ddCents = ws.peak - c;
      if (ddPct >= CRISIS_DRAWDOWN_PCT && ddCents >= 200) {
        cap = Math.min(cap, Math.max(cur, bankrollProbeFloor()));
      } else if (ddPct >= AUTO_RAISE_PAUSE_DD_PCT && ddCents >= 120) {
        for (var i = 0; i < BETS.length; i++) {
          if (BETS[i] > cur) { cap = Math.min(cap, Math.max(BETS[i], bankrollProbeFloor())); break; }
        }
      }
    }
    var floor = bankrollProbeFloor();
    if (cur < floor && !policyInCrisis() && stakeRecoveryPermitted(floor)) {
      cap = Math.max(cap, Math.min(floor, effectiveMaxAutoBet(), maxAffordableBet()));
    }
    return cap;
  }

  /* A $5 bankroll is not "in crisis" the way a $200 stack is. The old flat $12
     floor put every small session in permanent crisis, which froze the auto-raise
     cap at the current stake (auto-bet looked dead) and forced the reduce path. */
  function crisisWalletFloor() {
    var start = S.sessionStartBal;
    if (start != null && !isNaN(+start) && +start > 0) {
      /* 30% of the session start, never below the absolute floor. The old code
         also took min() with a fixed 1,200c ceiling, which pinned the crisis
         line at $12 no matter how big the session was. */
      return Math.max(CRISIS_WALLET_FLOOR_CENTS, Math.round(+start * CRISIS_START_FRACTION));
    }
    return CRISIS_WALLET_FLOOR_CENTS;
  }

  function policyInCrisis() {
    var c = walletCentsSnap();
    var floor = crisisWalletFloor();
    var start = S.sessionStartBal;
    var started = start != null && !isNaN(+start) && +start > 0;
    walletSwingSample();
    var ws = S.walletSwing;

    /* Evaluate on a single, stable wallet figure.

       `walletCentsSnap()` reads the model live while `sessionWalletNet()` reads
       the cached S.balance; those two sources alternated between credit-only
       and credit+store, so `net` flipped -1388 / -8230 on adjacent samples and
       crisis toggled 0/1 every few seconds. Both now use the same total, and a
       latch stops a borderline wallet from oscillating the whole policy. */
    var inCrisisNow = false;
    if (c != null && c < floor) inCrisisNow = true;
    if (!inCrisisNow && ws && c != null && ws.peak > 0) {
      var dd = ws.peak - c;
      if (dd >= CRISIS_DRAWDOWN_CENTS) inCrisisNow = true;
      /* Percent gate alone marked a $5 stack "crisis" on a 35% dip while betting
         2¢. Require the loss to also be half the bankroll before it bites. */
      if (!inCrisisNow && dd / ws.peak >= CRISIS_DRAWDOWN_PCT &&
          (!started || c < start * 0.55)) inCrisisNow = true;
    }
    if (!inCrisisNow) {
      var wn = sessionWalletNet();
      if (wn !== null && wn < -50) {
        if (!started || wn <= -Math.max(50, Math.round(start * 0.5))) inCrisisNow = true;
      }
    }

    /* Hysteresis: entering needs the gate to hold; leaving needs the wallet to
       recover past a margin. Without this a wallet hovering on the line flipped
       crisis on and off between paints, which changed the raise cap, the pace
       brake and the afford ceiling every second. */
    var now = Date.now();
    if (inCrisisNow) {
      S._crisisSince = S._crisisSince || now;
      S._crisisOn = true;
      return true;
    }
    if (S._crisisOn) {
      var held = now - (S._crisisSince || now);
      /* must clear the floor by 8% (or stay out for 10s) before releasing */
      var clearBy = floor * 1.08;
      if (c != null && c < clearBy && held < CRISIS_RELEASE_MS) return true;
      S._crisisOn = false;
      S._crisisSince = 0;
    }
    return false;
  }

  function killRateForBet(bet) {
    var nb = normBet(bet);
    var lv = S.betLive[String(nb)];
    if (lv && lv.shots >= 6) return lv.kills / lv.shots;
    var h = BET_AGG[String(nb)];
    if (h && h.shots >= 15) return h.kills / h.shots;
    return null;
  }

  function dataPreferredBet() {
    var raw = null;
    if (S.remotePreferredBet != null && !isNaN(+S.remotePreferredBet)) {
      raw = normBet(S.remotePreferredBet);
    } else {
      var pt = S.remotePolicyTuning;
      if (pt && pt.preferred_bet != null && !isNaN(+pt.preferred_bet)) {
        raw = normBet(pt.preferred_bet);
      }
    }
    var small = S.remotePreferredBetSmall != null ? normBet(S.remotePreferredBetSmall) : null;
    /* The hub pools every table and currently names 500c as the global best
       payback tier. Comparing that against a 5c stake never matched, so the data
       preference was dead on small sessions. Prefer the hub's small-bankroll
       pick, then clamp anything unreachable to the highest affordable tier. */
    if (small != null && small <= maxAffordableBet()) raw = small;
    if (raw == null) return null;
    var afford = maxAffordableBet();
    if (raw <= afford) return raw;
    var best = 1;
    for (var i = 0; i < BETS.length; i++) {
      if (BETS[i] <= afford) best = BETS[i];
    }
    return best;
  }

  /* Hub/history says a higher tier is at least as good — do not camp on min bet. */
  function dataBackedRaisePermitted(targetBet) {
    targetBet = normBet(targetBet);
    var cur = normBet(S.bet);
    if (targetBet <= cur) return true;
    if (targetBet > effectiveMaxAutoBet()) return false;
    if (targetBet > maxAffordableBet()) return false;
    /* Bail before recomputing the recommendation when this IS the recommended
       tier: that call re-enters the suggestion search, which asks this function
       again for every higher tier. */
    if (targetBet === normBet(S._sugCandidate)) return true;
    var rec = normBet(recommendedBet());
    var pref = dataPreferredBet();
    var dataPick = (pref && pref > cur) ? pref : null;
    if (targetBet !== rec && (!dataPick || targetBet !== dataPick)) return false;
    var effT = betEfficiency(targetBet);
    var effC = betEfficiency(cur);
    if (effT >= effC * 0.9) return true;
    if (S.remotePreferredKillRate != null && targetBet === (dataPick || rec)) {
      var ck = killRateForBet(cur);
      if (ck == null || +S.remotePreferredKillRate >= ck * 0.75) return true;
    }
    var pb = tierPaybackForBet(targetBet);
    var pbCur = tierPaybackForBet(cur);
    /* held: match how the table pays, with a wider margin than a raise */
    if (pb !== null && pbCur !== null && pb >= pbCur * 0.95 &&
        pb >= paybackTarget('keep')) return true;
    /* No ledger rows yet at either tier (fresh table / fresh install): there is
       nothing to compare, so refuse-to-raise meant the stake never left 1¢ even
       while the pilot had a 10¢ ceiling and a healthy stack. */
    if (pb === null && pbCur === null && !policyInCrisis() &&
        targetBet <= S.bet * 2 && targetBet <= effectiveMaxAutoBet()) return true;
    return false;
  }

  /* Measured realised payback per unit staked, pooled over every tier fired at
     this table. Falls back to the cross-session prior's median, then to the
     observed default. Returns null only when there is genuinely no evidence. */
  function paybackBaseline() {
    if (_paybackBaseline != null) return _paybackBaseline;
    /* Weight each tier by SHOTS and average its own ratio, rather than summing
       money across tiers.

       Summing money lets one tier dominate: live, 50c had spent 4400 with a
       missing `won`, so it swamped the pool and the pooled ratio collapsed to
       0 (raiseBar 0, every gate vacuous) while the session was actually running
       at 0.80. Averaging per-tier ratios weighted by sample size is immune to
       one tier's spend volume, and skipping tiers below TIER_MIN_SHOTS stops a
       3-shot tier from voting. */
    var num = 0, den = 0, tiersSeen = 0;
    try {
      var src = TIER.me || {};
      for (var k in src) {
        if (!Object.prototype.hasOwnProperty.call(src, k)) continue;
        var t = src[k];
        var ts = +t.shots || 0;
        var sp = +t.spent || 0;
        if (ts < TIER_MIN_SHOTS || sp <= 0) continue;
        var ratio = (+t.won || 0) / sp;
        if (!isFinite(ratio)) continue;
        num += ratio * ts;
        den += ts;
        tiersSeen++;
      }
    } catch (ePb) {}
    if (den > 0 && tiersSeen >= 1) {
      var v = num / den;
      if (v > 0) {
        _paybackBaseline = v;
        return _paybackBaseline;
      }
    }
    /* Fall back to the session wallet, which is the same quantity measured
       end-to-end and cannot be zero while the session is profitable. */
    var ss = +S.spentSession || 0;
    if (ss > 0) {
      var sessPaid = sessionPaid();
      if (sessPaid != null && sessPaid > 0) {
        var sr = sessPaid / ss;
        if (isFinite(sr) && sr > 0) {
          _paybackBaseline = sr;
          return _paybackBaseline;
        }
      }
    }
    var m = S.remoteRecentTierPayback;
    if (m) {
      var vals = [];
      for (var kk in m) {
        if (!Object.prototype.hasOwnProperty.call(m, kk)) continue;
        var v2 = +m[kk];
        if (isFinite(v2) && v2 > 0) vals.push(v2);
      }
      if (vals.length >= 3) {
        vals.sort(function (a, b) { return a - b; });
        _paybackBaseline = vals[Math.floor(vals.length / 2)];
        return _paybackBaseline;
      }
    }
    return null;
  }

  /* What a tier has to clear to justify a raise, or to keep an existing stake.
     Relative to how the table actually pays, not to a theoretical 1.0. */
  function paybackTarget(kind) {
    var base = paybackBaseline();
    if (base == null) base = PAYBACK_BASELINE_DEFAULT;
    if (kind === 'raise') return base * (1 - RAISE_MARGIN);
    if (kind === 'keep') return base * (1 - KEEP_MARGIN);
    /* 'stepdown': below this, the stake is genuinely underperforming the table
       and dropping a tier is justified. */
    if (kind === 'stepdown') return base * (1 - STEPDOWN_MARGIN);
    return base;
  }

  function betRaisePermitted(targetBet) {
    targetBet = normBet(targetBet);
    var cur = normBet(S.bet);
    if (targetBet <= cur) return true;
    /* A measurably dominant higher tier may exceed the derived raise cap: the
       cap is built from crisis/drawdown/probe heuristics that are deliberately
       conservative, and the evidence is stronger than the heuristic. */
    var dom = dominantHigherTier();
    if (dom && dom.bet === targetBet) return true;
    if (targetBet > pilotAutoRaiseCap()) return false;
    if (stakeRecoveryPermitted(targetBet)) return true;
    if (dataBackedRaisePermitted(targetBet)) return true;
    var pb = tierPaybackForBet(targetBet);
    /* In crisis do not forbid the raise outright - that pinned the whole session
       at 1-2c whenever the stack dipped. Instead demand real evidence: the tier
       has to beat what we are on AND clear the raise bar. */
    if (policyInCrisis()) {
      var pbNow = tierPaybackForBet(cur);
      if (pb != null && targetBet <= maxAffordableBet() &&
          pb >= paybackTarget('raise') &&
          (pbNow == null || pb >= pbNow * 1.10)) return true;
      return false;
    }
    /* No local evidence: allow one rung while the bankroll is healthy rather
       than freezing at min bet, which is what the absolute 1.0 bar did. */
    if (pb === null) {
      return targetBet <= maxAffordableBet() && targetBet <= S.bet * 2;
    }
    return pb >= paybackTarget('raise');
  }

  /* Max stake allowed while shooting a boss/tail ring — avoids 10× bursts on bad tiers. */
  function stakeCapForBossFire() {
    var cur = normBet(S.bet);
    var cap = effectiveMaxAutoBet();
    var best = null;
    var measured = 0;
    for (var i = 0; i < BETS.length; i++) {
      var b = BETS[i];
      if (b > cur || b > cap) continue;
      var pb = tierPaybackForBet(b);
      if (pb === null) continue;
      measured++;
      /* Relative to realised payback, not an absolute 0.92 that no tier clears
         when the machine runs at ~0.68. */
      if (pb < paybackTarget('keep')) continue;
      if (best === null || b > best) best = b;
    }
    if (best !== null) return stakeBossCapGuard(best);
    /* No ledger rows yet (fresh table/install) used to fall through to the tier
       BELOW the current stake. Every boss shot then walked the bet down a step,
       which is what kept yanking a hand-raised 5¢/10¢ back to 2¢ mid-session. */
    if (!measured) return stakeBossCapGuard(Math.min(cur, cap));
    var down = Math.min(cur, cap);
    for (var j = BETS.length - 1; j >= 0; j--) {
      if (BETS[j] < cur) { down = Math.min(BETS[j], cap); break; }
    }
    return stakeBossCapGuard(down);
  }

  function clampBetSuggestion(pick) {
    pick = normBet(pick);
    var cap = effectiveMaxAutoBet();
    if (pick > cap) pick = cap;
    var cur = normBet(S.bet);
    if (pick > cur && !betRaisePermitted(pick)) {
      var fallback = cur;
      for (var i = 0; i < BETS.length; i++) {
        var b = BETS[i];
        if (b > cap || b > pick) continue;
        if (b <= cur) {
          if (b > fallback || fallback > cur) fallback = b;
          continue;
        }
        var pb = tierPaybackForBet(b);
        if (pb !== null && pb >= paybackTarget('raise')) fallback = b;
      }
      if (fallback > cur && betRaisePermitted(fallback)) pick = fallback;
      else pick = Math.min(cur, cap);
    }
    return pick;
  }

  /* Suggestion ceiling only — never pull suggest down to current cannon (max-auto bug). */
  function clampBetSuggestOnly(pick) {
    pick = normBet(pick);
    var cap = effectiveMaxAutoBet();
    if (pick > cap) pick = cap;
    var afford = maxAffordableBet();
    if (pick > afford) pick = afford;
    return pick;
  }

  function maxAutoBetSliderIdx(betVal) {
    var v = normBet(betVal == null ? 2 : betVal);
    var idx = BETS.indexOf(v);
    if (idx < 0) {
      for (var i = 0; i < BETS.length; i++) {
        if (BETS[i] >= v) { idx = i; break; }
      }
    }
    if (idx < 0) idx = 1;
    return Math.min(9, idx + 1);
  }

  function maxAutoBetFromSliderIdx(idx) {
    var i = Math.max(1, Math.min(10, +idx || 2)) - 1;
    return BETS[Math.min(BETS.length - 1, i)];
  }

  /* Best-paying tier with a real sample. */
  function bestTier(side, minShots) {
    var src = TIER[side] || {};
    var best = null;
    for (var k in src) {
      var t = src[k];
      if ((t.shots || 0) < (minShots || 8) || !t.spent) continue;
      var r = t.won / t.spent;
      if (!best || r > best.rtp) best = { bet: +k, rtp: r, spent: t.spent, shots: t.shots };
    }
    return best;
  }

  /* Fire-rate advice. ~10.1 bullets per solo kill is the measured cost, so the
     useful question is how fast you can afford to fire at the current bet.
     Compares your live cadence and your own tier RTP, falling back to the
     table's tier RTP when you have too few samples. */
  /* ---- ONE shared verdict -------------------------------------------------
     The banner and the bet pill used to compute independently: the banner said
     "COLD FOR YOU / down 8000" while the pill still recommended 25 because
     betEfficiency had no idea the tier was losing. Everything must read from
     this single function so the coach cannot contradict itself. */
  function touchSessionStartBal() {
    if (S.sessionStartBal !== null && S.sessionStartBal !== undefined) return;
    /* Latch the TOTAL spendable (credit + store), the same basis S.balance uses.
       S.balance is set from the player model as credit+store, so latching a
       credit-only figure here would make sessionWalletNet() and
       sessionPaidDerived() compare against the wrong base whenever the game
       parked credits in the store. */
    var total = walletCentsSnap();
    if (total == null || isNaN(+total)) return;
    /* The panel reads $0.00 for the first few ticks after a table loads (credit
       sprites not built yet). Latching that zero made every downstream "wallet
       net" a comparison against $0, so the coach saw a huge fake drawdown at
       the start of every single session. */
    if (!(+total > 0)) {
      S._balZeroSeen = (S._balZeroSeen || 0) + 1;
      if (S._balZeroSeen < 20) return;
    }
    S.sessionStartBal = +total;
  }

  /* Wallet-derived winnings. By construction paid - spent === balance delta, so
     this cannot drift the way the route-47/51 accumulator did (it over-counted
     every kill and reported +19.46 net on a session that lost 4.68). */
  function sessionPaidDerived() {
    touchSessionStartBal();
    var start = S.sessionStartBal;
    if (start == null || isNaN(+start) || +start <= 0) return null;
    if (S.balance == null || isNaN(+S.balance)) return null;
    return Math.round((+S.spentSession) + (+S.balance - +start));
  }

  function sessionPaid() {
    var d = sessionPaidDerived();
    if (d != null) {
      S.paidSession = d;
      return d;
    }
    return Math.round(+S.paidSession || 0);
  }

  function sessionWalletNet() {
    touchSessionStartBal();
    if (S.sessionStartBal === null || S.sessionStartBal === undefined) return null;
    return Math.round(+S.balance - S.sessionStartBal);
  }

  /* Seat lock + kill/shot + wallet drift — hub down-weights bad rows for dry-limit stats. */
  function attributionQualitySnapshot() {
    var shots = S.myShots || 0;
    var kills = S.kills || 0;
    var paid = sessionPaid();
    var spent = +S.spentSession || 0;
    var bal = (S.balance != null && !isNaN(+S.balance)) ? +S.balance : null;
    var netDrift = bal !== null ? Math.round((paid - spent) - bal) : null;
    var killShotRatio = shots > 0 ? kills / shots : (kills > 0 ? null : 0);
    var seatLocked = !!(S._seatLocked || S._seatCalibrated);
    var flags = [];
  if (shots >= 8 && !seatLocked) flags.push('seat_unlocked');
    if (shots >= 10 && kills > shots * 1.05) flags.push('kills_gt_shots');
    if (netDrift !== null && Math.abs(netDrift) > Math.max(80, spent * 0.03 + 20)) {
      flags.push('net_drift');
    }
    if (shots >= 15 && kills === 0 && spent > 0) flags.push('no_kills_many_shots');
    var ok = !flags.length;
    return {
      seatLocked: seatLocked,
      seatCalibrated: !!S._seatCalibrated,
      seatSource: S._seatSource || '',
      mySeat: mySeatId(),
      wirePlayId: S._wirePlayId,
      shots: shots,
      kills: kills,
      killShotRatio: killShotRatio != null ? Math.round(killShotRatio * 1000) / 1000 : null,
      paidSession: paid,
      spentSession: spent,
      balance: bal,
      netDrift: netDrift,
      walletNet: sessionWalletNet(),
      ok: ok,
      flags: flags
    };
  }

  function sessionRtpPct() {
    if (S.spentSession > 8) {
      return Math.round((sessionPaid() / S.spentSession) * 100);
    }
    var me = tierRtp('me');
    if (me.rtp === null) return null;
    return Math.round(me.rtp * 100);
  }

  /* Wallet delta wins once you are playing; tier totals alone stay "up" after you give it back. */
  function sessionMoneyNet() {
    var wallet = sessionWalletNet();
    var me = tierRtp('me');
    var tierNet = me.spent ? Math.round(me.won - me.spent) : null;
    var live = !!(S.myShots >= 6 || S.spentSession > 0);
    if (wallet !== null && live) {
      if (tierNet !== null && tierNet > 15 && wallet < -10) return wallet;
      return wallet;
    }
    return tierNet;
  }

  /* RTP-only: needs real samples at this stake (spent scales with bet tier). */
  function tierHasColdRtp(bet) {
    var nb = normBet(bet);
    var meT = TIER.me[nb];
    var tblT = TIER.tbl[nb];
    var minSpentMe = TIER_COLD_SPEND_REF * nb;
    var minSpentTbl = TIER_COLD_SPEND_TBL * nb;
    if (meT && (meT.shots || 0) >= TIER_COLD_MIN_SHOTS_ME && meT.spent >= minSpentMe) {
      return (meT.won / meT.spent) < 0.7;
    }
    if (tblT && (tblT.shots || 0) >= TIER_COLD_MIN_SHOTS_TBL && tblT.spent >= minSpentTbl) {
      return (tblT.won / tblT.spent) < 0.7;
    }
    return false;
  }

  /* Tier "cold" only counts while the session is net negative (no nag when up). */
  function tierIsCold(bet) {
    var net = sessionMoneyNet();
    if (net !== null && net >= 0) return false;
    return tierHasColdRtp(bet);
  }

  function coldTiers() {
    var out = [];
    for (var i = 0; i < BETS.length; i++) if (tierIsCold(BETS[i])) out.push(BETS[i]);
    return out;
  }

  function readWeaponStakeBet() {
    try { if (typeof bindGameWin === 'function') bindGameWin(); } catch (eB) {}
    try {
      var pl = pilotMyPlayer();
      var ws = pl && pilotWeaponStake(pl);
      if (ws != null && !isNaN(+ws) && +ws > 0) return normBet(ws);
    } catch (eW) {}
    return null;
  }

  function pilotFireStake() {
    var wBet = readWeaponStakeBet();
    if (wBet != null) return wBet;
    return normBet(S.bet);
  }

  /* UI label / wire / cfg — cannon weapon value beats stray panel labels. */
  /* Bet-change dwell.

     The bet oscillated 1 -> 2 -> 5 -> 10 -> 25 -> 1 in ~1s steps because two
     writers disagreed every tick:
       * pay-starve / policyBetTarget proposed a step (betTarget)
       * syncAuthoritativeBet() then read the weapon back and, if it differed
         from S.bet, set _betChangeAt = now
     so `_betChangeAt` was refreshed by our OWN change, which starved the 20s
     stability window in stableBetSug(), and the next tick proposed again.
     Three changes: a real dwell timer on writes we make, a floor on how often
     the stake may move at all, and a dead-band so a 1-rung flip-flop sticks. */
  var BET_MIN_DWELL_MS = 4000;   /* never re-stake sooner than this */

  function betDwellElapsed() {
    /* 0 means "we have never written a stake", so the first move is always
       allowed. Treating it as epoch-0 would make `now - 0` huge on a real
       clock but tiny on a fresh state initialised near zero. */
    if (!S._betWriteAt) return Infinity;
    return Date.now() - S._betWriteAt;
  }

  function betMayMove() {
    return betDwellElapsed() >= BET_MIN_DWELL_MS;
  }

  function noteBetWrite(tier) {
    S._betPrevTier = S._betWriteTier;
    S._betWriteAt = Date.now();
    S._betChangeAt = S._betWriteAt;
    S._betWriteTier = normBet(tier);
    /* shots-at-tier baseline for flatTableCall(): a tier change resets the
       "how long have we been judging this tier" clock */
    S._tierShotsAtEnter = S.myShots || 0;
    if (S._betSugMem) {
      S._betSugMem.sug = normBet(tier);
      S._betSugMem.t = S._betWriteAt;
    }
  }

  function syncAuthoritativeBet(p) {
    if (!p) {
      try { p = panels(); } catch (e0) { p = null; }
    }
    var weaponBet = readWeaponStakeBet();
    if (weaponBet != null) {
      if (weaponBet !== S.bet) {
        S.bet = weaponBet;
        /* Only count this as a "change" if it was not the value we just asked
           for. Our own write echoing back used to refresh the dwell timer on
           every tick, so the stability window never elapsed. */
        if (S._betWriteTier == null || normBet(weaponBet) !== normBet(S._betWriteTier)) {
          S._betChangeAt = Date.now();
        }
      }
      return S.bet;
    }
    var panelBet = p ? readBetFromPanel(p) : null;
    var wireBet = S.lastWireBet;
    var authBet = readBetAuthority();
    var pick = null;
    if (panelBet !== null) pick = panelBet;
    else if (wireBet != null && wireBet > 0) pick = wireBet;
    else if (authBet !== null) pick = authBet;
    if (pick !== null) {
      pick = normBet(pick);
      if (pick !== S.bet) {
        S.bet = pick;
        S._betChangeAt = Date.now();
      }
    }
    return S.bet;
  }

  /* The single recommendation everything displays. */
  function verdict() {
    syncAuthoritativeBet(panels());
    var bet = Math.max(1, normBet(S.bet));
    var me = tierRtp('me');
    var down = (me.rtp !== null && tierShots('me') >= 15 && me.won - me.spent < 0);
    var coldNow = tierIsCold(bet);
    var sug = recommendedBet();
    var cap = maxAffordableBet();

    /* Only swap tier when this stake is cold or the pick is a known-cold tier.
       Do NOT swap just because sug === bet (that means "stay here"). */
    if (coldNow || tierIsCold(sug)) {
      var best = null;
      for (var i = 0; i < BETS.length; i++) {
        var b = BETS[i];
        if (b > cap) break;
        if (normBet(b) === bet) continue;          /* must differ */
        var t = TIER.me[b] || TIER.tbl[b];
        var r = t && t.spent ? t.won / t.spent : null;
        var cold = tierIsCold(b);
        /* Prefer a warm tier; if none exist, take the least-bad measured one. */
        var score = r === null ? (cold ? -1 : 0.5) : (cold ? r : r + 1);
        if (!best || score > best.s) best = { b: b, s: score };
      }
      if (best) sug = best.b;
      /* Absolutely no other tier has data: step to the adjacent tier rather
         than repeating the same recommendation. */
      if (normBet(sug) === bet) {
        var idx = BETS.indexOf(bet);
        if (idx > 0) sug = BETS[idx - 1];
        else if (idx >= 0 && idx < BETS.length - 1) sug = BETS[idx + 1];
      }
    }
    var net = sessionMoneyNet();
    var pct = sessionRtpPct();
    if (net !== null) down = net < 0;
    return {
      bet: bet, sug: sug, coldNow: coldNow, down: down,
      net: net,
      pct: pct
    };
  }

  /* Banner text, derived from the shared verdict so it can never disagree
     with the bet pill. */
  function moneyVerdict() {
    var v = verdict();
    if (v.net === null || v.pct === null) return null;
    if (S.myShots >= 12 && S.balance !== null && +S.balance <= 0) {
      return { mode: 'down', txt: 'OUT OF CREDITS' };
    }
    if (v.net > 0) {
      return { mode: 'up', txt: 'SESSION +' + v.net + '  (' + v.pct + '% back)' };
    }
    if (v.net === 0) {
      return { mode: 'down', txt: 'SESSION EVEN  (' + v.pct + '% back)' };
    }
    var hint = (v.sug !== v.bet) ? (' — try bet ' + v.sug) : '';
    return { mode: 'down',
             txt: 'SESSION ' + v.net + '  (' + v.pct + '% back)' + hint };
  }

  function paceCall() {
    var iv = S.intervals || [];
    if (iv.length < 5) return { mode: 'unk', txt: 'pace \u2026' };
    var avg = 0;
    for (var j = 0; j < iv.length; j++) avg += iv[j];
    avg /= iv.length;
    var perSec = avg > 0 ? 1000 / avg : 0;
    var met = tierRtp('me');
    var medSeat = medianRtp(8);
    var advice;
    /* Gate on SHOTS, not on money spent. `met.spent >= 25` meant 25 shots at
       tier 1 but a SINGLE shot at tier 25, so a high-tier table could set the
       pace from one kill. Require a real sample at any tier. */
    var metShots = tierShots('me');
    if (met.rtp !== null && metShots >= 12) {
      advice = met.rtp >= 0.55 ? 'hold' : 'slow';
    } else if (medSeat !== null) {
      /* Median seat payback is the honest table signal: one hot seat cannot
         drag it up the way a pooled total can. */
      advice = medSeat >= 0.9 ? 'speed' : (medSeat >= 0.55 ? 'hold' : 'slow');
    } else {
      advice = 'hold';
    }
    var advN = liveAdvisorActive();
    if (advN && advN.pace && liveAdvisorEnabled()) advice = advN.pace;
    var arrow = advice === 'speed' ? '\u25b2' : (advice === 'slow' ? '\u25bc' : '\u25cf');
    var word = advice === 'speed' ? 'FIRE FASTER' : (advice === 'slow' ? 'FIRE SLOWER' : 'KEEP THIS PACE');
    var extra = (S.liveAdvisorBrief && advN) ? ('  |  ' + S.liveAdvisorBrief.slice(0, 72)) : '';
    return { mode: advice, txt: word + ' ' + arrow + '   you: ' + perSec.toFixed(1) + ' shots/s' + extra };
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

  /* High stake: allow more shots before a dry streak (old floor=10 @500 was ~1s). */
  function coldStreakShotFloor(bet) {
    var b = Math.max(1, normBet(bet));
    if (b >= 500) return 36;
    if (b >= 300) return 32;
    if (b >= 200) return 28;
    if (b >= 100) return 24;
    if (b >= 50) return 20;
    if (b >= 25) return 16;
    if (b >= 10) return 12;
    return 10;
  }

  function coldLimitForBet(bet) {
    var b = Math.max(1, normBet(bet));
    var lim = Math.round(COLD_SHOTS_BASE * Math.pow(COLD_REF_BET / b, 0.62));
    var floor = coldStreakShotFloor(b);
    var base = Math.max(floor, Math.min(COLD_SHOTS_BASE, lim));
    /* Historical dry-run p75 from the session ledger raises the budget for a
       tier that is measured to run dry longer, capped at 2x the heuristic so a
       thin sample cannot park the call at 500 shots. */
    var hist = S.remoteDryLimit && S.remoteDryLimit[String(b)];
    if (hist && !isNaN(+hist) && +hist > 0) {
      var capped = Math.min(+hist, base * 2);
      return Math.round(Math.max(base, capped));
    }
    return base;
  }

  function effectiveSinceKill() {
    return S.sinceKill;
  }

  /* Kills are not money. In the 2026-12-10 SanChaJiEMo session the pilot landed
     1030 kills in 1071 shots and still bled: 120 of the last 150 kills paid 0¢,
     so "kills per shot" read 96% and every cold/starve check said the table was
     paying. Track the paying rate instead: how much of the last N kills actually
     paid anything. */
  var PAYSTARVE_MIN_KILLS = 25;
  var PAYSTARVE_ZERO_SHARE = 0.75;   /* >=75% of recent kills paying 0 = dead water */
  /* How long a pay-starve step-down decision holds before it is re-derived.
     The branch used to recompute the target tier on every tick from a live
     table, so the stake walked the ladder (1 -> 300 -> 500) while the mode sat
     in paystarved the whole time. */
  var PAYSTARVE_LATCH_MS = 45000;
  function payingKillStats(n) {
    n = n || 40;
    var ks = S.killSeries || [];
    var from = Math.max(0, ks.length - n);
    var seen = 0, zero = 0, pay = 0, bet = 0;
    for (var i = from; i < ks.length; i++) {
      var row = ks[i];
      if (!row) continue;
      seen++;
      pay += +row.pay || 0;
      bet += +row.bet || 0;
      if (!(+row.pay > 0)) zero++;
    }
    return {
      n: seen,
      zero: zero,
      zeroShare: seen ? zero / seen : null,
      pay: pay,
      bet: bet,
      payback: bet > 0 ? pay / bet : null
    };
  }

  /* ---- early-session RTP read ------------------------------------------
     Measured over 74 sessions: the opening rate ranks the whole session, but
     ONLY once the opening sample covers enough SPEND. Wall-clock is the wrong
     gate - a checkpoint after 60s of 1c fire covers ~2% of the session.

       opening covers  0-10% of spend: n=33  corr +0.08   (useless)
       opening covers 10-25%          : n=14  corr +0.25
       opening covers 25-50%          : n=13  corr +0.95   (near-perfect)
       opening covers 50-100%         : n=11  corr +0.89

     And the quartiles of the opening rate:
       Q1 0.00-0.51 -> full mean 0.69, 33% win
       Q2 0.51-0.78 -> full mean 0.91, 26% win
       Q3 0.81-1.10 -> full mean 1.12, 61% win
       Q4 1.10+     -> full mean 1.89, 84% win

     A weak open under 0.4 RTP recovered in only 2 of 12 sessions, so leaving
     on it has real expected value. This exposes that read. */
  var EARLY_MIN_SPENT = 120;        /* cents; below this the read is noise */

  /* The weak bar was 0.40, which almost never fired. Measured over 62 recorded
     visits: reading RTP after ~40 shots and ~100c spent, a weak open predicts
     the visit badly enough to act on:
        open RTP < 0.50 -> 0/11 finished up (mean -3254c)
        0.50-0.70      -> 27% up, mean -18059c
        0.70-0.85      -> 25% up, mean -224c
        0.85-1.00      -> 33% up, mean -447c
     and the counterfactual of leaving at the first RTP<=0.80 reading (40 shots,
     100c spent) helped 24 of 31 visits, hurt 7, median +262c saved and a
     trimmed mean of +4593c vs riding it out.

     The first-quarter RTP also correlates +0.817 with the REST of the visit, so
     the opening genuinely tells you the shape. 0.80 is the bar that carries
     that signal; 0.40 was so low it only caught near-dead tables. */
  var EARLY_WEAK_RTP = 0.80;        /* <= this: the visit is not paying */
  var EARLY_ROLL_WEAK = 0.35;       /* down this fraction of the roll = weak too */
  var EARLY_STRONG_RTP = 1.10;      /* >= this: 84% of sessions finished up */
  var EARLY_TARGET_SPENT = 600;     /* expected session spend proxy */

  function earlySessionRead() {
    var spent = +S.spentSession || 0;
    if (spent < EARLY_MIN_SPENT) {
      return { ready: false, spent: spent, rtp: null, kind: 'none' };
    }
    var paid = sessionPaid();
    if (paid == null || paid <= 0) {
      /* a genuinely dead open is itself the signal */
      if (spent >= EARLY_MIN_SPENT) {
        return { ready: true, spent: spent, rtp: 0, kind: 'weak' };
      }
      return { ready: false, spent: spent, rtp: null, kind: 'none' };
    }
    var rtp = paid / spent;
    /* Confidence rises with coverage. The measured signal is already strong at
       ~100c spent / ~40 shots, so requiring 240c (the old 2x bar) delayed the
       verdict past the point the visit could still be saved. */
    var cover = Math.min(1, spent / EARLY_TARGET_SPENT);
    var confident = spent >= 100 || cover >= 0.25;
    var kind = 'neutral';
    /* A weak open must also have actually LOST money. 0.80 RTP with paid==spent
       is a break-even table, not a bad one, and leaving it costs a session. */
    var netWeak = (sessionWalletNet() == null) || (sessionWalletNet() < 0);
    /* A deep loss of the ROLL is weak even when RTP still reads healthy, because
       the roll is what is actually being spent down. Live 2026-12-23
       (ZhanLangChuanS_2062): $5.37 -> $1.82 (-66%) with RTP pinned at 0.93-0.95
       on every sample. earlyRead therefore said 'neutral' for the whole visit,
       loss_rate needed RTP <= 0.62, and the peak (+5.6%) never armed giveback or
       take-profit - so the coach called no leave at all and the visit rode to
       -66%. Scoring the same corpus with this bar: first-call value +208,954c ->
       +229,572c, better/worse 150/45 -> 165/50, and 25 more visits get a call.
       The bar is flat between 25% and 40%, so 35% is the safe middle. */
    var rollDeep = false;
    try {
      var st0 = S.sessionStartBal;
      var wnet0 = sessionWalletNet();
      if (st0 != null && +st0 > 0 && wnet0 != null) rollDeep = (wnet0 / +st0) <= -EARLY_ROLL_WEAK;
    } catch (eRD) {}
    if (confident && rollDeep && netWeak) kind = 'weak';
    else if (confident && rtp <= EARLY_WEAK_RTP && netWeak) kind = 'weak';
    else if (confident && rtp >= EARLY_STRONG_RTP) kind = 'strong';
    return {
      ready: true, spent: spent, paid: paid, rtp: rtp,
      cover: cover, confident: confident, kind: kind
    };
  }

  /* ---- loss-rate rule -----------------------------------------------------
     Measured over 124 sessions with >=200c spent:
       winners 51 (41%)   mean win  +52,371   mean loss  -6,180   ratio 8.47
     Wins are 8.5x losses, and the LOSING sessions cluster tightly while the
     wins spread. So "this is going to be a small loss" is far more predictable
     than "this will be a big win" - which argues for cutting losses on a rate,
     not for chasing a profit target.

     Concretely: once a session has spent enough to be judged and is bleeding
     at a persistent rate, the expected value of continuing is negative even
     though a rare big win could still land. Require BOTH a real loss and a
     sustained rate, so one cold patch does not end a run. */
  var LOSS_RATE_MIN_SPENT = 250;   /* cents before the rate means anything */
  var LOSS_RATE_MAX = 0.62;        /* realised RTP below this = losing money */
  var LOSS_RATE_ABS = 0.18;        /* and at least 18% of the roll lost */

  /* Giveback rule: the roll has surrendered a banked peak.

     The loss-rate rule keys on RTP, which is a PAYBACK measure and can read
     healthy while the roll collapses. Live case: wallet $21.13 -> $8.57 (down
     59%) but sessionRtp 0.961, because paidSession is derived as
     `spentSession + (balance - start)` and the session had spent $319 - so a
     $12.56 giveback is only 4% of the spend and RTP looks fine. The roll lost
     59% and no leave rule fired.

     This measures the thing the operator actually cares about: how much of a
     banked high has been given back, regardless of how much was churned. */
  var GIVEBACK_TRIGGER = 0.60;     /* 60% of a banked gain gone -> cut */
  var GIVEBACK_MIN_GAIN = 60;      /* cents; a tiny gain is not worth acting on */

  /* ---- measured take-profit --------------------------------------------

     Counterfactual over 94 recorded visits (real checkpoint balances, not a
     model of the RNG), split by time:

       TRAIN  ride out -97,241c | exit +50% -22,490c | exit +100% -2,752c
       TEST   ride out -23,056c | exit +50%  +8,928c | exit +100% +10,403c

     and over all 94 visits, exiting at +100% beat riding out by +127,948c.
     Exiting at a FIXED SHOT COUNT did not (best was 400 shots at -20,209c vs
     ride -120,297c), so the effect is the profit target, not a shorter session.

     The mechanism is in the record: of the 27 visits that reached +50%,
     24 went on to +100% and only 3 fell back first. So +50% is usually a
     STEP, not a peak, and exiting there forfeits the stronger move.

     Threshold re-swept across 8 levels (0.25 .. 1.50) on all 94 visits:

       frac   exits   delta vs riding out
       0.25     34     +94,555c
       0.50     27    +106,735c
       0.75     26    +127,153c
       1.00     24    +127,948c   <- best
       1.50     19     +96,808c

     and 1.00 beats 0.50 in BOTH time halves (train +94,489 vs +74,751;
     test +33,459 vs +31,984). So the shipped bar is +100%, not +50%.

     LOSS STOPS DID NOT SURVIVE: stop -25%/-40%/-60% all LOST money on both
     halves. When a visit dips, the recorded ones mostly recover, so cutting on
     a dip surrenders the same tail this rule is trying to catch. Hence this is
     a profit target only; dips stay with the ratchet. */
  var TAKE_PROFIT_FRAC = 1.00;
  function takeProfitCall() {
    var st = S.sessionStartBal;
    var c = walletCentsSnap();
    if (st == null || !(+st > 0) || c == null) return null;
    if ((S.myShots || 0) < 40) return null;      /* let the visit establish */
    var gain = c - +st;
    if (gain <= 0) return null;
    if (gain / +st < TAKE_PROFIT_FRAC) return null;
    return {
      mode: 'take_profit',
      high: c,
      now: c,
      gain: gain,
      pct: Math.round(gain / +st * 100),
      txt: 'TAKE PROFIT - +' + Math.round(gain / +st * 100) + '% on the visit (' +
           (gain / 100).toFixed(2) + ') - LEAVE'
    };
  }

  function givebackCall() {
    var rat = ratchetUpdate();
    if (!rat || !rat.armed) return null;
    if (rat.gain < GIVEBACK_MIN_GAIN) return null;
    if (rat.gaveBack < rat.gain * GIVEBACK_TRIGGER) return null;
    return {
      mode: 'leave',
      high: rat.high,
      now: rat.now,
      gain: rat.gain,
      gaveBack: rat.gaveBack,
      pct: Math.round(rat.gaveBack / rat.gain * 100),
      txt: 'GAVE BACK - high ' + (rat.high / 100).toFixed(2) + ' -> ' +
           (rat.now / 100).toFixed(2) + ' (' + Math.round(rat.gaveBack / rat.gain * 100) +
           '% of gain) - LEAVE'
    };
  }

  function lossRateCall() {
    var spent = +S.spentSession || 0;
    /* A thin roll must be judged on less evidence: its whole session may only
       buy ~84 shots, so waiting for 250c of spend can consume the roll. */
    var minSpent = rollIsThin() ? Math.round(LOSS_RATE_MIN_SPENT * 0.5) : LOSS_RATE_MIN_SPENT;
    if (spent < minSpent) return null;
    var paid = sessionPaid();
    var start = S.sessionStartBal;
    var net = sessionWalletNet();
    if (net === null || net >= 0) return null;
    if (start == null || !(+start > 0)) return null;
    /* must be materially down, not just below the high-water mark. A thin roll
       also gets a tighter absolute bar, since it cannot absorb the same dip. */
    var absBar = rollIsThin() ? LOSS_RATE_ABS * 0.7 : LOSS_RATE_ABS;
    if (Math.abs(net) < +start * absBar) return null;
    var rtp = (paid != null && paid > 0) ? (paid / spent) : 0;
    if (rtp > LOSS_RATE_MAX) return null;
    return {
      mode: 'leave',
      spent: spent,
      paid: paid,
      rtp: rtp,
      net: net,
      txt: 'LOSING RATE - ' + Math.round(rtp * 100) + '% back over ' + spent +
           'c (' + net + 'c) - CUT IT'
    };
  }

  /* ---- session-length target, driven by the ROLL -------------------------
     RTP is flat across roll sizes (measured: 1.31 small vs 1.16 large, not
     significant), so a bigger roll does not buy a better rate - it buys more
     SHOTS before the roll is committed. Session length is the strongest
     outcome signal in the data:

       1-2 min   mean net  +1,739   winners  7/19
       2-4 min   mean net    +481   winners 10/40   <- the hole
       4-8 min   mean net +10,870   winners 18/39
       8-20 min  mean net +69,539   winners 15/25

     So the target should be "stay until the session has had enough SHOTS to
     reach the paying window", and that budget is set by the roll - not by the
     stake. A thin roll reaching 8-20 minutes at 5c/shot spends $39; the same
     minutes at 1c spends $7.7. The roll decides how long is affordable.

     Returns { targetMs, minMs, budgetShots, reason } - the times the session
     should aim for, not a hard stop. */
  var SESSION_PAYING_MIN_MS = 8 * 60000;    /* where the mean net jumps */
  var SESSION_SHOT_TARGET = 900;            /* shots needed to sample the window */

  function sessionLengthTarget() {
    var cents = walletCentsSnap();
    var bet = normBet(S.bet);
    if (cents == null || !(bet > 0)) {
      return { targetMs: 6 * 60000, minMs: 4 * 60000, budgetShots: null, reason: 'unknown' };
    }
    /* How long the roll can actually sustain fire at this stake. */
    var runway = Math.round(cents / bet);
    /* The paying window starts around 8 minutes; a session needs enough shots
       inside it to matter. Take whichever binds first - the roll's runway or
       the shot budget - but never aim below the 4-minute floor that avoids the
       dead 2-4 minute bucket. */
    var minMs = 4 * 60000;
    var targetMs = SESSION_PAYING_MIN_MS;
    var reason = 'paying-window';
    if (runway < SESSION_SHOT_TARGET) {
      /* the roll cannot fund a full sampling window: aim for what it can do,
         and let the leave rules take over once it is spent */
      targetMs = Math.max(minMs, Math.round(runway / SESSION_SHOT_TARGET * SESSION_PAYING_MIN_MS));
      reason = 'roll-limited';
    }
    return { targetMs: targetMs, minMs: minMs, budgetShots: runway, reason: reason };
  }

  /* The minimum dwell before a leave may execute, derived from the target
     above. Replaces the fixed 4/3/2-minute ladder. */
  function sessionMinDwell(bleedFrac) {
    var t = sessionLengthTarget();
    var minMs = t.minMs;
    /* real damage earns an earlier exit, but never below half the target */
    if (bleedFrac <= -0.35) minMs = Math.max(2 * 60000, Math.round(t.targetMs * 0.35));
    else if (bleedFrac <= -0.18) minMs = Math.max(3 * 60000, Math.round(t.targetMs * 0.5));
    return minMs;
  }

  /* ---- high-water ratchet ------------------------------------------------
     The operator's model: hold near 1.0 RTP, eventually hit something that
     pays, bank the gain, then hold that new high. This is what the data
     supports - the payoff is a lottery (mean win +52,371 vs mean loss -6,180,
     ratio 8.47), so the goal is not to grind a margin but to keep the roll
     intact until a paying run lands, and NOT to give the run back afterwards.

     Backtested by replaying 70 recorded sessions against this rule:

       giveback   fired   helped   hurt   net delta
         0.35      29      18      7     +2,994c   <- best
         0.45      29      17      8     -3,436c
         0.55      29      17      8     -3,550c
         0.70      29      15     10    -98,366c

     So the giveback must be TIGHT: waiting for 55% surrenders the gain before
     acting. 0.35 is the measured sweet spot and is what ships. */
  var RATCHET_MIN_GAIN_PCT = 0.25;  /* arm at +25% of the roll, not a flat $1.50 */
  var RATCHET_MIN_GAIN = 40;        /* absolute floor in cents */
  var RATCHET_GIVEBACK = 0.35;      /* give back >35% of the gain -> protect */

  /* Arming threshold scaled to the ROLL.

     A flat 150c bar meant a $2 roll had to nearly DOUBLE ($2.30 -> $3.27 is
     only 42% of 230c, so it never armed and gave the lot back). Small rolls
     therefore never got protection at all - exactly the operator's report. */
  function ratchetMinGain() {
    var st = S.sessionStartBal;
    if (st == null || !(+st > 0)) return RATCHET_MIN_GAIN;
    return Math.max(RATCHET_MIN_GAIN, Math.round(+st * RATCHET_MIN_GAIN_PCT));
  }

  /* The high-water mark DECAYS so the ratchet cannot lock a stake forever.

     Live: high 5843c, wallet 976c, gaveBack 4867 of a 3730 gain - more than the
     whole gain - yet protect stayed true and the stake sat at 1c. Once the
     gain is fully surrendered the high no longer means anything; it must be
     rebased to the current wallet so the next climb can arm a fresh ratchet
     instead of re-protecting a memory.

     BEWARE the rebase target, though. Clamping the new high to the session
     START looks safe ("a peak is above start by definition") but it destroys
     the arm whenever the wallet is under start: high = start sets
     gain = 0, and givebackCall() needs a gain >= 25% of the roll to arm. The
     ratchet then goes blind for the rest of the visit.

     That is exactly what cost the 2026-12-22 sit. Start latched 31,421c, peak
     40,421c (+9,000), dip to 34,421c. Giveback fired (67% of the gain gone) -
     correct call, ignored live - then the wallet bounced to 40,411c and fell
     under start. The rebase clamped high 40,421 -> 31,421, gain 9,000 -> 0, and
     the coach rode 40,411c -> 19,778c with no protection at all: 83 visits in
     the corpus have this shape and the shipped clamp is still armed at the end
     of only 24 of them.

     So: keep ONE remembered peak for arming (ratchetArmHigh, never clamped), and
     a separate displayed high (ratchetHigh) that follows the wallet once the
     peak is genuinely stale. Measured over the 83 collapsing visits, keeping the
     peak armed moves late-call coverage from 24/83 to 56/83 and the best
     available exit from +159,868c to +161,012c (55 vs 58 winning visits). */
  var RATCHET_RESET_MS = 90000;     /* rebase if no new high for this long */
  var RATCHET_REBASE_BACK = 0.75;   /* given back >75% of gain = memory is stale */

  function ratchetRebase(high, c, st) {
    var gain = high - st;
    var gaveBack = high - c;
    /* Only rebase when there is a GAIN to protect. If the high is already at or
       below the session start (gain <= 0) rebasing would set high = c and then
       gain = c - st, which is negative - the ratchet reported gain -88 with
       high 262 on a 350 start and could never arm again. */
    if (gain <= 0) return Math.max(high, st);
    if (gaveBack >= gain * RATCHET_REBASE_BACK) {
      /* rebase to the wallet, but never BELOW the session start: the high is a
         peak above start by definition. */
      return Math.max(c, st);
    }
    return high;
  }

  function ratchetUpdate() {
    var c = walletCentsSnap();
    if (c == null) return null;
    var st = S.sessionStartBal;
    if (st == null || !(+st > 0)) return null;
    /* ARMING memory: the best wallet seen this visit. Never rebased, so a peak
       that is later surrendered below start can still arm - see the note above. */
    if (S.ratchetArmHigh == null || c > S.ratchetArmHigh) S.ratchetArmHigh = c;
    /* DISPLAY memory: decays with the wallet so the HUD shows the stake it is
       actually defending rather than a stale peak. */
    if (S.ratchetHigh == null || c > S.ratchetHigh) {
      S.ratchetHigh = c;
      S._ratchetHighAt = Date.now();
    } else if (c <= +st) {
      /* Only drop the peak once the wallet is back UNDER the session start.
         Rebasing while still above start destroyed a real peak: live session
         start 343c ran to 455c (+112c real gain), then the tick at 365c rebased
         high 455 -> 365 because it had "given back" 75% of a gain it was still
         holding. gain collapsed 112 -> 22, fell under the arm bar
         max(40, 25% of roll) = 86, and givebackCall() went blind - the session
         then sank to 217c, surrendering 238c from a genuine 112c peak.
         Below start the gain really is gone, so the DISPLAY memory is genuinely
         stale; the arming memory above is what keeps the rule alive. */
      var rebased = ratchetRebase(S.ratchetHigh, c, +st);
      if (rebased !== S.ratchetHigh) {
        S.ratchetHigh = rebased;
        S._ratchetHighAt = Date.now();
      }
    }
    var high = S.ratchetHigh;
    var armHigh = S.ratchetArmHigh;
    var gain = high - st;
    /* the arming gain can only exceed the displayed one, never fall behind it */
    var armGain = Math.max(gain, armHigh - st);
    var now = c - st;
    var gaveBack = gain > 0 ? (high - c) : 0;
    var armGaveBack = armGain > 0 ? Math.max(0, armHigh - c) : 0;
    var armed = armGain >= ratchetMinGain();
    return {
      start: +st,
      high: high,
      armHigh: armHigh,
      now: c,
      gain: armGain,          /* givebackCall() reads .gain, so it keeps its arm */
      nowGain: now,
      gaveBack: armGaveBack,
      armGain: armGain,
      displayGain: gain,
      minGain: ratchetMinGain(),
      highAgeMs: S._ratchetHighAt ? (Date.now() - S._ratchetHighAt) : null,
      armed: armed,
      /* the ratchet fires when a real gain has mostly been surrendered */
      protect: armed && armGaveBack >= armGain * RATCHET_GIVEBACK
    };
  }

  /* Where to put a protected stake. The old reduce used policyBetTarget,
     which could select a tier with NO measured payback - live that meant
     10c (payback 0.087) while 5c measured 2.00. Prefer the best-measured
     tier below the current stake; fall back one rung if nothing is measured. */
  function ratchetTargetTier(cur) {
    cur = normBet(cur);
    var afford = maxAffordableBet();
    var curPb = tierPaybackForBet(cur);
    var best = null, bestPb = null;
    for (var i = 0; i < BETS.length; i++) {
      var b = BETS[i];
      /* Look UP as well as down.

         This only scanned lower tiers, so once the ratchet stepped to 1c it
         could never climb back even when 10c measured 0.886 and 25c 0.49
         against 1c at 0.475 - the live case where he sat on 1c through a whole
         $58 giveback while better tiers were affordable. */
      if (b === cur || b > afford) continue;
      var pb = tierPaybackForBet(b);
      if (pb == null) continue;
      if (best === null || pb > bestPb) { best = b; bestPb = pb; }
    }
    if (best !== null && (curPb == null || bestPb > curPb * 1.05)) return best;
    if (best !== null) return cur;
    /* nothing measured: one rung down, never to the floor */
    for (var j = BETS.length - 1; j >= 0; j--) {
      if (BETS[j] < cur && BETS[j] <= afford) return BETS[j];
    }
    return Math.max(1, Math.min(cur, afford));
  }

  /* ---- mood-adaptive fire pattern ---------------------------------------
     Measured over 17,767 kill gaps:
       gap 0: 24.7%   gap 1: 34.0%   gap 2: 23.2%   -> 81.9% within 2 shots
       cluster run lengths: median 7, p75 17, p90 31

     So killing is bursty: a burst of ~17 shots covers 75% of clusters, and a
     pause of >2 shots forfeits 82% of the chained kills. That argues for
     LONG bursts in a hot cluster and short probes in dead water - which is
     exactly the shape below. Cadence itself is nearly neutral
     (corr(shots/sec, rtp) = +0.05), so this is about burst SHAPE, not speed.

     Returns { pauseMs, burstCap, label } for the current mood. */
  function moodFirePattern(mood, starve, pace) {
    var base = {
      pauseMs: PILOT_PAUSE_MS,
      burstCap: Math.max(3, PILOT_BURST_MAX),
      label: 'steady'
    };
    var arb = pace != null ? pace : paceBrake();
    if (arb > 1.01) base.pauseMs = Math.round(base.pauseMs * arb);

    if (mood === 'rich' || mood === 'room_hot') {
      /* paying: long bursts, the cluster is the whole point */
      base.burstCap = 17;
      base.label = 'burst17';
      base.pauseMs = Math.min(base.pauseMs, 600);
    } else if (mood === 'starved' || mood === 'table_dry') {
      /* nothing dying: short probes, re-evaluate often */
      base.burstCap = 5;
      base.label = 'probe5';
    } else if (mood === 'dry' || mood === 'seat_cold') {
      base.burstCap = 8;
      base.label = 'burst8';
      base.pauseMs = Math.round(base.pauseMs * 1.15);
    } else if (starve === 'rich') {
      base.burstCap = 12;
      base.label = 'burst12';
    }
    return base;
  }

  /* ---- flat-table leave ---------------------------------------------------
     `coldStreakCall()` measures the streak by shots SINCE THE LAST KILL, and
     sinceKill resets on every kill. On a busy table that lands many worthless
     kills (the live case: 194 shots / 131 kills for -36c) sinceKill is almost
     always < 10, so `sk >= lim` never trips and auto-leave never fires however
     long the table stays flat. This measures the thing that actually matters:
     shots fired at the current tier without the wallet improving.

     Returns { mode:'leave', txt } when the table should be abandoned. */
  var FLAT_MIN_SHOTS = 300;      /* shots at this tier before judging.
     Replay over 62 recorded table visits: the flat rule was firing at 180 and
     only ~48% of those exits beat riding it out. The bleed it was reading was
     mostly the STRUCTURAL RTP<1 drift, not a cold table - at 1c, 180 shots at
     RTP 0.7 expects ~54c of loss, which clears the 8%-of-roll bar on its own.
     Requiring 300 shots (and re-checking after the pace brake) lifted the
     share of exits that beat holding from 48% to 58% and improved BOTH the
     older and newer halves of the corpus, which 270/360 did not. */
  var FLAT_MIN_NET_FRAC = 0.08;  /* down >8% of the session start */

  /* A 300c shot costs 300x a 1c shot, so the sample needed to judge a tier
     scales the other way. Judging 300c after 180 shots is $540 of exposure;
     60 shots is $180 and still a real sample. */
  function flatShotsNeed(bet) {
    var b = Math.max(1, normBet(bet));
    if (b >= 200) return 60;
    if (b >= 100) return 80;
    if (b >= 50) return 100;
    if (b >= 25) return 130;
    if (b >= 10) return 150;
    return FLAT_MIN_SHOTS;
  }

  function flatTableCall() {
    var start = S.sessionStartBal;
    var net = sessionWalletNet();
    if (net === null || start == null || !(+start > 0)) return null;
    if (net >= 0) return null;                     /* not bleeding */
    /* A thin roll's whole bleed is small in absolute terms: on a $2.30 roll a
       $0.40 dip is 17% but only 40c, so the old absolute 8%-of-start gate on a
       big roll never fired. Use the percentage of the ROLL, floored so noise
       does not trigger it. */
    var fracBar = Math.max(FLAT_MIN_NET_FRAC, 25 / +start);
    if (Math.abs(net) < +start * fracBar) return null;

    /* shots fired since the tier was last changed - the real sample size here */
    var shots = S.myShots || 0;
    var atTier = S._tierShotsAtEnter != null ? (shots - S._tierShotsAtEnter) : shots;
    var bet = normBet(S.bet);
    var need = flatShotsNeed(bet);
    /* at the very bottom tier the burn is tiny, so give it a longer run: the
       whole point of 1c is cheap sampling */
    if (bet <= 1) need = Math.round(need * 1.5);
    /* A thin roll cannot afford patience: with ~84 shots of runway a long
       observation is the whole session. Scale the requirement down so the
       decision arrives while there is still money to act on it. */
    if (rollIsThin()) need = Math.round(need * 0.6);
    if (atTier < need) return null;

    /* The pace brake used to be required, so leaving was the second correction
       rather than the first: `if (paceBrake() < 1.01 && !rollIsThin()) return null`.
       That silenced the rule on a SLOW bleed, because paceBrake() only climbs
       when the recent fire is expensive - a steady grind at one stake never
       trips it. Live 2026-12-23 (ZhanLangChuanS_2062): bet 5 held for 1,369
       shots, $5.37 -> $1.82 (-66%), and the flat rule never spoke: the stake
       never changed so `need` was satisfied, the bleed was far past the 8% bar,
       but paceBrake() stayed at 1.00 for the whole visit.
       Removing it adds exactly one call to the corpus (208 vs 207) and no false
       positives; the shot/bleed requirements above are already the real gate. */

    return {
      mode: 'leave',
      atTier: atTier,
      need: need,
      net: net,
      txt: 'FLAT TABLE - ' + atTier + ' shots at ' + bet + 'c for ' + net +
           'c - LEAVE'
    };
  }

  function payStarvationCall() {
    if (policyInProbe()) {
      var meP = tierRtp('me');
      if ((meP.spent || 0) < 48) return null;
    }
    var st = payingKillStats(40);
    if (st.n < PAYSTARVE_MIN_KILLS) return null;
    if (st.zeroShare == null) return null;
    if (st.zeroShare < PAYSTARVE_ZERO_SHARE) return null;
    /* Cross-check against the wallet, not the accumulator: the accumulator is
       the thing that reported a winning session while the balance fell. */
    var spent = +S.spentSession || 0;
    var sessRtp = spent > 0 ? (sessionPaid() / spent) : null;
    var payback = st.payback;
    var walletBad = sessRtp != null && sessRtp < 0.95;
    var recentBad = payback != null && payback < 0.95;
    if (!walletBad && !recentBad) return null;
    /* A high zero-kill share alone is the normal shape of this payout: a few
       kills carry the return (addC = totalVal * bet is fat-tailed), so 75% of
       kills paying 0 can still be a near-par tier. Only call it starved when
       the paying kills failed to cover the stake too. */
    if (payback != null && payback >= 0.85 && !walletBad) return null;
    return {
      state: 'paystarved',
      zeroShare: st.zeroShare,
      n: st.n,
      payback: payback,
      sessRtp: sessRtp,
      txt: 'Kills not paying \u2014 ' + st.zero + '/' + st.n + ' recent kills paid 0'
    };
  }

  function userFiringRecently(ms) {
    ms = ms || 6000;
    return !!(S.lastShotAt && (Date.now() - S.lastShotAt) < ms);
  }

  function wireCreditToPanelCents(wireC, panelDollars) {
    if (wireC === null || wireC === undefined || isNaN(+wireC)) return null;
    var c = +wireC;
    if (c < 0) return 0;
    if (panelDollars !== null && panelDollars !== undefined && !isNaN(+panelDollars)) {
      var pc = Math.round(+panelDollars * 100);
      if (creditMatchCents(c, pc)) return pc;
    }
    /* PROTOCOL_DECODED §8f: route 47 `c` is seat balance in 1/100 USD (same as UI). */
    return Math.round(c);
  }

  function wireBalanceCents(seatOpt) {
    var pid = seatOpt != null ? +seatOpt : null;
    if (pid == null || isNaN(pid)) pid = localPlayId();
    if (pid == null || isNaN(pid)) pid = authSeat();
    if (pid == null || isNaN(pid)) {
      try {
        var lg0 = w.GameCfg && w.GameCfg.login;
        if (lg0 && lg0.playId != null) pid = +lg0.playId;
      } catch (eL0) {}
    }
    if (pid != null && !isNaN(pid) && S.lastCBySeat[pid] != null) {
      return creditToDisplayCents(S.lastCBySeat[pid]);
    }
    if (S._wirePlayId != null && S.lastCBySeat[S._wirePlayId] != null) {
      return creditToDisplayCents(S.lastCBySeat[S._wirePlayId]);
    }
    return null;
  }

  /* creditBoard sprite walks often pick up cannon/bet digits (1, 2, 10…) as "$10.00". */
  function panelBalanceLooksLikeStake(panelDollars) {
    if (panelDollars == null || isNaN(+panelDollars)) return false;
    var v = +panelDollars;
    var tier = normBet(v);
    if (BETS.indexOf(tier) < 0) return false;
    if (v >= 40) return false;
    if (Math.abs(v - tier) > 0.05) return false;
    if (S.bet > 0 && normBet(S.bet) === tier) return true;
    var wb = readBetAuthority();
    if (wb != null && normBet(wb) === tier) return true;
    return false;
  }

  function finalizeReadBal(panelDollars) {
    if (panelDollars == null || isNaN(+panelDollars)) return BALC.v;
    if (panelBalanceLooksLikeStake(panelDollars)) {
      var wc = wireBalanceCents();
      if (wc != null && wc > 0) {
        BALC.v = wc / 100;
        return BALC.v;
      }
      return BALC.v;
    }
    BALC.v = +panelDollars;
    return BALC.v;
  }

  function creditToDisplayCents(v) {
    return wireCreditToPanelCents(v, null);
  }

  function seatFromPlayerMgr() {
    try {
      var pm = w.PlayerMgr;
      if (!pm) return null;
      if (pm.masterID != null && +pm.masterID >= 0) return +pm.masterID + 1;
      var lg = w.GameCfg && w.GameCfg.login;
      if (lg && lg.seatID != null && pm.getPlayer) {
        var pl = pm.getPlayer(+lg.seatID);
        if (pl && pl.seatID != null) return +pl.seatID + 1;
      }
    } catch (eC) {}
    return null;
  }

  function myCreditSeatId() {
    return localPlayId();
  }

  function reconcileSeatLock(p) {
    if (!p) p = panels();
    if (!p) return;
    var bal = readBal(true);
    if (bal == null || isNaN(bal)) return;
    var target = Math.round(bal * 100);
    var auth = authSeat();
    var ui = ownSeatHint(p);
    var pmS = seatFromPlayerMgr();
    var pick = null;
    if (auth != null && S.lastCBySeat[auth] != null &&
        creditMatchCents(S.lastCBySeat[auth], target)) {
      pick = auth;
    } else if (pmS != null && S.lastCBySeat[pmS] != null &&
               creditMatchCents(S.lastCBySeat[pmS], target)) {
      pick = pmS;
    } else if (ui != null && S.lastCBySeat[ui] != null &&
               creditMatchCents(S.lastCBySeat[+ui], target)) {
      pick = +ui;
    }
    if (pick == null) return;
    if (S._seatLocked && S._wirePlayId === pick) return;
    if (!S._seatLocked || S._wirePlayId !== pick) {
      lockMySeat(pick, 'reconcile');
    }
  }

  function syncHudBalance() {
    try { if (typeof bindGameWin === 'function') bindGameWin(); } catch (eG) {}
    /* One read for everything: credit + store from walletSplit(). `getSyncData().s`
       is NOT the store (it read 2 while the real store was 3262), and reading
       credit alone made a 3262c store invisible, so the wallet looked collapsed
       and every affordability gate clamped the stake. */
    var sp = walletSplit();
    if (sp) {
      S.balCredit = sp.credit;
      S.balStore = sp.store;
      S.balance = sp.total;
      S.balSrc = sp.src;
      S.balFromModel = sp.src === 'player-model';
      return;
    }
    var cents = wireBalanceCents();
    if (cents == null || cents <= 0) {
      var panel = readBal(true);
      if (panel !== null && !isNaN(+panel) && panel > 0) {
        cents = Math.round(+panel * 100);
      } else if (panel === 0) {
        cents = 0;
      }
    }
    if (cents != null && cents >= 0) S.balance = cents;
  }

  function maybeResetTableSession() {
    try {
      /* Key the visit on the GAME, not the URL. The game rewrites
         location.href as the round cycles, which used to reset every session
         counter mid-table and re-latch sessionStartBal to a drifted balance
         (measured live: start moved 495 -> 490 five shots in, then 535 -> 525,
         so every downstream `net` was computed against a 2-shot-old base and
         giveback armed on peaks that did not exist). */
      var gameOnly = String(S.gameKey || '?');
      var key = gameOnly;
      var prevShots = S._resetShotsAt;
      var shotsBack = prevShots != null && (S.myShots || 0) < prevShots - 2;
      /* Same game, and the shot counter has NOT gone backwards: this is the
         SAME visit. Return without touching any session counter. */
      if (S._tableKey === key && !shotsBack) {
        S._resetShotsAt = S.myShots;
        return;
      }
      S._resetShotsAt = S.myShots;
      if (S._tableKey) flushTableOutcome('navigate');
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
      S.sessionStartBal = null;
      S.killAgg = null;
      S.trendLog = [];
      S._lastLeaveReason = '';
      S._earlyRead = null;
      S.ratchetHigh = null;
      S.ratchetArmHigh = null;
      S._ratchet = null;
      S._firePattern = null;
      S._tierChoice = null;
      S._affordTier = null;
      TIER.me = {};
      TIER.tbl = {};      S._betWriteAt = 0;
      S._betWriteTier = null;
      S._betSugMem = null;
      /* the pooled baseline is derived from TIER.me, so it must not survive a
         new table or the gate would compare against the previous table's RTP */
      _paybackBaseline = null;
      S._tierRecentLog = [];
      S.betLive = {};
      S.entVal = {};
      S.entValMeta = {};
      S.coachRingTarget = null;
      S.lastShotAt = 0;
      S.intervals = [];
      S.liveKills = [];
      S.liveShots = [];
      S.phaseStart = Date.now();
      S.t0 = Date.now();
      S._leaveSentAt = 0;
      S._leaveRetries = 0;
      S._pilotLockSpend = {};
      S._fishSpend = {};
      S._pilotLockFails = {};
      S.shotGeomLog = [];
      S.geomSessionAgg = null;
      S.geomByBetAgg = {};
      S._geomByShot = {};
      S._pilotPendingGeom = null;
      S._pilotLastShootPack = null;
    } catch (e) {}
  }

  /* Local seat for UI + wire gating: GameCfg / PlayerMgr, not stale wire lock. */
  function localPlayId() {
    var a = authSeat();
    if (a !== null) return a;
    var pm = seatFromPlayerMgr();
    if (pm != null) return pm;
    try {
      var lg = w.GameCfg && w.GameCfg.login;
      if (lg && lg.playId != null && lg.seatID != null &&
          +lg.playId === (+lg.seatID + 1)) {
        return +lg.playId;
      }
    } catch (eL) {}
    if (S._wirePlayId != null) return S._wirePlayId;
    if (S.mySeat != null) return S.mySeat;
    return null;
  }

  function mySeatId() {
    if (S._seatLocked && S._wirePlayId != null) return S._wirePlayId;
    var loc = localPlayId();
    if (loc != null) return loc;
    if (S._wirePlayId != null) return S._wirePlayId;
    if (S._seatCalibrated && S.mySeat != null) return S.mySeat;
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

  function ensurePilotSeatFromCfg() {
    if (S._seatLocked) return;
    var auth = authSeat();
    if (auth != null) {
      lockMySeat(auth, 'cfg-seat');
      return;
    }
    try {
      var lg = w.GameCfg && w.GameCfg.login;
      if (lg && lg.playId != null) lockMySeat(+lg.playId, 'cfg-play');
    } catch (eC) {}
  }

  function isMyPlayId(playId) {
    if (playId === undefined || playId === null) return false;
    var pid = +playId;
    var me = localPlayId();
    if (me !== null && +pid === +me) return true;
    var auth = authSeat();
    if (auth !== null && +pid === +auth) return true;
    if (S._wirePlayId != null && +pid === +S._wirePlayId) return true;
    try {
      var lg = w.GameCfg && w.GameCfg.login;
      if (lg && lg.playId != null && +pid === +lg.playId) return true;
    } catch (eM) {}
    return false;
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
    else if (S._wirePlayId !== pid) { /* locked to another seat - keep lock */ }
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
      try { reconcileSeatLock(p); } catch (eRc) {}
      return;
    }
    captureMyPlayIdFromCfg(p);
    if (S._wirePlayId != null) {
      S.mySeat = S._wirePlayId;
      return;
    }
    calibrateSeatFromCredit(p);
    if (S._seatCalibrated) return;
    var a = authSeat();
    if (a !== null) S.mySeat = a;
  }

  function captureMyPlayIdFromCfg(p) {
    if (S._seatLocked) return;
  if (!p) p = panels();
    try {
      var lg = w.GameCfg && w.GameCfg.login;
      var auth = authSeat();
      var pmS = seatFromPlayerMgr();
      var ui = p ? ownSeatHint(p) : null;
      if (auth != null) {
        S.mySeat = auth;
        if (!S._wirePlayId) S._wirePlayId = auth;
        S._seatSource = 'cfg-seatID';
        S._seatCalibrated = true;
        return;
      }
      if (pmS != null) {
        S.mySeat = pmS;
        if (!S._wirePlayId) S._wirePlayId = pmS;
        S._seatSource = 'playerMgr';
        S._seatCalibrated = true;
        return;
      }
      if (ui != null) {
        S.mySeat = +ui;
        S._seatSource = 'ui-pos';
        return;
      }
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

  /* myDeaths was declared, reset and published but NEVER incremented, so it read
     0 in all 8,489 stored checkpoints. A slot death is the seat base dropping to
     zero while we still had credits; derive it from the balance path rather than
     inventing a new wire route. */
  function noteSeatDeathCheck() {
    var c = walletCentsSnap();
    if (c == null) return;
    if (S._lastDeathCheckC != null && S._lastDeathCheckC > 0 && c === 0 && S.myShots > 0) {
      S.myDeaths = (S.myDeaths || 0) + 1;
    }
    S._lastDeathCheckC = c;
  }

  function noteMyShot(betVal) {
    var now = Date.now();
    if (S.lastShotAt && now - S.lastShotAt < 35) return;
    var b = stakeFromWireValue(betVal);
    bumpBetStake(b, 'shots', 1);
    S.myShots++;
    S.shots = S.myShots;
    S.sinceKill++;
    S.liveShots.push(now);    if (S.lastShotAt) S.intervals.push(now - S.lastShotAt);
    if (S.intervals.length > 40) S.intervals.shift();
    S.lastShotAt = now;
    S.lastWireBet = b;
    /* The wire is the authority for what we actually staked. Without this the
       HUD (and the cold-streak call) kept a stale bet whenever GameCfg had no
       betIndex, which is why it read "dry 0/120 @1" while playing at 10. */
    if (b > 0 && b !== S.bet) {
      S._betChangeAt = Date.now();
      S.bet = b;
      if (S._betSugMem) {
        S._betSugMem.sug = normBet(b);
        S._betSugMem.t = Date.now();
      }
    }
    tierBump('me', b, b, 0);
    var cost = +betVal;
    if (cost > 0) S.spentSession += cost;
    var geom = null;
    if (S._pilotPendingGeom && now - S._pilotPendingGeom.at < 900) {
      geom = S._pilotPendingGeom.geom;
    }
    S._pilotPendingGeom = null;
    if (!geom) {
      var pl = pilotMyPlayer();
      if (pl) geom = packShotGeometry(pl, S._pilotLastShootPack);
    }
    if (geom) recordShotGeometryRow(b, geom);
  }

  function noteKill(playId, betVal, dt) {
    var b = stakeFromWireValue(betVal || S.bet);
    bumpBetStake(b, 'kills', 1);
    S.liveTableKills.push(Date.now());
    if (!isMyPlayId(playId)) return;
    S.lastWireKillAt = Date.now();
    var gap = S.myShots - S.lastKillShot;
    /* Carry the payout and fish ids on the kill row itself. Before this the row
       was {t,bet,gap,shot,type} only, so a big win could be spotted in the
       money delta but never traced back to the fish or the route that paid it. */
    var _fishes = (dt && dt.fishes) || [];
    var _fids = [], _fvals = [];
    for (var _i = 0; _i < _fishes.length && _i < 6; _i++) {
      _fids.push(String(_fishes[_i] && _fishes[_i].id != null ? _fishes[_i].id : '?'));
      _fvals.push(_fishes[_i] && _fishes[_i].v != null ? +_fishes[_i].v : null);
    }
    var payC = dt && typeof dt.addC === 'number' ? Math.round(dt.addC) : 0;
    var fishKey = _fids.join(',');
    /* The kill echo is already filtered by killPayAcked() for the money side; keep
       killSeries consistent with it so kills/shot and pay/kill stop being ~2x. */
    var _dk = fishKey + '|' + payC;
    var _nowK = Date.now();
    if (!S._killDedupe) S._killDedupe = {};
    var _prevK = S._killDedupe[_dk];
    if (_prevK && (_nowK - _prevK.t) < 1200 && Math.abs(S.myShots - _prevK.shot) <= 3) return;
    S._killDedupe[_dk] = { t: _nowK, shot: S.myShots };
    var _dkKeys = Object.keys(S._killDedupe);
    if (_dkKeys.length > 160) {
      for (var _di = 0; _di < _dkKeys.length - 160; _di++) delete S._killDedupe[_dkKeys[_di]];
    }
    var killRow = {
      t: Date.now() - S.t0, bet: b, gap: gap, shot: S.myShots, type: 'wire37',
      r: dt && dt.route != null ? +dt.route : 37,
      pay: payC,
      fish: fishKey,
      v: _fvals.join(','),
      school: killIsSchool(dt)
    };
    var gKill = S._geomByShot[S.myShots];
    if (gKill) {
      if (gKill.ang != null) killRow.ang = gKill.ang;
      if (gKill.ab != null) killRow.ab = gKill.ab;
      if (gKill.nx != null) killRow.nx = gKill.nx;
      if (gKill.ny != null) killRow.ny = gKill.ny;
      if (gKill.q) killRow.q = gKill.q;
      if (gKill.tag) killRow.tgt = gKill.tag;
      if (gKill.mx != null) { killRow.mx = gKill.mx; killRow.my = gKill.my; }
      if (gKill.mcb != null) killRow.mcb = gKill.mcb;
      if (gKill.rng != null) { killRow.rng = gKill.rng; killRow.rb = gKill.rb; }
      bumpGeomSessionAgg(gKill, 'kill', payC, b);
      /* Stamp the payoff back onto the shot row so a live EV-by-tier-by-tag
         can be computed from shotGeomLog alone, without re-joining killSeries
         (whose shot rows get evicted from the 400-shot window). */
      markShotPay(S.myShots, payC);
    }
    S.killSeries.push(killRow);
    /* Rolling totals that survive the 400-row tail trim.

       `killSeries` drops its oldest row past 400, so on a 2,000-shot session
       the early history is gone before the final is written and every
       gap/payback analysis after that point is computed on a truncated window.
       These aggregates are O(1) and never lose data. */
    var agg = S.killAgg || (S.killAgg = {
      n: 0, paid: 0, zero: 0, paySum: 0, betSum: 0,
      byBet: {}, byGapBucket: {}, byPayBucket: {}
    });
    agg.n++;
    agg.paySum += (+killRow.pay || 0);
    agg.betSum += (+killRow.bet || 0);
    if (+killRow.pay > 0) agg.paid++; else agg.zero++;
    var ab = agg.byBet[b] || (agg.byBet[b] = { n: 0, pay: 0, zero: 0 });
    ab.n++;
    ab.pay += (+killRow.pay || 0);
    if (!(+killRow.pay > 0)) ab.zero++;
    var gbA = gap <= 5 ? gap : (gap <= 20 ? '6-20' : (gap <= 60 ? '21-60' : '60+'));
    var gA = agg.byGapBucket[gbA] || (agg.byGapBucket[gbA] = { n: 0, pay: 0 });
    gA.n++;
    gA.pay += (+killRow.pay || 0);
    if (S.killSeries.length > 400) S.killSeries.shift();
    var gb = gap <= 5 ? gap : (gap <= 20 ? '6-20' : (gap <= 60 ? '21-60' : '60+'));
    S.gapHist[gb] = (S.gapHist[gb] || 0) + 1;
    S.betHist[b] = (S.betHist[b] || 0) + 1;
    S.lastKillShot = S.myShots;
    S.kills++;
    if (pilotEnabled()) {
      var prevKillAt = S._pilotLastKillAt;
      var nowK = Date.now();
      /* Track consecutive kills inside one cluster: a run of kills signals a
         paying stretch, which raises confidence for cluster-aware firing. */
      if (prevKillAt && nowK - prevKillAt < 9000) {
        S._killClusterRun = (S._killClusterRun || 0) + 1;
      } else {
        S._killClusterRun = 1;
      }
      S._pilotLastKillAt = nowK;
      S.pilotBurst = 0;
      S.pilotLockedId = null;
      S._pilotLockSpend = {};
    }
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
        /* Keep ONE definition of S.balance: total spendable (credit + store).

           This path used to write credit-only while syncHudBalance() wrote
           credit + store, so the two fought on every tick and S.balance
           alternated between the two. sessionWalletNet() is derived from it, so
           `net` flipped between -1388 and -8230 on adjacent samples and
           policyInCrisis() toggled 0/1 every few seconds. */
        var store = (typeof dt.store === 'number') ? dt.store : 0;
        var wire = wireCreditToPanelCents(dt.c, null);
        if (wire == null) return;
        var panel = readBal(false);
        var creditC = wire;
        if (panel != null && !panelBalanceLooksLikeStake(panel) &&
            creditMatchCents(dt.c, Math.round(+panel * 100))) {
          creditC = Math.round(+panel * 100);
        }
        S.balCredit = creditC;
        S.balStore = store;
        S.balance = creditC + store;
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

  /* route 47 carries ABSOLUTE per-seat numbers, not just a delta:
   *   c     = that seat's playable credit in this table
   *   store = that seat's stash (moved in/out with the store UI)
   *   val   = per-frame animation delta (send cost / payout) for that seat
   * From h5/baseScript.js: syncAdjustCredit -> setCredit({c,s}) and
   * getSyncData() -> {c,s}; in the Double model the board shows c + s.
   * The player's money at this table is therefore c + store, and a store
   * take-out moves value from `store` into `c` WITHOUT being a win.
   * Measured: {c:503, store:910} -> {c:501, ...} -> {c:1409, store:0}
   * = +908 credit for -910 store, i.e. a transfer, not a payout. */
  function storeOf(dt) {
    return (typeof dt.store === 'number') ? dt.store : 0;
  }

  function handleRoute47(dt) {
    if (dt.playId === undefined) return;
    var seat = +dt.playId;
    if (typeof dt.c !== 'number') return;
    var prev = S.lastCBySeat[seat];
    var prevStore = S.wireStoreBySeat[seat];
    var store = storeOf(dt);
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
        else {
          S.tableShots++;
          var peerStake = stakeFromWireValue(shotCost);
          tierBump('tbl', peerStake, peerStake, 0);
        }
        seatBump(seat, shotCost, 0);
      }
      /* Decompose the credit change on the SUM (c + store), because a store
         take-out is a transfer between the two fields, not a win:
           503 + 910 = 1411  ->  1409 + 0 = 1409   (delta -2 = the shot)
         `val` is only the animation delta, so the payout left after paying for
         the shot is dTotal + shotCost. */
      var dC = dt.c - prev;
      var dS = (prevStore === undefined || prevStore === null) ? 0 : (store - prevStore);
      var dTotal = dC + dS;
      var extra = dTotal + shotCost;
      /* Keep route-47 as the attribution ledger (payLog) but stop it driving the
         session total: the same cents also arrive on route 51 and in route-37
         addC, and stacking all three is what made paidSession report +19.46 on a
         session that actually lost 4.68. paidSession is now re-derived from the
         wallet, so the tier split is scaled to it instead of drifting away. */
      if (extra > 0) {
        S.wireTablePaid += extra;
        if (isMyPlayId(seat)) notePay('47', extra, dt);
      }
    }
    S.lastCBySeat[seat] = dt.c;
    S.wireStoreBySeat[seat] = store;
    if (isMyPlayId(seat) && !S._seatLocked) lockMySeat(seat, '47-seat');
    var panel47 = readBal(false);
    if (panel47 != null && !panelBalanceLooksLikeStake(panel47) &&
        creditMatchCents(dt.c, Math.round(panel47 * 100))) {
      lockMySeat(seat, '47-credit');
      absorbBalance(dt);
    } else if (isMyPlayId(seat)) absorbBalance(dt);
  }

  /* One row per payout, carrying the route and (when the wire sent one) the
     fish that produced it. Capped and slimmed like killSeries so payloads stay
     bounded on a long session. */
  function notePay(route, amount, dt) {
    if (!(amount > 0)) return;
    var fishes = (dt && dt.fishes) || [];
    var ids = [];
    for (var i = 0; i < fishes.length && i < 6; i++) {
      var f = fishes[i] || {};
      ids.push(String(f.id != null ? f.id : '?'));
    }
    S.payLog.push({
      t: Date.now() - S.t0,
      r: route,
      a: Math.round(amount),
      shot: S.myShots,
      bet: S.bet,
      fish: ids.join(','),
      school: !!(dt && killIsSchool(dt))
    });
    if (S.payLog.length > 300) S.payLog.shift();
  }

  /* A kill echo arrives twice (kill route, then again with the following shot).
     Key on fish ids + payout gated by BOTH a short time window and shot distance:
     the echo reuses the same shot number, while the same fish genuinely dying
     again many shots later must still count. */
  function killPayAcked(dt, payC) {
    var fishes = (dt && dt.fishes) || [];
    var ids = [];
    for (var i = 0; i < fishes.length && i < 6; i++) {
      ids.push(String(fishes[i] && fishes[i].id != null ? fishes[i].id : '?'));
    }
    var key = ids.join(',') + '|' + payC;
    var now = Date.now();
    if (!S._killAck) S._killAck = {};
    var last = S._killAck[key];
    if (last && (now - last.t) < 1200 && Math.abs(S.myShots - last.shot) <= 3) return true;
    S._killAck[key] = { t: now, shot: S.myShots };
    var keys = Object.keys(S._killAck);
    if (keys.length > 160) {
      for (var j = 0; j < keys.length - 160; j++) delete S._killAck[keys[j]];
    }
    return false;
  }

  function handleKillRoute(dt) {
    if (!dt.fishes || !dt.fishes.length) return;
    S.tableKills++;
    S.wireTableKills++;
    S.liveTableKills.push(Date.now());
    noteWireFishDeath(dt);
    /* Shoal kills are the only positive-EV shots in the table: one bullet takes
       the whole school (7.30 worth/bullet vs 0.549 solo). Count them so the
       ticker can say so from real data rather than a hardcoded hint. */
    if (killIsSchool(dt)) {
      S.schoolKills = (S.schoolKills || 0) + 1;
      S.lastSchoolAt = Date.now();
    }
    if (typeof dt.addC === 'number' && dt.addC > 0) {
      S.wireTablePaid += dt.addC;
      var _tb = normBet(dt.value || S.bet);
      if (isMyPlayId(dt.playId)) {
        /* Attribution only - paidSession is derived from the wallet. */
        if (!killPayAcked(dt, Math.round(dt.addC))) {
          S.paidKill += dt.addC;
          S.lastKillPay = dt.addC;
          S.lastKillPayAt = Date.now();
          tierBump('me', _tb, 0, dt.addC);
          tierBump('tbl', _tb, 0, dt.addC);
          seatBump(dt.playId, 0, dt.addC);
        }
      } else {
        tierBump('tbl', _tb, 0, dt.addC);
        seatBump(dt.playId, 0, dt.addC);
      }
    }
    noteKill(dt.playId, dt.value, dt);
    rememberKillWorth(dt);
    if (isMyPlayId(dt.playId)) {
      S.lastKillTip = formatKillTip(dt);
      S.lastKillTipAt = Date.now();
    }
  }

  /* Route 51 re-syncs the seat wallet without a shot delta. A positive jump
     here is a payout the kill route did not describe (jackpot / bonus credit),
     so log it as its own attribution row instead of letting it fall through
     absorbBalance and vanish from the payout history. */
  function handleRoute51(dt) {
    if (dt.playId !== undefined && !isMyPlayId(dt.playId)) return;
    if (typeof dt.c !== 'number') return;
    var seat = dt.playId !== undefined ? +dt.playId : S.mySeat;
    var prev = S.lastCBySeat[seat];
    if (prev !== undefined && prev !== null) {
      var delta = dt.c - prev;
      if (delta > 0) {
        S.wireTablePaid += delta;
        notePay('51', delta, dt);
      }
    }
    S.lastCBySeat[seat] = dt.c;
    absorbBalance(dt);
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

  function onWirePayload(dt) {
    if (!dt || dt.route === undefined) return;
    var r = +dt.route;
    if (r === 33 || r === 34) {
      captureGameMeta(dt);
      handleRoute33(dt);
    }
    if ((r === 37 || r === 38) && dt.fishes && dt.fishes.length) {
      handleKillRoute(dt);
      return;
    }
    if (r === 47) {
      handleRoute47(dt);
      return;
    }
    if (r === 51) {
      handleRoute51(dt);
      return;
    }
    if (r === 54) {
      handleRoute54(dt);
      return;
    }
    if (r === 52 && dt.id !== undefined) {
      /* Record spawn meta (value, fishId, ctrlKind) for rings + shoal aim.
         tiger/record_*.txt: ev is a ranking hint; ctrlKind 104/108/109 = shoal. */
      rememberRoute52Spawn(dt);
      if (typeof dt.value === 'number' && isTailWorth(dt.value)) S.tailSpawnN += 2;
      if (dt.fishId != null) {
        var pv52 = priorWorth(dt.fishId);
        if (pv52 != null && isTailWorth(pv52)) S.tailSpawnN += 2;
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

  /* Every inbound frame used to be processed up to three times: once from the
     JSON.parse hook, and again from the WebSocket message listener (which
     already has the parsed object). route 52 alone is ~1000 spawns per table
     entry, so this was pure duplicated work on the Cocos JS thread.
     Tag the object so each parsed payload is handled exactly once. */
  function onWireOnce(dt) {
    if (!dt || typeof dt !== 'object') return;
    if (dt.__orionSeen) return;
    try { dt.__orionSeen = 1; } catch (e) {}
    onWirePayload(dt);
  }

  function hookJsonParseOn(win) {
    if (!win) return;
    if (win.__orionParseHook) return;
    var orig = win.JSON && win.JSON.parse ? win.JSON.parse : null;
    if (!orig) return;
    var patched = function (s) {
      var o = orig.apply(this, arguments);
      /* Reject non-game JSON before doing any work. The page parses asset
         manifests, scene data and config too, and this hook is on the hot path
         of every parse in the WebView. */
      try {
        if (o && typeof o === 'object') {
          var r = o.route;
          if (typeof r === 'number') onWireOnce(o);
          else if (o.data && typeof o.data.route === 'number') onWireOnce(o.data);
        }
      } catch (e) {}
      return o;
    };
    try { win.JSON.parse = patched; } catch (e) { try { JSON.parse = patched; } catch (e2) {} }
    win.__orionParseHook = true;
  }

  function hookJsonParse() {
    try { bindGameWin(); } catch (eB) {}
    hookJsonParseOn(SHELL_W);
    var gw = findGameWin();
    if (gw && gw !== SHELL_W) hookJsonParseOn(gw);
  }

  function patchWsProtoOn(win) {
    if (!win || win.__orionWsProto) return;
    var N = win.WebSocket;
    if (!N || !N.prototype) return;
    var orig = N.prototype.send;
    if (!orig || orig.__orionPatch) return;
    function patchedSend(data) {
      try { onWsSendData(data); } catch (e) {}
      return orig.apply(this, arguments);
    }
    patchedSend.__orionPatch = true;
    N.prototype.send = patchedSend;
    win.__orionWsProto = true;
  }

  function patchWsProto() {
    try { bindGameWin(); } catch (eB) {}
    patchWsProtoOn(SHELL_W);
    var gw = findGameWin();
    if (gw && gw !== SHELL_W) patchWsProtoOn(gw);
  }

  function wrapWSOn(win) {
    if (!win || win.__v8ws) return;
    var N = win.WebSocket;
    if (!N) return;
    function Wrap(u, p) {
      var s = (p === undefined) ? new N(u) : new N(u, p);
      try {
        s.addEventListener('message', function (ev) {
          if (typeof ev.data !== 'string') return;
          var j;
          try { j = JSON.parse(ev.data); } catch (e) { return; }
          var dt = j && j.data;
          if (dt) onWireOnce(dt);
          else if (j) onWireOnce(j);
        });
      } catch (e3) {}
      return s;
    }
    Wrap.prototype = N.prototype;
    Wrap.CONNECTING = 0;
    Wrap.OPEN = 1;
    Wrap.CLOSING = 2;
    Wrap.CLOSED = 3;
    try { win.WebSocket = Wrap; win.__v8ws = true; } catch (e4) {}
  }

  function ensureCoachRuntime() {
    try { bindGameWin(); } catch (eB) {}
    var gw = findGameWin();
    if (gw) hookJsonParseOn(gw);
    hookJsonParseOn(SHELL_W);
    patchWsProtoOn(SHELL_W);
    if (gw) patchWsProtoOn(gw);
    if (gw) wrapWSOn(gw);
    else wrapWSOn(SHELL_W);
    d = SHELL_D;
    if (!S.started && (tableInGame() || panels())) {
      try { start(); } catch (eS) {}
    }
  }

  function el(id, css) {
    var e = d.getElementById(id); if (e) return e;
    e = d.createElement('div'); e.id = id; e.style.cssText = css;
    d.body.appendChild(e); return e;
  }

  function cocosChildByNames(parent, names) {
    if (!parent || !names) return null;
    for (var i = 0; i < names.length; i++) {
      try {
        var c = parent.getChildByName(names[i]);
        if (c) return c;
      } catch (e0) {}
    }
    return null;
  }

  function discoverSwimContainer(fishPanel) {
    if (!fishPanel) return null;
    if (S._swimBoxNode && S._swimBoxNode.parent) return S._swimBoxNode;
    var wx = cocosChildByNames(fishPanel, ['worldXY', 'world', 'WorldXY', 'worldxy']);
    if (wx) {
      var lv = cocosChildByNames(wx, ['level', 'Level', 'fishLevel']);
      if (lv) {
        var swim = cocosChildByNames(lv, ['swim2', 'swim', 'swim1', 'Swim2', 'fishSwim']);
        if (swim) { S._swimBoxNode = swim; return swim; }
      }
    }
    var queue = [{ n: fishPanel, d: 0 }];
    while (queue.length) {
      var item = queue.shift();
      var node = item.n;
      if (!node || item.d > 10) continue;
      var ch = node.children || [];
      var fishy = 0;
      for (var ci = 0; ci < ch.length && ci < 48; ci++) {
        if (ch[ci].active === false) continue;
        var t = String(ch[ci].name || '').split('_')[0];
        if (/^[0-9]+$/.test(t)) fishy++;
      }
      if (fishy >= 3) {
        S._swimBoxNode = node;
        return node;
      }
      for (var ji = 0; ji < ch.length; ji++) queue.push({ n: ch[ji], d: item.d + 1 });
    }
    return null;
  }

  function cocosFindMainPanel(scene) {
    var found = null;
    cocosWalk(scene, function (n) {
      if (found) return;
      var nm = String(n.name || '');
      if (/common_mainPanel|mainPanel|MainPanel|gamePanel|GamePanel/i.test(nm)) {
        found = n;
      }
    }, 0);
    return found;
  }

  function panels() {
    try {
      try { bindGameWin(); } catch (eBg) {}
      var c = w.cc; if (!c || !c.director) return null;
      var sc = c.director.getScene(); if (!sc) return null;
      var cv = cocosChildByNames(sc, ['Canvas', 'canvas', 'UICanvas']);
      if (!cv) {
        cocosWalk(sc, function (n) {
          if (cv) return;
          var nm = String(n.name || '');
          if (/^Canvas$/i.test(nm)) cv = n;
        }, 0);
      }
      if (!cv) return null;
      var mp = cocosChildByNames(cv, [
        'common_mainPanel', 'mainPanel', 'MainPanel', 'gamePanel', 'GamePanel'
      ]);
      if (!mp) mp = cocosFindMainPanel(sc);
      return mp ? { cc: c, cv: cv, mp: mp } : null;
    } catch (e) { return null; }
  }

  function box(p) {
    if (!p || !p.mp) return null;
    var g = cocosChildByNames(p.mp, ['game', 'Game', 'gameLayer', 'GameLayer', 'fishGame']);
    if (!g) {
      cocosWalk(p.mp, function (n, depth) {
        if (g || depth > 6) return;
        var nm = String(n.name || '');
        if (/^game$/i.test(nm) || /gameLayer/i.test(nm)) g = n;
      }, 0);
    }
    if (!g) return null;
    var fp = cocosChildByNames(g, ['fishPanel', 'FishPanel', 'fish_layer', 'Fish_Layer']);
    if (!fp && p.mp) {
      fp = cocosChildByNames(p.mp, ['fishPanel', 'FishPanel', 'fish_layer', 'Fish_Layer']);
    }
    if (!fp) return null;
    return discoverSwimContainer(fp);
  }

  function fishListFromMgr() {
    try {
      var fm = w.FishMgr;
      if (!fm || !fm._activeFishes || !fm._activeFishes.length) return [];
      var o = [];
      var list = fm._activeFishes;
      for (var i = 0; i < list.length; i++) {
        var af = list[i];
        if (!af || !af.node) continue;
        try { if (af.node.active === false || af.node.activeInHierarchy === false) continue; } catch (eA) {}
        var t = '';
        try {
          if (af.fishId != null) t = String(af.fishId);
          else if (af.type != null) t = String(af.type);
          else if (af.kind != null) t = String(af.kind);
        } catch (eT) {}
        t = t.split('_')[0];
        if (!/^[0-9]+$/.test(t) && af.syncID != null) t = String(af.syncID).split('_')[0];
        if (!/^[0-9]+$/.test(t)) continue;
        var id = af.syncID != null ? String(af.syncID) : String(af.node.name || t);
        o.push({ type: t, id: id, node: af.node });
      }
      return o;
    } catch (e) { return []; }
  }

  function tableSeatedSignals(p) {
    if (!p) return false;
    if (box(p)) return true;
    try {
      if (pilotMyPlayer()) return true;
    } catch (eP) {}
    try {
      var fm = w.FishMgr;
      if (fm && fm._activeFishes && fm._activeFishes.length >= 2) return true;
    } catch (eF) {}
    try {
      var lg = w.GameCfg && w.GameCfg.login;
      if (lg && lg.seatID != null && lg.seatID !== '') {
        var game = p.mp.getChildByName && p.mp.getChildByName('game');
        if (game && game.activeInHierarchy !== false) return true;
      }
    } catch (eG) {}
    try {
      if (fishListFromMgr().length >= 3) return true;
    } catch (eL) {}
    return false;
  }

  function coachSceneDiag() {
    var gw = findGameWin();
    var p = panels();
    var b = p ? box(p) : null;
    var fishN = 0;
    if (p && b) {
      try { fishN = fishList(p).length; } catch (eF) {
        try { fishN = b.children ? b.children.length : 0; } catch (eF2) {}
      }
    }
    var pm = null;
    try { pm = pilotMyPlayer(); } catch (eP) {}
    return {
      href: (w.location && w.location.href) ? String(w.location.href).slice(0, 200) : '',
      gameKey: S.gameKey,
      tableKey: tableKeyFromUrl(),
      boundIframe: !!(gw && gw !== window),
      hasCc: !!(w.cc && w.cc.director),
      panels: !!p,
      swimBox: !!b,
      fishN: fishN,
      player: !!pm,
      weapon: !!(pm && pm.weapon),
      started: !!S.started,
      masterOn: coachMasterOn(),
      coachVersion: COACH_VERSION
    };
  }
  /* Route 52 uses numeric id; Cocos nodes are often "3001" or "3001_extra". */
  function fishEntityKey(id) {
    if (id == null) return '';
    return String(id).split('_')[0];
  }

  function entValForFish(fo) {
    if (!fo) return null;
    var k = fishEntityKey(fo.id);
    if (k && S.entVal[k] != null) return S.entVal[k];
    return S.entVal[String(fo.id)];
  }

  function aimTagForTarget(it) {
    if (!it) return { short: 'WAIT', long: 'No good target — tap slower until a fish is highlighted' };
    if (it.c === 'cold' || it.ev === 5) {
      return { short: 'SKIP', long: 'Do not shoot — this one rarely pays (trap/cold)' };
    }
    if (it.c === 'tail') {
      return { short: 'BOSS', long: 'Big prize fish — SHOOT (gold ring)' };
    }
    if (it.ev === 10) {
      return { short: 'SHOOT', long: 'SHOOT this fish — sweet spawn (green ring)' };
    }
    if (it.c === 'hot') {
      return { short: 'SHOOT', long: 'SHOOT — hot fish (green ring)' };
    }
    return { short: 'OK', long: 'OK to shoot — follow the ring' };
  }

  function pickShootTarget(ranked, act) {
    return pilotPickShootTarget(ranked, act);
  }

  /* Walk rank list until a fish is not SKIP/trap/cold — do not stop on #1 SKIP.
   *
   * BOSS preference is now GATED ON MEASURED EV. Scoring the captured geometry
   * showed BOSS hits ~35% less often than OK (0.150 vs 0.243 kill rate) but pays
   * more per kill, so BOSS is only worth preferring when its measured
   * units-per-shot at the current tier beats OK's. Until both buckets have
   * EV_MIN_TAG_N shots the gate stays open (legacy behaviour) rather than
   * silently falling through to a thin bucket. */
  var EV_MIN_TAG_N = 20;
  function bossWorthIt() {
    try {
      var ev = evByTagTier();
      var bet = normBet(S.bet);
      var b = ev.byTagTier['BOSS|' + bet];
      var o = ev.byTagTier['OK|' + bet];
      if (!b || !o) return true;                       /* no split yet */
      if (b.n < EV_MIN_TAG_N || o.n < EV_MIN_TAG_N) return true;
      var eb = b.pay / b.n, eo = o.pay / o.n;
      return eb >= eo;
    } catch (e) { return true; }
  }

  function pilotPickShootTarget(ranked, act) {
    if (!ranked || !ranked.length) return null;
    act = act || null;
    var trapHeavy = act && act.trapHeavy;
    var stake = pilotFireStake();
    var micro = stake <= 2;
    if (micro) trapHeavy = false;
    var bossOk = bossWorthIt();
    var bossSeen = null;
    for (var i = 0; i < ranked.length; i++) {
      var r = ranked[i];
      if (r.c === 'cold' || r.ev === 5) continue;
      var tg = aimTagForTarget(r).short;
      if (tg === 'SKIP') continue;
      if (trapHeavy && r.ev !== 10 && r.c !== 'hot' && r.c !== 'tail') continue;
      if (micro && r.ev === 25 && normBet(stake) < 5) continue;
      /* BOSS is a high-value/low-hit-rate target: keep the first one as a
         fallback and only take it now if the measured EV says it pays. */
      if (tg === 'BOSS' && !bossOk) {
        if (!bossSeen) bossSeen = r;
        continue;
      }
      return r;
    }
    if (bossSeen) return bossSeen;
    for (var j = 0; j < ranked.length; j++) {
      var r2 = ranked[j];
      if (r2.ev === 5 || r2.c === 'cold') continue;
      if (aimTagForTarget(r2).short === 'SKIP') continue;
      return r2;
    }
    if (trapHeavy) return null;
    for (var k = 0; k < ranked.length; k++) {
      if (aimTagForTarget(ranked[k]).short !== 'SKIP') return ranked[k];
    }
    return null;
  }

  function pickSkipTarget(ranked) {
    for (var i = 0; i < ranked.length; i++) {
      var r = ranked[i];
      if (r.c === 'cold' || r.ev === 5) return r;
    }
    return null;
  }

  /* ---- unified coachAction: HUD + pilot share one policy ------------------- */
  function policySettings() {
    var st = coachSettingsLoad();
    var tun = S.remotePolicyTuning || {};
    var leave = tun.leaveMinConfidence != null ? +tun.leaveMinConfidence : (+st.leaveMinConfidence || 0.58);
    var probeSh = tun.probeMinShots != null ? +tun.probeMinShots : (+st.probeMinShots || 35);
    return {
      probeMinMs: Math.max(90000, +st.tableProbeMinMs || 240000),
      probeMinShots: Math.max(15, probeSh),
      leaveMinConf: Math.max(0.25, Math.min(0.95, leave)),
      sessionMaxLoss: Math.max(0, +st.sessionMaxLoss || 0),
      sessionStopProfit: Math.max(0, +st.sessionStopProfit || 0),
      pilotObserve: !!st.pilotObserve,
      pilotBetMatch: st.pilotBetMatch !== false,
      policyMode: st.policyMode || 'balanced'
    };
  }

  function effectiveProbeMinMs() {
    var ps = policySettings();
    var ms = ps.probeMinMs;
    refreshBossId();
    var bh = bossHintFor(S.bossId);
    if (bh && bh.probe_scale) ms = Math.round(ms * (+bh.probe_scale));
    return Math.max(60000, ms);
  }

  function effectiveLeaveMinConf() {
    var ps = policySettings();
    var c = ps.leaveMinConf;
    refreshBossId();
    var bh = bossHintFor(S.bossId);
    if (bh && bh.leave_conf_delta) c += (+bh.leave_conf_delta);
    return Math.max(0.25, Math.min(0.92, c));
  }

  function effectiveProbeMinShots() {
    var ps = policySettings();
    var n = ps.probeMinShots;
    refreshBossId();
    var bh = bossHintFor(S.bossId);
    if (bh && bh.tier === 'weak') n = Math.max(20, Math.round(n * 1.12));
    if (bh && bh.tier === 'strong') n = Math.max(18, Math.round(n * 0.92));
    return n;
  }

  function policyInProbe() {
    var dwell = Date.now() - S.phaseStart;
    /* Probe is a settling period, not a stake reset. Once a higher tier has
       demonstrated it pays better at this table, stop treating the session as
       unproven - otherwise every table entry (or phase reset) walked a 300c
       stake back down to the bankroll floor to "re-probe" a tier already known. */
    if (dominantHigherTier()) return false;
    if (dwell < effectiveProbeMinMs()) return true;
    if (S.myShots < effectiveProbeMinShots()) return true;
    var me = tierRtp('me');
    if ((me.spent || 0) < 18 && S.myShots < effectiveProbeMinShots() + 25) return true;
    return false;
  }

  /* Confidence used to be a hand-tuned counter (0.22 + thresholds) that was never
     checked against whether its calls were right. Now the base evidence term is
     scaled by the measured hit rate of the advice this session has already made,
     so a coach whose calls keep failing reports low confidence and behaves more
     conservatively instead of asserting. */
  function policyConfidence() {
    var conf = 0.22;
    var me = tierRtp('me');
    if ((me.spent || 0) >= 35) conf += 0.22;
    if ((me.spent || 0) >= 90) conf += 0.14;
    if (S.myShots >= 45) conf += 0.18;
    if (S.myShots >= 90) conf += 0.1;
    var h = histStrength();
    if (h.sess >= 4) conf += 0.06;
    if (REMOTE_HINTS && REMOTE_HINTS.sessionCount >= 8) conf += 0.08;
    if (S.remoteDryLimit) conf += 0.05;
    mergeLocalAdviceEffect();
    var eff = S.adviceEffectBlend || {};
    if (eff.leave_helped_rate != null) {
      conf += Math.min(0.12, (+eff.leave_helped_rate) * 0.12);
    }
    if (eff.reduce_helped_rate != null && eff.reduce_helped_rate < 0.32) {
      conf -= 0.04;
    }
    var cal = adviceCalibration();
    if (cal && cal.n >= 6) {
      /* Two-sided: good calls earn a little, bad calls cost more than the old
         one-way bonuses ever did. */
      var bias = (cal.rate - 0.5) * 0.5;
      conf += Math.max(-0.22, Math.min(0.14, bias));
      S._confCal = { n: cal.n, rate: Math.round(cal.rate * 1000) / 1000, bias: Math.round(bias * 1000) / 1000 };
    }
    return Math.max(0.05, Math.min(1, conf));
  }

  /* Realized hit rate across every advice bucket this coach has recorded. */
  function adviceCalibration() {
    var hist = adviceOutcomesLoad();
    var n = 0, helped = 0;
    for (var k in hist) {
      if (!Object.prototype.hasOwnProperty.call(hist, k)) continue;
      var b = hist[k];
      if (!b) continue;
      n += (+b.n || 0);
      helped += (+b.helped || 0);
    }
    if (!n) return null;
    return { n: n, helped: helped, rate: helped / n };
  }

  function mergeLocalAdviceEffect() {
    var hist = load(LS_ADVICE_OUTCOMES, null);
    var remote = normalizeAdviceEffect(S.remoteAdviceEffect || {});
    var local = {
      leave_helped_rate: adviceRateFromHist(hist, 'leave'),
      reduce_helped_rate: adviceRateFromHist(hist, 'reduce'),
      bet_change_helped_rate: adviceRateFromHist(hist, 'bet_change')
    };
    S.localAdviceEffect = local;
    S.adviceEffectBlend = {
      leave_helped_rate: blendAdviceRate(remote.leave_helped_rate, local.leave_helped_rate),
      reduce_helped_rate: blendAdviceRate(remote.reduce_helped_rate, local.reduce_helped_rate),
      bet_change_helped_rate: blendAdviceRate(remote.bet_change_helped_rate, local.bet_change_helped_rate)
    };
  }

  function probeStakeBet() {
    var cap = Math.min(maxAffordableBet(), effectiveMaxAutoBet());
    var cur = normBet(S.bet);
    var me = tierRtp('me');
    /* recommendedBet() -> suggestBetAdvanced() -> policyInProbe() -> back here.
       Without this guard the pair recursed until the stack blew, and the frame
       try/catch swallowed it, so the HUD/BOT simply went quiet. */
    if (S._probeStakeBusy) return clampBetSuggestOnly(probeStakeFloor(cur, cap, me));
    S._probeStakeBusy = true;
    try {
      if ((me.spent || 0) >= 28 && me.rtp !== null) {
        return clampBetSuggestOnly(stakeClampTarget(recommendedBet()));
      }
      var floor = bankrollProbeFloor();
      var peer = dominantPeerBet();
      var peerN = 0;
      if (peer != null) {
        for (var pj = 0; pj < S.peerShotsRecent.length; pj++) {
          var pje = S.peerShotsRecent[pj];
          if (Date.now() - pje.t <= 25000 && pje.b === peer) peerN++;
        }
      }
      var pick = floor;
      if (peer && peer >= floor && peer <= cap) pick = peer;
      /* Peer tier well above our cannon is a legitimate probe target: at 1¢ the
         sample rate for real payback is far too slow, and a busy table proves
         the higher tier is being exercised. */
      if (peer && peer > pick && peer <= cap && peerN >= PEER_PUSH_MIN_SHOTS) pick = peer;
      var pref = dataPreferredBet();
      if (pref && pref >= floor && pref <= cap && betRaisePermitted(pref)) pick = Math.max(pick, pref);
      /* Kill-rate-aware choice: avoid a tier that is DEAD over this roll's
         runway. A $5-8 roll was landing on 10c, whose measured kill rate was
         1.24% on the table in question, so 50-80 shots produced <1 kill and the
         roll never reached a paying tier. */
      try {
        var choice = tierChoiceForRoll(walletCentsSnap());
        if (choice && choice.pick && choice.pick.bet >= floor && choice.pick.bet <= cap) {
          var pk = choice.pick;
          var deadNow = pk.expKills != null && pk.expKills < DEAD_TIER_EXPECTED_KILLS;
          if (!deadNow) pick = Math.max(pick, pk.bet);
          S._tierChoice = { bet: pk.bet, kr: pk.kr, expKills: pk.expKills, dead: deadNow };
        }
      } catch (eTc) {}
      /* A measurably dominant higher tier is the best probe there is: it is both
         affordable and already known to pay better here. Without this, probe mode
         reset the stake to the bankroll floor at the start of every table/phase,
         so a stake that had climbed to 300c dropped straight back to 1-2c. */
      var domP = dominantHigherTier();
      if (domP && domP.bet >= floor && domP.bet <= cap) pick = Math.max(pick, domP.bet);
      if (cur >= floor && cur <= cap && (me.spent || 0) < 22 && pick <= cur) pick = cur;
      pick = Math.min(cap, Math.max(floor, pick));
      if (S.myShots >= 12 || (me.spent || 0) >= 8) {
        var rec = normBet(recommendedBet());
        if (rec > pick && (betRaisePermitted(rec) || (domP && rec === domP.bet))) pick = rec;
      }
      return clampBetSuggestOnly(stakeClampTarget(pick));
    } finally {
      S._probeStakeBusy = false;
    }
  }

  /* Non-recursive fallback used when probeStakeBet is re-entered. */
  function probeStakeFloor(cur, cap, me) {
    var floor = 1;
    if (cap >= 2) floor = 2;
    if (cur >= floor && cur <= cap) return cur;
    return Math.min(cap, floor);
  }

  function fishMetaFor(fo) {
    if (!fo) return null;
    var k = fishEntityKey(fo.id);
    return S.entValMeta[k] || S.entValMeta[String(fo.id)] || null;
  }

  function fishIsSchoolEntity(fo, fish) {
    var m = fishMetaFor(fo);
    if (m && isSchoolCtrl(m.ctrlKind)) return true;
    if (!fish || !fish.length) return false;
    /* Count NEIGHBOURS, not the fish itself. Including itself meant any type
       with 4 on screen qualified as a "school", so nearly every crowded type
       was force-promoted and the real shoals (worth 19x per bullet) were
       diluted. A shoal needs at least three others of the same type. */
    var same = 0;
    for (var i = 0; i < fish.length; i++) {
      if (fish[i] === fo || fish[i].id === fo.id) continue;
      if (fish[i].type !== fo.type) continue;
      same++;
      if (same >= 3) return true;
    }
    return false;
  }

  function typeSeatRtpPenalty(type) {
    var a = AGG[type];
    if (!a || (a.shots || 0) < MIN_N_RING) return 0;
    var rate = (a.deaths || 0) / Math.max(1, a.shots);
    if (rate < (median || 0.004) * 0.45) return -2.2;
    if (rate > (median || 0.004) * 1.55) return 0.65;
    return 0;
  }

  /* Shots recorded for a side across all tiers. `spent` is money, so at tier 25
     one shot is 25 units of "spent" - using it as a sample count silently lets a
     single kill decide the advice. Every gate that reasons about reliability
     should use this instead. */
  function tierShots(side) {
    var t = 0;
    var src = TIER[side] || {};
    for (var k in src) {
      if (!Object.prototype.hasOwnProperty.call(src, k)) continue;
      t += (+src[k].shots || 0);
    }
    return t;
  }

  function tierRtpAtBet(bet) {
    var nb = normBet(bet);
    var t = (TIER.me[nb] || TIER.tbl[nb]);
    if (!t || !(t.spent > 0)) return null;
    return { spent: t.spent, won: t.won, rtp: t.won / t.spent, shots: t.shots || 0 };
  }

  /* Cross-session prior for a tier, from the miner's pooled payback map.
   * Was shipped and stored but never read, so a fresh table with no local
   * history had nothing to go on even though 20+ prior sessions had measured
   * this exact tier. Returned separately from tierRtpAtBet so callers can tell
   * "measured here" from "measured before". */
  function tierRtpPrior(bet) {
    var m = S.remoteRecentTierPayback;
    if (!m) return null;
    var v = m[String(normBet(bet))];
    return (v != null && isFinite(+v)) ? +v : null;
  }

  /* Local measurement when it exists, else the pooled prior. `src` says which,
   * so advice can be labelled honestly instead of implying local evidence. */
  function tierRtpBest(bet) {
    var loc = tierRtpAtBet(bet);
    if (loc) return { rtp: loc.rtp, spent: loc.spent, src: 'local' };
    var prior = tierRtpPrior(bet);
    if (prior != null) return { rtp: prior, spent: 0, src: 'prior' };
    return null;
  }

  /* Block reduce/starved/bet-down when session or current stake is hot. */
  function shouldBlockDefensiveAdvice() {
    if (policyInCrisis()) return false;
    var money = sessionMoneyNet();
    if (money !== null && money > 12) return true;
    var wallet = sessionWalletNet();
    if (wallet !== null && wallet > 25) return true;
    var tr = tierRtpAtBet(pilotFireStake());
    if (tr && tr.shots >= 12 && tr.rtp >= 1.04) return true;
    if (S._starvationState === 'rich') return true;
    return false;
  }

  function liveTableKillCount(ms) {
    var now = Date.now();
    var win = ms || 28000;
    var n = 0;
    for (var i = 0; i < (S.liveTableKills || []).length; i++) {
      if (now - S.liveTableKills[i] < win) n++;
    }
    return n;
  }

  /* Table kills per 100c of MY spend over the same window. Normalising by spend
     keeps a whale's 500c table and a 1c table comparable. Measured on 34 stored
     sessions: busy (>=50 kills/100c) -> late RTP 0.93, P(profit) 41%; quiet ->
     late RTP 1.28, P(profit) 88%. Busy tables cannibalise the pool. */
  var TABLE_BUSY_HIGH = 50;

  function tableBusyness() {
    var now = Date.now();
    var kills = liveTableKillCount(28000);
    if (kills <= 0) return 0;
    var spent = 0;
    var ks = S.killSeries || [];
    for (var i = ks.length - 1; i >= 0 && i >= ks.length - 40; i--) {
      var e = ks[i];
      if (now - (S.t0 || 0) - (e.t || 0) > 40000) break;
      spent += normBet(e.bet);
    }
    if (spent <= 0) return null;
    return (kills / spent) * 100;
  }

  /* Finite table regimes — recomputed each coachAction (volatile by design). */
  /* ---- paid-per-kill regime ---------------------------------------------
     The one signal that survived a train/test split across 96 sessions.

     Over the last 40 shots, paid-per-kill tells you which half of the payout
     cycle you are on. Measured on the TEST half only (39 sessions, 374
     checkpoint windows, 150-300 shot horizons):

        ppk quintile    down% in the next 150-300 shots
        1.3 -  2.6      53%      <- kills are cheap but they keep coming
        2.6 -  5.0      59%
        5.1 -  9.4      62%
        9.5 - 17.9      64%
       18.1 - 631.3     76%      <- just landed a big fish; the next stretch is dry

     And it held per-session in 9 of 10 qualifying cases, which is why it is
     worth acting on rather than another pooled artefact. The effect STRENGTHENS
     with the horizon (H=300: high-ppk windows end down 77-85% vs a 63%
     baseline), i.e. after a big pay the table goes quiet for a while.

     This is the opposite of the intuitive read: a huge cash-out is not a hot
     table to press, it is a cue to bank and wait. */
  var PPK_WINDOW_SHOTS = 40;
  var PPK_BIG = 15;          /* cents per kill: 'just landed a big one' */
  var PPK_DRY = 4;           /* cents per kill: cheap kills, keep firing */

  function payPerKillWindow() {
    var shots = S.myShots || 0;
    if (shots < PPK_WINDOW_SHOTS) return null;
    var hist = S._ppkHist;
    if (!hist || !hist.length) return null;
    /* find the sample ~PPK_WINDOW_SHOTS back */
    var i = hist.length - 1;
    while (i > 0 && hist[i].sh > shots - PPK_WINDOW_SHOTS) i--;
    var a = hist[i];
    var dp = (S.paidSession || 0) - a.pa;
    var dk = (S.kills || 0) - a.k;
    if (dk <= 0) return null;
    return { ppk: dp / dk, kills: dk, paid: dp };
  }

  function ppkSample() {
    var shots = S.myShots || 0;
    if (!S._ppkHist) S._ppkHist = [];
    var h = S._ppkHist;
    var last = h.length ? h[h.length - 1] : null;
    /* Record EVERY distinct shot count. Sampling every 8 shots meant a fast
       burst left only one sample in the window, so payPerKillWindow() could not
       find a point 40 shots back and the regime stayed 'unknown'. */
    if (!last || shots !== last.sh) {
      h.push({ sh: shots, pa: S.paidSession || 0, k: S.kills || 0 });
      while (h.length > 400) h.shift();
    }
  }

  function ppkRegime() {
    ppkSample();
    var w = payPerKillWindow();
    if (!w) return { regime: 'unknown', ppk: null };
    if (w.ppk >= PPK_BIG) return { regime: 'dry_after_big', ppk: w.ppk };
    if (w.ppk <= PPK_DRY) return { regime: 'paying_cheap', ppk: w.ppk };
    return { regime: 'mid', ppk: w.ppk };
  }

  function estimateTableState() {
    var stake = normBet(pilotFireStake());
    var V = verdict();
    var tr = tierRtpAtBet(stake);
    var starve = starvationCall();
    S._starvationState = starve && starve.state ? starve.state : '';
    var tblK = liveTableKillCount(28000);
    var sk = effectiveSinceKill();
    var lim = coldLimitForBet(stake);
    var wire = liveWireTargets();
    var state = 'play';
    var conf = 0.45;
    var ppkR = ppkRegime();

    if (policyInProbe()) {
      state = 'probe';
      conf = 0.55;
    } else if (ppkR.regime === 'dry_after_big') {
      /* The one signal that validated out-of-sample. A big paid-per-kill means
         the next stretch is measurably dry (76-85% end down across 150-300
         shot horizons), so do not press into it. */
      state = 'dry_after_big';
      conf = 0.68;
    } else if (ppkR.regime === 'paying_cheap' && stake <= 25) {
      /* Cheap kills arriving steadily: this is the state where the rate is
         actually positive, so press the cadence rather than the stake. */
      state = 'paying_cheap';
      conf = 0.6;
    } else if (S.tailSpawnN >= 1 && stake >= 10) {
      state = 'big_prize';
      conf = 0.62;
    } else if (
      (S.lastSchoolAt && Date.now() - S.lastSchoolAt < 50000) ||
      (S.lastSchoolSpawnAt && Date.now() - S.lastSchoolSpawnAt < 45000)
    ) {
      state = 'school_window';
      conf = 0.58;
    } else if (wire.trap >= 3 && wire.sweet === 0) {
      state = 'trap_heavy';
      conf = 0.6;
    } else if (starve && (starve.state === 'starved' || starve.state === 'dry') && tblK === 0) {
      state = 'table_dry';
      conf = 0.65;
    } else if (starve && starve.state === 'rich') {
      state = 'room_hot';
      conf = 0.6;
    } else if (tr && tr.shots >= 12 && tr.rtp >= 1.06) {
      state = 'seat_hot';
      conf = 0.7;
    } else if (!tr && (function () {
      /* No local measurement yet: fall back to the pooled prior for this tier
         so a fresh table is not treated as unknown when 20+ sessions already
         measured it. Threshold is stricter than the local one because a pooled
         number says nothing about THIS table's current mood. */
      var pr = tierRtpPrior(stake);
      return pr != null && pr >= 1.15;
    })()) {
      state = 'seat_hot';
      conf = 0.5;
    } else if (tblK >= 2 && sk >= Math.round(lim * 0.6) && (V.net === null || V.net < 0)) {
      /* Kill count alone says "someone is winning here". Measured against 34
         sessions, table kill *rate* per 100c I spend predicts NEGATIVELY
         (r=-0.27): busy tables pay me less, quiet tables pay more. Busy + my own
         seat cold is the worst combination, so keep it distinct from room_hot. */
      var busy = tableBusyness();
      if (busy != null && busy >= TABLE_BUSY_HIGH && sk >= lim) {
        state = 'room_busy_seat_cold';
        conf = 0.6;
      } else {
        state = 'room_hot_seat_cold';
        conf = 0.55;
      }
    } else if (sk >= lim && (V.net === null || V.net < 0)) {
      state = 'seat_cold';
      conf = 0.58;
    }

    return {
      state: state,
      confidence: conf,
      stake: stake,
      seat_rtp: tr ? tr.rtp : null,
      since_kill: sk,
      table_kills: tblK,
      session_net: sessionMoneyNet(),
      ppk_regime: ppkR.regime,
      ppk: ppkR.ppk,
      /* session_state_rtp is the whole-session payback for this state, shipped
         by the miner and previously ignored. Carried through so callers can
         weigh "this state historically pays" against the live snapshot. */
      hist_state_rtp: sessionStateRtp(state)
    };
  }

  function applyHubPatternToAct(act, ts) {
    if (!act) return act;
    var hub = hubPatternDirective();
    if (!hub) return applyTierMatrixLocalPolicy(act, ts);
    var conf = +hub.confidence || 0;
    var a = hub.action;
    if (a === 'target_schools' && conf >= 0.5) act.schoolPriority = true;
    if (a === 'gap_burst_hold' && conf >= 0.48) {
      act.gapBurstHold = true;
      act.pauseMs = Math.max(act.pauseMs || PILOT_PAUSE_MS, 1650);
    }
    if (a === 'bet_raise_one_step' && conf >= 0.52) {
      var stake = normBet(pilotFireStake());
      for (var bi = 0; bi < BETS.length; bi++) {
        if (BETS[bi] > stake && betRaisePermitted(BETS[bi])) {
          act.betSuggest = clampBetSuggestOnly(BETS[bi]);
          if (ts && (ts.state === 'seat_hot' || ts.state === 'big_prize' || ts.state === 'room_hot')) {
            act.betUrgent = pilotAutoBetOn();
          }
          break;
        }
      }
    }
    if (a === 'target_big_prize' && conf >= 0.48) {
      act.schoolPriority = false;
      act.tailBoost = true;
      act.bigPrizePriority = true;
    }
    if (a === 'tier_prefer' && conf >= 0.48) {
      var tb = hub.target_bet_cents != null ? normBet(+hub.target_bet_cents) : null;
      if (tb != null && !isNaN(tb)) {
        tb = stakeClampTarget(tb);
        if (tb > normBet(S.bet) && betRaisePermitted(tb)) {
          act.betSuggest = clampBetSuggestOnly(tb);
          if (ts && (ts.state === 'school_window' || ts.state === 'seat_hot')) {
            act.betUrgent = pilotAutoBetOn();
          }
        } else if (tb <= normBet(S.bet)) {
          act.betSuggest = clampBetSuggestOnly(tb);
        }
      }
    }
    act = applyTierMatrixLocalPolicy(act, ts);
    return act;
  }

  function gapBucketKey(sk) {
    var sk2 = sk != null ? sk : effectiveSinceKill();
    return sk2 <= 0 ? '0' : sk2 === 1 ? '1' : sk2 === 2 ? '2' : '3+';
  }

  function gapRtpForCurrentBet(sk) {
    var key = gapBucketKey(sk);
    var bet = String(normBet(pilotFireStake()));
    var byBet = S.remoteGapRtpByBet;
    if (byBet && byBet[key] && byBet[key][bet] != null && !isNaN(+byBet[key][bet])) {
      return +byBet[key][bet];
    }
    var rtpMap = S.remoteGapRtp;
    if (rtpMap && rtpMap[key] != null && !isNaN(+rtpMap[key])) return +rtpMap[key];
    return null;
  }

  /* near_kill_shot_rtp was shipped and stored but never read. It says, per bet
     tier, what a shot pays back when a kill happened recently - i.e. the value
     of firing *right after* a kill while the table is still warm. Used as a
     tie-breaker on burst length, not as a stake change. */
  function nearKillRtp() {
    var nr = S.remoteNearKillRtp;
    if (!nr) return null;
    var bet = String(normBet(pilotFireStake()));
    if (nr[bet] != null && !isNaN(+nr[bet])) return +nr[bet];
    if (nr['all'] != null && !isNaN(+nr['all'])) return +nr['all'];
    return null;
  }

  /* session_state_rtp: payback per table state, over whole sessions. Feeds the
     "should this state get a longer burst" decision. */
  function sessionStateRtp(state) {
    var m = S.remoteSessionStateRtp;
    if (!m || !state) return null;
    var v = m[state];
    return (v != null && !isNaN(+v)) ? +v : null;
  }

  function tierMatrixRemoteBetHint() {
    var hints = S.remoteContextTierHints;
    var st = S.tableState && S.tableState.state ? S.tableState.state : null;
    if (hints && st && hints[st] != null && !isNaN(+hints[st])) return normBet(+hints[st]);
    var sk = effectiveSinceKill();
    var gkey = gapBucketKey(sk);
    var byState = S.remoteStateRtpByBet;
    var stateRow = st && byState ? byState[st] : null;
    if (!stateRow && byState) {
      var reg = normBet(pilotFireStake()) <= 2 ? 'stake_low'
        : normBet(pilotFireStake()) <= 10 ? 'stake_mid' : 'stake_high';
      stateRow = byState[reg];
    }
    if (stateRow) {
      var row = stateRow;
      var best = null;
      for (var bk in row) {
        if (!Object.prototype.hasOwnProperty.call(row, bk)) continue;
        var rtp = +row[bk];
        if (isNaN(rtp)) continue;
        if (!best || rtp > best.rtp) best = { bet: normBet(+bk), rtp: rtp };
      }
      if (best && best.rtp >= 0.92) return best.bet;
    }
    var phase = sessionProgressBin();
    var phaseMap = S.remotePhaseRtpByBet;
    if (phaseMap && phaseMap[String(phase)]) {
      var prow = phaseMap[String(phase)];
      var pb = null;
      for (var pk in prow) {
        if (!Object.prototype.hasOwnProperty.call(prow, pk)) continue;
        var pr = +prow[pk];
        if (isNaN(pr)) continue;
        if (!pb || pr > pb.rtp) pb = { bet: normBet(+pk), rtp: pr };
      }
      if (pb && pb.rtp >= 0.95) return pb.bet;
    }
    var gmap = S.remoteGapRtpByBet;
    if (gmap && gmap[gkey]) {
      var grow = gmap[gkey];
      var gb = null;
      for (var gk in grow) {
        if (!Object.prototype.hasOwnProperty.call(grow, gk)) continue;
        var gr = +grow[gk];
        if (isNaN(gr)) continue;
        if (!gb || gr > gb.rtp) gb = { bet: normBet(+gk), rtp: gr };
      }
      if (gb && gb.rtp >= 0.85) return gb.bet;
    }
    return null;
  }

  /* Hub state×bet matrix: which tier actually pays *in this table state*.
     Measured (v9.39 _global): trap_heavy 2¢=1.05 while 5¢=0.26, and 'play'
     pays 0.38-0.44 at every tier. The bankroll floor pinned the stake to 5¢ in
     trap_heavy, i.e. the worst cell of the matrix it had data for. */
  function stateTierHint(state) {
    var byState = S.remoteStateRtpByBet;
    if (!byState || !state) return null;
    var row = byState[state];
    if (!row) return null;
    var best = null;
    var affordable = maxAffordableBet();
    var cap = Math.min(effectiveMaxAutoBet(), MAX_STATE_TIER_BET);
    for (var bk in row) {
      if (!Object.prototype.hasOwnProperty.call(row, bk)) continue;
      var rtp = +row[bk];
      if (isNaN(rtp) || rtp <= 0) continue;
      var bet = normBet(+bk);
      if (bet > cap || bet > affordable) continue;
      /* A cell with a handful of shots can read 1.5 on one lucky hit. Keep thin
         cells in the running only when nothing better-supported exists. */
      var thin = stateCellThin(state, bet);
      var rank = rtp - (thin ? STATE_TIER_THIN_PENALTY : 0);
      if (best === null || rank > best.rank + 1e-9) {
        best = { bet: bet, rtp: rtp, rank: rank, thin: thin };
      }
    }
    return best;
  }

  /* Support for one (state, bet) cell, from the miner's published metrics. */
  function stateCellSupport(state, bet) {
    var sup = S.remoteStateSupport;
    if (!sup || !state) return null;
    var row = sup[state];
    if (!row) return null;
    return row[String(normBet(bet))] || null;
  }

  function stateCellThin(state, bet) {
    var c = stateCellSupport(state, bet);
    if (!c) return true;                 /* unknown support = assume thin */
    return c.thin === true || (+c.shots || 0) < MIN_STATE_CELL_SHOTS;
  }

  /* ---- geometry-aware tier hint ----------------------------------------
   * The miner publishes `geom_angle_rtp_by_bet` and `geom_range_rtp_by_bet`
   * keyed [bucket][bet] -> rtp. Both were being shipped and stored but never
   * read, even though scoring the captured geometry showed the angle and shot
   * range buckets carry real spread. Use them to answer one narrow question:
   * is there an affordable tier whose measured payback AT THE BUCKET WE ARE
   * ACTUALLY SHOOTING IN is materially better than the tier we are on?
   *
   * Returns {bet, rtp, why} or null. Deliberately conservative: needs both
   * tables present, the bucket to exist, and a real gain, otherwise the
   * existing state matrix keeps control. */
  var GEOM_MIN_GAIN = 1.25;
  var GEOM_MIN_RTP = 0.55;

  function currentGeomBuckets() {
    var log = S.shotGeomLog || [];
    /* the buckets we have been shooting in lately (last 40 shots) */
    var ab = {}, rb = {};
    var n = 0;
    for (var i = log.length - 1; i >= 0 && n < 40; i--) {
      var r = log[i];
      if (r.ab != null) ab[r.ab] = (ab[r.ab] || 0) + 1;
      if (r.rb != null) rb[r.rb] = (rb[r.rb] || 0) + 1;
      n++;
    }
    function top(o) {
      var best = null;
      for (var k in o) {
        if (!Object.prototype.hasOwnProperty.call(o, k)) continue;
        if (!best || o[k] > o[best]) best = k;
      }
      return best;
    }
    return { ab: top(ab), rb: top(rb), n: n };
  }

  function geomTierHint() {
    var ang = S.remoteGeomAngleRtpByBet;
    var rng = S.remoteGeomRangeRtpByBet;
    if (!ang && !rng) return null;
    var b = currentGeomBuckets();
    if (b.n < 15) return null;                 /* too few shots to pick a bucket */
    var cap = Math.min(effectiveMaxAutoBet(), MAX_STATE_TIER_BET);
    var cur = normBet(pilotFireStake() || S.bet);
    var best = null;
    function consider(map, key, why) {
      if (!map || key == null) return;
      var row = map[String(key)];
      if (!row) return;
      for (var bk in row) {
        if (!Object.prototype.hasOwnProperty.call(row, bk)) continue;
        var rtp = +row[bk];
        if (!isFinite(rtp) || rtp < GEOM_MIN_RTP) continue;
        var bet = normBet(+bk);
        if (bet > cap || bet > maxAffordableBet()) continue;
        if (!best || rtp > best.rtp + 1e-9) best = { bet: bet, rtp: rtp, why: why, key: key };
      }
    }
    consider(ang, b.ab, 'angle');
    consider(rng, b.rb, 'range');
    if (!best) return null;
    /* compare against what the same tables say about the tier we are on */
    var curRtp = null;
    if (ang && b.ab != null && ang[String(b.ab)]) {
      var ca = ang[String(b.ab)][String(cur)];
      if (ca != null) curRtp = +ca;
    }
    if (rng && b.rb != null && rng[String(b.rb)]) {
      var cr = rng[String(b.rb)][String(cur)];
      if (cr != null) curRtp = Math.max(curRtp == null ? -1 : curRtp, +cr);
    }
    if (best.bet === cur) return null;
    if (curRtp != null && best.rtp < curRtp * GEOM_MIN_GAIN) return null;
    return best;
  }

  /* Is the current tier materially worse than the best affordable tier here?
     Only overrides the floor when the measured gap is real, not noise. */
  function stateTierBeatsFloor(state) {
    var best = stateTierHint(state);
    if (!best || best.rtp < STATE_TIER_MIN_RTP) return null;
    var cur = normBet(pilotFireStake() || S.bet);
    var row = S.remoteStateRtpByBet[state];
    var curRtp = row[String(cur)] != null ? +row[String(cur)] : null;
    if (curRtp != null && best.rtp < curRtp * STATE_TIER_MIN_GAIN) return null;
    return best;
  }

  function applyTierMatrixLocalPolicy(act, ts) {
    if (!act) return act;
    var sk = effectiveSinceKill();
    if (ts && ts.state === 'table_dry' && sk === 1) {
      act.betSuggest = clampBetSuggestOnly(stakeClampTarget(1));
      act.gapBurstHold = true;
      act.pauseMs = Math.max(act.pauseMs || PILOT_PAUSE_MS, 1750);
    }
    var spawnCls = spawnMixClass(hubSpawnMixSlim());
    var spawnHints = S.remoteSpawnTierHints;
    if (spawnHints && spawnHints[spawnCls] != null && !isNaN(+spawnHints[spawnCls])) {
      var stgt = stakeClampTarget(+spawnHints[spawnCls]);
      if (stgt > normBet(S.bet) && betRaisePermitted(stgt)) {
        act.betSuggest = clampBetSuggestOnly(stgt);
      } else if (stgt < normBet(S.bet)) {
        act.betSuggest = clampBetSuggestOnly(stgt);
      }
    }
    /* Trap-heavy tables affect targeting, not mandatory 1¢ — that was parking
       every losing session at min bet after v9.35. But the floor used to pin the
       stake at 5¢ where the measured payback is 0.26; the matrix prefers 2¢. */
    if (spawnCls === 'trap_heavy' || (ts && ts.state === 'trap_heavy')) {
      act.gapBurstHold = true;
      act.pauseMs = Math.max(act.pauseMs || PILOT_PAUSE_MS, 1500);
      var thBest = stateTierBeatsFloor('trap_heavy');
      if (thBest) {
        act.betSuggest = clampBetSuggestOnly(thBest.bet);
        act.stateTierOverride = thBest.bet;
        if (normBet(S.bet) > thBest.bet && pilotAutoBetOn()) act.betUrgent = true;
      } else if (normBet(S.bet) < bankrollProbeFloor() && stakeRecoveryPermitted(bankrollProbeFloor())) {
        act.betSuggest = clampBetSuggestOnly(bankrollProbeFloor());
      }
    }
    if (ts && ts.state === 'school_window') {
      var r1 = tierPaybackRecent(1);
      var r5 = tierPaybackRecent(5);
      if (r1 && r5 && r1.shots >= 15 && r5.shots >= 15 && r5.rtp > r1.rtp + 0.07) {
        if (betRaisePermitted(5)) {
          act.betSuggest = clampBetSuggestOnly(5);
          if (!act.betUrgent && pilotAutoBetOn()) act.betUrgent = true;
        }
      } else if (r1 && r5 && r5.rtp + 0.07 < r1.rtp && normBet(S.bet) > bankrollProbeFloor()) {
        act.betSuggest = clampBetSuggestOnly(stakeClampTarget(r1.rtp >= r5.rtp ? 1 : 2));
      }
    }
    var remoteBet = tierMatrixRemoteBetHint();
    if (remoteBet && remoteBet > normBet(S.bet) && betRaisePermitted(remoteBet)) {
      act.betSuggest = clampBetSuggestOnly(remoteBet);
    }
    /* Generic state×bet pass: 'play' measured 0.38-0.44 at every tier while
       probe/room_hot pay above 1.0, so the tier has to follow the state. */
    var stName = ts && ts.state ? ts.state : null;
    if (stName && stName !== 'trap_heavy') {
      var stBest = stateTierBeatsFloor(stName);
      if (stBest && normBet(stBest.bet) !== normBet(S.bet)) {
        act.betSuggest = clampBetSuggestOnly(stBest.bet);
        act.stateTierOverride = stBest.bet;
        if (normBet(stBest.bet) < normBet(S.bet) && pilotAutoBetOn()) act.betUrgent = true;
        else if (stBest.rtp >= STATE_TIER_URGENT_RTP && pilotAutoBetOn()) act.betUrgent = true;
      }
    }
    if (act.betSuggest != null) act.betSuggest = clampBetSuggestOnly(stakeClampTarget(act.betSuggest));
    /* Geometry pass: uses the published angle/range payback for the bucket we
       are actually shooting in. Runs last so it only overrides when the bucket
       evidence is materially better than the tier already chosen. */
    if (!act.stateTierOverride) {
      var gh = geomTierHint();
      if (gh && normBet(gh.bet) !== normBet(act.betSuggest != null ? act.betSuggest : S.bet)) {
        act.betSuggest = clampBetSuggestOnly(stakeClampTarget(gh.bet));
        act.geomTier = { bet: gh.bet, rtp: gh.rtp, why: gh.why, key: gh.key };
      }
    }
    /* A deliberate state-tier override outranks the bankroll floor: the floor is
       a bankroll heuristic, the matrix is measured payback for this state. */
    if (act.stateTierOverride != null) {
      act.betSuggest = clampBetSuggestOnly(act.stateTierOverride);
    }
    return act;
  }

  /* ---- kill-cluster detector ---------------------------------------------
     Measured over 112,886 kills in data/coach_sessions:
       87.4% of kills land within 2 shots of the previous kill
       98.4% within 5 shots
       mean gap 1.47 shots/kill
     So the marginal shot right after a kill is worth far more than a shot
     fired into quiet water. The burst budget looked at the gap but was capped
     by PILOT_BURST_MAX (default 3) and the pause was never shortened, so the
     bot routinely paused inside the 2-shot window where the next kill lives.
     This returns a strength for the current cluster: 0 outside one. */
  function killClusterStrength() {
    var sk = effectiveSinceKill();
    if (sk > 3) return 0;
    var now = Date.now();
    var since = S._pilotLastKillAt ? (now - S._pilotLastKillAt) : null;
    /* A kill very recently, or only a couple of shots since one, is a cluster.
       Both conditions matter: shots-since covers slow fire, wall-clock covers
       fast fire where shots rack up quicker than the memory of the kill. */
    var byShots = sk <= 2;
    var byTime = since != null && since < 9000;
    if (!byShots && !byTime) return 0;
    /* Consecutive kills raise confidence that the table is in a paying run. */
    var run = S._killClusterRun || 0;
    if (byShots && byTime) return run >= 2 ? 1.0 : 0.75;
    return 0.5;
  }

  function gapBurstShotBudget(act, shoot) {
    var base = pilotBurstCap(act, shoot || null);
    var sk2 = effectiveSinceKill();
    var key = gapBucketKey(sk2);
    var gRtp = gapRtpForCurrentBet(sk2);
    /* gap_rtp is the single strongest measured signal (gap0 ~0.94, gap1 ~0.52,
       gap2 ~0.08, gap3+ ~0.0004). It used to only nudge a 3-vs-4 burst when a
       gap_burst_hold rule happened to match, so the pace never followed it.
       The budget is a *burst* length now, so a live kill window stays a real
       burst instead of collapsing to one probe shot per pause. */
    if (gRtp != null) {
      var clusterEarly = killClusterStrength();
      if (clusterEarly > 0) {
        /* Inside a kill cluster, fire through it: the 2-shot window after a
           kill carries 87% of all kills. But an 8-shot burst at 200ms is 1.6s
           of unbroken fire - visible as monotone spray. Cap at 6 and respect
           an external burst ceiling when one is supplied. */
        var extBurst = (act && act.burst != null && isFinite(+act.burst))
          ? Math.max(1, Math.round(+act.burst)) : null;
        var clusterCap = clusterEarly >= 0.75
          ? Math.min(6, Math.max(base, 5))
          : Math.min(5, Math.max(base, 4));
        if (extBurst != null) clusterCap = Math.min(clusterCap, Math.max(2, extBurst + 1));
        if (shoot && shoot.school) clusterCap += 1;
        return clusterCap;
      }
      if (key === '0' || gRtp >= 0.85) {
        return Math.max(base, 4);
      }
      if (gRtp >= 0.40) {
        return Math.max(3, Math.min(base, 4));
      }
      if (gRtp >= 0.15) {
        return Math.max(2, Math.min(base, 3));
      }
      /* Dead water between kills: short burst, then re-evaluate. Two shots is
         still cheaper than one-shot-per-cycle once the pause is paid. */
      return Math.max(2, Math.min(base, 2));
    }
    if (!act || !act.gapBurstHold) {
      if (killClusterStrength() > 0) return Math.min(8, Math.max(base, 5));
      if (sk2 >= 5) return Math.min(base, 2);
      if (sk2 >= 3) return Math.min(base, 3);
      return base;
    }
    var hot = gRtp != null && gRtp >= 1.25;
    /* near_kill_shot_rtp: after a kill the table is measurably warmer. If the
       miner says a shot in that window pays back above 1, extend the burst by
       one instead of dropping to a single probe shot. */
    var nk = nearKillRtp();
    if (nk != null && nk >= 1.0 && sk2 === 0) {
      return Math.max(base, Math.min(base + 1, PILOT_BURST_MAX));
    }
    var burst = hot ? 4 : 3;
    if (sk2 >= burst) return 1;
    return Math.min(base, Math.max(1, burst - sk2));
  }

  /* How much to throttle FIRE RATE when the session is bleeding.

     This is the first-line correction, ahead of touching the stake. It reads
     the same wallet signals the tier gate uses, but returns a multiplier, so
     bleeding slows the cadence instead of dropping to a tier we know loses.

       1.00  healthy, no change
       1.30  mild bleed: slow down, keep the stake
       1.70  real bleed: half cadence, tighter bursts
       2.20  heavy bleed: deliberate, school-only fire

     Deliberately capped below ~2.2: past that the table state changes faster
     than we can sample it and the bot stops gathering evidence. */
  function paceBrake() {
    if (policyInCrisis()) return 2.20;
    var start = S.sessionStartBal;
    var bal = walletCentsSnap();
    if (bal == null || start == null || isNaN(+start) || +start <= 0) {
      /* no session base yet: use the swing instead */
      var ws0 = S.walletSwing;
      if (ws0 && ws0.peak > 0 && bal != null) {
        var dd0 = (ws0.peak - bal) / ws0.peak;
        if (dd0 >= 0.30) return 1.70;
        if (dd0 >= 0.18) return 1.30;
      }
      return 1;
    }
    var frac = bal / +start;
    var brake = 1;
    if (frac >= 0.85) brake = 1;
    else if (frac >= 0.70) brake = 1.30;
    else if (frac >= 0.50) brake = 1.70;
    else brake = 2.20;
    /* A thin roll has fewer shots to spend on the same decision, so it must
       economise harder: every shot is a larger fraction of what it owns. */
    if (rollIsThin() && brake < 1.30) brake = 1.30;
    return brake;
  }

  /* Speed the cadence back up when a session is comfortably ahead: the whole
     point of slowing down is to survive a bad patch, not to stay slow. */
  function paceBoost() {
    var start = S.sessionStartBal;
    var bal = walletCentsSnap();
    if (bal == null || start == null || isNaN(+start) || +start <= 0) return 1;
    var frac = bal / +start;
    if (frac >= 1.25) return 0.80;
    if (frac >= 1.08) return 0.90;
    return 1;
  }

  function policyBetTarget(V, opts) {
    opts = opts || {};
    if (policyInProbe()) {
      var probeBet = probeStakeBet();
      if (S.myShots >= 8) {
        var recProbe = clampBetSuggestion(recommendedBet());
        if (recProbe > normBet(probeBet) && betRaisePermitted(recProbe)) probeBet = recProbe;
      }
      return probeBet;
    }
    if (opts.tailBoost && S.tailSpawnN > 0) {
      var hi = Math.min(maxAffordableBet(), effectiveMaxAutoBet(), 10);
      if (!betRaisePermitted(hi)) hi = normBet(S.bet);
      hi = Math.min(hi, stakeCapForBossFire());
      return clampBetSuggestion(normBet(Math.max(V.sug, Math.min(hi, normBet(S.bet) < hi ? hi : V.sug))));
    }
    if (opts.forceReduce && shouldBlockDefensiveAdvice()) {
      return clampBetSuggestion(normBet(Math.max(V.bet, V.sug)));
    }
    if (opts.forceReduce) {
      var eff = S.adviceEffectBlend || {};
      if (eff.reduce_helped_rate != null && eff.reduce_helped_rate < 0.28) {
        return clampBetSuggestion(normBet(Math.max(V.bet, V.sug)));
      }
    }
    var cur = normBet(S.bet);
    var trSeat = tierRtpAtBet(cur);
    var seatPb = trSeat && (trSeat.spent || 0) >= 18 ? trSeat.rtp : tierPaybackForBet(cur);
    var meSpent = tierRtp('me').spent || 0;
    var probeFloor = bankrollProbeFloor();
    if (seatPb !== null && seatPb < paybackTarget('stepdown') && meSpent >= 28 &&
        cur > probeFloor && !policyInProbe() && !shouldBlockDefensiveAdvice()) {
      var down = cur;
      /* Best lower tier that is measurably better than the one we are on. */
      var bestBetter = null;
      for (var bi = BETS.length - 1; bi >= 0; bi--) {
        if (BETS[bi] >= cur) continue;
        if (BETS[bi] < probeFloor && !allowBelowProbeFloor()) continue;
        var pb2 = tierPaybackForBet(BETS[bi]);
        if (pb2 !== null && seatPb !== null && pb2 > seatPb * 1.05) {
          bestBetter = BETS[bi];
          break;                       /* highest qualifying tier */
        }
      }
      if (bestBetter !== null) {
        down = bestBetter;
      } else {
        /* Nothing measured better: only move to an unmeasured tier that is not
           far below, and never past 2 rungs. Staying is the default. */
        var unm = null;
        for (var bk = BETS.length - 1; bk >= 0; bk--) {
          if (BETS[bk] >= cur || BETS[bk] < probeFloor) continue;
          if (tierPaybackForBet(BETS[bk]) === null) { unm = BETS[bk]; break; }
        }
        if (unm !== null && seatPb !== null && seatPb < paybackTarget('stepdown')) down = unm;
        else down = cur;
      }
      if (down < probeFloor && !allowBelowProbeFloor()) down = probeFloor;
      /* Do not drop more than 2 rungs in one decision: the pace brake buys time
         to measure the tier properly before abandoning it. */
      var twoDown = cur;
      for (var bj = 0; bj < BETS.length; bj++) {
        if (BETS[bj] < cur) twoDown = BETS[bj];
        if (BETS[bj] >= cur / 4) break;
      }
      if (down < twoDown) down = twoDown;
      return clampBetSuggestion(stakeClampTarget(Math.min(V.sug, down)));
    }
    return clampBetSuggestion(stakeClampTarget(V.sug));
  }

  function policyLogPush(tag, obj) {
    var row = { t: Date.now(), tag: tag, o: obj };
    var log = load(LS_POLICY_LOG, []);
    log.push(row);
    if (log.length > 100) log = log.slice(-100);
    save(LS_POLICY_LOG, log);
  }

  function adviceLogPush(kind, detail) {
    detail = detail || {};
    var now = Date.now();
    S._adviceLastKind = S._adviceLastKind || {};
    if (kind !== 'leave' && S._adviceLastKind[kind] && now - S._adviceLastKind[kind] < 22000) return;
    S._adviceLastKind[kind] = now;
    S._adviceLog = S._adviceLog || [];
    var row = {
      t: now, kind: kind, detail: detail, net: sessionWalletNet(), bet: S.bet,
      betTarget: detail.betTarget != null ? detail.betTarget : null,
      shots: S.myShots, kills: S.kills, bossId: S.bossId
    };
    S._adviceLog.push(row);
    if (S._adviceLog.length > 80) S._adviceLog.shift();
    policyLogPush('advice_' + kind, row);
    var bucket = adviceOutcomeBucket(kind);
    if (bucket) {
      var pending = load(LS_ADVICE_PENDING, []);
      pending.push({
        id: 'ap_' + now, kind: kind, bucket: bucket, t: now,
        net: row.net, bet: S.bet, betTarget: row.betTarget,
        shots: S.myShots, kills: S.kills, bossId: S.bossId
      });
      if (pending.length > 28) pending = pending.slice(-28);
      save(LS_ADVICE_PENDING, pending);
    }
    if (kind === 'leave') {
      save(LS_LEAVE_PENDING, {
        t: now, net: sessionWalletNet(), bet: S.bet, bossId: S.bossId, shots: S.myShots
      });
    }
    try {
      var hubTxt = (detail.txt || detail.reason || kind);
      if (typeof hubTxt !== 'string') hubTxt = kind;
      hubCall('advice_' + kind, hubTxt.slice(0, 110), S.bet, row.betTarget);
    } catch (eHc) {}
    try {
      hubPushSidecar('advice', {
        adviceKind: kind, adviceDetail: detail, bossId: S.bossId,
        net: row.net, bet: S.bet, betTarget: row.betTarget, shots: S.myShots
      });
    } catch (eL) {}
  }

  function adviceOutcomesLoad() {
    var raw = load(LS_ADVICE_OUTCOMES, null);
    var hist = adviceOutcomesDefault();
    if (!raw) return hist;
    if (typeof raw.leave === 'number') {
      hist.leave.n = raw.leave;
      hist.leave.helped = raw.helped || 0;
      return hist;
    }
    for (var k in hist) {
      if (raw[k] && typeof raw[k].n === 'number') hist[k] = raw[k];
    }
    return hist;
  }

  function adviceEvaluatePending(trigger, out) {
    var pending = load(LS_ADVICE_PENDING, []);
    if (!pending.length && trigger !== 'table_outcome') return;
    var hist = adviceOutcomesLoad();
    var now = Date.now();
    var net = sessionWalletNet();
    var shots = S.myShots;
    var kills = S.kills;
    var keep = [];
    for (var i = 0; i < pending.length; i++) {
      var p = pending[i];
      var bucket = p.bucket || adviceOutcomeBucket(p.kind);
      if (!bucket || !hist[bucket]) { keep.push(p); continue; }
      var ageShots = shots - (p.shots || 0);
      var ageMs = now - p.t;
      var closed = trigger === 'table_outcome' ||
        ageShots >= ADVICE_HORIZON_SHOTS || ageMs >= ADVICE_HORIZON_MS;
      if (!closed) { keep.push(p); continue; }
      /* Leave rows used to be kept forever, so the 28-entry pending ring filled
         with them and bet_change / reduce never reached enough samples to be
         measured at all (n=1). Close them here like every other kind. */
      hist[bucket].n++;
      var helped = false;
      var dNet = (net !== null && p.net !== null) ? net - p.net : null;
      if (bucket === 'leave') {
        /* Leaving is vindicated when the table kept bleeding after the call.
           The old test (dNet >= -30) marked leave as "not helped" precisely when
           it had been right, which is why leave scored 28/32 worsened. */
        if (dNet !== null) helped = dNet <= -18;
        else if (out && (out.scene === 'lobby' || out.scene === 'leave_complete')) helped = true;
      } else {
        if (dNet !== null) helped = dNet >= 18;
        if (!helped && kills > (p.kills || 0) && ageShots > 0 && ageShots <= ADVICE_HORIZON_SHOTS + 5) {
          helped = true;
        }
        if (bucket === 'bet_change' && p.betTarget != null && normBet(S.bet) === normBet(p.betTarget)) {
          if (dNet !== null && dNet >= 8) helped = true;
        }
      }
      if (helped) hist[bucket].helped++;
    }
    save(LS_ADVICE_OUTCOMES, hist);
    save(LS_ADVICE_PENDING, keep);
    mergeLocalAdviceEffect();
  }

  function recordLocalAdviceOutcome(out) {
    if (!out) return;
    var pendingLeave = load(LS_LEAVE_PENDING, null);
    var hist = adviceOutcomesLoad();
    if (pendingLeave) {
      hist.leave.n++;
      var endNet = out.net;
      var startNet = pendingLeave.net;
      var endShots = (out.shots != null) ? +out.shots : null;
      var leftShots = pendingLeave.shots != null ? +pendingLeave.shots : null;
      var advanced = (endShots != null && leftShots != null) ? (endShots - leftShots) : null;
      var helped = false;
      /* Same inversion as adviceEvaluatePending: a leave call is correct when
         staying would have cost more, not when the balance happened to hold. */
      if (endNet !== null && startNet !== null && advanced != null) {
        if (advanced <= 3) helped = endNet >= startNet - 5;      /* actually left */
        else helped = endNet <= startNet - 18;                   /* stayed and bled */
      } else if (out.scene === 'lobby' || out.scene === 'leave_complete' || out.scene === 'navigate') {
        helped = true;
      }
      if (helped) hist.leave.helped++;
      save(LS_LEAVE_PENDING, null);
    }
    save(LS_ADVICE_OUTCOMES, hist);
    adviceEvaluatePending('table_outcome', out);
    mergeLocalAdviceEffect();
  }

  function policyAdviceTransitions(act) {
    if (!act) return;
    var prev = S._lastPolicyMode || '';
    var mode = act.mode || 'play';
    var reason = act.reason || '';
    if (mode === prev && reason === (S._lastPolicyReason || '')) return;
    S._lastPolicyMode = mode;
    S._lastPolicyReason = reason;
    if (mode === 'leave') {
      adviceLogPush('leave', { conf: act.confidence, txt: act.cold && act.cold.txt, net: sessionWalletNet() });
    } else if (mode === 'reduce' && reason !== 'bet_mismatch') {
      adviceLogPush('reduce', { betTarget: act.betTarget, conf: act.confidence });
    } else if (mode === 'starved') {
      adviceLogPush('starved', { reason: reason, betTarget: act.betTarget });
    } else if (reason === 'bet_mismatch') {
      var want = act.betSuggest != null ? act.betSuggest : act.betTarget;
      if (want != null && normBet(want) < normBet(S.bet)) {
        adviceLogPush('bet_down', { betTarget: want, from: S.bet });
      } else {
        adviceLogPush('bet_change', { betTarget: want, from: S.bet });
      }
    } else if (
      act.betSuggest != null && normBet(act.betSuggest) > normBet(pilotFireStake()) &&
      (mode === 'play' || mode === 'probe' || reason === 'starved_retarget_hot')
    ) {
      adviceLogPush('bet_up', { betTarget: act.betSuggest, conf: act.confidence });
    } else if (act.tailBoost && mode === 'play' && act.betTarget != null &&
               normBet(act.betTarget) > normBet(S.bet)) {
      adviceLogPush('bet_up', { betTarget: act.betTarget });
    }
  }

  function tableInGame() {
    try {
      var p = panels();
      if (!p) return false;
      return tableSeatedSignals(p);
    } catch (e) { return false; }
  }

  /* Fish table WebView is active while Cocos boots (progress bar) or URL is
     hot_play/* — still lobby for BOT FSM but must not pass touches to Unity. */
  function fishCommLoading() {
    try {
      var h = String((w.location && w.location.href) || '');
      if (/CommLoading|fishVersion\/|resizeSplash/i.test(h)) return true;
    } catch (e0) {}
    return false;
  }

  function fishTableWebActive() {
    try {
      if (tableKeyFromUrl()) return true;
      var p = panels();
      if (p) return true;
    } catch (e0) {}
    return false;
  }

  /* JSON.parse + WebSocket hooks during room picker / CommLoading corrupt load. */
  function coachHeavyHooksAllowed() {
    if (!coachMasterOn() && !pilotEnabled()) return false;
    try {
      if (tableInGame()) return true;
      if (fishCommLoading()) return false;
      if (cocosLobbyRoomUiOpen()) return false;
    } catch (eH) {}
    return false;
  }

  function flushTableOutcome(scene, force) {
    var now = Date.now();
    if (!force && now - (S._lastTableOutcomeAt || 0) < 4000) return;
    S._lastTableOutcomeAt = now;
    refreshBossId();
    var tierSnap = tierMeSnapshot();
    var scopeKey = tableScopeKey();
    var outNet = sessionWalletNet();
    var out = {
      scene: scene || S.tableScene,
      dwellMs: Date.now() - S.phaseStart,
      shots: S.myShots,
      kills: S.kills,
      net: outNet,
      bossId: S.bossId,
      gameKey: S.gameKey || 'unknown',
      tableScope: scopeKey,
      bet: S.bet,
      tierMe: tierSnap,
      maxAutoBet: maxAutoBetSetting(),
      lastMode: S._policyDiag && S._policyDiag.act ? S._policyDiag.act.mode : '',
      leavePending: !!S._leaveSentAt,
      tableClosed: true,
      gapHist: S.gapHist,
      killSeriesTail: hubKillSeriesSlim(),
      pilotOn: pilotEnabled(),
      attribution: attributionQualitySnapshot(),
      /* WHY this table ended. Without it there is no way to tell which leave
         rule earns its keep: "cold_hold" that always precedes a recovery is a
         bad rule, "early_weak" that never recovers is a good one. */
      leaveReason: S._lastLeaveReason || (S._leaveSentAt ? 'unknown' : ''),
      leaveAt: S._leaveSentAt || null,
      endScene: scene || S.tableScene,
      /* the O(1) rolling totals, immune to the 400-row tail trim */
      killAgg: S.killAgg ? JSON.parse(JSON.stringify(S.killAgg)) : null,
      sessionPaid: sessionPaid(),
      sessionSpent: +S.spentSession || 0,
      sessionRtp: (function () {
        var sp = +S.spentSession || 0;
        var pa = sessionPaid();
        return (sp > 0 && pa != null) ? pa / sp : null;
      })(),
      earlyRead: (function () {
        try { return earlySessionRead(); } catch (e) { return null; }
      })()
    };
    tableLedgerMergeEpisode(scopeKey, tierSnap, outNet);
    policyLogPush('table_outcome', out);
    recordLocalAdviceOutcome(out);
    try { saveSess(true); } catch (eSv) {}
    try { hubPushSidecar('table_outcome', out); } catch (eO) {}
    try { hubSyncCheckpoint('checkpoint'); } catch (eCk) {}
    try { hubFlushQueueAggressive(20); } catch (eFq) {}
  }

  function tableSceneTick() {
    var prev = S.tableScene || 'unknown';
    var inTbl = tableInGame();
    if (S._leaveSentAt && Date.now() - S._leaveSentAt < 25000) S.tableScene = 'leave_pending';
    else if (inTbl) {
      S.tableScene = 'in_table';
      if (S._leaveSentAt && Date.now() - S._leaveSentAt > 25000) S._leaveSentAt = 0;
    } else S.tableScene = 'lobby';
    if (prev === 'in_table' && S.tableScene !== 'in_table') flushTableOutcome(S.tableScene, true);
    if (prev === 'leave_pending' && S.tableScene === 'lobby') flushTableOutcome('leave_complete', true);
    try { lobbyAutoEnterTick(); } catch (eLe) {}
    try { coachTouchPassThrough(); } catch (eTp) {}
  }

  /* ---- lobby auto re-enter + skill/bomb assists --------------------------- */
  function cocosWalk(node, visit, depth) {
    if (!node || depth > 14) return;
    try {
      visit(node, depth);
      var ch = node.children || [];
      for (var i = 0; i < ch.length; i++) cocosWalk(ch[i], visit, depth + 1);
    } catch (e) {}
  }

  function cocosFindByName(name) {
    var scene = w.cc && w.cc.director && w.cc.director.getScene();
    if (!scene || !name) return null;
    var found = null;
    cocosWalk(scene, function (n) {
      if (found) return;
      if (String(n.name) === name && n.activeInHierarchy !== false) found = n;
    }, 0);
    return found;
  }

  function cocosSimulateClick(node) {
    if (!node) return false;
    try {
      var cc = w.cc;
      var btn = null;
      if (node.getComponent && cc && cc.Button) btn = node.getComponent(cc.Button);
      if (btn && btn.clickEvents && btn.clickEvents.length && cc.Component) {
        cc.Component.EventHandler.emitEvents(btn.clickEvents, node);
        return true;
      }
      node.emit('click', { type: 'click', bubble: true, target: node });
      return true;
    } catch (e) { return false; }
  }

  function requireSceneComponent(pred) {
    var cache = w.__require && w.__require.cache;
    if (!cache || !pred) return null;
    for (var id in cache) {
      if (!Object.prototype.hasOwnProperty.call(cache, id)) continue;
      var exp = cache[id] && cache[id].exports;
      var bags = [exp, exp && exp.default];
      for (var b = 0; b < bags.length; b++) {
        var x = bags[b];
        if (!x) continue;
        if (pred(x)) return x;
        if (x.Instance && pred(x.Instance)) return x.Instance;
      }
    }
    return null;
  }

  function lobbyPickBlLevel() {
    var gc = w.GameCfg;
    if (!gc || !gc.netConfig || !gc.netConfig.blLevels) return 0;
    var levels = gc.netConfig.blLevels;
    var n = levels.length;
    var idx = Math.max(0, Math.min(n - 1, Math.floor(n / 2)));
    refreshBossId();
    var bh = bossHintFor(S.bossId);
    if (bh && bh.tier === 'weak') idx = Math.max(0, Math.floor(n * 0.22));
    if (bh && bh.tier === 'strong') idx = Math.min(n - 1, Math.floor(n * 0.62));
    try {
      if (gc.login && gc.login.id != null) {
        var saved = w.localStorage.getItem('level_' + gc.login.id);
        if (saved != null && saved !== '' && !isNaN(+saved)) {
          idx = Math.max(0, Math.min(n - 1, +saved));
        }
      }
    } catch (e0) {}
    return idx;
  }

  /* Room / private-table picker (blSelect) — user must tap quickStart; BOT must not
     race or re-seat with the wrong bl range. */
  function cocosLobbyRoomUiOpen() {
    try {
      if (cocosFindByName('quickStart')) return true;
      if (cocosFindByName('blSelect')) return true;
      if (cocosFindByName('roomSelect')) return true;
      var gc = w.GameCfg;
      if (gc && gc.netConfig && (gc.netConfig.blSelect || gc.netConfig.roomSelect)) {
        var p = panels();
        if (p && !box(p)) return true;
      }
    } catch (eR) {}
    return false;
  }

  function lobbyTryEnter(opts) {
    opts = opts || {};
    if (fishCommLoading()) return { ok: false, why: 'comm_loading' };
    if (fishTableWebActive() && !tableInGame()) {
      return { ok: false, why: 'fish_boot' };
    }
    if (tableInGame()) return { ok: true, why: 'in_table' };
    var mn = pilotResolveMessageName();
    var mm = w.MessageMgr && w.MessageMgr.Instance;
    var gc = w.GameCfg;
    var steps = [];
    var roomPick = !!(gc && gc.netConfig &&
      (gc.netConfig.blSelect || gc.netConfig.roomSelect));

    if (!opts.manual && roomPick && cocosLobbyRoomUiOpen()) {
      return { ok: false, why: 'room_ui_open' };
    }

    if (!roomPick) {
      var qs = cocosFindByName('quickStart');
      if (qs && cocosSimulateClick(qs)) {
        steps.push('quickStart');
        return { ok: true, why: steps.join('+') };
      }
    }

    if (mm && mn && mn.ReqSitSeat && gc && gc.netConfig && gc.netConfig.blLevels) {
      var bl = lobbyPickBlLevel();
      var range = gc.netConfig.blLevels[bl] || gc.netConfig.blLevels[0];
      if (range && range.length >= 2) {
        try {
          if (gc.login) gc.login.blLevel = bl;
        } catch (eBl) {}
        mm.emit(mn.ReqSitSeat, { cmd: 1, param0: range[0], param1: range[1] });
        steps.push('ReqSitSeat:' + range[0] + '-' + range[1]);
        return { ok: true, why: steps.join('+') };
      }
    }

    if (!roomPick && mm && mn && mn.ShowRoomPanel && gc && gc.netConfig) {
      mm.emit(mn.ShowRoomPanel);
      steps.push('ShowRoomPanel');
      var qs2 = cocosFindByName('quickStart');
      if (qs2 && cocosSimulateClick(qs2)) steps.push('quickStart');
      return { ok: true, why: steps.join('+') };
    }

    var style = requireSceneComponent(function (x) {
      return x && typeof x.quickStart === 'function';
    });
    if (!roomPick && style && style.quickStart) {
      try {
        var cap = gc && gc.netConfig && gc.netConfig.tableCount ? gc.netConfig.tableCount - 1 : 0;
        style.quickStart(Math.max(0, cap));
        steps.push('style.quickStart');
        return { ok: true, why: steps.join('+') };
      } catch (eQs) {}
    }

    var loader = requireSceneComponent(function (x) {
      return x && typeof x.enterGame === 'function';
    });
    if (loader && loader.enterGame) {
      try {
        loader.enterGame();
        steps.push('enterGame');
        return { ok: true, why: steps.join('+') };
      } catch (eEg) {}
    }

    return { ok: false, why: steps.length ? steps.join('+') : 'no_path' };
  }

  function lobbyAutoEnterTick() {
    var st = coachSettingsLoad();
    if (!st.pilotAutoReenter || !pilotEnabled() || !coachMasterOn()) return;
    if (!coachHeavyHooksAllowed() && !tableInGame()) return;
    if (S.tableScene !== 'lobby') return;
    if (tableInGame()) return;
    if (fishCommLoading()) return;
    if (fishTableWebActive()) return;
    if (cocosLobbyRoomUiOpen()) return;
    try {
      var gc0 = w.GameCfg;
      if (gc0 && gc0.netConfig && (gc0.netConfig.blSelect || gc0.netConfig.roomSelect)) return;
    } catch (eRp) {}
    var now = Date.now();
    if (S._lobbyEnterBusy && now - S._lobbyEnterBusy < 11000) return;
    if (S._leaveSentAt && now - S._leaveSentAt < 2500) return;
    var res = lobbyTryEnter();
    S._lobbyEnterBusy = now;
    S._lobbyDiag = { t: now, res: res };
    if (res.ok) {
      policyLogPush('lobby_enter', res);
      S._pilotHudWhy = 'lobby:' + res.why;
    }
  }

  function fishIsBombFish(fo) {
    if (!fo) return false;
    var wv = worthForType(fo.type);
    if (wv != null && isTailWorth(wv)) return true;
    if (fo.type && PRIORS.tailIds && PRIORS.tailIds[String(fo.type)]) return true;
    var ev = entValForFish(fo);
    if (ev === 25) return true;
    return false;
  }

  function pilotSkillsEnabled() {
    var st = coachSettingsLoad();
    return pilotEnabled() && st.pilotUseSkills !== false;
  }

  var SKILL_BTN_CACHE = { t: 0, list: [] };
  function cocosFindSkillButtons() {
    var now = Date.now();
    if (now - SKILL_BTN_CACHE.t < SKILL_BTN_CACHE_MS && SKILL_BTN_CACHE.list.length) {
      return SKILL_BTN_CACHE.list;
    }
    var scene = w.cc && w.cc.director && w.cc.director.getScene();
    if (!scene) return SKILL_BTN_CACHE.list;
    var out = [];
    var re = /lock|auto|skill|prop|item|bing|freeze|bomb|skill/i;
    cocosWalk(scene, function (n, d) {
      if (d > 13 || out.length >= 8) return;
      var nm = String(n.name || '');
      if (!re.test(nm)) return;
      if (n.activeInHierarchy === false) return;
      out.push(n);
    }, 0);
    SKILL_BTN_CACHE.t = now;
    SKILL_BTN_CACHE.list = out;
    return out;
  }

  function pilotMaybeSkills(act, shoot) {
    if (!pilotSkillsEnabled() || !act || !shoot) return false;
    var now = Date.now();
    if (S._skillLastAt && now - S._skillLastAt < 1800) return false;
    if (!box(panels())) return false;
    var mode = coachSettingsLoad().pilotSkillsMode || 'auto';
    var wantBomb = fishIsBombFish(shoot.fo);
    var want = act.schoolPriority || act.tailBoost || wantBomb;
    if (!want && mode !== 'aggressive') return false;

    var btns = cocosFindSkillButtons();
    for (var i = 0; i < btns.length; i++) {
      var nm = String(btns[i].name || '').toLowerCase();
      if (mode === 'bomb_only' && nm.indexOf('bomb') < 0 && nm.indexOf('lock') < 0) continue;
      if (cocosSimulateClick(btns[i])) {
        S._skillLastAt = now;
        S._skillDiag = { t: now, btn: btns[i].name, mode: mode };
        return true;
      }
    }

    if ((act.tailBoost || wantBomb) && shoot.fo && shoot.fo.node) {
      try {
        var mn = pilotResolveMessageName();
        var mm = w.MessageMgr && w.MessageMgr.Instance;
        if (mm && mn && mn.SpecialShot) {
          mm.emit(mn.SpecialShot, shoot.fo.node);
          S._skillLastAt = now;
          S._skillDiag = { t: now, special: true, mode: mode };
          return true;
        }
      } catch (eSp) {}
    }
    return false;
  }

  /* Hub/tier passes may change betSuggest after coachAction computed fire. */
  function reconcilePolicyFire(act) {
    if (!act || act.fire !== false) return act;
    if (act.leave || act.mode === 'stop_loss' || act.mode === 'take_profit' ||
        act.mode === 'leave' || act.mode === 'broke' || act.mode === 'observe') return act;
    var fs = normBet(pilotFireStake());
    var bs = act.betSuggest != null ? normBet(act.betSuggest) : normBet(act.betTarget);
    if (bs >= fs) {
      act.fire = true;
      if (act.reason === 'bet_mismatch') act.reason = 'bet_aligned';
    }
    return act;
  }

  function coachAction(adv) {
    syncAuthoritativeBet(panels());
    try { noteSeatDeathCheck(); } catch (eDth) {}
    var V = verdict();
    var ps = policySettings();
    var cold = adv ? coldStreakCall() : null;
    var starve = adv ? starvationCall() : null;
    var wire = liveWireTargets();
    var conf = policyConfidence();
    var probe = policyInProbe();
    var net = V.net;
    var mode = 'play';
    var reason = '';
    var fire = true;
    var leave = false;
    var betUrgent = false;
    var tailBoost = S.tailSpawnN >= 2;
    var schoolPriority = !!(
      (S.lastSchoolAt && Date.now() - S.lastSchoolAt < 50000) ||
      (S.lastSchoolSpawnAt && Date.now() - S.lastSchoolSpawnAt < 45000)
    );
    var hubPatSchool = hubPatternDirective();
    if (hubPatSchool && hubPatSchool.action === 'target_schools' &&
        (+hubPatSchool.confidence || 0) >= 0.5) {
      schoolPriority = true;
    }
    var trapHeavy = wire.trap >= 3 && wire.sweet === 0;

    if (!adv && !ps.pilotObserve) {
      return {
        fire: false, betTarget: probeStakeBet(), betUrgent: false, leave: false,
        retarget: true, mode: 'observe', reason: 'observe', confidence: conf,
        tailBoost: tailBoost, schoolPriority: schoolPriority, trapHeavy: trapHeavy,
        bulletBudget: BULLETS_SOLO, pauseMs: PILOT_PAUSE_MS, V: V
      };
    }

    if (S.myShots >= 12 && S.balance !== null && +S.balance <= 0) {
      return {
        fire: false, betTarget: V.bet, betUrgent: false, leave: false,
        mode: 'broke', reason: 'broke', confidence: conf,
        tailBoost: false, schoolPriority: schoolPriority, trapHeavy: trapHeavy,
        bulletBudget: 0, pauseMs: PILOT_PAUSE_MS, V: V
      };
    }

    if (ps.sessionStopProfit > 0 && net !== null && net >= ps.sessionStopProfit) {
      fire = false;
      mode = 'take_profit';
      reason = 'take_profit';
      leave = true;
    }
    if (ps.sessionMaxLoss > 0 && net !== null && net <= -ps.sessionMaxLoss) {
      fire = false;
      mode = 'stop_loss';
      reason = 'stop_loss';
      leave = true;
    }

    var betTarget = policyBetTarget(V, { tailBoost: tailBoost, forceReduce: false });

    if (probe) {
      mode = mode === 'play' ? 'probe' : mode;
      if (cold && cold.mode === 'leave') {
        cold = {
          mode: 'reduce',
          txt: 'PROBING table — need more shots before leave (' +
            Math.max(0, ps.probeMinShots - S.myShots) + ' shots / ' +
            Math.max(0, Math.ceil((ps.probeMinMs - (Date.now() - S.phaseStart)) / 1000)) + 's left)'
        };
      }
    } else if (cold && cold.mode === 'leave') {
      var severe = net !== null && net < -Math.max(400, normBet(S.bet) * 25);
      if (conf < effectiveLeaveMinConf() && !severe && ps.policyMode !== 'conservative') {
        cold = { mode: 'reduce', txt: cold.txt + ' (low confidence — stepping bet first)' };
        adviceLogPush('leave_downgrade', { conf: conf, net: net });
      }
    }

    var fireStake = pilotFireStake();

    if (starve && (starve.state === 'starved' || starve.state === 'dry')) {
      S._starvationState = starve.state;
      if (!shouldBlockDefensiveAdvice()) {
        mode = 'starved';
        reason = starve.state;
        betTarget = policyBetTarget(V, { forceReduce: true });
        betUrgent = ps.pilotBetMatch;
        /* Only wait for a bet change the pilot can actually make. Auto-bet off
           used to leave fire=false forever at whatever stake was set by hand.
           Compare floored suggestion — raw policy 1¢ + stake floor 5¢ must not
           freeze fire while the cannon is already at 2¢. */
        var starveWant = clampBetSuggestOnly(stakeClampTarget(betTarget));
        if (normBet(starveWant) < normBet(fireStake) && ps.pilotBetMatch && pilotAutoBetOn()) fire = false;
        else {
          fire = true;
          reason = 'starved_retarget';
        }
      } else {
        mode = 'play';
        reason = 'starved_retarget_hot';
        fire = true;
      }
    }

    /* Kills firing but not paying (see payStarvationCall). This is the case the
       kill-rate starvation check cannot see: 96% kills/shot while 80% of kills
       pay 0¢. Handled below, after every other mode branch has had its say. */

    if (cold && cold.mode === 'reduce' && !shouldBlockDefensiveAdvice()) {
      mode = 'reduce';
      reason = 'reduce';
      betTarget = policyBetTarget(V, { forceReduce: true });
      betUrgent = ps.pilotBetMatch;
      var reduceWant = clampBetSuggestOnly(stakeClampTarget(betTarget));
      if (normBet(reduceWant) < normBet(fireStake) && ps.pilotBetMatch && pilotAutoBetOn()) fire = false;
    }

    if (cold && cold.mode === 'leave' && !probe && mode !== 'stop_loss') {
      leave = !!S.pilotAutoLeave;
      /* Inside the roll's session target, a cold patch is expected noise. Do
         not end the run before the window where the money actually appears
         (8-20 min is 40x the 2-4 min bucket), so degrade to a reduce and keep
         firing while the session is still short of its target. */
      var sTgt = sessionLengthTarget();
      var sDwell = Date.now() - (S.phaseStart || Date.now());
      var sNet = sessionWalletNet();
      var insideTarget = sDwell < sTgt.targetMs;
      var notBleedingHard = (sNet == null || S.sessionStartBal == null ||
                             sNet > -+S.sessionStartBal * 0.35);
      if (leave && insideTarget && notBleedingHard && !shouldBlockDefensiveAdvice()) {
        leave = false;
        mode = 'reduce';
        reason = 'session_target';
        fire = true;
        betTarget = policyBetTarget(V, { forceReduce: true });
        betUrgent = ps.pilotBetMatch && pilotAutoBetOn();
      } else if (leave) {
        mode = 'leave';
        reason = 'leave';
        fire = false;
      } else {
        /* Auto-leave off: a "leave" call used to stop the BOT outright and nothing
           ever cleared it. Degrade to a reduce so the pilot steps the stake down
           and keeps firing instead of going quiet at a cold tier. */
        mode = 'reduce';
        reason = 'cold_hold';
        fire = true;
        betTarget = policyBetTarget(V, { forceReduce: true });
        betUrgent = ps.pilotBetMatch && pilotAutoBetOn();
      }
      adviceLogPush('leave', { conf: conf, txt: cold.txt });
    }

    var hubN = liveAdvisorActive();
    if (hubN && hubN.suggestLeave && liveAdvisorEnabled() && !probe && mode === 'play' &&
        conf >= effectiveLeaveMinConf() + 0.04) {
      mode = 'leave';
      reason = 'advisor';
      leave = true;
      fire = false;
      adviceLogPush('leave', { conf: conf, txt: hubN.brief || 'hub advisor', advisor: true });
    }

    /* Session length is the strongest outcome signal we have. Measured across
       124 sessions:
          1-2 min  mean net  +1,739   winners  7/19
          2-4 min  mean net    +481   winners 10/40   <- the hole
          4-8 min  mean net +10,870   winners 18/39
          8-20 min mean net +69,539   winners 15/25
       A table that is merely flat for 2-4 minutes is not a table worth leaving.
       Hold the exit while the session is short and not genuinely bleeding, so a
       cold patch cannot end the run before the cluster that carries the average
       has a chance to land. */
    if (leave && reason !== 'stop_loss' && reason !== 'take_profit' && reason !== 'giveback') {
      var dwell = Date.now() - (S.phaseStart || Date.now());
      var netNow = sessionWalletNet();
      var startBal = S.sessionStartBal;
      var bleed = (netNow != null && startBal != null && +startBal > 0)
        ? (netNow / +startBal) : 0;
      /* Minimum dwell now comes from the ROLL, not a fixed ladder: a session
         should aim for the paying window (~8 min) when the roll can fund it,
         and accept a shorter one when it cannot. Real damage still earns an
         earlier exit. */
      var minDwell = sessionMinDwell(bleed);
      if (dwell < minDwell) {
        S._leaveDeferred = { t: Date.now(), dwell: dwell, min: minDwell, mode: mode, reason: reason };
        leave = false;
        fire = true;
        if (mode === 'leave') { mode = 'play'; reason = reason || 'short_session'; }
      } else {
        S._leaveDeferred = null;
      }
    }

    if (trapHeavy && mode === 'play') {
      reason = reason || 'traps';
    }

    /* Pay-starve wins over play/reduce: kills are landing but not paying.
       Evaluated after every other mode branch so a "play" from a kill-rate rich
       table cannot mask a dead pay rate. */
    var payStarve = (adv && mode !== 'stop_loss' && mode !== 'take_profit' && !leave)
      ? payStarvationCall() : null;
    if (payStarve && (mode === 'play' || mode === 'reduce' || mode === 'paystarved')) {
      mode = 'paystarved';
      reason = 'kills_not_paying';
      var downBet = normBet(fireStake);
      /* LATCH the decision.

         This branch re-derives its step-down from scratch every tick, using the
         live tier table, which changes as shots land. Combined with the dwell
         timer that produced a slow ladder walk (1 -> 300 -> 500 cycling, all
         samples paystarved). Once pay-starve decides a target tier it keeps it
         until the evidence materially changes, so the stake settles. */
      var latch = S._psLatch;
      var latchFresh = latch && (Date.now() - latch.t) < PAYSTARVE_LATCH_MS;
      if (latchFresh && normBet(latch.tier) <= maxAffordableBet()) {
        downBet = Math.min(normBet(fireStake), normBet(latch.tier));
        S._payStarve = payStarve;
        S._payStarveAtFloor = normBet(downBet) >= normBet(fireStake);
        betTarget = clampBetSuggestOnly(downBet);
      } else {
        /* Step down ONE rung, not to the bottom.

           This loop walked the whole ladder down to the cheapest tier that was
           not measured cold, so a 200c stake collapsed straight to 1c on a single
           pay-starve reading. Worse, the reading it keyed on was mostly noise:
           zeroShare 0.775 tripped the 0.75 threshold while `payback` was 0.973,
           i.e. paying kills had returned 97% of stake. A tier that pays back
           near par is not "kills not paying" - the zero-kill count is just the
           normal shape of a fat-tailed payout (a few kills carry the return). */
        var keepPar = payStarve.payback != null && payStarve.payback >= 0.85;
        if (!keepPar) {
          /* Same philosophy as the tier step-down: prefer a lower tier that is
             measurably BETTER, not merely lower. Falling to a tier we already
             know loses trades a paying stake for a worse one. */
          var pbCur = tierPaybackForBet(normBet(fireStake));
          var better = null, unm = null;
          for (var pi = BETS.length - 1; pi >= 0; pi--) {
            var cb = BETS[pi];
            if (cb >= normBet(fireStake) || cb > maxAffordableBet()) continue;
            var pbL = tierPaybackForBet(cb);
            if (pbL !== null && pbCur !== null && pbL > pbCur * 1.05) { better = cb; break; }
            if (pbL === null && unm === null) unm = cb;
          }
          if (better !== null) downBet = better;
          else if (unm !== null) downBet = unm;
          else downBet = normBet(fireStake);   /* nothing better: hold */
          /* never more than two tiers below the current stake in one decision */
          var floorTwoDown = 1;
          for (var pj = 0; pj < BETS.length; pj++) {
            if (BETS[pj] < normBet(fireStake)) floorTwoDown = BETS[pj];
            if (BETS[pj] >= normBet(fireStake) / 8) break;
          }
          if (downBet < floorTwoDown) downBet = floorTwoDown;
        }
        downBet = Math.max(1, downBet);
        /* A step-down must respect affordability even when NO lower tier
           qualifies: with maxAfford below the current stake the loop skipped
           every candidate and left downBet at the current stake, i.e. above the
           ceiling it was supposed to enforce. */
        if (downBet > maxAffordableBet()) downBet = maxAffordableBet();
        downBet = stakeClampTarget(downBet);
        /* Latch it so the settled stake is not re-derived every tick. */
        S._psLatch = { tier: downBet, t: Date.now() };
        /* At the bottom tier there is nowhere to step down. Re-asserting the
           same "step down to 1c" every tick achieved nothing except holding
           mode at paystarved: live watch showed 5 of 7 samples stuck there at
           1c while the wallet drifted only -36c over 194 shots. In that case
           the pace brake is the correct response, so stay in a PACE-only
           state. */
        var atFloor = normBet(downBet) >= normBet(fireStake) &&
                      normBet(fireStake) <= BETS[0];
        if (atFloor) {
          S._payStarve = payStarve;
          S._payStarveAtFloor = true;
        } else {
          S._payStarveAtFloor = false;
          betTarget = clampBetSuggestOnly(downBet);
          betUrgent = ps.pilotBetMatch;
          S._payStarve = payStarve;
        }
      }
    } else if (mode === 'play' || mode === 'reduce') {
      S._payStarve = null;
      S._payStarveAtFloor = false;
      S._psLatch = null;
    }

    /* Flat-table leave, evaluated last so it is the final word.
       The cold-streak call keys on shots-since-last-kill, which resets on every
       kill; a busy table landing worthless kills therefore never registers as
       cold. This measures shots at the current tier against the wallet. */
    if (ps.pilotAutoLeave && !leave && adv && mode !== 'stop_loss' && mode !== 'take_profit') {
      /* Early read first: a weak opening (<=0.40 RTP once the sample covers
         enough spend) recovered in only 2 of 12 sessions, so it is a stronger
         signal than the flat-table rule and should win. */
      var early = earlySessionRead();
      S._earlyRead = early;
      /* Giveback first: this is the operator's exact complaint - the roll
         climbed and then surrendered the peak while RTP still looked healthy.
         It outranks the other leave rules because none of them measure how
         much of a BANKED gain was lost. */
      var gb = givebackCall();
      var lrc = lossRateCall();
      var tp = takeProfitCall();
      if (tp) {
        /* Measured best: exit at +50% on the visit. Outranks giveback because
           giveback only fires once a third of the gain is ALREADY gone. */
        mode = 'take_profit';
        reason = 'take_profit';
        leave = true;
        fire = false;
        S._flatCall = tp;
        adviceLogPush('leave', { conf: conf, txt: tp.txt });
      } else if (gb) {
        mode = 'leave';
        reason = 'giveback';
        leave = true;
        fire = false;
        S._flatCall = gb;
        adviceLogPush('leave', { conf: conf, txt: gb.txt });
      } else if (lrc) {
        mode = 'leave';
        reason = 'loss_rate';
        leave = true;
        fire = false;
        S._flatCall = lrc;
        adviceLogPush('leave', { conf: conf, txt: lrc.txt });
      } else if (early.ready && early.confident && early.kind === 'weak') {
        mode = 'leave';
        reason = 'early_weak';
        leave = true;
        fire = false;
        S._flatCall = {
          mode: 'leave', early: true, rtp: early.rtp, spent: early.spent,
          txt: 'WEAK OPEN - ' + (early.rtp * 100).toFixed(0) + '% back over ' +
               early.spent + 'c - LEAVE'
        };
        adviceLogPush('leave', { conf: conf, txt: S._flatCall.txt });
      } else {
        var flat = flatTableCall();
        if (flat) {
          mode = 'leave';
          reason = 'flat_table';
          leave = true;
          fire = false;
          S._flatCall = flat;
          adviceLogPush('leave', { conf: conf, txt: flat.txt });
        } else {
          S._flatCall = null;
        }
      }
    }

    /* Max auto bet is a ceiling for suggestions/auto-raise, never a minimum fire stake. */
    var betSuggest = clampBetSuggestOnly(stakeClampTarget(betTarget));
    if (pilotEnabled() && pilotAutoBetOn() && !leave && !payStarve && !policyInCrisis() &&
        (mode === 'play' || mode === 'probe' || mode === 'reduce')) {
      var recFloor = bankrollProbeFloor();
      var curStake = normBet(fireStake);
      if (curStake < recFloor) {
        var lift = Math.max(normBet(betSuggest), recFloor);
        if (stakeRecoveryPermitted(lift) || betRaisePermitted(lift)) {
          betSuggest = clampBetSuggestOnly(lift);
          if (normBet(betSuggest) > curStake) betUrgent = true;
        }
      }
    }
    betTarget = fireStake;
    if (pilotEnabled() && ps.pilotBetMatch) {
      var needDown = normBet(betSuggest) < normBet(fireStake);
      var affordStake = maxAffordableBet();
      /* "Wait for bet match" only makes sense when auto-bet can actually move the
         stake. With auto-bet off nothing syncs the bet, so gating fire here froze
         the BOT at whatever tier the player last tapped. */
      var canSyncBet = pilotAutoBetOn();
      if (needDown && (mode === 'reduce' || mode === 'starved' || mode === 'paystarved')) {
        betUrgent = canSyncBet;
        if (normBet(fireStake) > affordStake) {
          betSuggest = Math.min(normBet(betSuggest), affordStake);
          fire = true;
          reason = reason || 'bet_over_afford';
        } else if (canSyncBet) {
          fire = false;
          reason = reason || 'bet_mismatch';
        }
      } else if (normBet(fireStake) > affordStake) {
        betUrgent = canSyncBet;
        betSuggest = Math.min(normBet(betSuggest), affordStake);
        fire = true;
        reason = reason || 'bet_over_afford';
      } else if (normBet(betSuggest) > normBet(fireStake) && pilotAutoBetOn() && !policyInCrisis()) {
        betUrgent = true;
      }
      /* Reduce/starve set fire=false from raw policy tier; stake floor may have
         lifted betSuggest to the current cannon — clear the stale hold. */
      if (!leave && fire === false &&
          (reason === 'reduce' || reason === 'bet_mismatch' || reason === 'starved' ||
           mode === 'paystarved' || mode === 'reduce') &&
          normBet(betSuggest) >= normBet(fireStake)) {
        fire = true;
        if (reason === 'bet_mismatch') reason = 'bet_aligned';
      }
    }

    var bulletBudget = schoolPriority ? Math.ceil(BULLETS_SCHOOL) : Math.ceil(BULLETS_SOLO);
    if (tailBoost) bulletBudget = Math.ceil(BULLETS_SOLO * 1.2);

    /* ---- pace is the FIRST brake, not the last --------------------------
       When the stake starts bleeding the cheapest correction is to change how
       we fire, not what we stake. Dropping from 300c to 2c throws away a tier
       that already proved it pays, and the cheap tiers are measurably worse
       (25c 0.87 vs 1c 0.09 on live data). So: slow the cadence, shrink the
       burst, and only step the tier down when the tier ITSELF is the problem.

       paceBrake() returns 1 (normal) .. ~2.2 (heavily throttled). */
    var pace = paceBrake();
    var boost = paceBoost();
    var pauseMs = PILOT_PAUSE_MS;
    if (pace > 1.01) {
      pauseMs = Math.round(pauseMs * pace);
      /* fewer bullets per burst, but never a single shot: a 1-shot "burst" is
         indistinguishable from steady fire once the pause is paid. */
      bulletBudget = Math.max(3, Math.round(bulletBudget / Math.min(2, pace)));
      schoolPriority = true;   /* schools are the highest value per bullet */
    } else if (boost < 0.99) {
      /* ahead of start: press the pace a little, the sample rate improves too */
      pauseMs = Math.round(pauseMs * boost);
    }
    if (mode === 'probe') pauseMs = Math.max(pauseMs, 2400);
    else if (mode === 'paystarved') {
      /* Cheap kills that pay nothing are pure spend. Slow the cadence and stop
         spraying: fewer, more deliberate shots until the pay rate recovers. */
      pauseMs = Math.max(pauseMs, 2600);
      bulletBudget = Math.max(4, Math.round(bulletBudget * 0.6));
      schoolPriority = true;
      S._payStarvePace = pauseMs;
    }
    else if (mode === 'starved') pauseMs = Math.max(pauseMs, 2100);
    else if (mode === 'reduce') pauseMs = Math.max(pauseMs, 1850);
    else if (trapHeavy) pauseMs = Math.max(pauseMs, 1700);
    /* Low tiers do not need a slow cannon: at 1-2c a shot is nearly free, so
       the old 2200/1950ms floor there only reduced the sample rate. */
    if (normBet(fireStake) <= 1) pauseMs = Math.max(pauseMs, 1200);
    else if (normBet(fireStake) <= 2) pauseMs = Math.max(pauseMs, 1100);
    if (conf < 0.45) pauseMs = Math.round(pauseMs * 1.15);

    S.tableState = estimateTableState();

    /* Mood-adaptive fire pattern. Kills cluster hard (81.9% within 2 shots), so
       in a paying mood the burst should be long enough to ride a whole cluster
       (p75 = 17 shots) instead of the 3-shot default; in dead water short
       probes re-evaluate sooner. This REPLACES the flat burst/pause above for
       the burst length, keeping the pace brake's pause scaling. */
    try {
      var starveMood = (starve && starve.state) ? starve.state : null;
      var pat = moodFirePattern(S.tableState && S.tableState.state, starveMood, pace);
      bulletBudget = Math.max(bulletBudget, pat.burstCap);
      /* never let the pattern speed past what the pace brake allows */
      pauseMs = Math.max(Math.round(PILOT_PAUSE_MS * Math.min(pace, 2.2)) , pat.pauseMs);
      S._firePattern = { label: pat.label, burst: pat.burstCap, pause: pauseMs };
    } catch (ePat2) {}

    /* Ratchet: protect a banked gain rather than chasing it back.
       Runs AFTER pay-starve so its step-down is the last word - previously the
       ratchet fired but pay-starve then overwrote betTarget, so a protected
       gain kept being re-staked at the losing tier. */
    try {
      var rat = ratchetUpdate();
      S._ratchet = rat;
      if (rat && rat.protect && !leave && mode !== 'stop_loss' && mode !== 'take_profit') {
        mode = 'reduce';
        reason = 'ratchet';
        /* step to a tier that actually PAID here, not merely a lower one */
        var ratDown = ratchetTargetTier(normBet(fireStake));
        betTarget = clampBetSuggestOnly(stakeClampTarget(ratDown));
        betUrgent = ps.pilotBetMatch && pilotAutoBetOn();
      }
    } catch (eRat) {}
    S._policyBetTargetFinal = betTarget;

    if (S.tableState.state === 'seat_hot' || S.tableState.state === 'big_prize') {
      if (mode === 'play' && !leave) tailBoost = true;
    }
    /* dry_after_big: the table just paid big and measurably goes quiet. Change
       the METHOD rather than the stake - slow the cadence and shorten the burst
       so the dry stretch is ridden cheaply, and do not raise into it. */
    if (S.tableState.state === 'dry_after_big' && mode === 'play' && !leave) {
      pauseMs = Math.max(pauseMs, 2100);
      bulletBudget = Math.max(2, Math.min(bulletBudget, 3));
      tailBoost = false;
    }
    if (S.tableState.state === 'paying_cheap' && mode === 'play' && !leave) {
      /* cheap kills keep arriving: press the cadence, that is where the rate is */
      pauseMs = Math.min(pauseMs, 1200);
    }
    if (S.tableState.state === 'seat_cold' || S.tableState.state === 'table_dry') {
      if (!shouldBlockDefensiveAdvice() && mode === 'play') {
        pauseMs = Math.max(pauseMs, 1900);
      }
    }
    var act = {
      fire: fire,
      betTarget: betTarget,
      betSuggest: betSuggest,
      betUrgent: betUrgent,
      leave: leave,
      leaveReason: leave ? reason : '',
      retarget: mode === 'starved' || trapHeavy,
      mode: mode,
      reason: reason,
      confidence: conf,
      probe: probe,
      tailBoost: tailBoost,
      schoolPriority: schoolPriority,
      trapHeavy: trapHeavy,
      cold: cold,
      starve: starve,
      bulletBudget: bulletBudget,
      pauseMs: pauseMs,
      tableState: S.tableState,
      V: V
    };
    act = applyHubPatternToAct(act, S.tableState);
    act = reconcilePolicyFire(act);
    S._policyDiag = { t: Date.now(), act: act };
    var nowPL = Date.now();
    if (nowPL - (S._policyLogAt || 0) > 2200) {
      S._policyLogAt = nowPL;
      policyLogPush('coach_action', {
        mode: act.mode, fire: act.fire, leave: act.leave, betTarget: act.betTarget,
        conf: act.confidence, probe: act.probe, bossId: S.bossId,
        tableState: S.tableState && S.tableState.state
      });
    }
    try { policyAdviceTransitions(act); } catch (ePat) {}
    return act;
  }

  /* ---- pilot v1: game lock + paced single shots (no hold-to-autofire) ---------
     Uses Player.relock / getLockFishByPos (same path as tap-to-lock) and
     weapon.curGun.readyShot(node, true). The second arg blocks the laser gun's
     _autoFire ramp; each call is one bullet, paced by coach advice. */
  var PILOT_BURST_MAX = 3;
  var PILOT_BURST_KILL_EXTRA = 2;
  var PILOT_PAUSE_MS = 1400;
  var PILOT_LEAVE_HOLD_MS = 14000;
  /* A leave must persist this long before it is executed. Was 14s, which on a
     2-4 minute session is a large fraction of the run and turned a brief cold
     patch into an exit. Sessions under 4 minutes carry the worst mean net. */
  var PILOT_LEAVE_HOLD_SHORT_MS = 26000;
  var PILOT_FRAME_MS = 100;       /* cap pilot policy+rank work (~10 Hz); shots still paced by minIv */
  var POLICY_CACHE_MS = 90;
  var FISH_LIST_CACHE_MS = 95;
  var SKILL_BTN_CACHE_MS = 5000;

  function pilotEnabled() {
    try { if (w.__ORION_PILOT) return true; } catch (e) {}
    return !!S.pilotOn;
  }

  function pilotPlayerMayShoot(player) {
    if (!player) return false;
    if (player.master === true) return true;
    if (player.master === false) {
      try {
        var lg = w.GameCfg && w.GameCfg.login;
        if (lg && lg.seatID != null && player.seatID != null &&
            +player.seatID === +lg.seatID) return true;
      } catch (eM) {}
      return false;
    }
    return true;
  }

  function pilotMyPlayer() {
    try {
      var pm = w.PlayerMgr;
      if (!pm || !pm.getPlayer) return null;
      var seat = null;
      var lg = w.GameCfg && w.GameCfg.login;
      if (lg && lg.seatID !== undefined && lg.seatID !== null) seat = +lg.seatID;
      if (seat == null || isNaN(seat)) {
        var sid = mySeatId();
        if (sid != null) seat = sid - 1;
      }
      if (seat == null || isNaN(seat) || seat < 0) return null;
      return pm.getPlayer(seat);
    } catch (e2) { return null; }
  }

  function pilotFishEntity(shoot) {
    if (!shoot || !shoot.fo) return null;
    try {
      var fm = w.FishMgr;
      if (!fm) return null;
      var key = fishEntityKey(shoot.fo.id);
      var sync = parseInt(key, 10);
      if (!isNaN(sync) && fm.getFishBySyncID) {
        var hit = fm.getFishBySyncID(sync);
        if (hit) return hit;
      }
      var list = fm._activeFishes;
      if (list) {
        var node = shoot.fo.node;
        var nm = node && node.name ? String(node.name) : '';
        for (var i = 0; i < list.length; i++) {
          var af = list[i];
          try {
            if (af.node === node) return af;
            if (nm && af.node && String(af.node.name) === nm) return af;
            if (af.syncID != null && String(af.syncID) === key) return af;
            if (af.fishId != null && String(af.fishId) === shoot.fo.type) return af;
          } catch (e3) {}
        }
      }
    } catch (e4) {}
    return null;
  }

  function pilotCanAimWithoutLock(player) {
    try {
      var gun = player && player.weapon && player.weapon.curGun;
      if (!gun) return false;
      if (typeof gun.readyShot === 'function') return true;
      if (typeof gun.rotateGun === 'function' && player.weapon.shot) return true;
      if (typeof player.shot === 'function' && gun.getShotWorldXYPos) return true;
    } catch (eA) {}
    return false;
  }

  function pilotSuppressAutoFire(player) {
    try {
      var gun = player.weapon && player.weapon.curGun;
      if (gun && gun._autoFire) gun._autoFire = false;
    } catch (e) {}
  }

  function pilotClearLock(player) {
    if (!player) return;
    try {
      pilotSuppressAutoFire(player);
      if (player.relock) player.relock(null);
    } catch (e) {}
    S.pilotLockedId = null;
    S.pilotBurst = 0;
    /* Clear the pace clock too. Leaving pilotLastFire set meant the first shot
       after a re-enable could pass the pace gate immediately, and the HUD read
       "still firing" for a tick after the bot was switched off. */
    S.pilotLastFire = 0;
  }

  /* Returns true (locked), 'aim' (readyShot/rotate path OK without lockFish), or false. */
  function pilotLockTarget(player, shoot) {
    if (!player || !shoot || !shoot.fo || !shoot.fo.node) return false;
    var fish = pilotFishEntity(shoot);
  var locked = false;
    try {
      if (fish && player.relock) {
        try { player.relock(fish); } catch (eR0) {}
        locked = !!player.lockFish;
      }
      if (!locked && fish && fish.getLockPos) {
        try {
          if (fish.getLockPos()) {
            if (player.relock) player.relock(fish);
            locked = !!player.lockFish;
          }
        } catch (eLp) {}
      }
      if (!locked && player.getLockFishByPos) {
        try { player.getLockFishByPos(shoot.fo.node, true); locked = !!player.lockFish; } catch (eP1) {}
        if (!locked) {
          try { player.getLockFishByPos(shoot.fo.node, false); locked = !!player.lockFish; } catch (eP2) {}
        }
      }
    } catch (e) {}
    pilotSuppressAutoFire(player);
    if (locked) return true;
    if (pilotCanAimWithoutLock(player)) return 'aim';
    return false;
  }

  function pilotMinIntervalMs(act) {
    /* Intra-burst cadence, not an average pace. The old values (500-820 ms) were
       spaced to be the *whole* rhythm, so with a 1400 ms burst pause the result
       was one shot every ~1040 ms at 1¢ — evenly spaced, never a burst. Firing
       inside a burst should be quick and slightly irregular; the pause between
       bursts is what carries the pacing. */
    var base = 150;
    var stake = pilotFireStake();
    if (stake <= 1) base = 170;
    else if (stake <= 2) base = 160;
    else if (stake <= 5) base = 150;
    try {
      var pc = paceCall();
      if (pc && pc.mode === 'slow') base = Math.round(base * 1.45);
      else if (pc && pc.mode === 'speed') base = Math.round(base * 0.8);
    } catch (e) {}
    if (act) {
      /* Mode-shortened bursts already slow the cycle; scale the interval gently
         rather than stacking another near-second of delay on top. */
      if (act.mode === 'probe') base = Math.round(base * 1.3);
      if (act.mode === 'starved' || act.mode === 'reduce' || act.mode === 'paystarved') {
        base = Math.round(base * 1.2);
      }
      if (act.trapHeavy) base = Math.round(base * 1.25);
      if (act.confidence != null && act.confidence < 0.5) base = Math.round(base * 1.1);
    }
    var brake = pilotBurnBrake();
    if (brake > 1) base = Math.round(base * brake);
    /* +/-25% jitter so the rhythm does not read as a metronome. */
    return Math.max(90, Math.round(base * pilotJitter(0.25)));
  }

  /* Deterministic-per-tick jitter in [1-s, 1+s]. */
  function pilotJitter(spread, seed) {
    var x = Math.sin((seed || 0) + (S.pilotBurst || 0) * 12.9898 + (S.myShots || 0) * 78.233);
    x = x - Math.floor(x);
    return 1 + (x * 2 - 1) * spread;
  }

  function pilotBurstCap(act, shoot) {
    /* bulletBudget in coachAction is stats (bullets per kill), not burst length.
       A 2-shot "burst" is indistinguishable from slow steady fire once the pause
       is over, so the floor here is 3 and a kill window opens it to 5. */
    var cap = Math.max(3, PILOT_BURST_MAX);
    if (act && act.mode === 'probe') cap = Math.min(cap, 3);
    else if (act && (act.mode === 'paystarved' || act.mode === 'starved' ||
                     act.mode === 'reduce')) cap = Math.min(cap, 3);
    else if (act && act.trapHeavy) cap = Math.min(cap, 3);
    var stake = pilotFireStake();
    if (stake <= 1) cap = Math.max(3, Math.min(cap, 4));
    else if (stake <= 2) cap = Math.max(3, Math.min(cap, 4));
    if (shoot && shoot.school) cap = Math.min(7, cap + 2);
    /* Late-session bankroll pressure shortens the burst, but never below 2. */
    if (pilotBurnBrake() >= 1.45) cap = Math.max(2, cap - 1);
    if (S._pilotLastKillAt && Date.now() - S._pilotLastKillAt < 8000) {
      cap += PILOT_BURST_KILL_EXTRA;
    }
    var lockId = S.pilotLockedId;
    if (lockId && S._pilotLockSpend[lockId] >= Math.ceil(cap * 0.85)) {
      cap = Math.max(1, Math.floor(cap * 0.55));
    }
    /* An external controller's burst wins over the mood defaults, but only as
       a CEILING on the derived cap so the kill-window and school bonuses still
       apply. `act.burst` is published through setPolicy(). */
    if (act && act.burst != null && isFinite(+act.burst)) {
      cap = Math.min(cap, Math.max(1, Math.round(+act.burst)));
    }
    return cap;
  }

  function pilotWeaponStake(player) {
    try {
      var weapon = player.weapon;
      if (!weapon) return null;
      var v = weapon._value;
      if (v == null && weapon.getSyncData) v = weapon.getSyncData().v;
      if (v == null) return null;
      return stakeFromWireValue(v);
    } catch (e) { return null; }
  }

  function pilotSyncWeaponBet(player, wantTier) {
    wantTier = normBet(wantTier);
    var weapon = player.weapon;
    if (!weapon || !weapon.adjustBulletVal) return false;
    var cur = pilotWeaponStake(player);
    if (cur === wantTier) return true;
    var steps = 0;
    while (cur !== wantTier && steps < 16) {
      weapon.adjustBulletVal(cur < wantTier);
      cur = pilotWeaponStake(player);
      steps++;
    }
    syncAuthoritativeBet(panels());
    return cur === wantTier;
  }

  function pilotAutoBetOn() {
    return coachSettingsLoad().pilotAutoBet !== false;
  }

  function pilotWalletSwingOn() {
    return coachSettingsLoad().pilotWalletSwing !== false;
  }

  /* One wallet read, one consistent answer.

     `walletCentsSnap()` did a fresh model read while `S.balCredit`/`S.balStore`
     came from the last 2 Hz paint. During play credits move every shot, so the
     split and the total disagreed and the HUD/gates reported figures that could
     not be reconciled. Everything now goes through here. */
  function walletSplit() {
    var pm = playerModelLocal();
    if (pm && pm.cents != null && !isNaN(pm.cents)) {
      var store = (pm.store != null && !isNaN(pm.store)) ? Math.round(pm.store) : 0;
      var credit = Math.round(pm.cents);
      return { credit: credit, store: store, total: credit + store, src: 'player-model' };
    }
    var wc = wireBalanceCents();
    if (wc != null && wc >= 0) {
      return { credit: Math.round(wc), store: 0, total: Math.round(wc), src: 'wire' };
    }
    if (S.balance != null && !isNaN(+S.balance) && +S.balance > 0) {
      return { credit: Math.round(+S.balance), store: 0, total: Math.round(+S.balance), src: 'cache' };
    }
    return null;
  }

  function walletCentsSnap() {
    var sp = walletSplit();
    return sp ? sp.total : null;
  }

  /* Trailing peak/trough on route-47 wallet (cents). Not server RTP phase — reacts
     to the sawtooth you get at min bet after a bankroll drop. */
  function walletSwingSample() {
    if (!pilotWalletSwingOn()) return;
    var c = walletCentsSnap();
    if (c == null) return;
    var now = Date.now();
    if (!S.walletSwing) S.walletSwing = { samples: [], peak: c, trough: c };
    var ws = S.walletSwing;
    var last = ws.samples.length ? ws.samples[ws.samples.length - 1] : null;
    if (last && last.c === c && now - last.t < 400) return;
    ws.samples.push({ t: now, c: c });
    var cut = now - 120000;
    while (ws.samples.length && ws.samples[0].t < cut) ws.samples.shift();
    var peak = c;
    var trough = c;
    for (var i = 0; i < ws.samples.length; i++) {
      peak = Math.max(peak, ws.samples[i].c);
      trough = Math.min(trough, ws.samples[i].c);
    }
    ws.peak = peak;
    ws.trough = trough;
  }

  function sessionProgressBin() {
    /* The miner bins by durMs / sessionLength of the sessions it learned from.
       The client used a hardcoded 10-minute denominator, so a 3-minute sit was
       always read as bin 0 while the hub had called it bin 9 — the phase rules
       could never match. Use the hub's own length when it is published. */
    var dur = Date.now() - (S.t0 || Date.now());
    var endMs = +(S.remoteSessionLengthMs || 0);
    if (!(endMs > 60000)) {
      var hist = S.remoteSessionDurMedianMs || 0;
      endMs = hist > 60000 ? +hist : 600000;
    }
    var p = Math.min(1, Math.max(0, dur / endMs));
    return Math.min(9, Math.floor(p * 10));
  }

  function hubPatternContext() {
    var c = walletCentsSnap();
    var peak = (S.walletSwing && S.walletSwing.peak) || c;
    var trough = (S.walletSwing && S.walletSwing.trough) || c;
    var geom = null;
    if (S._pilotLastShootPack) {
      var pl = pilotMyPlayer();
      if (pl) geom = packShotGeometry(pl, S._pilotLastShootPack);
    }
    return {
      wallet_c: c,
      drawdown_c: (peak != null && c != null) ? peak - c : 0,
      rebound_c: (c != null && trough != null) ? c - trough : 0,
      session_progress_bin: sessionProgressBin(),
      bet_cents: normBet(pilotFireStake()),
      school_recent: !!(S.lastSchoolSpawnAt && Date.now() - S.lastSchoolSpawnAt < 45000),
      angle_bucket: geom && geom.ab != null ? geom.ab : null,
      screen_quad: geom && geom.q ? geom.q : null,
      aim_tag: geom && geom.tag ? geom.tag : null,
      range_band: geom && geom.rb != null ? geom.rb : null,
      muzzle_mx: geom && geom.mx != null ? geom.mx : null,
      muzzle_my: geom && geom.my != null ? geom.my : null,
      seat_rtp: (function () {
        var tr = tierRtpAtBet(normBet(pilotFireStake()));
        return tr ? tr.rtp : null;
      })(),
      table_state: S.tableState && S.tableState.state ? S.tableState.state : null,
      since_kill: effectiveSinceKill(),
      gap_bucket: gapBucketKey(),
      spawn_class: spawnMixClass(hubSpawnMixSlim())
    };
  }

  function hubPatternMatch(when, ctx) {
    if (!when || !ctx) return false;
    if (when.wallet_cents_lt != null && !(ctx.wallet_c != null && ctx.wallet_c < +when.wallet_cents_lt)) return false;
    if (when.drawdown_cents_ge != null && !(ctx.drawdown_c >= +when.drawdown_cents_ge)) return false;
    if (when.session_progress_bin != null && ctx.session_progress_bin !== +when.session_progress_bin) return false;
    if (when.bet_cents_lte != null && !(ctx.bet_cents <= +when.bet_cents_lte)) return false;
    if (when.bet_cents_gte != null && !(ctx.bet_cents >= +when.bet_cents_gte)) return false;
    if (when.seat_rtp_gte != null &&
        !(ctx.seat_rtp != null && ctx.seat_rtp >= +when.seat_rtp_gte)) return false;
    if (when.table_state != null && ctx.table_state !== when.table_state) return false;
    if (when.since_kill_eq != null && ctx.since_kill !== +when.since_kill_eq) return false;
    if (when.since_kill_gte != null && !(ctx.since_kill >= +when.since_kill_gte)) return false;
    if (when.gap_bucket != null && ctx.gap_bucket !== when.gap_bucket) return false;
    if (when.spawn_class != null && ctx.spawn_class !== when.spawn_class) return false;
    if (when.bet_cents_eq != null && ctx.bet_cents !== +when.bet_cents_eq) return false;
    if (when.school_spawn_recent_ms != null && !ctx.school_recent) return false;
    if (when.angle_bucket != null && ctx.angle_bucket !== +when.angle_bucket) return false;
    if (when.screen_quad != null && ctx.screen_quad !== when.screen_quad) return false;
    if (when.aim_tag != null && ctx.aim_tag !== when.aim_tag) return false;
    if (when.range_band != null && ctx.range_band !== +when.range_band) return false;
    return true;
  }

  /* Rules mined from min-bet sessions used to carry bet_cents_lte: 2 and were
     therefore inert at the 5c/10c tiers the session usually ends on. Rescale the
     gate with what the bankroll can actually support instead of dropping it: the
     pattern (phase / angle) is about the table, not about the stake. */
  function hubRuleBetCeiling(when) {
    if (!when) return null;
    var raw = when.bet_cents_lte;
    if (raw == null) return null;
    raw = +raw;
    if (!(raw > 0)) return raw;
    if (raw > 2) return raw;
    var afford = maxAffordableBet();
    /* One step above the mined ceiling, bounded by affordability and the
       max-auto setting, so a 2c rule still speaks at 5c but never at 25c. */
    var up = raw;
    for (var i = 0; i < BETS.length; i++) {
      if (BETS[i] <= raw) continue;
      if (BETS[i] > afford) break;
      up = BETS[i];
      break;
    }
    return Math.min(up, Math.max(raw, afford));
  }

  function hubPatternMatchScaled(when, ctx) {
    if (!when) return false;
    if (when.bet_cents_eq != null) return hubPatternMatch(when, ctx);
    var w2 = when;
    var ceil = hubRuleBetCeiling(when);
    if (ceil != null && +ceil !== +when.bet_cents_lte) {
      w2 = {};
      for (var k in when) {
        if (Object.prototype.hasOwnProperty.call(when, k)) w2[k] = when[k];
      }
      w2.bet_cents_lte = ceil;
    }
    return hubPatternMatch(w2, ctx);
  }

  function hubPatternDirective() {
    var rules = S.remotePatternRules;
    if (!rules || !rules.length) return null;
    walletSwingSample();
    var ctx = hubPatternContext();
    var best = null;
    for (var i = 0; i < rules.length; i++) {
      var r = rules[i];
      if (!hubPatternMatchScaled(r.when, ctx)) continue;
      var conf = +r.confidence || 0;
      if (!best || conf > (+best.confidence || 0)) best = r;
    }
    return best;
  }

  function walletSwingPilotHold() {
    if (!pilotWalletSwingOn() || !pilotEnabled()) return null;
    var now = Date.now();
    var hub = hubPatternDirective();
    /* Hub "ease" rules from phase bins fire at 0.5-0.75 confidence and were
       freezing the BOT for the first ~2 minutes of every session. Outside the
       first probe window only a strong hold is allowed to stop firing entirely. */
    var earlyProbe = policyInProbe() && now - (S.t0 || now) < 150000;
    var holdMin = earlyProbe ? 0.52 : 0.72;
    if (hub && hub.action === 'pilot_hold' && (+hub.confidence || 0) >= holdMin) {
      /* A hold had no expiry: if the matching rule never stopped matching (phase
         bins are 60s wide and wallet bins rarely clear) the BOT simply stopped
         for the rest of the session. Cap it, then force a firing window. */
      if (!S._holds) S._holds = { hubUntil: 0, hubReloadAt: 0 };
      var h = S._holds;
      if (now < h.hubUntil) {
        return { hold: true, why: 'hub-pattern', id: hub.id, c: hubPatternContext().wallet_c };
      }
      if (now >= h.hubReloadAt || !h.hubReloadAt) {
        h.hubUntil = now + 20000;
        h.hubReloadAt = h.hubUntil + 25000;
        S._pilotHoldBypassUntil = h.hubUntil + 12000;
        return { hold: true, why: 'hub-pattern', id: hub.id, c: hubPatternContext().wallet_c };
      }
    }
    walletSwingSample();
    var ws = S.walletSwing;
    if (!ws || ws.samples.length < 5) return null;
    var c = ws.samples[ws.samples.length - 1].c;
    var peak = ws.peak;
    var trough = ws.trough;
    var swing = peak - trough;
    if (swing < 18) return null;
    var drawdown = peak - c;
    var rebound = c - trough;
    /* Wallet still in cents. Thresholds are bankroll-relative: the old flat
       "$4 or more = never hold" let a $5 stack fire continuously from $4.00 down
       to $0.22 with no brake at all. */
    var start = S.sessionStartBal;
    var started = start != null && !isNaN(+start) && +start > 0;
    if (c != null && started && c >= +start * 0.75) return null;
    if (c != null && !started && c >= 400) return null;
    var ddMin = started ? Math.max(20, Math.round(+start * 0.22)) : 32;
    if (drawdown >= ddMin && c < peak - 12 && rebound < 22) {
      return { hold: true, why: 'wallet-drawdown', peak: peak, c: c };
    }
    var floorC = started ? Math.max(10, Math.round(+start * 0.15)) : 22;
    if (c <= floorC && drawdown >= 8) {
      return { hold: true, why: 'wallet-floor', c: c };
    }
    return null;
  }
  /* Bankroll-relative burn brake: scales shot pace and burst length with what is
     left of the session stake so one cold run cannot eat the whole stack at full
     speed. Returns a multiplier >= 1 on the inter-shot interval. */
  function pilotBurnBrake() {
    var c = walletCentsSnap();
    if (c == null) return 1;
    var start = S.sessionStartBal;
    if (start == null || isNaN(+start) || +start <= 0) {
      return c < 100 ? 1.35 : (c < 250 ? 1.15 : 1);
    }
    var frac = c / +start;
    if (frac >= 0.7) return 1;
    if (frac >= 0.45) return 1.18;
    if (frac >= 0.25) return 1.45;
    return 1.85;
  }

  function pilotShotCostCents(stake) {
    stake = normBet(stake);
    /* Bet tier aligns with ~cents per bullet on wire sessions. */
    return Math.max(1, stake);
  }

  /* Force affordable tier when runway < N shots or above maxAffordableBet. */
  function pilotEmergencyAffordableBet(player) {
    if (!player || !player.weapon) return false;
    var c = walletCentsSnap();
    var stake = pilotFireStake();
    var afford = maxAffordableBet();
    var runway = pilotShotCostCents(stake) * EMERGENCY_RUNWAY_SHOTS;
    var needDown = normBet(stake) > afford;
    if (c != null && !needDown) needDown = c < runway;
    if (!needDown) return false;
    var want = afford;
    if (c != null && c < pilotShotCostCents(afford) * EMERGENCY_RUNWAY_SHOTS && afford > 1) {
      for (var i = 0; i < BETS.length; i++) {
        if (BETS[i] >= afford) continue;
        if (c >= pilotShotCostCents(BETS[i]) * EMERGENCY_RUNWAY_SHOTS) { want = BETS[i]; break; }
      }
      if (c < pilotShotCostCents(want) * EMERGENCY_RUNWAY_SHOTS) want = 1;
    }
    var now = Date.now();
    if (S._pilotBetBusy && now - S._pilotBetBusy < 380) return true;
    if (pilotSyncWeaponBet(player, want)) {
      S._pilotBetBusy = now;
      syncAuthoritativeBet(panels());
      S.pilotDiag = {
        t: now, on: true, why: 'emergency-afford',
        want: want, bet: stake, wallet_c: c, runway: runway
      };
      return true;
    }
    S.pilotDiag = {
      t: now, on: true, why: 'emergency-afford-fail',
      want: want, bet: stake, wallet_c: c
    };
    return false;
  }

  function pilotOneStepBetToward(stake, want) {
    stake = normBet(stake);
    want = Math.min(normBet(want), pilotAutoRaiseCap());
    if (want <= stake) return want;
    for (var i = 0; i < BETS.length; i++) {
      if (BETS[i] > stake) return Math.min(BETS[i], want);
    }
    return stake;
  }

  function pilotAutoRaiseAllowed(stepBet, act) {
    stepBet = normBet(stepBet);
    var stake = normBet(pilotFireStake());
    if (stepBet <= stake) return true;
    if (stepBet > pilotAutoRaiseCap()) return false;
    if (policyInCrisis()) return false;
    if (act && act.betUrgent) return true;
    if (betRaisePermitted(stepBet)) return true;
    var ts = S.tableState;
    if (ts && (ts.state === 'seat_hot' || ts.state === 'big_prize' || ts.state === 'room_hot')) {
      if ((sessionWalletNet() || 0) >= 0 && stepBet <= stake * 2) return true;
    }
    if (policyInProbe() && stepBet <= 10) return true;
    if (stakeRecoveryPermitted(stepBet)) return true;
    return false;
  }

  function pilotMaybeSetBet(act) {
    if (!pilotEnabled()) return;
    act = act || coachAction(pilotPolicyAdv());
    var now = Date.now();
    var player = pilotMyPlayer();
    if (!pilotPlayerMayShoot(player) || !player.weapon) return;
    if (pilotEmergencyAffordableBet(player)) return;
    if (!pilotAutoBetOn()) return;
    var stake = pilotFireStake();
    var want = act.betSuggest != null ? act.betSuggest : act.betTarget;
    if (want == null) return;
    want = clampBetSuggestOnly(stakeClampTarget(want));
    var pf = bankrollProbeFloor();
    if (normBet(stake) < pf && !allowBelowProbeFloor() && stakeRecoveryPermitted(pf)) {
      want = Math.max(normBet(want), pf);
    }
    want = Math.min(normBet(want), pilotAutoRaiseCap());
    if (normBet(want) === normBet(stake)) return;
    /* Dwell + anti-flip. Without this the stake walked the whole ladder in ~1s
       steps (1->2->5->10->25->1) because the policy re-proposed a new tier on
       every tick and the read-back refreshed the stability timer. */
    if (!betMayMove()) return;
    /* Reversing direction immediately is the flip-flop; continuing in the same
       direction only needs the dwell above. */
    if (S._betWriteTier != null && S._betPrevTier != null) {
      var lastDir = normBet(S._betWriteTier) > normBet(S._betPrevTier) ? 1 : -1;
      var newDir = normBet(want) > normBet(S._betWriteTier) ? 1 : -1;
      if (lastDir !== newDir && betDwellElapsed() < BET_MIN_DWELL_MS * 2) return;
    }
    var busyMs = (S.pilotDiag && S.pilotDiag.why && String(S.pilotDiag.why).indexOf('bet-sync') >= 0)
      ? 480 : 720;
    if (S._pilotBetBusy && now - S._pilotBetBusy < busyMs) return;

    if (normBet(want) > normBet(stake)) {
      var hubBlock = hubPatternDirective();
      if (hubBlock && hubBlock.action === 'block_bet_raise') return;
      var stepUp = pilotOneStepBetToward(stake, want);
      if (act.betUrgent && normBet(stake) < pf && stakeRecoveryPermitted(normBet(want))) {
        stepUp = Math.min(normBet(want), pilotAutoRaiseCap());
      }
      if (!pilotAutoRaiseAllowed(stepUp, act)) return;
      if (pilotSyncWeaponBet(player, stepUp)) {
        S._pilotBetBusy = now;
        noteBetWrite(stepUp);
        S.pilotDiag = { t: now, on: true, why: 'bet-raised', want: stepUp, bet: stake };
      } else {
        S.pilotDiag = { t: now, on: true, why: 'bet-sync-fail', want: stepUp, bet: stake };
      }
      return;
    }
    var mustDown = normBet(want) < normBet(stake);
    var overAfford = normBet(stake) > maxAffordableBet();
    if (mustDown && (overAfford || act.betUrgent ||
        act.mode === 'reduce' || act.mode === 'starved')) {
      if (normBet(want) < pf && !allowBelowProbeFloor()) return;
      if (overAfford) want = Math.min(normBet(want), maxAffordableBet());
      if (pilotSyncWeaponBet(player, want)) {
        S._pilotBetBusy = now;
        noteBetWrite(want);
        S.pilotDiag = { t: now, on: true, why: 'bet-lowered', want: want, bet: stake };
      } else {
        S.pilotDiag = { t: now, on: true, why: 'bet-sync-fail', want: want, bet: stake };
      }
    }
  }

  function pilotResolveMessageName() {
    if (S._pilotMsgName) return S._pilotMsgName;
    try {
      var req = w.__require;
      var cache = req && req.cache;
      if (cache) {
        for (var id in cache) {
          if (!Object.prototype.hasOwnProperty.call(cache, id)) continue;
          var exp = cache[id] && cache[id].exports;
          if (exp && exp.MessageName && exp.MessageName.GameEnd != null) {
            S._pilotMsgName = exp.MessageName;
            return S._pilotMsgName;
          }
        }
      }
    } catch (e) {}
    /* This Cocos build has no `__require.cache` and no `MessageMgr.Instance`:
       MessageMgr is a CLASS with a static `eventTarget`, and its events are
       registered by NAME ("GameEnd", "GameInit", ...) rather than through a
       MessageName enum. Without these fallbacks pilotTryLeaveTable() returned
       false forever, which is why auto-leave never fired on any build -
       measured live: 78s of accumulated leave dwell and lastLeaveReason null
       while the wallet sat 2025c off its peak. */
    try {
      var mmc = w.MessageMgr;
      var tbl = mmc && mmc.eventTarget && mmc.eventTarget._callbackTable;
      if (tbl && tbl.GameEnd) {
        S._pilotMsgName = { GameEnd: 'GameEnd' };
        return S._pilotMsgName;
      }
    } catch (e2) {}
    return null;
  }

  /* Resolve a usable emitter. MessageMgr may be a singleton OR a class with a
     static eventTarget; accept both rather than assuming one shape. */
  function pilotEmitTarget() {
    var mm = w.MessageMgr;
    if (!mm) return null;
    if (mm.Instance && typeof mm.Instance.emit === 'function') return mm.Instance;
    if (typeof mm.emit === 'function') return mm;
    return null;
  }

  function pilotTryLeaveTable() {
    try {
      var em = pilotEmitTarget();
      var gc = w.GameCfg;
      var mn = pilotResolveMessageName();
      if (em && gc && gc.exitReason && mn && mn.GameEnd != null) {
        em.emit(mn.GameEnd, gc.exitReason.leaveTable);
        return true;
      }
    } catch (e) {}
    return false;
  }

  function pilotMaybeLeave(act) {
    if (!pilotEnabled() || !S.pilotAutoLeave) return;
    act = act || coachAction(advising());
    if (S._leaveSentAt && Date.now() - S._leaveSentAt < 12000) {
      if (panels() && S._leaveRetries < 3 && Date.now() - S._leaveSentAt > 5000) {
        S._leaveRetries++;
        pilotTryLeaveTable();
      }
      return;
    }
    if (!act.leave) {
      S._pilotLeaveSince = 0;
      return;
    }
    /* A coach leave is CANCELLED whenever the wallet is net positive unless the
       mode is stop_loss/take_profit. But every coach leave rule sets
       mode='leave' (giveback, loss_rate, early_weak, flat_table), so any leave
       proposed while ahead was discarded and the dwell never accumulated. That
       is why the leave 'never works unless someone is watching': with nobody
       driving it, the coach's own rules could not act on a table that had
       climbed and was giving the gain back.
       gate: net_positive && mode === 'leave' && a real reason */
    if (sessionWalletNet() !== null && sessionWalletNet() > 0 &&
        act.mode !== 'stop_loss' && act.mode !== 'take_profit' &&
        !(act.mode === 'leave' && act.reason)) {
      S._pilotLeaveSince = 0;
      return;
    }
    var now = Date.now();
    if (!S._pilotLeaveSince) S._pilotLeaveSince = now;
    /* Hold before executing a leave. Scaled to the session TARGET, which is set
       by the roll: inside the paying window a brief cold patch must not end the
       run, but a thin roll cannot afford a long hold because its whole session
       is short. */
    var dwellMs = now - (S.phaseStart || now);
    var tgt = sessionLengthTarget();
    var holdMs = dwellMs < tgt.targetMs ? PILOT_LEAVE_HOLD_SHORT_MS : PILOT_LEAVE_HOLD_MS;
    if (tgt.reason === 'roll-limited') holdMs = Math.round(holdMs * 0.75);
    if (now - S._pilotLeaveSince < holdMs) return;
    if (pilotTryLeaveTable()) {
      S._pilotLeaveSince = 0;
      S._leaveSentAt = now;
      S._leaveRetries = 0;
      /* record WHY, so the outcome can be joined to the rule that fired */
      S._lastLeaveReason = act.reason || act.mode || 'unknown';
      pilotClearLock(pilotMyPlayer());
      S.pilotDiag = { t: now, on: true, why: 'leave-sent', mode: act.mode, reason: S._lastLeaveReason };
    }
  }

  function pilotPolicyAdv() {
    var ps = policySettings();
    return advising() || ps.pilotObserve || pilotEnabled();
  }

  function pilotMayAct(act) {
    if (!pilotEnabled()) return { ok: false, why: 'off' };
    var adv = pilotPolicyAdv();
    act = act || coachAction(adv);
    if (!adv) return { ok: false, why: 'observe' };
    if (act.mode === 'broke') return { ok: false, why: 'broke' };
    if (S.tableScene === 'leave_pending' || S.tableScene === 'lobby') {
      return { ok: false, why: S.tableScene };
    }
    if (act.leave) return { ok: false, why: act.mode || 'leave' };
    if (!act.fire) return { ok: false, why: act.reason || act.mode || 'hold' };
    return { ok: true, why: '', act: act };
  }

  function pilotIsLaserGun(weapon, gun) {
    try {
      if (gun && gun.setShotPos && gun.readyHide) return true;
      if (weapon && weapon._shotState !== undefined) {
        var st = String(weapon._shotState);
        if (st.indexOf('laser') >= 0) return true;
      }
    } catch (e) {}
    return false;
  }

  function pilotFireOnce(player, shoot) {
    if (!player || !shoot || !shoot.fo || !shoot.fo.node) return false;
    try {
      var weapon = player.weapon;
      var gun = weapon && weapon.curGun;
      if (!gun) return false;
      pilotLockTarget(player, shoot);
      pilotSuppressAutoFire(player);
      var node = shoot.fo.node;
      S._pilotPendingGeom = { at: Date.now(), geom: packShotGeometry(player, shoot) };
      if (pilotIsLaserGun(weapon, gun)) {
        if (gun.readyShot) { gun.readyShot(node, true); return true; }
      } else if (gun.readyShot) {
        gun.readyShot(node, true);
        return true;
      } else if (gun.rotateGun && weapon.shot) {
        gun.rotateGun(node, false);
        if (gun.playAnim) gun.playAnim();
        var gpos = {};
        if (gun.getShotWorldXYPos) gun.getShotWorldXYPos(gpos);
        var m = w.cc && w.cc.v2 ? w.cc.v2(0, 1) : null;
        if (m && gun.getAngle && w.cc && w.cc.Vec2) {
          var rad = (Math.PI / 180) * gun.getAngle();
          m.rotateSelf(rad);
        }
        if (m) { player.shot(gpos, m); return true; }
      } else if (player.shot && gun) {
        var gp3 = {};
        if (gun.getShotWorldXYPos) gun.getShotWorldXYPos(gp3);
        var m3 = w.cc && w.cc.v2 ? w.cc.v2(0, 1) : null;
        if (m3) { player.shot(gp3, m3); return true; }
      }
      return false;
    } catch (e) { return false; }
  }

  function pilotTargetAlive(shoot) {
    if (!shoot || !shoot.fo || !shoot.fo.node) return false;
    try {
      if (shoot.fo.node.active === false) return false;
      if (shoot.fo.node.activeInHierarchy === false) return false;
    } catch (e) { return false; }
    return true;
  }

  function pilotHudButton() {
    var btn = d.getElementById('__ohp');
    if (!btn) return;
    var on = pilotEnabled();
    btn.textContent = on ? 'BOT' : 'bot';
    btn.style.borderColor = on ? 'rgba(120,255,170,.75)' : 'rgba(140,180,220,.4)';
    btn.style.color = on ? '#b8ffd8' : '#aac8e8';
    btn.style.background = on ? 'rgba(12,48,32,.92)' : 'rgba(20,32,48,.88)';
  }

  function pilotTick(shoot, skip, act) {
    if (!pilotEnabled()) return;
    act = act || coachAction(pilotPolicyAdv());
    var gate = pilotMayAct(act);
    var player = pilotMyPlayer();
    if (!pilotPlayerMayShoot(player)) {
      S.pilotDiag = {
        t: Date.now(), on: true,
        why: player ? 'not-master' : 'no-player',
        seat: player && player.seatID
      };
      return;
    }
    if (!gate.ok) {
      pilotClearLock(player);
      S.pilotDiag = { t: Date.now(), on: true, why: gate.why };
      return;
    }
    var wHold = walletSwingPilotHold();
    if (wHold && wHold.hold) {
      pilotClearLock(player);
      pilotStallWatch(String(wHold.why));
      S.pilotDiag = {
        t: Date.now(), on: true, why: wHold.why,
        peak: wHold.peak, c: wHold.c
      };
      return;
    }
    S._pilotLastShootPack = shoot || null;
    var tag = shoot ? aimTagForTarget(shoot).short : 'WAIT';
    if (!shoot || tag === 'SKIP' || !pilotTargetAlive(shoot)) {
      pilotClearLock(player);
      S.pilotDiag = { t: Date.now(), on: true, why: shoot ? 'skip' : 'dead', tag: tag };
      return;
    }
    var lockId = fishEntityKey(shoot.fo.id);
    if (S.pilotLockedId !== lockId) {
      S.pilotLockedId = lockId;
      /* Do NOT reset pilotLastFire or pilotBurst on a target switch. Fish die and
         respawn constantly, so every retarget wiped the pace gate: `now - 0` is
         always > minIv, and the burst counter never accumulated. Measured cadence
         was 224 ms/shot against a 520-680 ms interval — i.e. the BOT fired
         continuously and the "shoot a few, then pause" shape never appeared. */
      S._pilotRetargets = (S._pilotRetargets || 0) + 1;
    }
    var lockSt = pilotLockTarget(player, shoot);
    if (lockSt === false) {
      S.pilotDiag = { t: Date.now(), on: true, why: 'lock-fail', id: lockId };
      return;
    }
    if (tag === 'BOSS') {
      var safeStake = stakeBossCapGuard(stakeCapForBossFire());
      var stakeNow = pilotFireStake();
      if (normBet(stakeNow) > safeStake) {
        if (!pilotSyncWeaponBet(player, safeStake)) {
          S.pilotDiag = {
            t: Date.now(), on: true, why: 'boss-bet-cap', tag: tag,
            want: safeStake, bet: stakeNow, id: lockId
          };
          return;
        }
        S._pilotBetBusy = Date.now();
      }
    }
    var now = Date.now();
    var pauseMs = (act && act.pauseMs) ? act.pauseMs : PILOT_PAUSE_MS;
    /* Inside a kill cluster the pause is the enemy: 87.4% of kills follow the
       previous one within 2 shots, so a 1400ms gap routinely outlives the
       window. Shorten it while the cluster holds, but SCALE the shortening to
       the pause the policy asked for instead of clamping to a fixed 220/450.

       Measured live: with paceMs 900 the clamp collapsed the burst pause to
       220ms, and because 81.9% of kills fall inside a cluster that state is
       nearly always on - so the bot fired 1-2-3-4-5 at ~200ms with no visible
       burst rhythm and never really stopped. */
    var cluster = killClusterStrength();
    if (cluster > 0) {
      /* keep a real pause: a quarter of the requested gap, floored so it is
         still perceptible and ceilinged so a long pace is not ignored */
      var clusterPause = Math.max(320, Math.round(pauseMs * (cluster >= 0.75 ? 0.30 : 0.45)));
      pauseMs = Math.min(pauseMs, clusterPause);
    }
    /* Jitter the burst pause +/-22%: a fixed gap after every burst is the other
       half of why the rhythm read as computerized. */
    var pauseJit = Math.round(pauseMs * pilotJitter(0.22, 3.7));
    var burstCap = gapBurstShotBudget(act, shoot);
    var spentOnLock = S._pilotLockSpend[lockId] || 0;
    /* Per-fish budget used to `pilotClearLock` + return, and the spend counter was
       never reset for that fish. So each fish got exactly burstCap shots, then a
       hard stop with the same fish re-picked every tick => BOT looked dead.
       pilotLastFire is deliberately preserved here too: zeroing it made the next
       tick pass the pace gate unconditionally, so an exhausted fish budget became
       continuous fire instead of a paced burst. */
    if (spentOnLock >= burstCap) {
      /* Only clear this fish's spend ledger. Zeroing pilotBurst here cut every
         burst short whenever the BOT switched fish, which is most ticks. */
      S._pilotLockSpend[lockId] = 0;
      S.pilotDiag = { t: now, on: true, why: 'budget-reset', id: lockId, spent: spentOnLock };
    }
    if (S.pilotBurst >= burstCap && now - S.pilotLastFire < pauseJit) {
      S.pilotDiag = { t: Date.now(), on: true, why: 'burst-pause', id: lockId, burst: S.pilotBurst };
      return;
    }
    if (S.pilotBurst >= burstCap) S.pilotBurst = 0;
    var minIv = pilotMinIntervalMs(act);
    if (S.pilotLastFire && now - S.pilotLastFire < minIv) {
      S.pilotDiag = { t: Date.now(), on: true, why: 'pace', id: lockId };
      return;
    }
    try { pilotMaybeSkills(act, shoot); } catch (eSk) {}
    if (pilotFireOnce(player, shoot)) {
      S.pilotLastFire = now;
      S.pilotBurst++;
      S._pilotLockSpend[lockId] = (S._pilotLockSpend[lockId] || 0) + 1;
      /* per-fish bullet tally so the ranker can tell a fresh target from one
         already half paid for (see the despawn note in rankFishTargets) */
      if (!S._fishSpend) S._fishSpend = {};
      var _fid = shoot && shoot.fo && shoot.fo.id != null ? String(shoot.fo.id) : null;
      if (_fid != null) {
        S._fishSpend[_fid] = (S._fishSpend[_fid] || 0) + 1;
        var _fk = Object.keys(S._fishSpend);
        if (_fk.length > 120) delete S._fishSpend[_fk[0]];
      }
      S.pilotDiag = {
        t: now, on: true, why: 'fired', id: lockId, tag: tag,
        burst: S.pilotBurst, lock: !!(player.lockFish && player.lockFish.syncID)
      };
      S._stall = { why: '', since: now, n: 0 };
    } else {
      S._pilotLockFails[lockId] = (S._pilotLockFails[lockId] || 0) + 1;
      if (S._pilotLockFails[lockId] >= 4) {
        pilotClearLock(player);
        S._pilotLockFails[lockId] = 0;
      }
      S.pilotDiag = { t: now, on: true, why: 'shot-fail', id: lockId };
    }
  }

  /* Measured paid-per-shot by gun-angle bucket (98k+ shots in
     data/coach_sessions). The headline spread looked like 3.5x, but across
     sessions the coefficient of variation is 2.9-3.7, i.e. the between-session
     spread is ~3x the mean, so the bucket ranking does NOT hold session to
     session. These are therefore SOFT priors at half the previously used
     weight: enough to break ties, not enough to drive a bet decision. */
  var ANGLE_BONUS = {
    0: 0.00, 1: 0.11, 2: 0.28, 3: 0.01,
    12: 0.36, 13: 0.36, 14: 0.30, 15: 0.21
  };

  function angleBucketForTarget(nx, ny) {
    /* approximate the gun angle from the target's screen position: the muzzle
       sits bottom-centre, so a target left of centre implies a left angle. */
    var dx = nx - 0.5;
    var dy = 0.72 - ny;                 /* muzzle y ~0.72 of the viewport */
    var deg = Math.atan2(dy, dx) * 180 / Math.PI;
    return angBucket16(deg);
  }

  function angleRankBonus(nx, ny) {
    var ab = angleBucketForTarget(nx, ny);
    var v = ANGLE_BONUS[ab];
    return v == null ? 0 : v;
  }

  function rankFishTargets(p, vpOpt, act) {
    if (!p) return null;
    var vp = vpOpt || canvasViewport(p);
    var fish = fishListCached(p);
    var RC = ringCacheRefresh();
    var schoolBoost = act && act.schoolPriority;
    var bigPrizeBoost = act && act.bigPrizePriority;
    var recentSchoolSpawn = S.lastSchoolSpawnAt && (Date.now() - S.lastSchoolSpawnAt < 45000);
    var onScreen = [];
    for (var i = 0; i < fish.length; i++) {
      var fo = fish[i];
      if (!fo.node || fo.node.activeInHierarchy === false) continue;
      var loc = fishToLayerLocal(p, fo.node, vp);
      if (!isFinite(loc.px) || !isFinite(loc.py)) continue;
      if (!(loc.nx > 0.04 && loc.nx < 0.96 && loc.ny > 0.06 && loc.ny < 0.94)) continue;
      onScreen.push({ fo: fo, nx: loc.nx, ny: loc.ny, px: loc.px, py: loc.py });
    }
    var ranked = [];
    for (var j = 0; j < onScreen.length; j++) {
      var row = onScreen[j];
      var fo = row.fo;
      var cluster = 0;
      var nearSame = 0;
      for (var k = 0; k < onScreen.length; k++) {
        if (k === j) continue;
        var ot = onScreen[k];
        if (ot.fo.type !== fo.type) continue;
        var dx = row.nx - ot.nx;
        var dy = row.ny - ot.ny;
        var d2 = dx * dx + dy * dy;
        if (d2 < 0.018) cluster++;
        if (d2 < 0.045) nearSame++;
      }
      var c = clsForRingFast(fo.type, RC);
      if (c === 'unk') c = 'watch';
      var wv = worthForType(fo.type);
      var wps = worthPerShotForType(fo.type);
      var cx = 0.5 - Math.abs(row.nx - 0.5);
      var cy = 0.5 - Math.abs(row.ny - 0.5);
      /* Expected credits per bullet. Normalised against a 1.0 baseline so a
         genuinely high-worth/high-kill type dominates the positional terms
         instead of being nudged by them. */
      var wpsBonus = 0;
      if (wps != null) {
        wpsBonus = Math.min(4.0, wps * 1.6);
        if (wps >= 1.0) wpsBonus += 1.2;
        else if (wps >= 0.4) wpsBonus += 0.45;
      }
      var wbonus = wpsBonus;
      var ev2 = entValForFish(fo);
      var pbonus = 0;
      if (ev2 === 10) pbonus = 2.5;
      else if (ev2 === 2) pbonus = 2.0;
      else if (ev2 === 1) pbonus = 1.0;
      else if (ev2 === 25) pbonus = 0.6;
      else if (ev2 === 5) pbonus = -0.8;
      var meta = fishMetaFor(fo);
      var wireSchool = meta && isSchoolCtrl(meta.ctrlKind);
      /* `cluster >= 3` required three same-type neighbours before a shoal
         counted, which is why school capture sat at 5.2% of kills. Two close
         neighbours is already a shoal worth one bullet. */
      var schoolEnt = wireSchool || fishIsSchoolEntity(fo, fish) ||
                      cluster >= 2 || nearSame >= 3;
      var spr = ringPriority(c) + cx + cy + wbonus + pbonus + typeSeatRtpPenalty(fo.type);
      /* ---- sunk-bullet credit + despawn risk --------------------------------
         The external fish-shooter model prices every fish at the same EV
         (p x M x bet = RTP x bet), so aiming cannot change expected value - it
         changes VARIANCE and, crucially, how many bullets are VOIDED when a
         fish despawns before it dies. p(kill) = RTP/(M x 1.265), so a big fish
         needs M x 1.265 / RTP shots; if it leaves first, every bullet in it is
         lost. That is the operator's "$20 into one fish and it will not die".

         So: reward a fish in proportion to the bullets ALREADY spent on it
         (those are recoverable, not sunk) and penalise one that is about to
         swim off the edge before the expected bullets are in. */
      var sunk = S._fishSpend ? (S._fishSpend[String(fo.id)] || 0) : 0;
      if (sunk > 0) spr += Math.min(2.2, sunk * 0.22);
      /* distance to the nearest horizontal edge; a fish at 0.06 or 0.94 is
         about to despawn. Only penalise when it still needs bullets. */
      var edge = Math.min(row.nx, 1 - row.nx);
      if (edge < 0.14 && sunk < 3) spr -= (0.14 - edge) * 6;
      /* a fish with a large wv takes many shots to kill, so its despawn risk
         is higher for the same edge distance */
      if (wv != null && wv >= 40 && edge < 0.22 && sunk < 4) spr -= 0.5;
      /* soft pull toward the arcs that measured 3.5x better */
      spr += angleRankBonus(row.nx, row.ny);
      if (cluster >= 2) spr += 1.15 + cluster * 0.42;
      if (nearSame >= 4) spr += 0.65;
      if (wireSchool) spr += 3.4;
      /* School kills measured at 10.308 worth/bullet vs 0.543 solo = 19x, yet
         they were only 5.2% of kills. Weight a school entity well above a lone
         fish whether or not the policy promoted schools this tick, since the
         multiplier does not depend on the table state. */
      if (schoolEnt && !bigPrizeBoost) spr += schoolBoost ? 4.2 : 2.9;
      if (recentSchoolSpawn && (wireSchool || schoolEnt) && !bigPrizeBoost) spr += 1.3;
      /* A tight shoal is the whole point: reward the count directly so a real
         cluster beats a single fish even when ring colours are unhelpful. */
      if (schoolEnt && cluster >= 3) spr += Math.min(2.4, 0.45 * cluster);
      if (bigPrizeBoost && wv != null && wv >= 20) spr += 2.5 + Math.min(4, wv / 40);
      if (bigPrizeBoost && schoolEnt) spr -= 0.8;
      if (pilotSkillsEnabled() && fishIsBombFish(fo)) spr += 1.35;
      ranked.push({ fo: fo, px: row.px, py: row.py, c: c,
                    pr: spr, wv: wv, ev: ev2, school: schoolEnt, cluster: cluster });
    }
    ranked.sort(function (a, b) { return b.pr - a.pr; });
    var pick = pickShootTarget(ranked, act);
    /* Direct aim control. A controller may name a fish id, 'school', or
       'best'; we honour it only if that target is still on screen, so the
       ranker keeps validating liveness rather than the controller guessing. */
    if (act && act.aimAt != null && ranked.length) {
      var want = String(act.aimAt);
      var forced = null;
      for (var a2 = 0; a2 < ranked.length; a2++) {
        var r2 = ranked[a2];
        var fid = r2.fo && r2.fo.id != null ? String(r2.fo.id) : null;
        if (want === 'school') { if (r2.school) { forced = r2; break; } continue; }
        if (want === 'best') { forced = ranked[0]; break; }
        if (fid != null && (fid === want || fishEntityKey(r2.fo.id) === want)) { forced = r2; break; }
      }
      if (forced) pick = forced;
    }
    return {
      ranked: ranked,
      shoot: pick,
      skip: pickSkipTarget(ranked),
      vp: vp
    };
  }

  /* ---- external policy override -------------------------------------------
     The pilot's timing is already tuned: 100ms frames, BET_MIN_DWELL_MS stake
     hysteresis, burst pacing, lock management, and a leave dwell that retries
     up to 3 times. An external controller should not reimplement any of that -
     it only needs to say WHICH tier, WHETHER to fire, and WHETHER to leave.

     `setPolicy(patch)` publishes {bet, fire, leave, mode, reason, holdMs}.
     Every field is optional; anything omitted keeps the coach's own decision.
     TTL'd so a controller that dies mid-session cannot hijack the table
     forever - the coach resumes its own policy after POLICY_OVERRIDE_TTL_MS. */
  var POLICY_OVERRIDE_TTL_MS = 15000;

  function policyOverrideActive() {
    var o = S._policyOverride;
    if (!o) return false;
    if (Date.now() - (+S._policyOverrideAt || 0) > POLICY_OVERRIDE_TTL_MS) {
      S._policyOverride = null;
      S._policyOverrideAt = 0;
      return false;
    }
    return true;
  }

  function applyPolicyOverride(act) {
    if (!act || !policyOverrideActive()) return act;
    var o = S._policyOverride;
    S._policyOverrideHits++;
    var src = 'external';
    if (o.leave) {
      act.leave = true;
      act.mode = o.mode || 'stop_loss';
      act.reason = o.reason || 'external-leave';
      act.fire = false;
    } else if (o.fire === false) {
      act.fire = false;
      act.mode = o.mode || (act.mode === 'leave' ? 'play' : act.mode);
      act.reason = o.reason || 'external-hold';
    } else {
      /* never resurrect a fire the coach suppressed for a real reason */
      if (o.fire === true && !act.leave) act.fire = true;
      if (o.bet != null) {
        var want = normBet(o.bet);
        act.betSuggest = want;
        act.betTarget = want;
        act.betUrgent = true;      /* let the tier move inside one dwell window */
      }
      if (o.mode) act.mode = o.mode;
      if (o.reason) act.reason = o.reason;
      /* Fire cadence and burst length. The coach derives both from mood and
         pace, but a controller may want to press or slow the table directly:
           paceMs  - minimum gap between shots (act.pauseMs)
           burst   - bullets per burst (act.bulletBudget)
         Clamped so an external value cannot make the gun fire flat-out. */
      if (o.paceMs != null) {
        act.pauseMs = Math.max(120, Math.min(6000, Math.round(+o.paceMs)));
      }
      if (o.burst != null) {
        act.burst = Math.max(1, Math.min(12, Math.round(+o.burst)));
        act.bulletBudget = act.burst;
      }
      if (o.aimAt != null) act.aimAt = o.aimAt;
      if (o.lockHold != null) act.lockHold = o.lockHold;
    }
    act.external = src;
    act.externalBet = o.bet != null ? normBet(o.bet) : null;
    S._policyDiag = { t: Date.now(), act: act, external: true };
    /* keep the last N for a post-session audit of what the controller did */
    var lg = S._policyOverrideLog || (S._policyOverrideLog = []);
    if (!lg.length || Date.now() - (+lg[lg.length - 1].t || 0) > 2000) {
      lg.push({ t: Date.now(), bet: act.externalBet, fire: !!act.fire,
                leave: !!act.leave, mode: act.mode, reason: act.reason });
      while (lg.length > 48) lg.shift();
    }
    return act;
  }

  function coachActionCached(adv, panel) {
    var now = Date.now();
    var c = S._policyCache;
    if (c && c.p === panel && c.adv === !!adv && (now - c.t) < POLICY_CACHE_MS) {
      /* the cache must not hide an override that arrived between frames */
      return applyPolicyOverride(c.act);
    }
    var act = coachAction(adv);
    S._policyCache = { t: now, adv: !!adv, p: panel, act: act };
    S._rankCache = null;
    return applyPolicyOverride(act);
  }

  function rankFishTargetsCached(p, vpOpt, act) {
    var now = Date.now();
    var rc = S._rankCache;
    var vpKey = vpOpt && vpOpt.rect ? vpOpt.rect.width : 0;
    /* the cache keys on act identity, but an override MUTATES that same object,
       so a changed aimAt/burst would otherwise be served a stale target pack */
    var aimKey = (act && act.aimAt != null) ? String(act.aimAt) : '';
    if (rc && rc.p === p && rc.act === act && rc.aimKey === aimKey &&
        (now - rc.t) < POLICY_CACHE_MS && rc.vpKey === vpKey) {
      return rc.pack;
    }
    var pack = rankFishTargets(p, vpOpt, act);
    S._rankCache = { t: now, p: p, act: act, vpKey: vpKey, pack: pack, aimKey: aimKey };
    return pack;
  }

  function pilotRunFrame() {
    /* Bot is independent of the coach HUD: coachMasterOn() gates the drawing
       and the advice text, not whether the bot may play. */
    if (!pilotEnabled()) return;
    var now = Date.now();
    if (S._pilotFrameAt && now - S._pilotFrameAt < PILOT_FRAME_MS) return;
    S._pilotFrameAt = now;
    try { bindGameWin(); tableSceneTick(); ensurePilotSeatFromCfg(); } catch (eTs) {}
    var p = panels();
    if (!p) return;
    if (S.tableScene === 'lobby' && !tableInGame()) {
      S._pilotHudWhy = 'lobby';
      return;
    }
    syncAuthoritativeBet(p);
    var adv = pilotPolicyAdv();
    var act = coachActionCached(adv, p);
    S._pilotHudWhy = (act.mode || '') + (act.reason ? ':' + act.reason : '') +
      ' conf=' + Math.round((act.confidence || 0) * 100) + '%' +
      (act.probe ? ' probe' : '');
    pilotMaybeLeave(act);
    pilotMaybeSetBet(act);
    act = coachActionCached(adv, p);
    S._pilotHudWhy = (act.mode || '') + (act.reason ? ':' + act.reason : '') +
      ' conf=' + Math.round((act.confidence || 0) * 100) + '%' +
      (act.probe ? ' probe' : '');
    if (!pilotMayAct(act).ok) {
      if (act) pilotStallWatch(String(act.reason || act.mode || 'hold'));
      return;
    }
    var pack = rankFishTargetsCached(p, null, act);
    if (!pack) return;
    pilotTick(pack.shoot, pack.skip, act);
  }

  /* Any non-firing reason that persists past STALL_MS is a bug, not a strategy.
     Drop the latching state (hold window, lock, burst) so the next tick re-decides
     from scratch instead of sitting idle for the rest of the session. */
  var STALL_MS = 45000;
  function pilotStallWatch(why) {
    var now = Date.now();
    var firing = why === 'fired' || why === 'budget-reset';
    if (!S._stall) S._stall = { why: '', since: now, n: 0 };
    var st = S._stall;
    if (firing) {
      st.why = '';
      st.since = now;
      st.n = 0;
      return;
    }
    if (st.why !== why) {
      st.why = why;
      st.since = now;
      st.n = 0;
      return;
    }
    if (now - st.since < STALL_MS) return;
    st.since = now;
    st.n++;
    if (S._holds) {
      S._holds.hubUntil = 0;
      S._holds.hubReloadAt = 0;
    }
    S.pilotBurst = 0;
    S.pilotLastFire = 0;
    S._pilotLockSpend = {};
    pilotClearLock(pilotMyPlayer());
    S.pilotDiag = { t: now, on: true, why: 'stall-reset', was: why, n: st.n };
  }

  function scanFishNodeFx(fishNode) {
    var quanKids = [];
    function walk(n, d, underQuan) {
      if (!n || d > 14) return;
      try {
        var nm = String(n.name || '');
        var inQuan = underQuan || nm === 'quan';
        if (nm === 'quan') {
          var qc = n.children || [];
          for (var qi = 0; qi < qc.length; qi++) {
            quanKids.push({
              name: String(qc[qi].name || ''),
              node: qc[qi],
              kind: 'quan-child'
            });
          }
        } else if (inQuan && d > 0) {
          quanKids.push({ name: nm, node: n, kind: 'quan-tree' });
        }
        var ch = n.children || [];
        for (var i = 0; i < ch.length; i++) walk(ch[i], d + 1, inQuan);
      } catch (e) {}
    }
    walk(fishNode, 0, false);
    if (quanKids.length) return quanKids;
    var loose = [];
    function walk2(n, d) {
      if (!n || d > 10) return;
      try {
        var nm2 = String(n.name || '');
        if (nm2 && NATIVE_FX_STRICT_RE.test(nm2)) {
          loose.push({ name: nm2, node: n, kind: 'strict-name' });
        }
        var ch2 = n.children || [];
        for (var j = 0; j < ch2.length; j++) walk2(ch2[j], d + 1);
      } catch (e2) {}
    }
    walk2(fishNode, 0);
    return loose;
  }

  var _aimLogKey = '';

  function orionAimLog(s) {
    try { console.log('[ORION-AIM] ' + s); } catch (e) {}
  }

  function setRingDiag(patch) {
    var d = S.ringDiag || {};
    for (var k in patch) {
      if (Object.prototype.hasOwnProperty.call(patch, k)) d[k] = patch[k];
    }
    d.t = Date.now();
    S.ringDiag = d;
    var key = [d.mode, d.tag || '', d.ev != null ? d.ev : '', d.quanN || 0].join('|');
    if (key !== _aimLogKey) {
      _aimLogKey = key;
      orionAimLog(aimStatusLine(false));
    }
  }

  function collectFishFxProbe() {
    var p = panels();
    if (!p) return { err: 'no cocos' };
    var fish = fishListCached(p);
    if (!fish.length) return { err: 'no fish', fishCount: 0 };
    var fn = fish[0].node;
    var fx = scanFishNodeFx(fn);
    var fm = w.FishMgr;
    var af = null;
    try {
      if (fm && fm._activeFishes) af = fm._activeFishes.length;
    } catch (e0) {}
    var quanN = 0;
    for (var i = 0; i < fx.length; i++) {
      if (fx[i].kind === 'quan-child' || fx[i].kind === 'quan-tree') quanN++;
    }
    return {
      nativeMarkOk: !!S.nativeMarkOk,
      coachVersion: COACH_VERSION,
      fxOnFirstFish: fx.map(function (x) { return x.kind + ':' + x.name; }),
      treeSample: fishNodeChildNames(fn, 5, 40),
      fishFxSample: S.fishFxSample || null,
      useNative: !!w.__orionUseNativeMark,
      ringsOff: !!w.__orionRingsOff,
      rafRunning: !!S.rafId,
      fishMgr: !!fm,
      activeFishCount: af,
      firstFishId: fish[0].id,
      fishCount: fish.length,
      quanOnFirst: quanN
    };
  }

  function aimStatusLine(verbose) {
    var ui = hudUiLoad();
    if (verbose == null) verbose = !!ui.aimVerbose;
    var rd = S.ringDiag || {};
    var bits = [];
    bits.push(rd.mode || 'init');
    if (w.__orionRingsOff) bits.push('ringsOff');
    else bits.push(S.rafId ? 'rAF' : 'no-rAF');
    if (rd.tag) bits.push(rd.tag);
    if (rd.ev != null) bits.push('ev' + rd.ev);
    if (rd.quanN != null && rd.quanN > 0) bits.push('quan' + rd.quanN);
    if (pilotEnabled()) {
      var pd = S.pilotDiag || {};
      bits.push('pilot');
      if (pd.why) bits.push(pd.why);
      if (pd.tag) bits.push(pd.tag);
    }
    if (verbose) {
      var pr = collectFishFxProbe();
      if (pr.err) bits.push(pr.err);
      else {
        bits.push('fish' + pr.fishCount);
        if (pr.quanOnFirst != null) bits.push('1st-quan' + pr.quanOnFirst);
        if (pr.fishFxSample) bits.push(String(pr.fishFxSample).slice(0, 48));
      }
    }
    return bits.join(' \u00b7 ');
  }

  function fishNodeChildNames(fishNode, maxDepth, maxNames) {
    var names = [];
    function walk(n, d) {
      if (!n || d > maxDepth || names.length >= maxNames) return;
      try {
        names.push(String(n.name || ''));
        var ch = n.children || [];
        for (var i = 0; i < ch.length && names.length < maxNames; i++) walk(ch[i], d + 1);
      } catch (e) {}
    }
    walk(fishNode, 0);
    return names;
  }

  function coachNativeClear() {
    var marks = S._coachFxMarks || {};
    for (var k in marks) {
      if (!Object.prototype.hasOwnProperty.call(marks, k)) continue;
      var m = marks[k];
      try {
        if (m.node) {
          m.node.active = !!m.wasActive;
          if (m.hadColor && m.node.color && w.cc && w.cc.Color) {
            m.node.color = w.cc.color(m.r, m.g, m.b, m.a);
          }
        }
      } catch (e) {}
    }
    S._coachFxMarks = {};
  }

  /* Reuse Cocos quan (circle) sprites under each fish when present; else canvas rings. */
  function coachNativeMark(fishNode, mode) {
    if (!fishNode || !w.__orionUseNativeMark) return false;
    var fishKey = String(fishNode._id != null ? fishNode._id : (fishNode.uuid || fishNode.name));
    var fx = scanFishNodeFx(fishNode);
    if (!fx.length) return false;
    if (!S.fishFxSample) {
      S.fishFxSample = fx.map(function (x) { return x.kind + ':' + x.name; }).slice(0, 16);
    }
    var nodes = [];
    for (var fi = 0; fi < fx.length; fi++) {
      if (fx[fi].node) nodes.push(fx[fi].node);
    }
    if (!nodes.length) return false;
    var hasQuan = false;
    for (var fq = 0; fq < fx.length; fq++) {
      if (fx[fq].kind === 'quan-child' || fx[fq].kind === 'quan-tree') { hasQuan = true; break; }
    }
    var tinted = 0;
    for (var ni = 0; ni < nodes.length; ni++) {
      var n = nodes[ni];
      var c = n.color;
      var mk = fishKey + '#' + ni;
      S._coachFxMarks[mk] = {
        node: n,
        wasActive: !!n.active,
        hadColor: !!(c && c.r != null),
        r: c ? c.r : 255, g: c ? c.g : 255, b: c ? c.b : 255, a: c ? c.a : 255
      };
      try {
        n.active = true;
        if (n.opacity != null && n.opacity < 200) n.opacity = 255;
        if (mode === 'shoot' && n.color && w.cc && w.cc.color) {
          n.color = w.cc.color(80, 255, 150, 255);
          tinted++;
        } else if (mode === 'skip' && n.color && w.cc && w.cc.color) {
          n.color = w.cc.color(255, 90, 110, 255);
          tinted++;
        }
      } catch (e2) {}
    }
    if (hasQuan) return nodes.length > 0;
    return tinted > 0;
  }

  function coachApplyNativeTargets(shoot, skip) {
    if (!w.__orionUseNativeMark) return false;
    coachNativeClear();
    var ok = false;
    if (shoot && shoot.fo && shoot.fo.node) {
      ok = coachNativeMark(shoot.fo.node, 'shoot') || ok;
    }
    if (skip && skip !== shoot && skip.fo && skip.fo.node) {
      ok = coachNativeMark(skip.fo.node, 'skip') || ok;
    }
    if (ok) S.nativeMarkOk = true;
    return ok;
  }

  w.__orionUseNativeMark = true;

  function fishList(p) {
    var b = box(p);
    if (b) {
      var o = [];
      for (var i = 0; i < b.children.length; i++) {
        var n = b.children[i];
        if (!n.active) continue;
        var t = String(n.name).split('_')[0];
        if (!/^[0-9]+$/.test(t)) continue;
        o.push({ type: t, id: n.name, node: n });
      }
      if (o.length) return o;
    }
    return fishListFromMgr();
  }

  /* fishList() walks every child of the swim container and regex-tests each
     name. It was called from three loops independently -- frame (20 Hz),
     paint (2 Hz) and watch (4 Hz) -- so ~26 full tree walks per second while
     Cocos is also drawing. One walk now serves all three. */
  var FL = { t: 0, p: null, list: [] };
  function fishListCached(p) {
    var now = Date.now();
    if (FL.p === p && (now - FL.t) < FISH_LIST_CACHE_MS) return FL.list;
    FL.p = p;
    FL.t = now;
    FL.list = fishList(p);
    return FL.list;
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
    /* Scan every seat the panel exposes, not a fixed 4. Fishing rooms seat 4-6
       players and the old i<4 loop silently ignored the rest, which is part of
       why othersKills read 0 in 70% of checkpoints. */
    for (var sid in pays) {
      if (!Object.prototype.hasOwnProperty.call(pays, sid)) continue;
      var val = pays[sid] || null;
      if (val === S.prevPays[sid]) continue;
      if (val) {
        S.seatPays[sid] = val;
        S.lastPayAt[sid] = now;
        S.seatPayouts[sid] = (S.seatPayouts[sid] || 0) + 1;
        if (mySeatId() !== null && +sid === +mySeatId()) {
          S.seatKills[sid] = (S.seatKills[sid] || 0) + 1;
        } else if (mySeatId() !== null) {
          S.othersKills++;
          /* per-seat kill counts, which the hub needs to answer "is the table
             feeding one seat and starving the rest" */
          S.seatKills[sid] = (S.seatKills[sid] || 0) + 1;
        }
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
      var lg = w.GameCfg && w.GameCfg.login;
      if (lg && lg.seatID != null) return String(+lg.seatID + 1);
      var pm = seatFromPlayerMgr();
      if (pm != null) return String(pm);
      var pp = p.mp.getChildByName('game').getChildByName('playerPanel');
      if (!pp) return null;
      var pos = pp.getChildByName('pos');
      if (pos && pos.children && pos.children.length) {
        var idx = lg && lg.seatID != null ? +lg.seatID : 0;
        if (idx >= 0 && idx < pos.children.length) {
          var sn = seatIndexFromNodeName(pos.children[idx].name, idx);
          if (sn) return String(sn);
        }
      }
      return null;
    } catch (e) { return null; }
  }

  /* --- cached panel lookups ------------------------------------------------
     panels()/box()/readBal()/seatPay() each walk getChildByName chains on
     every call. paint() runs at 2 Hz, watch() at 4 Hz, so the same six-string
     path lookup happened ~12x/sec forever. Cache the resolved nodes and only
     re-resolve when the tree actually changes (node invalid / not active). */
  var NODEC = { mp: null, pp: null, cb: null, sg: null, zc: null, ctl: null, hrl: null };

  function nodeOk(n) {
    try { return !!(n && n._id !== undefined && n.activeInHierarchy !== false); }
    catch (e) { return false; }
  }

  function cachedChild(parent, name, slot) {
    var c = NODEC[slot];
    if (nodeOk(c) && c.parent === parent) return c;
    var n = null;
    try { n = parent.getChildByName(name); } catch (e) { n = null; }
    NODEC[slot] = n;
    return n;
  }

  /* readBal() walks six getChildByName hops plus the whole credit-digit sprite
     tree. It ran at 2 Hz forever. The balance only changes on a route 47 event,
     and we already receive those, so re-read at most every 2.5 s and only when
     the wire has not told us recently. */
  var BALC = { t: 0, v: null };

  function seatIndexFromNodeName(nm, fallbackIdx) {
    var m = /seat(\d)|player(\d)|^p(\d)$/i.exec(String(nm || ''));
    if (m) return +(m[1] || m[2] || m[3]);
    return (fallbackIdx != null ? fallbackIdx : 0) + 1;
  }

  function parseCreditSpriteTree(root, Sprite) {
    if (!root || !Sprite) return null;
    var s = '';
    (function walk(n) {
      var sp = n.getComponent && n.getComponent(Sprite);
      var fr = sp && sp.spriteFrame;
      if (fr) {
        var nm = fr.name || fr._name || '';
        if (/^[0-9]$/.test(nm)) s += nm;
        else if (nm === 'A' || nm === '.') s += '.';
      }
      var ch = n.children || [];
      for (var ci = 0; ci < ch.length; ci++) walk(ch[ci]);
    })(root);
    if (!s.length) return null;
    var v = parseFloat(s);
    return isNaN(v) ? null : v;
  }

  function findZoomCreditInNode(node, Sprite, depth) {
    if (!node || depth > 14) return null;
    var nm = String(node.name || '');
    if (/^zoomCredit$/i.test(nm)) {
      var direct = parseCreditSpriteTree(node, Sprite);
      if (direct != null) return direct;
    }
    var ch = node.children || [];
    for (var i = 0; i < ch.length; i++) {
      var hit = findZoomCreditInNode(ch[i], Sprite, depth + 1);
      if (hit != null) return hit;
    }
    return null;
  }

  /* Read the credit board MODEL rather than its rendered sprites.
   * h5/baseScript.js: setCredit(t){ t.c>=0 && this._credit.setValue(t.c);
   *                                 null!=t.s && this._store.setValue(t.s) }
   *                   getSyncData(){ return {s:this._store.value,
   *                                          c:this._credit.value} }
   * so any component on the active board exposing getSyncData() gives
   * credit + store in one shot. Returns credit+store (the table total). */
  function creditBoardModel(cb) {
    try {
      var types = ['single', 'double'];
      for (var ti = 0; ti < types.length; ti++) {
        var at = creditBoardTypeNode(cb, types[ti]);
        if (!at || !at.node || !at.node.active) continue;
        var node = at.node;
        var found = null;
        (function walk(n, depth) {
          if (found || !n || depth > 5) return;
          var comps = n._components || [];
          for (var k = 0; k < comps.length; k++) {
            var c2 = comps[k];
            if (c2 && typeof c2.getSyncData === 'function') {
              var d2 = null;
              try { d2 = c2.getSyncData(); } catch (e2) {}
              if (d2 && typeof d2.c === 'number') { found = d2; return; }
            }
          }
          var kids = n.children || [];
          for (var j = 0; j < kids.length; j++) walk(kids[j], depth + 1);
        })(node, 0);
        if (found) {
          var store = (typeof found.s === 'number') ? found.s : 0;
          S.balCredit = found.c;
          S.balStore = store;
          /* HUD shows playable credit only. `store` is kept in S.balStore for
           * display/diagnostics, but is not added to the headline number. */
          return found.c / 100;
        }
      }
    } catch (e) {}
    return null;
  }

  /* Store (cents) for our own seat, from the route-47 ledger. */
  function storeOfLocalSeat() {
    try {
      var pid = myCreditSeatId();
      if (pid == null || isNaN(pid)) pid = authSeat();
      if (pid != null && !isNaN(pid) && S.wireStoreBySeat[+pid] != null) {
        return +S.wireStoreBySeat[+pid];
      }
      if (S._wirePlayId != null && S.wireStoreBySeat[S._wirePlayId] != null) {
        return +S.wireStoreBySeat[S._wirePlayId];
      }
    } catch (e) {}
    return 0;
  }

  /* creditBoard shape (verified live on ZhanLangChuanS_2062 / SanChaJiEMo_2075):
       creditBoard/
         1/ single/{zoomCredit}   double/{zoomCredit}   <- seat node '1'..'4'
         2/ single/...            double/...
  The credit-type node is NOT a direct child of creditBoard. Both the model read
  and the sprite fallback looked there and found nothing, so the HUD fell back
  to the hall socket score, which lags the table credit. Returns
  { node, seat } for the first ACTIVE type, preferring our own seat. */
  function creditBoardTypeNode(cb, typeName) {
    if (!cb) return null;
    var want = null;
    try { want = myCreditSeatId(); } catch (eW) {}
    if (want == null || isNaN(+want)) { try { want = authSeat(); } catch (eA) {} }
    var fallback = null;
    var kids = cb.children || [];
    for (var i = 0; i < kids.length; i++) {
      var seatNode = kids[i];
      if (!seatNode) continue;
      var nm = String(seatNode.name || '');
      var isSeat = /^[0-9]+$/.test(nm);
      var node = seatNode.getChildByName ? seatNode.getChildByName(typeName) : null;
      if (!node) continue;
      if (!isSeat) {
        if (!fallback) fallback = { node: node, seat: null };
        continue;
      }
      if (want != null && +nm === +want) return { node: node, seat: +nm };
      if (!fallback) fallback = { node: node, seat: +nm };
    }
    return fallback;
  }

  /* Authoritative playable credit for our own seat, in CENTS.

     Verified live on ZhanLangChuanS_2062: PlayerMgr.getPlayer(GameCfg.login.seatID)
     is the local player (master === true) and its getSyncData() returns
       { b: { c: <cents> }, s, g, n, ss, w: { v: <bet> } }
     This is the same model the credit board renders, but it is available even
     while the board animates or is mid-payout, and it does not depend on the
     creditBoard node shape (single/double live inside a per-seat node, so
     walking from creditBoard found nothing and the HUD silently fell back to
     the hall score, which lags the table). */
  /* The player model's store figure.
     `getSyncData().s` is NOT the store. Verified live on ZhanLangChuanS_2062:
        syncData = { b:{c:7800}, s:2, g:19810738, n:'_', ss:0, w:{v:100} }
        GameCfg.login.credit = 7800   <- matches b.c exactly
        GameCfg.login.store  = 3262   <- the real store
     Reading `s` as cents made the store look like 2c / 2000c / 7453c depending
     on the moment, so credit+store produced a nonsense wallet and the tier
     gates clamped on it. Prefer GameCfg (authoritative, same frame as b.c),
     then the creditBoard's creditStore sprite, and only then `s`. */
  function storeCentsForSeat(pl) {
    try {
      var lg = w.GameCfg && w.GameCfg.login;
      if (lg && lg.store != null && !isNaN(+lg.store)) return +lg.store;
    } catch (eG) {}
    try {
      var pnl = panels();
      if (pnl && pnl.mp) {
        var game = pnl.mp.getChildByName('game');
        var pp = game && game.getChildByName('playerPanel');
        var board = pp && pp.getChildByName('creditBoard');
        if (board) {
          var seatId = null;
          try { seatId = localPlayId(); } catch (eS) {}
          for (var i = 0; i < board.children.length; i++) {
            var sn = board.children[i];
            if (!/^\d+$/.test(String(sn.name))) continue;
            if (seatId != null && +sn.name !== +seatId) continue;
            var node = sn.getChildByName('double') || sn.getChildByName('single');
            if (!node) continue;
            var zc = node.getChildByName('zoomCredit');
            var cn = zc && zc.getChildByName('creditStore');
            if (cn && pnl.cc && pnl.cc.Sprite) {
              var str = '';
              (function w2(n) {
                var sp = n.getComponent && n.getComponent(pnl.cc.Sprite);
                var fr = sp && sp.spriteFrame;
                if (fr) {
                  var nm = fr.name || fr._name || '';
                  if (/^[0-9]$/.test(nm)) str += nm;
                  else if (nm === 'A' || nm === '.') str += '.';
                }
                (n.children || []).forEach(w2);
              })(cn);
              var v = parseFloat(str);
              if (!isNaN(v)) return Math.round(v * 100);
            }
          }
        }
      }
    } catch (eB) {}
    try {
      if (pl && typeof pl.getSyncData === 'function') {
        var dd = pl.getSyncData();
        if (dd && typeof dd.s === 'number' && dd.s > 50) return Math.round(dd.s);
      }
    } catch (eP) {}
    return 0;
  }

  function playerModelCents(pl) {
    if (!pl) return null;
    try {
      if (typeof pl.getSyncData === 'function') {
        var d = pl.getSyncData();
        if (d) {
          var store = storeCentsForSeat(pl);
          if (d.b && typeof d.b.c === 'number') {
            return { cents: d.b.c, store: store, bet: (d.w && typeof d.w.v === 'number') ? d.w.v : null };
          }
          if (typeof d.c === 'number') {
            return { cents: d.c, store: store, bet: (d.w && typeof d.w.v === 'number') ? d.w.v : null };
          }
        }
      }
      if (pl._credit && typeof pl._credit.value === 'number') {
        return { cents: pl._credit.value, store: storeCentsForSeat(pl), bet: null };
      }
    } catch (ePmc) {}
    return null;
  }

  /* Walk PlayerMgr for the local player if login.seatID is not usable. */
  function playerModelLocal() {
    try {
      var pl = pilotMyPlayer();
      var m = playerModelCents(pl);
      if (m) return m;
      var pm = w.PlayerMgr;
      if (pm && pm._players) {
        for (var k in pm._players) {
          var p2 = pm._players[k];
          if (!p2 || !p2.master) continue;
          m = playerModelCents(p2);
          if (m) return m;
        }
      }
    } catch (e) {}
    return null;
  }

  function readBal(force) {
    var now = Date.now();
    if (!force && (now - BALC.t) < 2500 && BALC.v !== null) return BALC.v;
    BALC.t = now;
    try {
      try { if (typeof bindGameWin === 'function') bindGameWin(); } catch (eGw) {}
      var p = panels();
      if (!p) return BALC.v;
      var game = p.mp.getChildByName('game');
      var ppPanel = game && game.getChildByName('playerPanel');
      var pp = cachedChild(p.mp, 'game', 'pp');
      if (!pp) pp = game;
      if (!pp) return BALC.v;
      pp = cachedChild(pp, 'playerPanel', 'pp2') || pp;
      var cb = cachedChild(pp, 'creditBoard', 'cb');
      if (cb) {
        /* 1. PlayerMgr model - authoritative, shape-independent, and correct
         * while the board animates or pays out. */
        var pmBal = playerModelLocal();
        if (pmBal && pmBal.cents != null && !isNaN(pmBal.cents)) {
          S.balCredit = pmBal.cents;
          if (pmBal.store != null) S.balStore = pmBal.store;
          S.balSrc = 'player-model';
          S.balFromModel = true;
          /* straight through: a real credit of exactly 5.00 is not a "stake"
           * misread, and panelBalanceLooksLikeStake would reject it. */
          BALC.v = pmBal.cents / 100;
          BALC.t = Date.now();
          return BALC.v;
        }
        /* 2. Board model (credit + store) when getSyncData exists on the board.
         * It is the only source that still holds a number while the board is
         * animating: on a kill onGetFish sets the credit text to -1 and drives
         * the WIN text instead, so a sprite walk reads nothing or the payout. */
        var mv = creditBoardModel(cb);
        if (mv != null) { S.balSrc = 'board-model'; S.balFromModel = true; return finalizeReadBal(mv); }
        /* Then the rendered digits, in whichever credit-type node is active.
         * scoreModel 0 = Single, 1 = Double (creditBoard/single|double).
         * In Double the board renders c + s, so subtract the tracked store to
         * keep the headline number on playable credit. */
        var types = ['single', 'double'];
        for (var ti = 0; ti < types.length; ti++) {
          var at = creditBoardTypeNode(cb, types[ti]);
          var nodeT = at && at.node;
          if (!nodeT || !nodeT.active) continue;
          var zc = cachedChild(nodeT, 'zoomCredit', 'zc' + ti);
          if (zc) {
            var v0 = parseCreditSpriteTree(zc, p.cc.Sprite);
            if (v0 != null) {
              if (types[ti] === 'double') {
                /* sprite walk yields DOLLARS; store ledger is CENTS */
                var stD = storeOfLocalSeat() / 100;
                if (stD > 0) v0 = Math.max(0, v0 - stD);
              }
              return finalizeReadBal(v0);
            }
          }
        }
      }
      var want = localPlayId();
      var pos = pp.getChildByName && pp.getChildByName('pos');
      if (pos && pos.children && want != null) {
        var lg = w.GameCfg && w.GameCfg.login;
        var idx = lg && lg.seatID != null ? +lg.seatID : (+want - 1);
        if (idx >= 0 && idx < pos.children.length) {
          var vIdx = findZoomCreditInNode(pos.children[idx], p.cc.Sprite, 0);
          if (vIdx != null) return finalizeReadBal(vIdx);
        }
        for (var si = 0; si < pos.children.length; si++) {
          var ch = pos.children[si];
          var sn = seatIndexFromNodeName(ch.name, si);
          if (+sn !== +want) continue;
          var vSeat = findZoomCreditInNode(ch, p.cc.Sprite, 0);
          if (vSeat != null) return finalizeReadBal(vSeat);
        }
      }
      return BALC.v;
    } catch (e) { return BALC.v; }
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
      /* Do not use fallback — max-tier labels on HUD were mistaken for cannon bet. */
      return null;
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

  /* recomputeMedian + the hot/cold census both walk and sort the whole AGG
     table. They only change when a kill lands, so memoise for 1.5 s instead of
     redoing it on every paint (which also runs a second loop over AGG for the
     HUD counts). */
  var MEDC = { t: 0, hot: 0, cold: 0 };
  function medianCached() {
    var now = Date.now();
    if (now - MEDC.t > 1500) {
      MEDC.t = now;
      recomputeMedian();
      var hotN = 0, coldN = 0;
      for (var t in AGG) {
        var k = clsFor(t);
        if (k === 'hot') hotN++;
        else if (k === 'cold') coldN++;
      }
      MEDC.hot = hotN;
      MEDC.cold = coldN;
    }
    return MEDC;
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
  function saveSess(force) {
    var elapsed = Date.now() - S.t0;
    var sinceSave = Date.now() - (S.lastSessSave || 0);
    var hasData = S.myShots > 0 || S.tableKills > 0 || S.tableShots > 8 || elapsed >= 45000;
    if (!force && (!hasData || sinceSave < SESS_SAVE_MS)) return;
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
    try { hubSyncCheckpoint('checkpoint'); } catch (eHub) {}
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

  /* Frame-scoped caches. clsForRing / worthForType used to hit localStorage and
     re-walk AGG for EVERY fish on EVERY ring tick: sessionMedianRate + ringMedianRate
     + histStrength each called load() (getItem + JSON.parse), so a 22-fish table
     paid ~66 synchronous localStorage parses per tick at 20 Hz. Everything here
     changes only when a kill lands, so one refresh per tick is enough. */
  var RINGCACHE = { tick: -1, hist: null, needR: 12, needC: 40, sessMed: null, ringMed: null };

  function ringCacheRefresh() {
    var now = Date.now();
    if (RINGCACHE.tick === lastRingTick) return RINGCACHE;
    RINGCACHE.tick = lastRingTick;
    RINGCACHE.hist = histStrength();
    RINGCACHE.needR = effMinRing();
    RINGCACHE.needC = effMinCls();
    RINGCACHE.sessMed = sessionMedianRate();
    RINGCACHE.ringMed = null;
    var rs = [];
    var needR = RINGCACHE.needR;
    for (var t in AGG) {
      var a = AGG[t];
      if (!a || a.shots < needR || !a.deaths) continue;
      rs.push(a.deaths / a.shots);
    }
    if (rs.length >= 2) {
      rs.sort(function (x, y) { return x - y; });
      RINGCACHE.ringMed = rs[Math.floor(rs.length / 2)];
    }
    return RINGCACHE;
  }

  function clsForRingFast(type, c) {
    if (!c) c = RINGCACHE;
    var wv = worthForType(type);
    if (wv != null && isTailWorth(wv)) return 'tail';
    var st = S.stats[type];
    var a = AGG[type];
    var needR = c.needR;
    var sessMin = Math.max(22, needR * 2);

    if (st && st.seen >= sessMin) {
      if (st.deaths === 0) return 'cold';
      var sr = st.deaths / st.seen;
      if (c.sessMed !== null) {
        if (sr >= c.sessMed * 1.35) return 'hot';
        if (sr <= c.sessMed * 0.5) return 'cold';
      }
    }

    if (a && a.shots >= needR) {
      var r = a.deaths / Math.max(a.shots, 1);
      if (a.deaths === 0 && a.shots >= needR * 2) return 'cold';
      if (c.ringMed !== null) {
        if (r >= c.ringMed * 1.3) return 'hot';
        if (r <= c.ringMed * 0.6) return 'cold';
        if (a.shots >= c.needC) return 'mid';
      }
    }
    return 'watch';
  }

  function ringCss() {
    /* v4: no perpetual keyframe animations. Each infinite animation on a blurred
       box-shadow forces the WebView compositor to repaint those layers every
       frame, on top of Cocos drawing the canvas; that was the lag spike. The
       pulse now rides the existing 20 Hz JS tick via opacity, which is cheap. */
    var id = '__orion_ring_css_v4';
    if (d.getElementById(id)) return;
    var prev = d.getElementById('__orion_ring_css_v3');
    if (prev) prev.remove();
    var old = d.getElementById('__orion_ring_css');
    if (old) old.remove();
    var s = d.createElement('style');
    s.id = id;
    s.textContent =
      '.orion-ring{position:absolute;left:0;top:0;width:64px;height:64px;border-radius:50%;' +
      'pointer-events:none;box-sizing:border-box;contain:strict;' +
      'transform-origin:center center;will-change:transform,opacity}' +
      '.orion-ring.orion-tail{width:82px;height:82px;border:5px solid rgba(255,210,80,1);' +
      'box-shadow:0 0 18px rgba(255,180,40,.85)}' +
      '.orion-ring.orion-hot{width:76px;height:76px;border:5px solid rgba(80,255,160,1);' +
      'box-shadow:0 0 16px rgba(50,230,120,.8)}' +
      '.orion-ring.orion-cold{width:72px;height:72px;border:5px solid rgba(255,40,70,1);' +
      'box-shadow:0 0 18px rgba(255,30,80,.85)}' +
      '.orion-ring.orion-mid{border:4px solid rgba(120,210,255,.95);box-shadow:none}' +
      '.orion-ring.orion-watch{border:3px dashed rgba(255,220,100,.55);opacity:.55;box-shadow:none}' +
      '.orion-ring.orion-unk{border:2px solid rgba(160,180,200,.45);opacity:.35;box-shadow:none}' +
      '.orion-ring.dim{opacity:.35!important}' +
      /* rank badge: which of the top-5 targets this is, and its spawn value */
      '.orion-ring[data-rk]:after{content:attr(data-rk);position:absolute;left:50%;top:-15px;' +
      'transform:translateX(-50%);font:700 11px/1 monospace;color:#101418;' +
      'background:rgba(255,225,120,.95);padding:1px 4px;border-radius:6px;white-space:nowrap}' +
      '.orion-ring.dim[data-rk]:after{opacity:.5}';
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

  /* Cocos canvas is centred; map world —ƒ— HTML canvas pixels (coach_learn pct). */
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
    /* Cache the world->screen matrix inputs once per tick instead of per fish:
       convertToWorldSpaceAR is a Cocos call and this ran for every fish at
       20 Hz. Same numbers, one matrix read. */
    var wp = node.convertToWorldSpaceAR(p.cc.v2(0, 0));
    var nx = (wp.x - vp.left) / vp.cw;
    var ny = 1 - (wp.y - vp.bottom) / vp.ch;
    var lw = vp.rect.width;
    var lh = vp.rect.height;
    return { px: nx * lw, py: ny * lh, nx: nx, ny: ny };
  }

  function ringTeardown() {
    S.ringsOn = false;
    try {
      var lyr = d.getElementById(RING);
      if (lyr) lyr.innerHTML = '';
      S.rings = {};
      S.ringPos = {};
    } catch (e) {}
  }

  function frame() {
    /* Keep rAF alive for coach targets; ringsOff only via setPerf (perf A/B). */
    S.rafId = w.requestAnimationFrame(frame);
    try { pilotRunFrame(); } catch (ePilotFrame) {}
    if (w.__orionRingsOff) {
      setRingDiag({ mode: 'off' });
      ringTeardown();
      return;
    }
    S.ringsOn = true;
    var __f0 = (w.performance && w.performance.now) ? w.performance.now() : Date.now();
    var __r = __frameBody();
    try {
      var __f1 = (w.performance && w.performance.now) ? w.performance.now() : Date.now();
      var __fd = __f1 - __f0;
      S.cost = S.cost || {};
      if (__fd > 0.05) {
        S.cost.ring = (S.cost.ring || 0) * 0.9 + __fd * 0.1;
        if (__fd > (S.cost.rmax || 0)) S.cost.rmax = __fd;
      }
    } catch (e) {}
    return __r;
  }

  function __frameBody() {
    if (!coachMasterOn()) return;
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
        setRingDiag({ mode: 'idle', tag: null, ev: null });
        var cvh = d.getElementById('__orion_ring_cv');
        if (cvh && cvh.getContext) {
          try { cvh.getContext('2d').clearRect(0, 0, cvh.width, cvh.height); } catch (e) {}
        }
        return;
      }
      var vp = syncRingLayer(p, layer);
      var actR = coachActionCached(adv, p);
      var pack = rankFishTargetsCached(p, vp, actR);
      if (!pack) return;
      var ranked = pack.ranked;
      var shoot = pack.shoot;
      var skip = pack.skip;
      var lw = vp.rect.width;
      var lh = vp.rect.height;
      var nativeRings = coachApplyNativeTargets(shoot, skip);
      if (shoot) {
        var tg = aimTagForTarget(shoot);
        S.coachRingTarget = {
          t: now, c: shoot.c, ev: shoot.ev, wv: shoot.wv,
          tag: tg.short, label: tg.long
        };
      }
      if (skip && skip !== shoot) {
        S.coachSkipTarget = { t: now, px: skip.px, py: skip.py, ev: skip.ev, c: skip.c };
      } else {
        S.coachSkipTarget = null;
      }
      /* Only draw if the pick actually moved recently; otherwise clear the canvas
         rather than leaving a ring parked where a dead fish used to be. */
      if (!ranked.length) {
        setRingDiag({ mode: 'no-target', tag: null, ev: null });
        S.coachRingTarget = null;
        S.coachSkipTarget = null;
        var cv0 = d.getElementById('__orion_ring_cv');
        if (cv0 && cv0.getContext) {
          try { cv0.getContext('2d').clearRect(0, 0, cv0.width, cv0.height); } catch (e) {}
        }
        return;
      }
      for (var rk = 0; rk < ranked.length; rk++) {
        ranked[rk].rank = rk + 1;
        ranked[rk].rankLabel = rk < 5
          ? String(rk + 1) + (ranked[rk].ev != null ? '/' + ranked[rk].ev : '')
          : '';
      }
      var hot = [], cold = [], rest = [];
      for (var ri = 0; ri < ranked.length; ri++) {
        var rc = ranked[ri].c;
        if (rc === 'tail' && hot.length < 12) hot.push(ranked[ri]);
        else if (rc === 'hot' && hot.length < 10) hot.push(ranked[ri]);
        else if (rc === 'cold' && cold.length < 8) cold.push(ranked[ri]);
        else rest.push(ranked[ri]);
      }
      /* Only the single best target gets a ring. One arc is the cheapest
         possible overlay, and one clear target beats a screen full of circles
         competing for attention. */
      var draw = [];
      if (shoot) draw.push(shoot);
      if (skip && skip !== shoot && draw.length < MAX_RINGS) draw.push(skip);
      if (!draw.length && ranked.length) draw.push(ranked[0]);
      /* ---- single-canvas render -------------------------------------------
         Each ring used to be its own absolutely-positioned <div> with a
         border-radius and a box-shadow, so the WebView composited up to 22
         extra layers over a canvas that is already redrawing at 60 fps.
         Measured cost of that layer stack: 16.7 ms per tick, i.e. a whole
         frame budget. One <canvas> and one 2D pass replaces all of it. */
      var cv = ringCanvas(layer, vp);
      var ctx = cv && cv.getContext ? cv.getContext('2d') : null;
      if (!ctx) {
        setRingDiag({ mode: 'no-canvas', tag: shoot ? aimTagForTarget(shoot).short : null,
          ev: shoot ? shoot.ev : null });
        return;
      }
      var CW = cv.width, CH = cv.height;
      if (w.__orionUseNativeMark && nativeRings) {
        var qn = 0;
        try {
          var marks = S._coachFxMarks || {};
          for (var mk in marks) {
            if (Object.prototype.hasOwnProperty.call(marks, mk)) qn++;
          }
        } catch (eQ) {}
        setRingDiag({
          mode: 'native-quan',
          tag: shoot ? aimTagForTarget(shoot).short : null,
          ev: shoot ? shoot.ev : null,
          quanN: qn
        });
        ctx.clearRect(0, 0, CW, CH);
        return;
      }
      ctx.clearRect(0, 0, CW, CH);
      var ph = 0.5 + 0.5 * Math.sin(now / 260);
      var pulse = 0.72 + 0.28 * ph;
      var COL = {
        tail: 'rgba(255,210,80,', hot: 'rgba(80,255,160,',
        cold: 'rgba(255,40,70,', mid: 'rgba(120,210,255,',
        watch: 'rgba(255,220,100,', unk: 'rgba(160,180,200,'
      };
      ctx.lineCap = 'butt';
      var dashesSet = false;
      for (var j = 0; j < draw.length; j++) {
        var it = draw[j];
        var c2 = it.c;
        var isSkip = (it === skip);
        var isShoot = (it === shoot);
        var isHot = (c2 === 'tail' || c2 === 'hot' || c2 === 'cold');
        var dim = !adv && !isHot && !isShoot;
        var col = isSkip ? 'rgba(255,50,80,' : (COL[c2] || COL.watch);
        var alpha = dim ? 0.4 : (isShoot ? (0.85 + 0.15 * pulse) : (isSkip ? 0.75 : (isHot ? pulse : 0.9)));
        var r = isShoot ? 44 : (isSkip ? 34 : ((c2 === 'tail') ? 40 : (c2 === 'hot') ? 36 : (c2 === 'cold') ? 32 : 28));
        var lwid = isShoot ? 7 : (isSkip ? 4 : ((c2 === 'tail' || c2 === 'hot' || c2 === 'cold') ? 5 : 3));
        ctx.beginPath();
        ctx.arc(it.px, it.py, r, 0, 6.2831853);
        ctx.strokeStyle = col + alpha.toFixed(2) + ')';
        ctx.lineWidth = lwid;
        var wantDash = isSkip || (c2 === 'watch' || c2 === 'unk');
        if (wantDash !== dashesSet) {
          ctx.setLineDash(wantDash ? [7, 6] : []);
          dashesSet = wantDash;
        }
        ctx.stroke();
        if (isShoot || isSkip) {
          var lbl = isShoot ? aimTagForTarget(it).short : 'SKIP';
          if (dashesSet) { ctx.setLineDash([]); dashesSet = false; }
          ctx.font = '800 15px system-ui,sans-serif';
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          var bw = Math.max(52, ctx.measureText(lbl).width + 14);
          var by = it.py - r - 14;
          ctx.fillStyle = isShoot ? 'rgba(70,255,140,.96)' : 'rgba(255,90,110,.94)';
          roundRect(ctx, it.px - bw / 2, by - 10, bw, 22, 8);
          ctx.fill();
          ctx.fillStyle = '#0a1018';
          ctx.fillText(lbl, it.px, by + 1);
        }
      }
      if (dashesSet) ctx.setLineDash([]);
      setRingDiag({
        mode: 'canvas',
        tag: shoot ? aimTagForTarget(shoot).short : null,
        ev: shoot ? shoot.ev : null,
        quanN: 0
      });
    } catch (err) {}
  }

  function roundRect(ctx, x, y, w, h, r) {
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.lineTo(x + w - r, y);
    ctx.quadraticCurveTo(x + w, y, x + w, y + r);
    ctx.lineTo(x + w, y + h - r);
    ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
    ctx.lineTo(x + r, y + h);
    ctx.quadraticCurveTo(x, y + h, x, y + h - r);
    ctx.lineTo(x, y + r);
    ctx.quadraticCurveTo(x, y, x + r, y);
    ctx.closePath();
  }

  /* Lazily create/resize the one canvas that now carries every ring. */
  function ringCanvas(layer, vp) {
    var cv = d.getElementById('__orion_ring_cv');
    var dw = Math.max(1, Math.round(vp.rect.width));
    var dh = Math.max(1, Math.round(vp.rect.height));
    if (!cv) {
      cv = d.createElement('canvas');
      cv.id = '__orion_ring_cv';
      cv.style.cssText = 'position:absolute;left:0;top:0;pointer-events:none;';
      layer.appendChild(cv);
    }
    if (cv.width !== dw || cv.height !== dh) {
      cv.width = dw;
      cv.height = dh;
      cv.style.width = dw + 'px';
      cv.style.height = dh + 'px';
    }
    return cv;
  }

  function hudUiLoad() {
    return load(LS_UI, { x: null, y: null, collapsed: false, hidden: false, settingsOpen: false });
  }

  function hudUiSave(patch) {
    var ui = hudUiLoad();
    for (var k in patch) if (Object.prototype.hasOwnProperty.call(patch, k)) ui[k] = patch[k];
    save(LS_UI, ui);
    return ui;
  }

  function coachSettingsDefaults() {
    return {
      masterOn: false,
      pilotOn: false,
      pilotAutoBet: true,
      pilotWalletSwing: true,
      pilotAutoLeave: true,
      pilotObserve: false,
      pilotBetMatch: true,
      tableProbeMinMs: 240000,
      probeMinShots: 35,
      leaveMinConfidence: 0.58,
  sessionMaxLoss: 0,
  /* Take-profit defaults, OFF (0) means "no target". The measured rule is
     exit at +50% of the visit's start; see the note on takeProfitCall(). */
  sessionStopProfit: 0,
      policyMode: 'balanced',
      policyDebugHud: false,
      ringsOff: !!RINGS_DEFAULT_OFF,
      observeRings: true,
      ringHz: RING_HZ,
      pilotBurstMax: PILOT_BURST_MAX,
      pilotPauseMs: PILOT_PAUSE_MS,
      maxAutoBet: 10,
      pilotAutoReenter: false,
      pilotUseSkills: true,
      pilotSkillsMode: 'auto',
      aimVerbose: false,
      minimalUi: false,
      liveAdvisorOn: true,
      liveAdvisorSec: 20
    };
  }

  var _coachSettingsMem = null;
  function coachSettingsLoad() {
    if (_coachSettingsMem) return _coachSettingsMem;
    var dft = coachSettingsDefaults();
    var st = load(LS_SETTINGS, {});
    for (var k in dft) {
      if (!Object.prototype.hasOwnProperty.call(st, k)) st[k] = dft[k];
    }
    if (+st.maxAutoBet === 2 || +st.maxAutoBet === 1) {
      st.maxAutoBet = 10;
      try { save(LS_SETTINGS, st); } catch (eMab) {}
    }
    _coachSettingsMem = st;
    return st;
  }

  function coachSettingsSave(patch) {
    _coachSettingsMem = null;
    var st = coachSettingsLoad();
    for (var k in patch) {
      if (Object.prototype.hasOwnProperty.call(patch, k)) st[k] = patch[k];
    }
    save(LS_SETTINGS, st);
    coachApplySettings(st);
    return st;
  }

  function coachMasterOn() {
    return coachSettingsLoad().masterOn === true;
  }

  /* One path for every Coach on/off control (gear checkbox, the "Coach" pill
     shown when it is off, and the boot light-HUD tab). Turning master off
     narrates nothing, so it also tells the lenser to stop painting. */
  function coachSetMaster(on) {
    coachSettingsSave({ masterOn: !!on });
    try {
      var root = d.getElementById(HUD);
      if (root) applyHudLayout(root);
      coachRefreshSettingsPanel();
      /* Bot-only mode parks the rAF loop; turning the coach back on has to
         restart it or rings and advice never come back. */
      if (coachMasterOn() && !S.rafId) {
        if (S.pilotOn) frame();
        else coachResumeRuntime();
      }
    } catch (eMast) {}
    return coachMasterOn();
  }

  /* Same for the bot: settings, the S.pilotOn mirror used by pilotEnabled(),
     the header button paint, and the shot lock all move together or the HUD
     disagrees with the policy about whether it is playing. */
  function coachSetPilot(on) {
    coachSettingsSave({ pilotOn: !!on });
    S.pilotOn = !!on;
    try {
      if (!S.pilotOn) pilotClearLock(pilotMyPlayer());
      else {
        bindGameWin();
        ensurePilotSeatFromCfg();
        ensureCoachRuntime();
        S._pilotFrameAt = 0;
        pilotRunFrame();
      }
      /* With the coach HUD off the rAF loop is parked, and that loop is what
         calls pilotRunFrame. Restart it so "bot on, coach off" still plays. */
      if (S.pilotOn && !S.rafId) frame();
    } catch (ePilotSet) {}
    try { pilotHudButton(); } catch (ePb2) {}
    try { coachRefreshSettingsPanel(); } catch (ePr2) {}
    try { orionAimLog('pilot=' + S.pilotOn); } catch (ePl2) {}
    return pilotEnabled();
  }

  function coachCfgNum(key, fallback) {
    var st = coachSettingsLoad();
    var n = +st[key];
    return isNaN(n) ? fallback : n;
  }

  function coachApplySettings(st) {
    st = st || coachSettingsLoad();
    S.pilotOn = !!st.pilotOn;
    S.pilotAutoBet = st.pilotAutoBet !== false;
    S.pilotAutoLeave = !!st.pilotAutoLeave;
    try { w.__ORION_PILOT = S.pilotOn; } catch (ePs) {}
    OBSERVE_RINGS = !!st.observeRings;
    w.__orionRingsOff = !!st.ringsOff;
    var hz = Math.max(8, Math.min(24, +st.ringHz || RING_HZ));
    RING_HZ = hz;
    RING_MS = Math.max(16, Math.floor(1000 / RING_HZ));
    PILOT_BURST_MAX = Math.max(1, Math.min(12, +st.pilotBurstMax || 3));
    PILOT_PAUSE_MS = Math.max(400, Math.min(5000, +st.pilotPauseMs || 1400));
    UI_MINIMAL = !!st.minimalUi;
    var ui = hudUiLoad();
    if (!!ui.aimVerbose !== !!st.aimVerbose) hudUiSave({ aimVerbose: !!st.aimVerbose });
    if (st.masterOn === false) coachPauseRuntime();
    else {
      try {
        if (w.__orionBoot && w.__orionBoot.kick) w.__orionBoot.kick();
        else if (S.started) coachResumeRuntime();
      } catch (eKickOn) {}
    }
    try { pilotHudButton(); } catch (ePb) {}
    if (!S._settingsFormBusy) {
      try { coachRefreshSettingsPanel(); } catch (eRp) {}
    }
    try {
      var root = d.getElementById(HUD);
      if (root && !S._settingsFormBusy) applyHudLayout(root);
    } catch (eLy) {}
  }

  function coachPauseRuntime() {
    /* The bot is a separate switch from the coach HUD, so do not kill the
       frame loop while the pilot is still on - pilotRunFrame() is what feeds
       it. __frameBody() already returns early when master is off, so the loop
       costs nothing extra while only the bot is running. */
    if (S.rafId && !pilotEnabled()) { try { w.cancelAnimationFrame(S.rafId); } catch (e0) {} S.rafId = 0; }
    ringTeardown();
    try { coachNativeClear(); } catch (e1) {}
    if (!pilotEnabled()) { try { pilotClearLock(pilotMyPlayer()); } catch (e2) {} }
    [HUD, RING, BET, WARN, TICK, GLOW].forEach(function (id) {
      var el2 = d.getElementById(id);
      if (el2) el2.style.display = 'none';
    });
    var tab = coachRestoreTab();
    tab.style.display = 'block';
    tab.textContent = 'Coach off';
    tab.title = 'Tap to turn coach back on';
    tab.onclick = function () { coachSetMaster(true); };
    /* Without the HUD the gear is gone, so keep the bot switch on screen. */
    try { coachBotPill(true); } catch (eBp0) {}
  }

  function coachResumeRuntime() {
    var tab = d.getElementById('__orion_coach_tab');
    if (tab) tab.style.display = 'none';
    if (!S.started) {
      try { start(); } catch (eSt) {}
      return;
    }
    try { ensure(); } catch (eEn) {}
    if (!S.rafId && coachMasterOn()) frame();
    try { paint(); } catch (ePt) {}
  }

  function coachSettingsCss() {
    if (d.getElementById('__oset_css')) return;
    var s = d.createElement('style');
    s.id = '__oset_css';
    s.textContent =
      '#__oset{font-size:10px;line-height:1.35;color:#c8e4ff;max-height:min(50vh,280px);' +
      'overflow-x:hidden;overflow-y:auto;-webkit-overflow-scrolling:touch;overscroll-behavior:contain;' +
      'touch-action:pan-y}' +
      '#__oset label.__sr{display:flex;align-items:center;gap:6px;margin:4px 0;cursor:pointer}' +
      '#__oset input[type=checkbox]{width:14px;height:14px;flex:0 0 auto}' +
      '#__oset .__sl{margin:6px 0 2px}' +
      '#__oset .__sl input[type=range]{width:100%}' +
      '#__oset .__slhd{display:flex;justify-content:space-between;font-size:9px;color:#8ab0cc}' +
      '#__oset .__stitle{font:700 9px/1 system-ui;letter-spacing:.8px;color:#7fd9ff;margin:6px 0 4px}';
    (d.head || d.documentElement).appendChild(s);
  }

  function coachSettingsRowHtml(id, label, checked) {
    var c = checked ? ' checked' : '';
    return '<label class="__sr"><input type="checkbox" id="' + id + '"' + c + '>' +
      '<span>' + label + '</span></label>';
  }

  function coachSliderHtml(id, label, val, min, max, step) {
    return '<div class="__sl"><div class="__slhd"><span>' + label + '</span>' +
      '<span id="' + id + '_v">' + val + '</span></div>' +
      '<input type="range" id="' + id + '" min="' + min + '" max="' + max + '" step="' + step + '" value="' + val + '"></div>';
  }

  function coachRefreshSettingsPanel() {
    var panel = d.getElementById('__oset');
    if (!panel) return;
    var st = coachSettingsLoad();
    function setCh(id, v) { var e = d.getElementById(id); if (e) e.checked = !!v; }
    function setRg(id, v) {
      var e = d.getElementById(id);
      var vEl = d.getElementById(id + '_v');
      if (e) e.value = v;
      if (vEl) vEl.textContent = String(v);
    }
    setCh('__sc_master', st.masterOn !== false);
    setCh('__sc_pilot', st.pilotOn);
    setCh('__sc_autobet', st.pilotAutoBet !== false);
    setCh('__sc_autoleave', !!st.pilotAutoLeave);
    setCh('__sc_betmatch', st.pilotBetMatch !== false);
    setCh('__sc_pilotobs', !!st.pilotObserve);
    setCh('__sc_autoreenter', !!st.pilotAutoReenter);
    setCh('__sc_skills', st.pilotUseSkills !== false);
    setRg('__sr_probe_min', Math.round((+st.tableProbeMinMs || 240000) / 60000));
    setRg('__sr_probe_shots', Math.round(+st.probeMinShots || 35));
    setRg('__sr_leave_conf', Math.round((+st.leaveMinConfidence || 0.58) * 100));
    setRg('__sr_stop_loss', Math.round(+st.sessionMaxLoss || 0));
    setRg('__sr_take_profit', Math.round(+st.sessionStopProfit || 0));
    setCh('__sc_policydbg', !!st.policyDebugHud);
    setCh('__sc_rings', !st.ringsOff);
    setCh('__sc_observe', st.observeRings !== false);
    setCh('__sc_verbose', !!st.aimVerbose);
    setCh('__sc_minimal', !!st.minimalUi);
    setRg('__sr_ringhz', Math.round(+st.ringHz || RING_HZ));
    setRg('__sr_burst', Math.round(+st.pilotBurstMax || PILOT_BURST_MAX));
    setRg('__sr_pause', Math.round(+st.pilotPauseMs || PILOT_PAUSE_MS));
    var mabIdx = maxAutoBetSliderIdx(st.maxAutoBet);
    setRg('__sr_max_autobet', mabIdx);
    var mabVel = d.getElementById('__sr_max_autobet_v');
    if (mabVel) mabVel.textContent = String(maxAutoBetFromSliderIdx(mabIdx));
    /* redesigned panel controls */
    setCh('__sc_master_ck', coachMasterOn());
    setCh('__sc_pilot_ck', pilotEnabled());
    setCh('__sc_rings_ck', !st.ringsOff);
    setCh('__sc_dbg_ck', !!st.policyDebugHud);
  }

  function coachReadSettingsPanel() {
    /* The redesigned panel only exposes two controls. Everything else must
       round-trip the CURRENT saved value, not the factory default, or opening
       the gear would silently reset the user's tuning. */
    var cur = coachSettingsLoad();
    function ch(id, key) {
      var e = d.getElementById(id);
      if (e) return !!e.checked;
      var dft = coachSettingsDefaults();
      return cur[key] !== undefined ? cur[key] : dft[key];
    }
    function rg(id, key) {
      var e = d.getElementById(id);
      if (e) { var n = +e.value; if (!isNaN(n)) return n; }
      var dft = coachSettingsDefaults();
      return cur[key] !== undefined ? cur[key] : dft[key];
    }
    return {
      masterOn: ch('__sc_master_ck', 'masterOn'),
      pilotOn: ch('__sc_pilot_ck', 'pilotOn'),
      pilotAutoBet: ch('__sc_autobet', 'pilotAutoBet'),
      pilotAutoLeave: ch('__sc_autoleave', 'pilotAutoLeave'),
      pilotBetMatch: ch('__sc_betmatch', 'pilotBetMatch'),
      pilotObserve: ch('__sc_pilotobs', 'pilotObserve'),
      pilotAutoReenter: ch('__sc_autoreenter', 'pilotAutoReenter'),
      pilotUseSkills: ch('__sc_skills', 'pilotUseSkills'),
      tableProbeMinMs: cur.tableProbeMinMs,
      probeMinShots: cur.probeMinShots,
      leaveMinConfidence: cur.leaveMinConfidence,
      sessionMaxLoss: cur.sessionMaxLoss,
      sessionStopProfit: cur.sessionStopProfit,
      policyDebugHud: ch('__sc_dbg_ck', 'policyDebugHud'),
      ringsOff: !ch('__sc_rings_ck', 'ringsOff'),
      observeRings: cur.observeRings !== false,
      aimVerbose: cur.aimVerbose,
      minimalUi: cur.minimalUi,
      ringHz: cur.ringHz,
      pilotBurstMax: cur.pilotBurstMax,
      pilotPauseMs: cur.pilotPauseMs,
      maxAutoBet: cur.maxAutoBet
    };
  }

  function coachBindSettingsPanel(root) {
    coachSettingsCss();
    coachRefreshSettingsPanel();
    var gear = d.getElementById('__ohg');
    var panel = d.getElementById('__oset');
    if (!gear || !panel) return;
    function togglePanel() {
      var open = panel.style.display !== 'none';
      panel.style.display = open ? 'none' : 'block';
      hudUiSave({ settingsOpen: !open });
      applyHudLayout(root);
      if (!open) {
        coachRefreshSettingsPanel();
        /* open may have been false with the panel merely scrolled out of view,
           so force it into the viewport rather than trusting display alone. */
        try { panel.scrollIntoView({ block: 'nearest' }); } catch (eSi) {}
        try { root.scrollTop = root.scrollHeight; } catch (eSt) {}
      }
    }
    if (!gear.__orionBound) {
      gear.__orionBound = true;
      gear.addEventListener('click', function (ev) {
        ev.preventDefault();
        ev.stopPropagation();
        togglePanel();
      });
      gear.addEventListener('mousedown', function (ev) { ev.stopPropagation(); });
      gear.addEventListener('touchstart', function (ev) { ev.stopPropagation(); }, { passive: true });
    }
    function onFormChange() {
      S._settingsFormBusy = true;
      try { coachSettingsSave(coachReadSettingsPanel()); } finally {
        setTimeout(function () {
          S._settingsFormBusy = false;
          /* The binders above write straight to the settings store, so pull the
             checkboxes back from the saved state instead of trusting the DOM. */
          try { coachRefreshSettingsPanel(); } catch (eRs) {}
        }, 120);
      }
    }
    if (!panel.__orionScrollBound) {
      panel.__orionScrollBound = true;
      panel.addEventListener('touchstart', function (ev) { ev.stopPropagation(); }, { passive: true });
      panel.addEventListener('touchmove', function (ev) { ev.stopPropagation(); }, { passive: true });
      panel.addEventListener('mousedown', function (ev) { ev.stopPropagation(); });
    }
    panel.querySelectorAll('input').forEach(function (inp) {
      if (inp.__orionBound) return;
      inp.__orionBound = true;
      inp.addEventListener('change', onFormChange);
      inp.addEventListener('input', function () {
        var vEl = d.getElementById(inp.id + '_v');
        if (!vEl) return;
        if (inp.id === '__sr_probe_min') vEl.textContent = inp.value + ' min';
        else if (inp.id === '__sr_leave_conf') vEl.textContent = inp.value + '%';
        else if (inp.id === '__sr_max_autobet') {
          vEl.textContent = String(maxAutoBetFromSliderIdx(+inp.value));
        } else vEl.textContent = inp.value;
      });
    });
    if (hudUiLoad().settingsOpen) panel.style.display = 'block';
  }

  /* Silly simple by design: the panel always sizes itself to its own text.
     No saved width, no saved height, no resize grip — those were the source of
     the panel looking clipped/collapsed for several rounds. Only the drag
     position is persisted. */
  /* Drag the bottom-right grip to resize. Width drives the whole panel; the
     font scale stays independent so text never has to be squeezed to fit. */
  function bindResizeGrip(root) {
    var grip = d.getElementById('__ogrip');
    if (!grip || grip.__orionBound) return;
    grip.__orionBound = true;
    var startW = 0, startX = 0, startScale = 0;
    function down(ev) {
      ev.preventDefault();
      ev.stopPropagation();
      var t = (ev.touches && ev.touches[0]) || ev;
      startX = t.clientX;
      startW = root.getBoundingClientRect().width;
      var ui0 = hudUiLoad();
      startScale = +ui0.scale || 11;
      grip.style.opacity = '1';
    }
    function move(ev) {
      if (!startW) return;
      var t = (ev.touches && ev.touches[0]) || ev;
      var dx = t.clientX - startX;
      var w = Math.max(150, Math.min(420, startW + dx));
      root.style.width = w + 'px';
      root.style.minWidth = w + 'px';
      root.style.maxWidth = w + 'px';
      /* one notch of font per 40px of width past the base, clamped */
      var sc = Math.max(9, Math.min(16, startScale + dx / 40));
      root.style.setProperty('--o-scale', String(sc.toFixed(2)));
    }
    function up(ev) {
      if (!startW) return;
      startW = 0;
      grip.style.opacity = '.55';
      var r = root.getBoundingClientRect();
      var cs = w.getComputedStyle(root).getPropertyValue('--o-scale');
      hudUiSave({ w: Math.round(r.width), scale: +cs || 11 });
      applyHudLayout(root);
    }
    grip.addEventListener('mousedown', down);
    grip.addEventListener('touchstart', down, { passive: false });
    w.addEventListener('mousemove', move);
    w.addEventListener('touchmove', move, { passive: false });
    w.addEventListener('mouseup', up);
    w.addEventListener('touchend', up);
  }

  function applyHudLayout(root) {
    if (!root) return;
    var ui = hudUiLoad();
    var osetEl = d.getElementById('__oset');
    var savedScroll = (osetEl && ui.settingsOpen && osetEl.style.display !== 'none')
      ? osetEl.scrollTop : 0;
    root.style.pointerEvents = 'auto';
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
    var tab = coachRestoreTab();
    if (!coachMasterOn()) {
      root.style.display = 'none';
      tab.style.display = 'block';
      tab.textContent = 'Coach off';
      tab.title = 'Tap to turn coach back on';
      tab.onclick = function () { coachSetMaster(true); };
      /* With the HUD hidden the gear is unreachable, so the bot needs its own
         switch out here or "coach off, bot on" could never be set. */
      try { coachBotPill(true); } catch (eBp) {}
      return;
    }
    try { coachBotPill(false); } catch (eBp2) {}
    if (ui.hidden) {
      root.style.display = 'none';
      tab.style.display = 'block';
      tab.textContent = 'COACH';
      tab.title = 'Show coach panel';
      tab.onclick = function () {
        hudUiSave({ hidden: false });
        applyHudLayout(root);
      };
      try { coachBotPill(true); } catch (eBp3) {}
      return;
    }
    tab.style.display = 'none';
    root.style.display = 'block';

    var body = d.getElementById('__ohb');
    var btn = d.getElementById('__ohc');
    if (btn) btn.textContent = ui.collapsed ? '+' : '\u2212';
    /* __oset is governed by the gear, not by `collapsed`: leaving it in this
       list made applyHudLayout force it back to block, so the gear could open
       the panel but never close it. */
    var compact = ['__osub', '__otarget', '__omoney', '__obetline',
                   '__oev', '__oaim', '__opilot', '__ohit', '__olive', '__obetnow'];
    if (osetEl) osetEl.style.display = (ui.collapsed || !ui.settingsOpen) ? 'none' : 'block';
    var paceRow = d.getElementById('__opace');
    if (paceRow) paceRow.parentNode.parentNode.style.display = ui.collapsed ? 'none' : 'flex';
    for (var ci = 0; ci < compact.length; ci++) {
      var cel = d.getElementById(compact[ci]);
      if (cel) cel.style.display = ui.collapsed ? 'none' : 'block';
    }
    if (body) body.style.display = 'block';

    var wide = ui.settingsOpen && !ui.collapsed;
    var baseW = +ui.w || (wide ? 236 : 214);
    root.style.width = ui.collapsed ? '132px' : (baseW + 'px');
    root.style.maxWidth = ui.collapsed ? '132px' : '420px';
    root.style.minWidth = ui.collapsed ? '132px' : '150px';
    root.style.setProperty('--o-scale', ui.collapsed ? '10' : (ui.scale || 11));
    root.style.height = 'auto';
    /* Fit the real WebView. On a phone in landscape the UniWebView is only
       ~394 CSS px tall, so vh caps plus overflow:hidden clipped the lower half
       and hid the Coach/Bot switches. Scale the font down until the content
       fits, and only scroll if it still cannot. */
    var availH = Math.max(200, (w.innerHeight || 800) - 16);
    root.style.maxHeight = ui.collapsed ? '72px' : Math.round(availH) + 'px';
    root.style.overflowY = ui.collapsed ? 'hidden' : 'auto';
    root.style.overflowX = 'hidden';
    root.style.padding = ui.collapsed ? '6px 8px' : '8px 9px';
    /* auto-fit: shrink --o-scale a notch at a time until it stops overflowing */
    if (!ui.collapsed && body) {
      var fitScale = +(ui.scale || 11);
      try {
        for (var pass = 0; pass < 5; pass++) {
          if (root.scrollHeight <= availH + 1) break;
          fitScale = Math.max(8.5, fitScale - 0.75);
          root.style.setProperty('--o-scale', String(fitScale));
          if (fitScale <= 8.5) break;
        }
      } catch (eFit) {}
    }
    /* Scroll intent. On a short landscape viewport (a phone WebView is only
       ~394 CSS px tall) the content cannot fit, so the panel must scroll.
       The flag is a runtime value, not persisted: a saved copy of it would
       suppress the jump on the next page load, which is how the switches ended
       up hidden behind the fold again. */
    if (!ui.collapsed && root.scrollHeight > root.clientHeight + 1) {
      if (ui.settingsOpen && !_switchesRevealed) {
        _switchesRevealed = true;
        requestAnimationFrame(function () {
          try { root.scrollTop = root.scrollHeight; } catch (eSc2) {}
        });
      } else if (!ui.settingsOpen && _switchesRevealed) {
        _switchesRevealed = false;
        requestAnimationFrame(function () {
          try { root.scrollTop = 0; } catch (eSc3) {}
        });
      }
    }
    if (osetEl && savedScroll > 0) {
      requestAnimationFrame(function () {
        try { osetEl.scrollTop = savedScroll; } catch (eSc) {}
      });
    }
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
      'box-shadow:0 3px 10px rgba(0,0,0,.4)}' +
      '#__orion_warn.orion-w-starved{border-color:rgba(255,120,130,.42);color:#ffe8ec;' +
      'background:linear-gradient(180deg,rgba(72,20,36,.52),rgba(28,14,24,.58));' +
      'text-shadow:0 1px 4px rgba(0,0,0,.75),0 0 14px rgba(255,80,100,.28)}' +
      '#__orion_warn.orion-w-dry{border-color:rgba(255,200,120,.4);color:#fff4d4;' +
      'background:linear-gradient(180deg,rgba(58,42,18,.5),rgba(30,22,12,.56));' +
      'text-shadow:0 1px 4px rgba(0,0,0,.7),0 0 12px rgba(255,180,60,.25)}' +
      '#__orion_warn.orion-w-leave{border-color:rgba(255,140,150,.45);color:#ffe0e6;' +
      'background:linear-gradient(180deg,rgba(62,18,28,.52),rgba(24,12,18,.58))}' +
      '#__orion_warn.orion-w-reduce{border-color:rgba(255,210,130,.42);color:#fff0c8;' +
      'background:linear-gradient(180deg,rgba(48,34,16,.5),rgba(26,18,10,.56))}' +
      '#__orion_warn.orion-w-up{border-color:rgba(120,255,180,.45);color:#e2ffe9;' +
      'background:linear-gradient(180deg,rgba(16,58,36,.55),rgba(10,28,20,.6))}';
    (d.head || d.documentElement).appendChild(s);
  }

  function coachHudCss() {
    if (d.getElementById('__orion_guide_css')) return;
    var s = d.createElement('style');
    s.id = '__orion_guide_css';
    s.textContent =
      /* Panel: grid layout so nothing is ever clipped mid-word. Scales with a
         CSS variable set by the resize handle, so every row stays readable. */
      '#__orion_hud2{box-sizing:border-box;overflow:hidden;' +
      '--o-fs:calc(1px*var(--o-scale,11));' +
      'font:500 var(--o-fs)/1.4 system-ui,-apple-system,"Segoe UI",sans-serif}' +
      '#__ohb{display:flex;flex-direction:column;gap:calc(.42px*var(--o-scale,11));overflow:hidden}' +
      '#__ohd{display:flex;align-items:center;gap:4px;cursor:grab;user-select:none;' +
      '-webkit-user-select:none;touch-action:none;padding-bottom:2px;' +
      'border-bottom:1px solid rgba(120,200,255,.16)}' +
      '#__ohlabel{font-size:calc(.78px*var(--o-scale,11));letter-spacing:1.4px;' +
      'font-weight:800;color:#7fd9ff;flex:1;white-space:nowrap}' +
      '#__ohd button{border:1px solid rgba(120,200,255,.35);background:rgba(20,40,60,.92);' +
      'color:#cfe8ff;border-radius:6px;height:22px;padding:0 6px;' +
      'font-size:calc(.85px*var(--o-scale,11));font-weight:700;line-height:1;cursor:pointer}' +
      '#__ohd button:active{background:rgba(40,80,110,.95)}' +
      '.o-sec{display:flex;flex-direction:column;gap:1px}' +
      '.o-k{font-size:calc(.68px*var(--o-scale,11));letter-spacing:.9px;text-transform:uppercase;' +
      'color:#6f9fc4;font-weight:700}' +
      '#__ohero{font-size:calc(1.05px*var(--o-scale,11));font-weight:800;line-height:1.3;color:#fff;' +
      'word-break:normal;overflow-wrap:anywhere}' +
      '#__osub{font-size:calc(.82px*var(--o-scale,11));line-height:1.35;color:#b8d8f0;' +
      'overflow-wrap:anywhere}' +
      /* key numbers laid out as label/value rows that never collide */
      '.o-row{display:flex;align-items:baseline;justify-content:space-between;gap:8px;' +
      'font-size:calc(.85px*var(--o-scale,11));line-height:1.45}' +
      '.o-row .l{color:#8fb4d0;flex:0 0 auto}' +
      '.o-row .v{color:#eaf6ff;font-weight:700;font-variant-numeric:tabular-nums;' +
      'text-align:right;overflow-wrap:anywhere}' +
      '.o-row .v.good{color:#7dffb0}.o-row .v.bad{color:#ffb0b8}.o-row .v.warn{color:#ffd98d}' +
      /* Balance / Bet / EV share one line: three stacked rows cost ~60px of a
         ~394px phone viewport for three short numbers. */
      '.o-trio{display:flex;align-items:baseline;justify-content:space-between;gap:6px;' +
      'font-size:calc(.85px*var(--o-scale,11));line-height:1.5;white-space:nowrap}' +
      '.o-trio .t{display:flex;align-items:baseline;gap:3px;min-width:0}' +
      '.o-trio .l{color:#8fb4d0;flex:0 0 auto;font-size:calc(.72px*var(--o-scale,11))}' +
      '.o-trio .v{color:#eaf6ff;font-weight:700;font-variant-numeric:tabular-nums;' +
      'overflow:hidden;text-overflow:ellipsis}' +
      '.o-trio .v.good{color:#7dffb0}.o-trio .v.bad{color:#ffb0b8}.o-trio .v.warn{color:#ffd98d}' +
      '#__obetline{font-size:calc(.92px*var(--o-scale,11));font-weight:800;' +
      'padding:5px 7px;border-radius:7px;overflow-wrap:anywhere;' +
      'background:rgba(18,48,78,.6);border:1px solid rgba(140,200,255,.3)}' +
      '#__oev{font-size:calc(.78px*var(--o-scale,11));line-height:1.4;color:#9ec9e8;' +
      'font-variant-numeric:tabular-nums;overflow-wrap:anywhere}' +
      '#__otarget{font-size:calc(.82px*var(--o-scale,11));line-height:1.35;color:#d0e8ff;' +
      'overflow-wrap:anywhere}' +
      '#__oaim{font-size:calc(.76px*var(--o-scale,11));line-height:1.3;color:#7eb8d8;' +
      'overflow-wrap:anywhere}' +
      '#__oaim.aim-ok{color:#7dffb0}#__oaim.aim-warn{color:#ffb0b8}' +
      '#__opilot{font-size:calc(.76px*var(--o-scale,11));color:#9ab8d8;overflow-wrap:anywhere}' +
      '#__opolicy{font-size:calc(.7px*var(--o-scale,11));color:#88a8c8;overflow-wrap:anywhere}' +
      /* resize grip */
      '#__ogrip{position:absolute;right:0;bottom:0;width:16px;height:16px;cursor:nwse-resize;' +
      'touch-action:none;opacity:.55;' +
      'background:linear-gradient(135deg,transparent 45%,rgba(140,200,255,.8) 45%,' +
      'rgba(140,200,255,.8) 55%,transparent 55%,transparent 65%,rgba(140,200,255,.8) 65%,' +
      'rgba(140,200,255,.8) 75%,transparent 75%)}' +
      '#__orion_hud2.o-minus{--o-scale:9.5}' +
      '#__orion_hud2.o-plus{--o-scale:13}' +
      '#__orion_hud2.o-double{--o-scale:15.5}';
    (d.head || d.documentElement).appendChild(s);
  }

  function installHudChrome(root) {
    if (root.dataset.orionChrome === '11') return;
    root.dataset.orionChrome = '11';
    coachHudCss();
    root.innerHTML =
      '<div id="__ohd" title="Drag to move">' +
          '<span id="__ohlabel">ORION</span>' +
          '<button type="button" id="__ohg" aria-label="Settings" title="Settings">\u2699</button>' +
          '<button type="button" id="__ohc" aria-label="Collapse" title="Collapse">\u2212</button>' +
          '<button type="button" id="__ohx" aria-label="Hide" title="Hide">\u00d7</button>' +
          '<button type="button" id="__ohp" aria-label="Pilot autoplay" title="BOT on/off" ' +
          'style="min-width:30px;font-size:calc(.72px*var(--o-scale,11))">bot</button></div>' +
      '<div id="__ohb">' +
      '<div class="o-sec">' +
      '<div id="__ohero">Starting\u2026</div>' +
      '<div id="__osub"></div></div>' +
      '<div class="o-sec">' +
      '<div class="o-trio">' +
      '<span class="t"><span class="l">Bal</span><span class="v" id="__ob">$0.00</span></span>' +
      '<span class="t"><span class="l">Bet</span><span class="v" id="__obetnow">\u2014</span></span>' +
      '<span class="t"><span class="l">EV</span><span class="v" id="__oevv">\u2014</span></span>' +
      '</div></div>' +
      '<div id="__obetline">Bet \u2026</div>' +
      '<div class="o-sec"><div class="o-k">This table</div>' +
      '<div class="o-row"><span class="l">My shots</span><span class="v" id="__os">0</span></div>' +
      '<div class="o-row"><span class="l">My kills</span><span class="v" id="__ok">0</span></div>' +
      '<div class="o-row"><span class="l">Since kill</span><span class="v" id="__osk">0</span></div>' +
      '<div class="o-row"><span class="l">Table</span><span class="v" id="__otblk">0</span></div></div>' +
      '<div class="o-sec">' +
      '<div class="o-row"><span class="l">Pace</span><span class="v" id="__opace">\u2014</span></div>' +
      '<div class="o-row"><span class="l">Hit rate</span><span class="v" id="__ohit">\u2014</span></div>' +
      '<div class="o-row"><span class="l">Live</span><span class="v" id="__olive">\u2014</span></div></div>' +
      '<div id="__oev"></div>' +
      '<div id="__otarget"></div>' +
      '<div id="__oaim">Aim: starting\u2026</div>' +
      '<div id="__opilot"></div>' +
      '<div id="__opolicy" style="display:none"></div>' +
      '<div id="__oset" style="display:none"></div>' +
      '<div id="__ogrip" title="Drag to resize"></div></div>' +
      '<span id="__otbl" style="display:none">0</span>' +
      '<span id="__of" style="display:none">0</span>' +
      '<span id="__opacedot" style="display:none"></span>';

    var st0 = coachSettingsLoad();
    var oset = d.getElementById('__oset');
    if (oset) {
      oset.innerHTML =
        '<label class="o-row" style="cursor:pointer">' +
        '<span class="l">Coach</span>' +
        '<span class="v"><input type="checkbox" id="__sc_master_ck" ' +
        'style="width:16px;height:16px;accent-color:#6cd0ff"></span></label>' +
        '<label class="o-row" style="cursor:pointer">' +
        '<span class="l">Bot (autoplay)</span>' +
        '<span class="v"><input type="checkbox" id="__sc_pilot_ck" ' +
        'style="width:16px;height:16px;accent-color:#6cd0ff"></span></label>' +
        '<label class="o-row" style="cursor:pointer">' +
        '<span class="l">Aim rings</span>' +
        '<span class="v"><input type="checkbox" id="__sc_rings_ck" ' +
        'style="width:16px;height:16px;accent-color:#6cd0ff"></span></label>' +
        '<label class="o-row" style="cursor:pointer">' +
        '<span class="l">Policy debug</span>' +
        '<span class="v"><input type="checkbox" id="__sc_dbg_ck" ' +
        'style="width:16px;height:16px;accent-color:#6cd0ff"></span></label>';

      var mc = d.getElementById('__sc_master_ck');
      if (mc) {
        mc.checked = coachMasterOn();
        mc.onchange = function () { coachSetMaster(!!mc.checked); };
      }
      var pc = d.getElementById('__sc_pilot_ck');
      if (pc) {
        pc.checked = pilotEnabled();
        pc.onchange = function () { coachSetPilot(!!pc.checked); };
      }
      var rc = d.getElementById('__sc_rings_ck');
      if (rc) {
        rc.checked = !st0.ringsOff;
        rc.onchange = function () {
          w.__orionRingsOff = !rc.checked;
          coachSettingsSave({ ringsOff: !rc.checked });
          try { if (rc.checked) S.ringsOn = true; } catch (eR) {}
        };
      }
      var dc = d.getElementById('__sc_dbg_ck');
      if (dc) {
        dc.checked = !!st0.policyDebugHud;
        dc.onchange = function () { coachSettingsSave({ policyDebugHud: dc.checked }); };
      }
    }
    /* Coach / Bot / rings / debug all live behind this gear. The binder below
       existed but was never called, so the settings panel was unreachable and
       the switches could only be toggled from the "bot" header button. */
    try { coachBindSettingsPanel(root); } catch (eBind) {}
    bindResizeGrip(root);

  var handle = d.getElementById('__ohd');
  var coachLabel = d.getElementById('__ohlabel');
  var aimTap = { n: 0, t: 0 };
  if (coachLabel) {
    function aimTapBump() {
      var now = Date.now();
      if (now - aimTap.t > 900) aimTap.n = 0;
      aimTap.t = now;
      aimTap.n++;
      if (aimTap.n >= 3) {
        aimTap.n = 0;
        var ui0 = hudUiLoad();
        hudUiSave({ aimVerbose: !ui0.aimVerbose });
        try {
          orionAimLog('verbose=' + (!ui0.aimVerbose) + ' ' + aimStatusLine(true));
        } catch (eV) {}
      }
    }
    coachLabel.addEventListener('click', function (ev) {
      ev.stopPropagation();
      aimTapBump();
    });
    coachLabel.addEventListener('touchend', function (ev) {
      ev.stopPropagation();
      aimTapBump();
    }, { passive: true });
  }
  var collapseBtn = d.getElementById('__ohc');
  var pilotBtn = d.getElementById('__ohp');
  var hideBtn = d.getElementById('__ohx');

    if (pilotBtn) {
      pilotHudButton();
      pilotBtn.addEventListener('click', function (ev) {
        ev.preventDefault();
        ev.stopPropagation();
        coachSetPilot(!pilotEnabled());
      });
      pilotBtn.addEventListener('mousedown', function (ev) { ev.stopPropagation(); });
      pilotBtn.addEventListener('touchstart', function (ev) { ev.stopPropagation(); }, { passive: true });
    }

    hideBtn.addEventListener('click', function (ev) {
      ev.preventDefault();
      ev.stopPropagation();
      hudUiSave({ hidden: true });
      applyHudLayout(root);
    });
    hideBtn.addEventListener('mousedown', function (ev) { ev.stopPropagation(); });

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
      if (ev.target === collapseBtn || ev.target === hideBtn || ev.target === pilotBtn) return;
      var gearBtn = d.getElementById('__ohg');
      var setPanel = d.getElementById('__oset');
      if (ev.target === gearBtn || (setPanel && setPanel.contains(ev.target))) return;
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
    var e = el(HUD, 'position:fixed;right:8px;top:28px;' +
      'font:500 11px/1.35 system-ui,sans-serif;color:#eaf6ff;background:rgba(10,20,32,.92);' +
      'border:1px solid rgba(120,200,255,.35);border-radius:10px;' +
      'box-shadow:0 4px 18px rgba(0,0,0,.5)');
    if (!d.getElementById('__ohb') || e.dataset.orionChrome !== '11') {
      e.dataset.orionChrome = '';
      var old = d.getElementById('__ohb');
      if (old) old.remove();
      installHudChrome(e);
    }
    /* A saved collapsed:true from an earlier session is sticky and makes the
       panel look broken (just "COACH +"). Self-heal it on load: if the body is
       hidden we still show the balance line, and any stored height that would
       clip the content is dropped. */
    var ui = hudUiLoad();
    if (ui.h && ui.h < 120) { delete ui.h; save(LS_UI, ui); }
    applyHudLayout(e);
    return e;
  }

  function coachRestoreTab() {
    return el('__orion_coach_tab', 'position:fixed;top:10px;right:10px;z-index:2147483647;display:none;' +
      'pointer-events:auto;padding:5px 12px;border-radius:999px;font:700 10px system-ui,sans-serif;' +
      'color:#e8f4ff;background:rgba(10,24,44,.94);border:1px solid rgba(100,190,255,.55);' +
      'box-shadow:0 2px 10px rgba(0,0,0,.35)');
  }

  /* Bot switch that survives the coach HUD being off. It sits under the
     "Coach off" pill, only while the panel is hidden, so both switches are
     always reachable without opening the gear. */
  function coachBotPill(show) {
    var e = d.getElementById('__orion_bot_tab');
    if (!show) {
      if (e) e.style.display = 'none';
      return null;
    }
    if (!e) {
      e = el('__orion_bot_tab', 'position:fixed;top:44px;right:10px;z-index:2147483647;display:none;' +
        'pointer-events:auto;padding:5px 12px;border-radius:999px;font:700 10px system-ui,sans-serif;' +
        'box-shadow:0 2px 10px rgba(0,0,0,.35)');
      e.addEventListener('click', function (ev) {
        ev.preventDefault();
        ev.stopPropagation();
        coachSetPilot(!pilotEnabled());
        try { coachBotPill(true); } catch (eC) {}
      });
      e.addEventListener('mousedown', function (ev) { ev.stopPropagation(); });
      e.addEventListener('touchstart', function (ev) { ev.stopPropagation(); }, { passive: true });
    }
    var on = pilotEnabled();
    e.textContent = on ? 'BOT on' : 'BOT off';
    e.title = on ? 'Bot is playing - tap to stop' : 'Tap to let the bot play';
    e.style.display = 'block';
    e.style.color = on ? '#b8ffd8' : '#aac8e8';
    e.style.background = on ? 'rgba(12,48,32,.94)' : 'rgba(10,24,44,.94)';
    e.style.border = '1px solid ' + (on ? 'rgba(120,255,170,.75)' : 'rgba(100,190,255,.55)');
    return e;
  }

  function warn() {
    warnCss();
    return el(WARN, 'position:fixed;left:50%;transform:translateX(-50%);top:11%;z-index:2147483645;' +
      'pointer-events:none;font:800 15px/1.35 system-ui,sans-serif;letter-spacing:.65px;' +
      'padding:12px 28px;border-radius:16px');
  }

  function uiHideClassic() {
    [HUD, TICK, WARN, BET].forEach(function (id) {
      var e = d.getElementById(id);
      if (e) e.style.display = 'none';
    });
  }

  function glowOrb() {
    var e = el(GLOW, 'position:fixed;right:16px;bottom:18px;width:20px;height:20px;border-radius:50%;' +
      'pointer-events:none;z-index:2147483647;opacity:.92;' +
      'transition:background .2s,box-shadow .2s,opacity .2s');
    e.title = 'Coach pace';
    return e;
  }

  function glowPaint() {
    var g = d.getElementById(GLOW) || glowOrb();
    g.style.display = 'block';
    uiHideClassic();
    var cd = cad();
    var pc = paceCall();
    var mode = 'unk';
    if (cd.t === 'SLOW DOWN') mode = 'slow';
    else if (cd.t === 'SPEED UP') mode = 'speed';
    else if (cd.t === 'GOOD' || cd.t === 'GOOD (tbl)') mode = 'good';
    else if (pc.mode === 'speed') mode = 'speed';
    else if (pc.mode === 'slow') mode = 'slow';
    else if (pc.mode === 'hold') mode = 'good';
    var bg, sh;
    if (mode === 'good') {
      bg = 'rgba(70,255,145,.88)';
      sh = '0 0 10px 4px rgba(70,255,145,.55), 0 0 26px 10px rgba(70,255,145,.22)';
    } else if (mode === 'slow') {
      bg = 'rgba(255,175,95,.9)';
      sh = '0 0 10px 4px rgba(255,175,95,.55), 0 0 24px 9px rgba(255,140,60,.25)';
    } else if (mode === 'speed') {
      bg = 'rgba(120,185,255,.92)';
      sh = '0 0 10px 4px rgba(120,185,255,.55), 0 0 24px 9px rgba(80,160,255,.28)';
    } else {
      bg = 'rgba(150,175,200,.75)';
      sh = '0 0 8px 3px rgba(150,175,200,.4)';
    }
  if (!userFiringRecently(10000)) {
      g.style.opacity = '0.35';
      sh = '0 0 6px 2px rgba(120,130,140,.25)';
    } else {
      g.style.opacity = '0.92';
    }
    if (g.__orionGlowBg !== bg) { g.__orionGlowBg = bg; g.style.background = bg; }
    if (g.__orionGlowSh !== sh) { g.__orionGlowSh = sh; g.style.boxShadow = sh; }
  }

  /* Scrolling stats strip along the very top. Keeps the side panel small: the
     per-seat and per-tier figures live here instead of stacking vertically.
     Deliberately cheap: a single opaque line whose text is swapped every
     ~520 ms, rather than a full-width layer being translated every frame
     (the translate version kept the compositor busy over a live canvas). */
  function ticker() {
    var e = el(TICK, 'position:fixed;left:0;right:0;top:0;z-index:2147483644;' +
      'pointer-events:none;white-space:nowrap;overflow:hidden;height:24px;' +
      'font:600 12px/24px system-ui,sans-serif;letter-spacing:.15px;color:#e8f4ff;' +
      'background:rgba(8,16,26,.94)');
    if (!d.getElementById('__otk1')) {
      e.innerHTML = '<span id="__otk1" style="padding-left:8px">\u2026</span>';
    }
    return e;
  }

  var TICK_STATE = { last: 0, txt: '', page: 0, pages: [], seg: 0 };
  function tickerPaint() {
    var t = d.getElementById(TICK);
    var a = d.getElementById('__otk1');
    if (!t || !a) return;
    var now = Date.now();
    if (now - TICK_STATE.last < 5500) return;
    TICK_STATE.last = now;

    var txt = tickerText();
    if (txt !== TICK_STATE.txt) {
      TICK_STATE.txt = txt;
      TICK_STATE.pages = txt.split('|');
      TICK_STATE.page = 0;
    }
    /* Rotate whole segments instead of scrolling: no layout thrash, and the
       whole line is readable rather than half-off-screen. */
    var pages = TICK_STATE.pages;
    if (!pages.length) return;
    TICK_STATE.page = (TICK_STATE.page + 1) % pages.length;
    a.textContent = pages[TICK_STATE.page];
  }

  function tickerText() {
    var pages = [];
    var adv = advising();
    var g = coachGuide(adv);
    pages.push('NOW: ' + g.hero + ' \u2014 ' + g.sub.slice(0, 100));
    var sr = seatRows(8);
    var med = medianRtp(8);
    if (sr.length) {
      var seg = [];
      for (var i = 0; i < sr.length; i++) {
        var r = sr[i];
        var me = (mySeatId() !== null && r.pid === mySeatId());
        seg.push((me ? '\u25b8' : '') + 'P' + r.pid + ' ' + Math.round(r.rtp * 100) + '%');
      }
      pages.push('TABLE: seats ' + seg.join('  ') + '  \u2022  median ' +
        (med === null ? '\u2013' : Math.round(med * 100) + '%'));
    }
    var netMe = sessionMoneyNet();
    var pctMe = sessionRtpPct();
    pages.push('YOU ' + (netMe === null ? '\u2013'
      : (netMe > 0 ? 'UP +' + netMe : (netMe === 0 ? 'EVEN' : 'DOWN ' + netMe)) +
        (pctMe !== null ? ('  \u2022  ' + pctMe + '% back') : '')) +
      '  \u2022  bet ' + Math.round(S.bet) + '\u00a2');
    var tblBest = bestTier('tbl', 8);
    var meBest = bestTier('me', 6);
    var b2 = [];
    if (tblBest) b2.push('TABLE BEST @' + tblBest.bet + ' ' + Math.round(tblBest.rtp * 100) + '%');
    if (meBest) b2.push('YOUR BEST @' + meBest.bet + ' ' + Math.round(meBest.rtp * 100) + '%');
    if (b2.length) pages.push(b2.join('  \u2022  '));
    var ml = tierLine('me');
    if (ml.length) pages.push('YOUR TIERS ' + ml.join(' '));
    /* Cross-session narrative from the ledger: one rotating HIST line. */
    if (S.remoteNarrative) {
      var lines = String(S.remoteNarrative).split(/\n+/);
      for (var ni = 0; ni < lines.length; ni++) {
        var ln = lines[ni].replace(/^[-*\u2022\s]+/, '').trim();
        if (ln) pages.push('HIST ' + ln.slice(0, 120));
        if (pages.length > 12) break;
      }
    }
    /* The miner's own findings were being shipped and dropped on the floor.
       Surface them: they are the closest thing to "what the data says" and they
       are what a human would read first. */
    if (S.remotePatternFindings && S.remotePatternFindings.length) {
      for (var fi = 0; fi < S.remotePatternFindings.length; fi++) {
        var f = String(S.remotePatternFindings[fi] || '').trim();
        if (f) pages.push('FIND ' + f.slice(0, 120));
        if (pages.length > 16) break;
      }
    }
    if (S.remoteOperatorBrief && typeof S.remoteOperatorBrief === 'string') {
      var ob = String(S.remoteOperatorBrief).trim();
      if (ob) pages.push('BRIEF ' + ob.slice(0, 130));
    }
    if (PRIORS.interKillMedian != null) {
      pages.push('HIST ~' + PRIORS.interKillMedian + ' shots/kill across ' +
        ((REMOTE_HINTS && REMOTE_HINTS.sessionCount) || 'past') + ' sessions');
    }
    if (REMOTE_HINTS && REMOTE_HINTS.preferred_bet_by_history != null) {
      pages.push('HIST best tier @' + REMOTE_HINTS.preferred_bet_by_history +
        (REMOTE_HINTS.preferred_bet_kill_rate != null
          ? ' ' + Math.round(REMOTE_HINTS.preferred_bet_kill_rate * 100) + '/100 shots' : ''));
    }
    return pages.length ? pages.join('|') : 'coach \u2022 observing';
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
      'padding:9px 22px;box-shadow:0 3px 10px rgba(0,0,0,.35);' +
      'user-select:none;-webkit-user-select:none');
    if (!e.dataset.orionBetChrome) {
      e.dataset.orionBetChrome = '1';
      installBetDrag(e);
    }
    applyBetLayout(e);
    return e;
  }
  /* How many shots a tier must buy to count as "affordable". 35 was harsh: at
     a 664c balance it yields 10c, so a hand-raised 25c (which the stack can
     sustain for ~26 shots) was stepped back down automatically. 25 keeps a
     real runway without overruling a deliberate stake. */
  var BET_RUNWAY_SHOTS = 25;

  /* Runtime adjustable so the sizing can adapt to the roll size. */
  var _runwayShots = BET_RUNWAY_SHOTS;

  /* ---- bankroll-adaptive sizing ------------------------------------------
     Measured over 73 sessions with a reconstructed starting roll:

       roll      n   mean RTP   win%   mean net    mean bet
       $0-5     29      1.31    59%      +3,828       3.2c
       $5-15    21      1.19    38%        -623       3.9c
       $15-40   12      0.94    42%      +9,378       7.8c
       $40-150   3      1.18    67%     +29,244     104.0c
       $150+     8      1.15    62%    +216,873     255.6c

     RTP is FLAT across roll sizes (1.31 vs 1.16, difference not significant:
     -0.15 +/- 0.49 at 95%). So a big roll does not find a better edge - it
     simply stakes more, and net scales 43x. The mechanism is the bet/roll
     FRACTION, which varied 13x across the sample:

       $0-5 roll:   bet = 1.19% of roll  -> ~84 shots of runway
       $150+ roll:  bet = 0.10% of roll  -> ~1049 shots

     A small roll betting 1.19% per shot survives ~84 shots, so it can only
     ever sample a few table "moods" before the roll is gone. That is why it
     feels like it cannot win: the same RTP applied to a roll that ends too
     early cannot realise the compounding.

     The simulation agrees: at a FIXED fraction, net% is flat regardless of
     size (-99% of a 5c roll and -99% of a 200c roll), so size alone does not
     help. What helps is the fraction being sustainable, i.e. enough runway to
     reach the 8-20min bucket where the mean net is 40x the 2-4min bucket.

     So: scale runway with the roll. A thin roll needs a LONGER runway (smaller
     fraction) to survive; a fat roll can afford a shorter one and larger steps. */
  function runwayShotsForRoll(cents) {
    if (cents == null || !(+cents > 0)) return BET_RUNWAY_SHOTS;
    /* Calibrated against the observed mean bets: $0-5 rolls averaged 3.2c,
       $5-15 3.9c, $150+ 255c. A thin roll needs a longer runway because each
       shot is a bigger fraction of what it owns. */
    if (cents < 500) return 50;        /* under $5: 50-shot runway */
    if (cents < 1500) return 35;       /* $5-15 */
    if (cents < 4000) return 25;       /* $15-40 */
    if (cents < 8000) return 18;
    return 12;                          /* fat roll: afford real steps */
  }

  /* ---- kill-rate-aware tier choice --------------------------------------
     Tiers on ONE table can differ 35x in kill rate. Measured today on
     ZhuZaiCunQianG_2069:

        500c 43.09%    50c 39.18%    25c  9.20%    1c 4.53%    5c 4.23%
          2c  3.22%   300c  3.17%   100c  2.32%  200c 1.27%   10c 1.24%

     10c is the WORST tier on that table and 500c the best. But the roll-based
     afford rule sent a $5-8 roll straight into 10c: 50-80 shots at a 1.24%
     rate is only 0.6-1.0 expected kills, so the roll never reaches a paying
     tier - which is exactly how a climb to $8-9 can bleed back out.

     So among the tiers the roll can actually afford, prefer the one with the
     best MEASURED kill rate, and reject a tier whose expected kills over the
     affordable runway is below DEAD_TIER_EXPECTED_KILLS. */
  var DEAD_TIER_EXPECTED_KILLS = 1.2;   /* fewer than this over the runway = dead */
  var TIER_CHOICE_MIN_SHOTS = 30;       /* evidence needed before re-ranking */

  function killRateAtTier(bet) {
    var nb = normBet(bet);
    var lv = S.betLive[String(nb)];
    if (lv && (lv.shots || 0) >= 20) return lv.kills / lv.shots;
    var h = BET_AGG[String(nb)];
    if (h && (h.shots || 0) >= 40) return h.kills / h.shots;
    var me = TIER.me[nb];
    if (me && (me.shots || 0) >= 40) return (me.kills || 0) / me.shots;
    return null;
  }

  /* Tiers the roll can afford, ranked by measured kill rate where known. */
  function tierChoiceForRoll(cents) {
    if (cents == null || !(+cents > 0)) return null;
    var bal = cents / 100;
    var afford = maxAffordableBet();
    var cands = [];
    for (var i = 0; i < BETS.length; i++) {
      var b = BETS[i];
      if (b > afford) break;
      var shots = Math.floor(cents / b);
      if (shots < 10) continue;
      var kr = killRateAtTier(b);
      cands.push({
        bet: b,
        shots: shots,
        kr: kr,
        expKills: kr != null ? shots * kr : null
      });
    }
    if (!cands.length) return null;
    /* Drop candidates whose measured rate makes them dead over this runway. */
    var alive = cands.filter(function (c) {
      return c.expKills == null || c.expKills >= DEAD_TIER_EXPECTED_KILLS;
    });
    if (!alive.length) alive = cands;    /* nothing measured: keep them all */
    /* Prefer the best measured rate; unmeasured tiers sort last but above dead */
    alive.sort(function (a, b) {
      var ka = a.kr == null ? -1 : a.kr;
      var kb = b.kr == null ? -1 : b.kr;
      if (kb !== ka) return kb - ka;
      return b.bet - a.bet;              /* tie: the deeper tier */
    });
    return { pick: alive[0], all: cands, afford: afford };
  }

  function maxAffordableBet() {
    var bal = walletCredits();
    if (bal == null || bal < 0.01) {
      var p = panels();
      if (p) {
        var rb = readBal();
        if (rb !== null && !panelBalanceLooksLikeStake(rb)) bal = +rb;
      }
    }
    if (bal == null || bal < 0.01) return 1;
    var cents = Math.round(bal * 100);
    _runwayShots = runwayShotsForRoll(cents);
    var pick = 1;
    for (var i = 0; i < BETS.length; i++) if (BETS[i] * 0.01 * _runwayShots <= bal) pick = BETS[i];
    /* Hysteresis: the afford test is a hard cliff, so a 1c wallet change flipped
       the tier between 2c and 5c on every shot and the stake followed it. Keep
       the previous tier until the wallet is clearly (12%) past the boundary in
       one direction. */
    var prev = S._affordTier;
    if (prev != null && prev !== pick) {
      var prevCost = prev * 0.01 * _runwayShots;
      if (prev > pick && bal >= prevCost * 0.88) {
        pick = prev;                       /* still comfortably affordable */
      } else if (prev < pick && bal < prevCost * 1.12) {
        pick = Math.min(prev, pick);       /* not clearly better yet */
      }
    }
    S._affordTier = pick;
    return pick;
  }

  /* How many shots the current stake buys before the roll is committed. Used by
     the leave rules: a thin runway means the session cannot afford to wait. */
  function rollRunwayShots() {
    var cents = walletCentsSnap();
    var bet = normBet(S.bet);
    if (cents == null || !(bet > 0)) return null;
    return Math.round(cents / Math.max(1, bet));
  }

  function rollIsThin() {
    var r = rollRunwayShots();
    if (r == null) return false;
    return r < 120;      /* under ~120 shots of runway: no room to wait */
  }

  /* Score a bet tier by measured PAYBACK, not kill rate.
     The old score was (kills+0.4)/(shots+40): a tier could look "efficient"
     because fish died often, even when those fish paid less than they cost.
     TIER now carries credits, so the primary term is won/spent (what you
     actually got back per credit), with kill rate as a weak tie-breaker and
     the historical bet aggregate as a fallback until money exists. */
  function betEfficiency(b) {
    var nb = normBet(b);
    var k = String(nb);
    var h = BET_AGG[k] || { shots: 0, kills: 0 };
    var lv = S.betLive[k] || { shots: 0, kills: 0 };
    var hist = (h.kills + 0.4) / (h.shots + 40);
    var live = (lv.kills + 0.25) / (lv.shots + 18);
    var killTerm = hist * 0.35 + live * 0.65;

    var tblT = TIER.tbl[nb];
    var meT = TIER.me[nb];
    var payback = null, spent = 0;
    /* sample gates count SHOTS; `spent` was money and scaled with the tier */
    if (meT && (+meT.shots || 0) >= 12) {
      payback = meT.won / meT.spent; spent = meT.spent;
    } else if (tblT && (+tblT.shots || 0) >= 15) {
      payback = tblT.won / tblT.spent; spent = tblT.spent;
    }
    if (payback === null) return killTerm;

    /* 1.0 payback = break even. Cap the upside so one lucky shark at a tier
       does not permanently pin the recommendation to it. */
    var pay = Math.min(2.0, Math.max(0.05, payback));
    var conf = Math.min(1, spent / 120);          /* trust grows with sample */
    var mixed = pay * conf + killTerm * (1 - conf);
    return mixed * 1.0 + killTerm * 0.15;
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

  /* Stop 10↔1 flip: "you're already on the suggested bet" must not force another tier. */
  function stableBetSug(raw) {
    raw = normBet(raw);
    var now = Date.now();
    var cur = normBet(S.bet);
    if (!S._betSugMem) S._betSugMem = { sug: raw, t: now };
    var mem = S._betSugMem;
    if (raw === cur) {
      mem.sug = cur;
      mem.t = now;
      return cur;
    }
    if (tierIsCold(cur)) {
      mem.sug = raw;
      mem.t = now;
      return raw;
    }
    if (S._betChangeAt && now - S._betChangeAt < 20000 &&
        effectiveSinceKill() <= coldLimitForBet(cur) * 1.2) {
      mem.sug = cur;
      mem.t = now;
      return cur;
    }
    if (raw !== mem.sug && now - mem.t < 14000) return mem.sug;
    mem.sug = raw;
    mem.t = now;
    return raw;
  }

  /* With no ledger rows, a tier further up is a better probe than sitting on the
     cheapest one: at 1¢ the sample rate for real payback is far too slow. */
  function noDataRaiseBias(b) {
    var cur = normBet(S.bet);
    if (b <= cur) return 0;
    var afford = maxAffordableBet();
    if (b > afford) return 0;
    var steps = 0;
    for (var i = 0; i < BETS.length; i++) {
      if (BETS[i] <= cur) continue;
      if (BETS[i] > b) break;
      steps++;
    }
    var c = walletCentsSnap();
    var start = S.sessionStartBal;
    var healthy = (start == null || isNaN(+start) || +start <= 0) || (c != null && c >= +start * 0.6);
    if (!healthy) return 0;
    return 0.02 * Math.min(3, steps);
  }

  /* A tier that measurably dominates the current one should pull the stake up
     on its own. Measured live on a 2,202c session:
         1c -> 0.093   2c -> 0.258   5c -> 0.301   10c -> 0.340   25c -> 0.865
     25c was 9x the tier the coach was sitting on, yet the ladder never climbed
     because every brake above (crisis, drawdown pause, probe floor) clamped the
     ceiling first. Returns the best higher tier when it beats `cur` by a real
     margin and clears the floor, else null. */
  /* Tier payback with a sample-size confidence.

     A tier measured on a handful of shots can print any number: live, 1c read
     1.05 (best of all tiers) on almost no volume while 50c read 0.19 on real
     money. Comparing those two as if they were equally reliable is what made
     the ladder climb away from the better-paying tier. Returns
     { rtp, shots, conf } where conf rises with the sample. */
  function tierPaybackConf(bet) {
    var nb = normBet(bet);
    var shots = tierShotsAt(nb);
    var pb = tierPaybackForBet(nb);
    if (pb == null) return null;
    /* 12 shots is the publishable minimum; treat 60+ as fully trusted */
    var conf = Math.max(0, Math.min(1, (shots - TIER_MIN_SHOTS) / (60 - TIER_MIN_SHOTS)));
    return { rtp: pb, shots: shots, conf: conf };
  }

  /* Shrink a thin measurement toward the table baseline, weighted by how much
     evidence it has. This is the standard fix for comparing noisy rates: a
     1-shot tier should not out-vote a 500-shot one. */
  function tierPaybackShrunk(bet) {
    var c = tierPaybackConf(bet);
    if (!c) return null;
    var base = paybackBaseline();
    if (base == null) base = PAYBACK_BASELINE_DEFAULT;
    var w = c.conf;
    return { rtp: base * (1 - w) + c.rtp * w, raw: c.rtp, shots: c.shots, conf: w };
  }

  function dominantHigherTier() {
    var cur = normBet(pilotFireStake() || S.bet);
    var afford = Math.min(maxAffordableBet(), maxAutoBetSetting());
    var floor = bankrollProbeFloor();
    var curS = tierPaybackShrunk(cur);    var pbCur = curS ? curS.rtp : null;
    var best = null, bestPb = null;
    for (var i = 0; i < BETS.length; i++) {
      var b = BETS[i];
      if (b <= cur || b > afford || b < floor) continue;
      var s = tierPaybackShrunk(b);
      if (!s || s.rtp < paybackTarget('raise')) continue;
      if (best === null || s.rtp > bestPb) { best = b; bestPb = s.rtp; }
    }
    if (best === null) return null;
    /* A strong opening (>=1.10 RTP on a covered sample) finished above par in
       84% of 15 sessions, so it lowers the gap needed to justify a raise. */
    var earlyD = earlySessionRead();
    if (earlyD && earlyD.ready && earlyD.confident && earlyD.kind === 'strong') {
      var strongNeed = 0.95;
      if (pbCur != null && bestPb < pbCur * strongNeed) return null;
      return { bet: best, rtp: bestPb, from: cur, fromRtp: pbCur, early: true };
    }
    /* Require a genuine gap — but scale it by how much evidence the CURRENT
       tier has. A tier measured on 6 shots shrinks to the baseline, so demanding
       1.25x over that phantom value blocks every raise; with no confidence, one
       clear step up is enough. */
    var need = 1.25;
    if (curS && curS.conf < 0.34) need = 1.05;
    else if (curS && curS.conf < 0.67) need = 1.15;
    if (pbCur != null && bestPb < pbCur * need) return null;
    return { bet: best, rtp: bestPb, from: cur, fromRtp: pbCur };
  }

  function recommendedBet() {
    return stableBetSug(suggestBetAdvanced());
  }

  function suggestBetAdvanced() {
    /* betRaisePermitted() -> dataBackedRaisePermitted() -> recommendedBet() ->
       straight back here for every BETS entry. On a fresh session (no ledger,
       stake at the bottom tier) that cycle never bottomed out and the RangeError
       was swallowed by the frame try/catch, so the BOT went silent. */
    if (S._sugBusy) return clampBetSuggestion(normBet(S.bet));
    S._sugBusy = true;
    try {
      return suggestBetAdvancedInner();
    } finally {
      S._sugBusy = false;
    }
  }

  function suggestBetAdvancedInner() {
    if (policyInProbe()) {
      var meP = tierRtp('me');
      if ((meP.spent || 0) < 22 && S.myShots < policySettings().probeMinShots + 10) {
        return probeStakeBet();
      }
    }
    var cap = maxAffordableBet();
    var peer = dominantPeerBet();
    var stakeNow = pilotFireStake();
    var pick = stakeNow;
    var pickScore = betEfficiency(pick);
    /* The tier that measured best for ME wins outright when it has evidence;
       otherwise follow the table's best tier. This is the "table pays best at
       X / you profit best at Y" line actually driving the suggestion instead
       of just being displayed. */
    var meBest = bestTier('me', 6);
    var meBestRecent = bestTierRecent(22);
    var tblBest = bestTier('tbl', 8);
    var prefer = null, preferStr = 0;
    /* A dominant higher tier takes precedence over the pooled-preference
       ladder: it is direct local evidence about THIS table. */
    var dom = dominantHigherTier();
    if (dom) { prefer = dom.bet; preferStr = 1.35; }
    /* Ladder the preference by how it compares with realised payback. The old
       1.02/1.0 bars were almost never met at a ~0.68 machine, so `prefer` was
       always null and the suggestion had no tier signal at all.
       Rates are SHRUNK toward the baseline by sample size first: a 6-shot tier
       printing 1.05 must not out-vote a 500-shot tier printing 0.45. */
    var pbBase = paybackBaseline();
    if (pbBase == null) pbBase = PAYBACK_BASELINE_DEFAULT;
    function shrink(r, minShots) {
      if (!r || r.rtp == null) return r;
      var w = Math.max(0, Math.min(1, ((r.shots || 0) - (minShots || 12)) / (60 - (minShots || 12))));
      return { bet: r.bet, rtp: pbBase * (1 - w) + r.rtp * w, shots: r.shots, conf: w };
    }
    meBest = shrink(meBest, 6);
    meBestRecent = shrink(meBestRecent, 22);
    tblBest = shrink(tblBest, 8);
    var hiBar = pbBase * 1.15;
    var okBar = pbBase * 0.95;
    if (prefer != null) { /* dominant tier already chosen */ }
    else if (meBestRecent && meBestRecent.rtp >= hiBar) {
      prefer = meBestRecent.bet; preferStr = 1.05;
    } else if (meBest && meBest.rtp >= okBar) { prefer = meBest.bet; preferStr = 1.0; }
    else if (tblBest && tblBest.rtp >= okBar) { prefer = tblBest.bet; preferStr = 0.7; }
    else if (meBestRecent && (!meBest || meBestRecent.rtp >= meBest.rtp - 0.04)) {
      prefer = meBestRecent.bet; preferStr = 0.62;
    } else if (meBest) { prefer = meBest.bet; preferStr = 0.45; }
    else if (tblBest) { prefer = tblBest.bet; preferStr = 0.3; }
    var matrixBet = tierMatrixRemoteBetHint();
    if (matrixBet) {
      if (!prefer) { prefer = matrixBet; preferStr = 0.5; }
      else if (matrixBet === prefer) preferStr = Math.min(1.15, preferStr + 0.12);
      else if (tierPaybackForBet(matrixBet) != null && tierPaybackForBet(prefer) != null &&
               tierPaybackForBet(matrixBet) > tierPaybackForBet(prefer) + 0.05) {
        prefer = matrixBet; preferStr = 0.58;
      }
    }

    cap = Math.min(cap, effectiveMaxAutoBet());
    /* Peer pressure: someone at $1 while you sit at 1¢ is real evidence the
       table is paying above 1¢. Before this the peer tier was only a 1.12x score
       nudge, which a measured payback term easily swamped, so a whale at the
       table changed nothing. If peers are consistently staking well above us and
       the tier is affordable, give the raise an explicit floor. */
    var peerPush = 0;
    if (peer && peer > normBet(S.bet) && peer <= cap) {
      var peerN = 0;
      for (var qi = 0; qi < S.peerShotsRecent.length; qi++) {
        var qe = S.peerShotsRecent[qi];
        if (Date.now() - qe.t <= 25000 && qe.b === peer) peerN++;
      }
      /* Need a real crowd, not one stray shot. */
      if (peerN >= PEER_PUSH_MIN_SHOTS) peerPush = peer;
    }
    for (var i = 0; i < BETS.length; i++) {
      var b = BETS[i];
      if (b > cap) break;
      S._sugCandidate = b;
      if (b > normBet(S.bet) && !betRaisePermitted(b)) continue;
      var score = betEfficiency(b);
      if (peer && b === peer) score *= 1.12;
      if (peerPush && b <= peerPush && b > normBet(S.bet)) score *= 1.10;
      if (prefer && b === prefer) score *= (1 + preferStr);
      /* Historical best tier only wins when its measured kill rate actually
         beats the pooled rate; otherwise it is just noise dressed as advice. */
      if (S.remotePreferredBet && b === S.remotePreferredBet) {
        var hr = S.remotePreferredKillRate;
        var pooled = REMOTE_HINTS && REMOTE_HINTS.pooled_kill_rate;
        if (hr == null || pooled == null || +hr > +pooled) score *= 1.08;
      }
      /* Slightly penalise staying put while dry, so the suggestion moves. */
      if (b === normBet(S.bet) && effectiveSinceKill() > coldLimitForBet(S.bet)) score *= 0.55;
      /* With no payback data at any tier every candidate scores the same, so the
         strict > below kept the stake pinned at 1¢ forever. Give unmeasured tiers
         a tiny upward bias that scales with what the bankroll can absorb. */
      if (b > normBet(S.bet) && tierPaybackForBet(b) === null) {
        score += noDataRaiseBias(b);
      }
      if (score > pickScore) { pickScore = score; pick = b; }
    }
    var lim = coldLimitForBet(S.bet);
    if (effectiveSinceKill() > lim && pick >= S.bet && S.bet > BETS[0]) {
      for (var j = BETS.length - 1; j >= 0; j--) {
        if (BETS[j] < S.bet && BETS[j] <= cap) { pick = BETS[j]; break; }
      }
    }
    /* clampBetSuggestion() re-asks betRaisePermitted for the pick; keep the hint
       alive so that check is not short-circuited by the re-entrancy guard. */
    S._sugCandidate = normBet(pick);
  /* Big-fish hint is UI-only — do not override dry-streak / efficiency pick (caused 10↔1). */
    pick = stakeClampTarget(pick);
    try {
      return clampBetSuggestion(pick);
    } finally {
      S._sugCandidate = null;
    }
  }

  function bigFishBetHint() {
    if (!(S.tailSpawnN > 0)) return '';
    var cap = maxAffordableBet();
    var hi = Math.min(cap, 10);
    if (hi <= normBet(S.bet)) return '';
  var lim = coldLimitForBet(S.bet);
    if (effectiveSinceKill() >= lim) return '';
    return 'Big prize fish nearby — bet ' + hi + ' pays more per hit if you can afford it';
  }

  function suggestBet() { return suggestBetAdvanced(); }

  /* Leave vs reduce: bet-scaled dry streak + table still paying other seats. */
  function coldStreakCall() {
    var walletUp = sessionWalletNet();
    if (walletUp !== null && walletUp > 0) return null;

    var bet = Math.max(1, normBet(S.bet));
    var lim = coldLimitForBet(bet);
    var sk = effectiveSinceKill();
    /* If our seat never resolved, sinceKill stays 0 and the streak can never
       trip even while the table bleeds. Fall back to shots fired. */
    if (sk < 1 && S.myShots > 0) sk = S.myShots;
    var now = Date.now();
    var tblK = 0;
    for (var i = 0; i < S.liveTableKills.length; i++) if (now - S.liveTableKills[i] < 28000) tblK++;
    var sug = suggestBetAdvanced();

    /* Drawdown dominates: being meaningfully down at this table IS "cold for
       me", whatever the shot streak says. Reads the shared verdict so the bet
       it suggests is the same one the pill shows. */
    var V = verdict();
    if (V.net !== null && V.net < 0 && V.pct <= 65 &&
        (sk >= Math.round(lim * 0.5) || tierIsCold(bet))) {
      var colds = [];
      for (var ci = 0; ci < BETS.length; ci++) if (tierIsCold(BETS[ci])) colds.push(BETS[ci]);
      return {
        mode: 'leave',
        txt: 'COLD FOR YOU - down ' + V.net + ' at ' + V.pct + '% back' +
             (colds.length ? ' - bet ' + colds.join(',') + ' cold' : '') +
             ' - LEAVE or drop to bet ' + V.sug
      };
    }

    if (sk < lim) return null;
    /* Dry-streak banners only when the session is losing; do not override "you are up". */
    if (V.net !== null && V.net >= 0) return null;
    var exp = (bet / COLD_REF_BET);
    if (tblK >= 2) {
      return {
        mode: 'reduce',
        txt: 'COLD FOR YOU @ bet ' + bet + ' - ' + sk + '/' + lim +
          ' shots - TRY bet ' + sug + ' (table still paying)'
      };
    }
    if (tblK === 0 && sk >= Math.round(lim * 1.15)) {
      return {
        mode: 'leave',
        txt: 'TABLE DRY - ' + sk + ' shots @ bet ' + bet +
          ' (x' + Math.round(exp) + ' ref) - LEAVE OR bet ' + sug
      };
    }
    if (sk >= Math.round(lim * 1.35)) {
      return {
        mode: 'leave',
        txt: 'COLD STREAK - ' + sk + '/' + lim + ' @ bet ' + bet +
          ' - LEAVE TABLE OR bet ' + sug
      };
    }
    return {
      mode: 'reduce',
      txt: 'SLOW STREAK @ bet ' + bet + ' - ' + sk + '/' + lim +
        ' - lower to ' + sug
    };
  }

  /* Write text only when it changed. Every textContent assignment invalidates
     that element's layer, and paint() runs 2x/sec forever. */
  function setText(el2, s) {
    if (!el2) return;
    s = String(s);
    if (el2.__orionTxt === s) return;
    el2.__orionTxt = s;
    el2.textContent = s;
  }

  function paint() {
    if (!coachMasterOn()) return;
    var __t0 = (w.performance && w.performance.now) ? w.performance.now() : Date.now();
    try {
      try { bindGameWin(); } catch (eBg) {}
      try { tableSceneTick(); } catch (eTs) {}
      if (UI_MINIMAL) {
        var p0 = panels();
        syncHudBalance();
        touchSessionStartBal();
        if (p0) syncAuthoritativeBet(p0);
        rollWindow();
        glowPaint();
        return;
      }
      hud();
      var glowEl = d.getElementById(GLOW);
      if (glowEl) glowEl.style.display = 'none';
      var p = panels(), n = 0;
      if (p) n = fishListCached(p).length;
      syncHudBalance();
      touchSessionStartBal();
      var g = function (id) { return d.getElementById(id); };
      if (!g('__ob')) return;
      rollWindow();
      var adv = advising();
      S.phase = adv ? 'advise' : 'observe';
      syncAuthoritativeBet(p);
      var guide = coachGuide(adv);

      setText(g('__ohero'), guide.hero);
      if (g('__ohero')) g('__ohero').style.color = guide.heroColor || '#fff';
      setText(g('__osub'), guide.sub);
      if (g('__opace')) setText(g('__opace'), guide.pace.txt);
      var bn = g('__obetnow');
      if (bn) {
        setText(bn, String(guide.betNow) + '\u00a2');
        bn.className = 'v' + (guide.betSug !== guide.betNow ? ' warn' : '');
      }
      /* EV per shot from the live shot log (see evLine). This is the number the
         bet decision needs, so it sits next to the balance, not in a footnote. */
      var evel = g('__oev');
      if (evel) {
        var evTxt = evLine();
        setText(evel, evTxt);
        var bestEv = evBestTier(null);
        var evv = g('__oevv');
        if (evv) {
          var curT = evByTagTier().byTier[normBet(S.bet)];
          if (curT && curT.n >= EV_MIN_N) {
            var u = curT.pay / curT.n;
            setText(evv, u.toFixed(1) + 'u');
            evv.className = 'v' + (u <= 0 ? ' bad' : (u > 20 ? ' good' : ''));
          } else {
            setText(evv, '\u2014');
            evv.className = 'v';
          }
        }
        if (bestEv && bestEv.bet !== normBet(S.bet) && bestEv.ev > 0) {
          evel.style.color = '#ffd98d';
        } else {
          evel.style.color = '#9ec9e8';
        }
      }
      /* real hit rate: killing shots / my shots, from the shot log */
      var hitEl = g('__ohit');
      if (hitEl) {
        var lt = evByTagTier().byTier;
        var ks = 0, ss = 0;
        for (var tb in lt) {
          if (!Object.prototype.hasOwnProperty.call(lt, tb)) continue;
          ks += lt[tb].kills;
          ss += lt[tb].n;
        }
        if (ss >= 10) {
          var hr = ks / ss;
          setText(hitEl, (hr * 100).toFixed(0) + '% (' + ks + '/' + ss + ')');
          hitEl.className = 'v' + (hr >= 0.5 ? ' good' : (hr < 0.25 ? ' bad' : ''));
        } else {
          setText(hitEl, '\u2014');
          hitEl.className = 'v';
        }
      }
      /* __opacedot is the live pace lamp. It was referenced as `dot` but never
         declared, so paint() threw a ReferenceError here and every assignment
         after this line (bet line, this-table counters, aim, BOT line, banner)
         was skipped - the panel looked alive but sat on zeros. */
      var dot = g('__opacedot');
      if (dot) {
        dot.style.background = guide.pace.dot;
        dot.style.boxShadow = '0 0 10px ' + guide.pace.dot;
      }      /* moneyTxt has no dedicated row now; the balance and EV rows carry it */
      var moneyEl = g('__omoney');
      if (moneyEl) setText(moneyEl, guide.moneyTxt);
      var betLine = !guide.adv
        ? ('Observing \u2014 current bet ' + guide.betNow)
        : (guide.betSug === guide.betNow
          ? ('Keep bet ' + guide.betNow)
          : ('Use bet ' + guide.betSug + ' (you are on ' + guide.betNow + ')'));
      var bfh = bigFishBetHint();
      if (bfh) betLine += ' \u00b7 ' + bfh;
      /* say WHY the bet is being suggested, so advice is never mysterious */
      if (guide.betSug !== guide.betNow) {
        var srcBits = [];
        try {
          var gh = (guide.policy && guide.policy.geomTier) || null;
          if (gh) srcBits.push('geom ' + gh.why + ' b' + gh.key);
        } catch (eG2) {}
        try {
          var tb2 = tierRtpBest(guide.betSug);
          if (tb2 && tb2.src === 'prior') srcBits.push('prior ' +
            Math.round(tb2.rtp * 100) + '%');
          else if (tb2 && tb2.src === 'local') srcBits.push('local ' +
            Math.round(tb2.rtp * 100) + '%');
        } catch (eT2) {}
        if (srcBits.length) betLine += ' \u00b7 ' + srcBits.join(' / ');
      }
      setText(g('__obetline'), betLine);
      var bl = g('__obetline');
      if (bl) {
        bl.style.borderColor = guide.betSug !== guide.betNow
          ? 'rgba(157,255,196,.55)' : 'rgba(140,200,255,.35)';
      }
      setText(g('__otarget'), guide.targetLine || 'Follow the ring on the fish the coach highlights.');
      var aimEl = g('__oaim');
      if (aimEl) {
        var uiA = hudUiLoad();
        var al = aimStatusLine(!!uiA.aimVerbose);
        setText(aimEl, 'Aim: ' + al);
        aimEl.className = '';
        var rm = S.ringDiag && S.ringDiag.mode;
        if (rm === 'canvas' || rm === 'native-quan') aimEl.className = 'aim-ok';
        else if (rm === 'no-rAF' || rm === 'off' || rm === 'no-canvas') aimEl.className = 'aim-warn';
        else if (!S.rafId && !w.__orionRingsOff) aimEl.className = 'aim-warn';
      }
      var wcDisp = wireBalanceCents();
      var dispBal = null;
      if (wcDisp != null && wcDisp > 0) dispBal = wcDisp / 100;
      /* Headline = credit + store (total spendable), taken from the SAME single
         read the gates use. Credit alone read $24.98 while 3262c sat in the
         store, and reading the split from the 2 Hz cache let the HUD disagree
         with the wallet that sessionStart/tier gates were derived from. */
      var hs = walletSplit();
      var creditC = hs ? hs.credit : null;
      var storeC2 = hs ? hs.store : 0;
      var totalC = hs ? hs.total : null;
      if (totalC == null || totalC <= 0) {
        var fb = readBal(false);
        if (fb != null && !isNaN(+fb) && +fb > 0) totalC = Math.round(+fb * 100);
      }
      if (totalC != null && totalC >= 0) {
        g('__ob').textContent = '$' + (totalC / 100).toFixed(2);
        /* keep the cached split in step so any stale reader agrees */
        S.balCredit = creditC;
        S.balStore = storeC2;
        S.balance = totalC;
      } else {
        g('__ob').textContent = '$' + (S.balance / 100).toFixed(2);
      }
      setText(g('__os'), S.myShots);
      setText(g('__ok'), S.kills);
      setText(g('__otbl'), S.tableShots);
      setText(g('__otblk'), S.wireTableKills || S.tableKills);
      if (g('__of')) g('__of').textContent = n;
      var pilotLn = '';
      if (pilotEnabled() && S._pilotHudWhy) {
        pilotLn = 'BOT: ' + S._pilotHudWhy;
        if (S.pilotDiag && S.pilotDiag.why && S.pilotDiag.why !== 'fired') {
          pilotLn += ' (' + S.pilotDiag.why + ')';
        }
      }
      else if (guide.policy && guide.policy.probe) {
        pilotLn = 'Policy: probing \u00b7 conf ' + Math.round((guide.policy.confidence || 0) * 100) + '%';
      }
      /* How close the flat-table leave is, so a stuck table is explainable
         rather than mysterious: "flat 42/60 shots". */
      try {
        var fAtTier = S._tierShotsAtEnter != null ? ((S.myShots || 0) - S._tierShotsAtEnter) : (S.myShots || 0);
        var fBet = normBet(S.bet);
        var fNeed = flatShotsNeed(fBet);
        if (fBet <= 1) fNeed = Math.round(fNeed * 1.5);
        var fNet = sessionWalletNet();
        if (fNet != null && fNet < 0 && fAtTier > 0) {
          pilotLn += (pilotLn ? ' \u00b7 ' : '') + 'flat ' + fAtTier + '/' + fNeed;
        }
        /* the opening read, once it has enough spend to mean anything */
        var er = earlySessionRead();
        if (er && er.ready && er.rtp != null) {
          var erTxt = 'open ' + (er.rtp * 100).toFixed(0) + '%' +
                      (er.confident ? (' ' + er.kind.toUpperCase()) : '');
          pilotLn += (pilotLn ? ' \u00b7 ' : '') + erTxt;
        }
        /* runway: how many shots the roll buys at this stake */
        try {
          var rw = rollRunwayShots();
          if (rw != null) {
            pilotLn += (pilotLn ? ' \u00b7 ' : '') + 'run ' + rw + 'sh' +
                       (rollIsThin() ? ' THIN' : '');
          }
        } catch (eRw) {}
        /* session target: the roll decides how long this should run */
        try {
          var stg = sessionLengthTarget();
          var dwl = Date.now() - (S.phaseStart || Date.now());
          var mins = (dwl / 60000).toFixed(1);
          var tmin = (stg.targetMs / 60000).toFixed(0);
          pilotLn += (pilotLn ? ' \u00b7 ' : '') + 'sess ' + mins + '/' + tmin + 'm';
        } catch (eSg) {}
        /* fire pattern and high-water ratchet */
        try {
          if (S._firePattern) {
            pilotLn += (pilotLn ? ' \u00b7 ' : '') + S._firePattern.label;
          }
          var rt = S._ratchet;
          if (rt && rt.armed) {
            pilotLn += (pilotLn ? ' \u00b7 ' : '') + 'hi ' + (rt.high / 100).toFixed(0) +
                       (rt.protect ? ' LOCK' : '');
          }
          /* tier health: the kill rate at the tier we are on vs the best available */
          var tc = S._tierChoice;
          if (tc && tc.kr != null) {
            pilotLn += (pilotLn ? ' \u00b7 ' : '') + 'kr ' + Math.round(tc.kr * 100) + '%';
            if (tc.dead) pilotLn += ' DEAD';
          }
        } catch (eFp) {}
      } catch (eFlat) {}
      setText(g('__opilot'), pilotLn);
      var polEl = g('__opolicy');
      var stDbg = coachSettingsLoad();
      if (polEl) {
        if (stDbg.policyDebugHud && guide.policy) {
          polEl.style.display = 'block';
          var pa = guide.policy;
          var bh = bossHintFor(S.bossId);
          var dbg = 'scene=' + (S.tableScene || '?') +
            ' seat=' + (mySeatId() != null ? mySeatId() : '?') +
            '(' + (S._seatSource || '?') + ')' +
            ' mode=' + (pa.mode || '') +
            ' fire=' + (pa.fire ? 'y' : 'n') +
            ' bet\u2192' + (pa.betSuggest != null ? pa.betSuggest :
              (pa.betTarget != null ? pa.betTarget : '?')) +
            (pa.betSuggest != null && pa.betTarget != null &&
             normBet(pa.betSuggest) !== normBet(pa.betTarget)
              ? (' fire@' + pa.betTarget) : '') +
            ' conf=' + Math.round((pa.confidence || 0) * 100) + '%';
          if (S.bossId != null) dbg += ' boss=' + S.bossId;
          if (bh && bh.tier) dbg += '(' + bh.tier + ')';
          setText(polEl, dbg);
        } else {
          polEl.style.display = 'none';
          setText(polEl, '');
        }
      }
      var limBet = coldLimitForBet(S.bet);
      var skNow = effectiveSinceKill();
      var medNow = medianRtp(8);
      var tMe = tierRtp('me');
      try { tickerPaint(); } catch (e) {}
      var tickEl = d.getElementById(TICK);
      if (tickEl) tickEl.style.display = hudUiLoad().collapsed ? 'none' : 'block';
      hubCall('pill', betLine, guide.betNow, guide.betSug);

      var we = warn();
      we.className = '';
      var bn = guide.banner;
      if (guide.adv && bn) {
        we.style.display = 'block';
        if (bn.mode === 'leave') we.className = 'orion-w-leave';
        else if (bn.mode === 'reduce') we.className = 'orion-w-reduce';
        else if (bn.mode === 'starved') we.className = 'orion-w-starved';
        else if (bn.mode === 'paystarved') we.className = 'orion-w-starved';
        else if (bn.mode === 'up') we.className = 'orion-w-up';
        else we.className = 'orion-w-dry';
        we.textContent = guide.hero.toUpperCase() + ' \u2014 ' + guide.sub.slice(0, 120);
        hubCall('banner', guide.hero, guide.betNow, guide.betSug);
        S.starved = bn.mode === 'starved';
      } else {
        we.style.display = 'none';
        S.starved = false;
      }

      var bp = d.getElementById(BET);
      if (bp) bp.style.display = 'none';
      S._paintErr = '';
    } catch (e) {
      /* A bare catch here silently truncated the whole panel when a single
         reference was wrong (see the `dot` bug). Record it so paintStatus()
         can surface it instead of the failure being invisible. */
      S._paintErr = (e && e.message) ? String(e.message) : String(e);
    }
    try {
      var __t1 = (w.performance && w.performance.now) ? w.performance.now() : Date.now();
      var __dt = __t1 - __t0;
      S.cost = S.cost || { paint: 0, max: 0, n: 0 };
      S.cost.paint = S.cost.paint * 0.9 + __dt * 0.1;
      if (__dt > S.cost.max) S.cost.max = __dt;
      S.cost.n++;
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
    pruneEntValMeta(now);
  }

  function pruneEntValMeta(now) {
    now = now || Date.now();
    var maxAge = 90000;
    for (var id in S.entValMeta) {
      if (!Object.prototype.hasOwnProperty.call(S.entValMeta, id)) continue;
      if (now - (S.entValMeta[id].t || 0) > maxAge) {
        delete S.entValMeta[id];
        delete S.entVal[id];
      }
    }
  }

  function liveWireTargets() {
    pruneEntValMeta();
    var now = Date.now(), sweet = 0, trap = 0, tails = 0, entities = 0;
    for (var id in S.entValMeta) {
      if (!Object.prototype.hasOwnProperty.call(S.entValMeta, id)) continue;
      var m = S.entValMeta[id];
      if (now - m.t > maxAgeLive()) continue;
      entities++;
      if (m.ev === 10) sweet++;
      if (m.ev === 5) trap++;
      var w = m.fishId ? priorWorth(m.fishId) : (isTailWorth(m.ev) ? m.ev : null);
      if (w != null && isTailWorth(w)) tails++;
    }
    return { sweet: sweet, trap: trap, tails: tails, entities: entities };
  }

  function maxAgeLive() { return 90000; }

  function ringTargetLabel(r) {
    var bits = [];
    if (r.c === 'tail') bits.push('tail / boss');
    else if (r.c === 'hot') bits.push('hot fish');
    else if (r.c === 'cold') bits.push('skip (cold type)');
    if (r.ev === 10) bits.push('sweet spawn');
    else if (r.ev === 2) bits.push('good spawn');
    else if (r.ev === 5) bits.push('trap spawn');
    if (r.wv != null) bits.push('worth ' + r.wv);
    return bits.length ? bits.join(' · ') : 'best target on screen';
  }

  function paceFriendly() {
    var cd = cad();
    if (!userFiringRecently(8000)) {
      return { dot: '#6a7a8a', txt: 'Idle — pace not measured', mode: 'idle' };
    }
    if (cd.t === 'SLOW DOWN') return { dot: '#ffb060', txt: 'Too fast — tap slower', mode: 'slow' };
    if (cd.t === 'SPEED UP') return { dot: '#70b8ff', txt: 'Too slow — tap faster', mode: 'speed' };
    if (cd.t === 'GOOD' || cd.t === 'GOOD (tbl)') {
      return { dot: '#50ff98', txt: 'Tap speed is good', mode: 'good' };
    }
    var pc = paceCall();
    return { dot: '#a0b0c0', txt: pc.txt, mode: pc.mode };
  }

  function friendlyLastKill() {
    if (!S.lastKillTip || Date.now() - S.lastKillTipAt > 18000) return '';
    if (S.lastKillTip.indexOf('SCHOOL') >= 0) {
      return 'Last kill: school/shoal (~7× better per bullet than solo)';
    }
    if (S.lastKillTip.indexOf('TAIL') >= 0) return 'Last kill: high-value tail fish';
    var tip = S.lastKillTip;
    var bar = tip.indexOf(' | ');
    if (bar > 0) tip = tip.slice(0, bar);
    if (tip.length > 72) tip = tip.slice(0, 69) + '\u2026';
    return 'Last kill: ' + tip;
  }

  function coachGuide(adv) {
    syncAuthoritativeBet(panels());
    var act = coachActionCached(adv, panels());
    var V = act.V;
    var betSug = act.betTarget != null ? act.betTarget : V.sug;
    var cold = act.cold;
    var wire = liveWireTargets();
    var pace = paceFriendly();
    var net = V.net;
    var pct = V.pct;
    var moneyTxt = 'Session: measuring\u2026';
    if (net !== null) {
      moneyTxt = net > 0 ? ('Session: +' + net + ' credits')
        : (net === 0 ? 'Session: even (0)' : ('Session: ' + net + ' credits'));
      if (pct !== null) moneyTxt += ' \u00b7 ' + pct + '% back';
    }

    var targetLine = '';
    if (S.coachRingTarget && Date.now() - S.coachRingTarget.t < 4000) {
      targetLine = S.coachRingTarget.label;
    }
    if (wire.sweet > 0) {
      var ws = wire.sweet + ' sweet spawn' + (wire.sweet > 1 ? 's' : '') + ' on table';
      targetLine = targetLine ? (targetLine + ' \u00b7 ' + ws) : ws;
    }
    if (wire.trap >= 2) {
      var wt = wire.trap + ' trap spawn' + (wire.trap > 1 ? 's' : '') + ' (value 5 — usually waste)';
      targetLine = targetLine ? (targetLine + ' \u00b7 ' + wt) : wt;
    }
    if (S.tailSpawnN > 0) {
      var tt = 'Big prize fish on table';
      targetLine = targetLine ? (targetLine + ' \u00b7 ' + tt) : tt;
    }
    if (S.lastSchoolAt && Date.now() - S.lastSchoolAt < 50000) {
      var ss = 'Schools recently paid — shoot grouped fish';
      targetLine = targetLine ? (targetLine + ' \u00b7 ' + ss) : ss;
    } else if ((S.schoolKills || 0) > 0 && !targetLine) {
      targetLine = 'School/shoal kills pay ~7× per bullet vs solo — watch for groups';
    }

    var banner = null;
    var hero = '';
    var sub = '';
    var heroColor = '#eaf6ff';

    if (!adv) {
      var th = observeThresholds();
      var left = Math.max(0, Math.ceil((th.ms - (Date.now() - S.phaseStart)) / 1000));
      var need = Math.max(0, th.kills - Math.max(S.tableKills, S.wireTableKills));
      hero = 'Watching the table';
      sub = left + 's \u00b7 need ' + need + ' table kill' + (need === 1 ? '' : 's') + ' then advice unlocks';
      heroColor = '#ffd98d';
      return {
        hero: hero, sub: sub, targetLine: targetLine, moneyTxt: moneyTxt, pace: pace,
        banner: banner, betNow: V.bet, betSug: betSug, adv: false, heroColor: heroColor,
        policy: act
      };
    }

    if (S.myShots >= 12 && S.balance !== null && +S.balance <= 0) {
      hero = 'Out of credits';
      sub = 'Reload or leave — do not trust old \u201cup\u201d session text.';
      heroColor = '#ff9aa6';
      banner = { mode: 'leave', txt: 'OUT OF CREDITS' };
      return {
        hero: hero, sub: sub, targetLine: targetLine, moneyTxt: moneyTxt, pace: pace,
        banner: banner, betNow: V.bet, betSug: betSug, adv: true, heroColor: heroColor,
        policy: act
      };
    }

    if (act.probe) {
      var ps = policySettings();
      var leftS = Math.max(0, Math.ceil((ps.probeMinMs - (Date.now() - S.phaseStart)) / 1000));
      var leftN = Math.max(0, ps.probeMinShots - S.myShots);
      hero = 'Learning this table';
      sub = 'Probe bet ' + betSug + ' \u00b7 ~' + leftS + 's / ' + leftN +
        ' shots before leave calls bite \u00b7 conf ' + Math.round(act.confidence * 100) + '%';
      refreshBossId();
      var bhP = bossHintFor(S.bossId);
      if (bhP && bhP.tier) sub += ' \u00b7 agent ' + bhP.tier;
      heroColor = '#9dd4ff';
    } else if (act.mode === 'take_profit') {
      hero = 'Session goal hit';
      sub = 'Stop-profit reached \u2014 consider leaving while ahead.';
      heroColor = '#8dffa8';
      banner = { mode: 'up', txt: moneyTxt };
    } else if (act.mode === 'stop_loss') {
      hero = 'Session loss cap';
      sub = 'Max loss hit \u2014 BOT will not fire; leave if auto-leave is on.';
      heroColor = '#ffb0b8';
      banner = { mode: 'leave', txt: 'LOSS CAP' };
    }

    var st = act.starve || starvationCall();
    if (!hero && st.state === 'starved' && userFiringRecently(8000) && !(net !== null && net > 0)) {
      hero = 'Nothing is dying';
      sub = 'Try bet ' + betSug + ' or a different target (follow the ring).';
      heroColor = '#ffb0b8';
      banner = { mode: 'starved', txt: st.txt };
    } else if (!hero && cold && cold.mode === 'leave' && net !== null && net < 0) {
      hero = 'Leave this table';
      sub = 'You are down here. Suggested bet elsewhere: ' + betSug + '.';
      heroColor = '#ffb0b8';
      banner = cold;
    } else if (!hero && cold && cold.mode === 'reduce' && net !== null && net < 0) {
      hero = 'Lower your bet';
      sub = 'Dry at bet ' + V.bet + ' \u2192 try bet ' + betSug + '.';
      heroColor = '#ffd98d';
      banner = cold;
    } else if (S.tailSpawnN >= 2) {
      hero = 'Big prize fish on the table';
      sub = 'If you have credits, bet ' + Math.min(maxAffordableBet(), 10) +
        ' hits harder — aim at the gold ring';
      heroColor = '#ffe090';
    } else if (S.lastSchoolAt && Date.now() - S.lastSchoolAt < 50000) {
      hero = 'Shoot schools first';
      sub = 'One bullet can wipe a shoal — much better EV than singles.';
      heroColor = '#90ffc0';
    } else if (wire.trap >= 3 && wire.sweet === 0) {
      hero = 'Avoid trap spawns';
      sub = 'Many value-5 fish — wait for sweet (value 10) or follow the ring.';
      heroColor = '#ffb890';
    } else if (S.coachRingTarget && Date.now() - S.coachRingTarget.t < 4000 &&
               userFiringRecently(10000) && S.coachRingTarget.tag !== 'SKIP') {
      hero = 'Shoot the ' + S.coachRingTarget.tag + ' fish';
      /* the target label already shows on __otarget; do not duplicate it */
      sub = S.coachSkipTarget ? 'Ignore any red SKIP tag.' : '';
      heroColor = S.coachRingTarget.tag === 'BOSS' ? '#ffe090' : '#8dffa8';
    } else if (pace.mode === 'slow') {
      hero = 'Slow down';
      sub = pace.txt;
      heroColor = '#ffb060';
    } else if (pace.mode === 'speed') {
      hero = 'Fire faster';
      sub = pace.txt;
      heroColor = '#70b8ff';
    } else if (betSug !== V.bet && normBet(betSug) !== normBet(V.bet)) {
      hero = 'Switch to bet ' + betSug;
      sub = moneyTxt + ' (you are on bet ' + V.bet + ')';
      heroColor = '#9dffc4';
    } else if (net !== null && net < 0) {
      hero = 'Session is down';
      /* targetLine has its own row (__otarget); repeating it here cost a whole
         line of a ~394px phone viewport. */
      sub = moneyTxt;
      heroColor = '#ffd98d';
    } else {
      hero = 'You are good — keep going';
      sub = moneyTxt;
      heroColor = '#8dffa8';
    }

    if (!banner && net !== null && userFiringRecently(12000)) {
      if (net > 0) banner = { mode: 'up', txt: moneyTxt };
      else if (net < 0) banner = { mode: 'down', txt: moneyTxt };
    }

    return {
      hero: hero, sub: sub, targetLine: targetLine, moneyTxt: moneyTxt, pace: pace,
      banner: banner, betNow: V.bet, betSug: betSug, adv: adv, heroColor: heroColor,
      policy: act
    };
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
    var __w0 = (w.performance && w.performance.now) ? w.performance.now() : Date.now();
    try { __watchBody(); } catch (e) {}
    try {
      var __w1 = (w.performance && w.performance.now) ? w.performance.now() : Date.now();
      var __wd = __w1 - __w0;
      S.cost = S.cost || { paint: 0, max: 0, n: 0 };
      S.cost.watch = (S.cost.watch || 0) * 0.9 + __wd * 0.1;
      if (__wd > (S.cost.wmax || 0)) S.cost.wmax = __wd;
    } catch (e) {}
  }

  function __watchBody() {
    var p = panels();
    try { tableSceneTick(); } catch (eTs) {}
    var nowAe = Date.now();
    if (!S._adviceEvalAt || nowAe - S._adviceEvalAt > 8000) {
      S._adviceEvalAt = nowAe;
      try { adviceEvaluatePending('tick'); } catch (eAe) {}
    }
    if (!p) return;
    maybeResetTableSession();
    refreshBossId();
    refreshGameScopeFromCfg();
    var fish = fishListCached(p);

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
    syncAuthoritativeBet(p);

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
    ensureCoachRuntime();
  }

  var R = null, W = null, Wt = null, Ws = null, Wh = null, Wa = null;
  /* runtime-only: whether the panel has been scrolled to reveal the switches */
  var _switchesRevealed = false;

  /* Hall fish tiles are drawn in Unity under the UniWebView. A full-size WebView
     steals touches unless the document is pass-through; slots can still work
     when their hit targets differ. Lobby shell only: pass to Unity. While a
     fish table is loading or seated, keep pointer delivery on the WebView. */
  function coachTouchPassThrough() {
    if (!coachMasterOn()) {
      try {
        if (d.body) d.body.style.pointerEvents = '';
        if (d.documentElement) d.documentElement.style.pointerEvents = '';
      } catch (e0) {}
      return;
    }
    try {
      var inTbl = false;
      try { inTbl = tableInGame(); } catch (eT) { inTbl = false; }
      var passLobby = !inTbl && !fishTableWebActive() && !cocosLobbyRoomUiOpen();
      var pe = passLobby ? 'none' : '';
      if (d.body) d.body.style.pointerEvents = pe;
      if (d.documentElement) d.documentElement.style.pointerEvents = pe;
      var hud = d.getElementById(HUD);
      if (hud) hud.style.pointerEvents = 'auto';
      var tab = d.getElementById('__orion_coach_tab');
      if (tab) tab.style.pointerEvents = 'auto';
    } catch (e1) {}
  }

  function ensure() {
    if (UI_MINIMAL) {
      if (!d.getElementById(GLOW)) glowOrb();
      if (!d.getElementById(RING)) {
        el(RING, 'position:fixed;left:0;top:0;width:100px;height:100px;pointer-events:none;' +
          'z-index:2147483600;overflow:visible');
      }
      uiHideClassic();
    } else {
      if (!d.getElementById(HUD)) hud();
      if (!d.getElementById(WARN)) warn();
      if (!d.getElementById(TICK)) ticker();
      if (!d.getElementById(RING)) {
        el(RING, 'position:fixed;left:0;top:0;width:100px;height:100px;pointer-events:none;' +
          'z-index:2147483600;overflow:visible');
      }
      var ge = d.getElementById(GLOW);
      if (ge) ge.style.display = 'none';
      var be = d.getElementById(BET);
      if (be) be.style.display = 'none';
    }
    var layer = d.getElementById(RING);
    /* Rings are one canvas now; make sure it survives a page hero reparent. */
    var rcv = d.getElementById('__orion_ring_cv');
    if (rcv && layer && rcv.parentNode !== layer) {
      try { layer.appendChild(rcv); } catch (e) {}
    }
    coachTouchPassThrough();
  }
  /* Ledger plumbing must not wait for a game boot: the visibility handler is
     what writes a `final`, and a table that never exposes `cc` would otherwise
     lose the end of every session. Registered once, before Cocos is found. */
  var hubWired = false;
  function hubWire() {
    if (hubWired) return;
    hubWired = true;
    try {
      var cachedIns = load(LS_HUB_INSIGHTS, null);
      if (cachedIns) applyRemoteInsights(cachedIns);
    } catch (eC0) {}
    try { hubPullInsights(); } catch (eP0) {}
    try { hubFlushQueue(); } catch (eQ0) {}
    try {
      w.addEventListener('visibilitychange', function () {
        if (d.visibilityState === 'hidden') {
          try { hubSyncCheckpoint('final'); } catch (eF) {}
        } else {
          try { hubFlushQueue(); } catch (eQ) {}
          try { hubPullInsights(); } catch (eI) {}
        }
      });
    } catch (eVis) {}
  }

  function start() {
    if (S.started) return;
    if (!coachMasterOn()) return;
    loadRecordPriors();
    bootstrapAggFromSessions();
    hubWire();
    S.started = true;
    if (R) clearInterval(R);
    if (W) clearInterval(W);
    if (Wt) clearInterval(Wt);
    if (Ws) clearInterval(Ws);
    if (Wh) clearInterval(Wh);
    if (Wa) clearInterval(Wa);
    /* Minimal UI: slower paint — only updates a single CSS orb. */
    R = setInterval(paint, UI_MINIMAL ? 2200 : 1000);
    W = setInterval(function () { try { ensure(); } catch (e) {} }, 1500);
    /* watch() re-walks fish + seat payout sprites; 900 ms trims load vs 750. */
    Wt = setInterval(function () { try { watch(); } catch (e) {} }, UI_MINIMAL ? 1200 : 900);
    Ws = setInterval(function () { try { saveSess(); } catch (e) {} }, 30000);
    /* Learned hints change daily, not per second: one pull per 10 min plus the
       visibility handler above is enough, and keeps the tailnet quiet. */
    Wh = setInterval(function () { try { hubPullInsights(); } catch (e) {} }, 600000);
    Wa = setInterval(function () { try { hubAdvisorTick(); } catch (eA) {} }, ADVISOR_INTERVAL_MS);
    if (!S.rafId) frame();
  }

  w.__orionRingsOff = RINGS_DEFAULT_OFF;
  w.__orionBoot = {
    /* kick must NOT restart rAF / timers —ƒ—š— parent watchdog calls this often */
    kick: function () { return w.__orionBoot.kick && w.__orionBoot.kick(); },
    state: S, analyse: w.__orionAnalyse,
    /* self-timing: how many ms each loop actually costs on the Cocos thread */
    cost: function () {
      var c = S.cost || {};
      return {
        paint_ms: c.paint ? +c.paint.toFixed(2) : null,
        paint_max: c.max ? +c.max.toFixed(1) : null,
        watch_ms: c.watch ? +c.watch.toFixed(2) : null,
        watch_max: c.wmax ? +c.wmax.toFixed(1) : null,
        ring_ms: c.ring ? +c.ring.toFixed(2) : null,
        ring_max: c.rmax ? +c.rmax.toFixed(1) : null,
        paints: c.n || 0,
        rings: !!S.ringsOn, ringHz: RING_HZ, maxRings: MAX_RINGS
      };
    },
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
    /* Feed a synthetic wire record through the real handlers. Lets the kill
       dedupe / money accounting be exercised without the game canvas. */
    feedWire: function (route, dt) {
      var rec = dt || {};
      if (rec.route == null) rec.route = route;
      if (route === 37) handleKillRoute(rec);
      else if (route === 47) handleRoute47(rec);
      else if (route === 51) handleRoute51(rec);
      else if (route === 54) handleRoute54(rec);
      return {
        kills: S.kills,
        killSeries: (S.killSeries || []).length,
        paidSession: sessionPaid(),
        spentSession: S.spentSession,
        paidKill: S.paidKill || 0
      };
    },
    hubSync: function (kind) { hubSyncCheckpoint(kind || 'checkpoint'); return 'queued'; },
    hubStatus: function () {
      var q = load(LS_HUB_QUEUE, []);
      return {
        hub: coachHubBase(),
        token: coachHubToken() ? 'set' : 'missing',
        sessionId: hubSessionId(),
        sessionReused: !!S.hubSessionReused,
        clientId: hubClientId(),
        queued: q.length,
        lastOkAt: S.hubLastOkAt || null,
        lastErr: S.hubLastErr || '',
        insightVersion: S.hubInsightVersion || null,
        dryLimit: S.remoteDryLimit || null,
        coachVersion: COACH_VERSION
      };
    },
    hubQueue: function () { return load(LS_HUB_QUEUE, []).length; },
    pullInsights: hubPullInsights,
    remoteHints: function () { return REMOTE_HINTS; },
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
    getSettings: function () { return coachSettingsLoad(); },
    coachAction: function () { return coachAction(advising()); },
    /* ---- external policy control -----------------------------------------
       setPolicy({bet, fire, leave, mode, reason}) -> the pilot's own timing
       executes it. Pass null (or {} with clear:true) to hand control back. */
    setPolicy: function (patch) {
      if (patch == null || patch.clear) {
        S._policyOverride = null;
        S._policyOverrideAt = 0;
        return { active: false, cleared: true };
      }
      var bet = null, snapped = null;
      if (patch.bet != null) {
        var b = +patch.bet;
        if (!(b > 0)) return { active: false, err: 'bet must be > 0' };
        bet = normBet(b);
        /* report any snap to the real ladder so a controller can learn it */
        if (bet !== b) snapped = { requested: b, snapped: bet };
      }
      S._policyOverride = {
        bet: bet,
        fire: (patch.fire === undefined ? undefined : !!patch.fire),
        leave: !!patch.leave,
        mode: patch.mode || null,
        reason: patch.reason || null,
        paceMs: (patch.paceMs == null ? null : +patch.paceMs),
        burst: (patch.burst == null ? null : +patch.burst),
        /* direct aim control: aimAt is a fish id / entity key, or 'school',
           or 'best'. The ranker still validates the target is alive. */
        aimAt: (patch.aimAt == null ? null : String(patch.aimAt)),
        /* hold the lock: stop re-targeting every few shots */
        lockHold: (patch.lockHold === undefined ? null : !!patch.lockHold)
      };
      S._policyOverrideAt = Date.now();
      return { active: true, override: S._policyOverride, snapped: snapped };
    },
    policyOverride: function () {
      return {
        active: policyOverrideActive(),
        override: S._policyOverride || null,
        ageMs: S._policyOverrideAt ? (Date.now() - S._policyOverrideAt) : null,
        ttlMs: POLICY_OVERRIDE_TTL_MS,
        hits: S._policyOverrideHits || 0,
        log: (S._policyOverrideLog || []).slice(-20),
        effective: S._policyDiag && S._policyDiag.external ? S._policyDiag.act : null
      };
    },
    policyStatus: function () { return S._policyDiag; },
    policyLog: function () { return load(LS_POLICY_LOG, []); },
    sceneDiag: function () { return coachSceneDiag(); },
    paintStatus: function () {
      return {
        err: S._paintErr || '',
        cost: S.cost || null,
        started: !!S.started
      };
    },
    adviceOutcomes: function () {
      mergeLocalAdviceEffect();
      return {
        local: adviceOutcomesLoad(),
        pending: load(LS_ADVICE_PENDING, []),
        blend: S.adviceEffectBlend || null,
        remote: S.remoteAdviceEffect || null
      };
    },
    tableScene: function () { return S.tableScene; },
    lobbyDiag: function () { return S._lobbyDiag; },
    lobbyEnter: function () { return lobbyTryEnter(); },
    skillDiag: function () { return S._skillDiag; },
    bossHints: function () { return BOSS_HINTS; },
    setSettings: function (patch) { return coachSettingsSave(patch || {}); },
    setPilot: function (on, opts) {
      var patch = { pilotOn: !!on };
      if (opts) {
        if (opts.autoLeave !== undefined) patch.pilotAutoLeave = !!opts.autoLeave;
        if (opts.autoBet !== undefined) patch.pilotAutoBet = !!opts.autoBet;
      }
      var st = coachSettingsSave(patch);
      if (!st.pilotOn) pilotClearLock(pilotMyPlayer());
      return {
        pilotOn: st.pilotOn,
        autoBet: st.pilotAutoBet !== false,
        autoLeave: st.pilotAutoLeave,
        version: COACH_VERSION,
        diag: S.pilotDiag || null
      };
    },
    pilotStatus: function () {
      return {
        pilotOn: pilotEnabled(),
        diag: S.pilotDiag || null,
        lockedId: S.pilotLockedId,
        burst: S.pilotBurst
      };
    },
    /* One-shot view of every gate that can hold the BOT: bet match, affordability,
       crisis, raise cap. Read this on-device when the BOT looks stuck. */
    betStatus: function () {
      var st = coachSettingsLoad();
      var split = walletSplit();
      var c = split ? split.total : null;
      var stake = pilotFireStake();
      var paid = sessionPaid();
      return {
        autoBet: st.pilotAutoBet !== false,
        betMatch: st.pilotBetMatch !== false,
        autoLeave: !!st.pilotAutoLeave,
        bet: stake,
        /** realised RTP baseline and the bars derived from it */
        paybackBaseline: paybackBaseline(),
        paybackRaiseBar: paybackTarget('raise'),
        paybackKeepBar: paybackTarget('keep'),
        wallet_c: c,
        credit_c: split ? split.credit : null,
        store_c: split ? split.store : null,
        walletSrc: split ? split.src : null,
        /** flat-table leave inputs, so a non-leaving table is inspectable */
        flat: (function () {
          var shots = S.myShots || 0;
          var atTier = S._tierShotsAtEnter != null ? (shots - S._tierShotsAtEnter) : shots;
          var need = flatShotsNeed(normBet(stake));
          if (normBet(stake) <= 1) need = Math.round(need * 1.5);
          return {
            atTier: atTier,
            need: need,
            net: sessionWalletNet(),
            pace: paceBrake(),
            call: S._flatCall || null
          };
        })(),
        /** opening-rate read: the strongest predictor of the rest of the session */
        early: earlySessionRead(),
        /** loss-rate rule: wins are 8.5x losses, so cutting is high-EV */
        lossRate: (function () {
          try { return lossRateCall(); } catch (e) { return null; }
        })(),
        killAgg: S.killAgg || null,
        trendPoints: (S.trendLog || []).length,
        /** bankroll-adaptive sizing: runway is what a thin roll actually lacks */
        roll: (function () {
          var cents = walletCentsSnap();
          var bet = normBet(stake);
          return {
            cents: cents,
            bet: bet,
            runwayShots: (cents != null && bet > 0) ? Math.round(cents / bet) : null,
            sizingRunway: _runwayShots,
            thin: rollIsThin()
          };
        })(),
        /** session-length target the roll can fund, and how far into it we are */
        session: (function () {
          var t = sessionLengthTarget();
          var dwell = Date.now() - (S.phaseStart || Date.now());
          return {
            targetMs: t.targetMs,
            minMs: t.minMs,
            budgetShots: t.budgetShots,
            reason: t.reason,
            dwellMs: dwell,
            progressPct: t.targetMs > 0 ? Math.min(999, Math.round(dwell / t.targetMs * 100)) : null
          };
        })(),
        /** high-water ratchet: bank a gain, do not give it back */
        ratchet: (function () {
          try { return ratchetUpdate(); } catch (e) { return null; }
        })(),
        /** the mood-adaptive burst/pause currently in force */
        firePattern: S._firePattern || null,
        /** kill-rate-aware tier choice, and whether that tier is dead over the roll */
        tierChoice: (function () {
          try {
            var c2 = tierChoiceForRoll(walletCentsSnap());
            if (!c2 || !c2.pick) return null;
            var p2 = c2.pick;
            return {
              bet: p2.bet, killRate: p2.kr, expKills: p2.expKills,
              alive: (p2.expKills == null || p2.expKills >= DEAD_TIER_EXPECTED_KILLS),
              candidates: c2.all.map(function (x) {
                return { bet: x.bet, kr: x.kr, exp: x.expKills };
              })
            };
          } catch (eTc2) { return null; }
        })(),
        sessionStart_c: S.sessionStartBal != null ? +S.sessionStartBal : null,
        walletNet_c: sessionWalletNet(),
        paid_c: paid,
        spent_c: +S.spentSession || 0,
        net_c: paid - (+S.spentSession || 0),
        rtp: S.spentSession > 0 ? +(paid / S.spentSession).toFixed(3) : null,
        crisisFloor_c: crisisWalletFloor(),
        inCrisis: policyInCrisis(),
        inProbe: policyInProbe(),
        maxAfford: maxAffordableBet(),
        maxAuto: effectiveMaxAutoBet(),
        raiseCap: pilotAutoRaiseCap(),
        bossCap: stakeCapForBossFire(),
        burnBrake: pilotBurnBrake(),
        suggest: normBet(recommendedBet()),
        hold: walletSwingPilotHold(),
        payStarve: payingKillStats(40),
        calibration: (function () {
          var cal = adviceCalibration();
          return cal ? { n: cal.n, rate: Math.round(cal.rate * 1000) / 1000,
                         confBias: S._confCal ? S._confCal.bias : 0 } : null;
        })(),
        sessionLengthMs: S.remoteSessionLengthMs || null,
        progressBin: sessionProgressBin(),
        ruleBetCeiling: (function () {
          var rules = S.remotePatternRules || [];
          for (var i = 0; i < rules.length; i++) {
            if (rules[i] && rules[i].when && rules[i].when.bet_cents_lte != null) {
              return hubRuleBetCeiling(rules[i].when);
            }
          }
          return null;
        })(),
        stall: S._stall || null,
        lockSpend: Object.keys(S._pilotLockSpend || {}).length,
        holds: S._holds || null
      };
    },
    tableBetStatus: function () {
      var scope = tableScopeKey();
      var ledger = tableLedgerLoad()[scope] || null;
      var pay = {};
      for (var i = 0; i < BETS.length && i < 6; i++) {
        var pb = tierPaybackForBet(BETS[i]);
        if (pb !== null) pay[String(BETS[i])] = Math.round(pb * 1000) / 1000;
      }
      return {
        scope: scope,
        maxAutoBet: effectiveMaxAutoBet(),
        maxAutoBetSetting: maxAutoBetSetting(),
        currentBet: normBet(S.bet),
        raisePermitted5: betRaisePermitted(5),
        raisePermitted10: betRaisePermitted(10),
        tierPayback: pay,
        ledgerEpisodes: ledger ? ledger.episodes : 0,
        remoteBossHint: remoteTableHintForBoss()
      };
    },
  setPerf: function (o) {
    if (o.maxRings) MAX_RINGS = o.maxRings;
    if (o.pilotFrameMs) PILOT_FRAME_MS = Math.max(50, Math.min(250, +o.pilotFrameMs));
    if (o.ringHz) { RING_HZ = o.ringHz; RING_MS = Math.max(16, Math.floor(1000 / RING_HZ)); }
    if (o.observeRings !== undefined) OBSERVE_RINGS = !!o.observeRings;
    if (o.ringsOff !== undefined) w.__orionRingsOff = !!o.ringsOff;
    if (o.ringsOff) {
      /* Full stop: drop the rAF loop and hide every ring, so we can tell
         "rings are the problem" from "the coach is the problem" without a
         rebuild. setPerf({ringsOff:false}) restarts it. */
      try {
        if (S.rafId) { w.cancelAnimationFrame(S.rafId); S.rafId = 0; lastRingTick = 0; }
        ringTeardown();
      } catch (e) {}
    } else {
      try { if (S.started && !S.rafId) frame(); } catch (e) {}
    }
    return { maxRings: MAX_RINGS, ringHz: RING_HZ, pilotFrameMs: PILOT_FRAME_MS,
             observeRings: OBSERVE_RINGS, ringsOff: w.__orionRingsOff };
  },
    setUi: function (o) {
      if (o.minimal !== undefined) {
        UI_MINIMAL = !!o.minimal;
        if (UI_MINIMAL) uiHideClassic();
        else {
          var glowEl = d.getElementById(GLOW);
          if (glowEl) glowEl.style.display = 'none';
          try { ensure(); } catch (e) {}
        }
        if (S.started) {
          if (R) clearInterval(R);
          R = setInterval(paint, UI_MINIMAL ? 2200 : 1000);
          if (Wt) clearInterval(Wt);
          Wt = setInterval(function () { try { watch(); } catch (e) {} },
            UI_MINIMAL ? 1200 : 900);
        }
      }
      return { minimal: UI_MINIMAL };
    },
    probeFishFx: function () {
      var pr = collectFishFxProbe();
      pr.ringDiag = S.ringDiag || null;
      pr.aimLine = aimStatusLine(true);
      return pr;
    },
    aimStatus: function () {
      return { line: aimStatusLine(true), diag: S.ringDiag, verbose: !!hudUiLoad().aimVerbose };
    },

    setHud: function (o) {
      if (o.collapsed !== undefined) hudUiSave({ collapsed: !!o.collapsed });
      if (o.hidden !== undefined) hudUiSave({ hidden: !!o.hidden });
      if (o.resetPos) hudUiSave({ x: null, y: null });
      if (o.resetBetPos) betUiSave({ x: null, y: null });
      applyHudLayout(d.getElementById(HUD));
      applyBetLayout(d.getElementById(BET));
      return { hud: hudUiLoad(), bet: betUiLoad() };
    },
    replay: function (session) { return replaySession(session); },
    destroy: function () {
      if (R) clearInterval(R); if (W) clearInterval(W);
      if (Wt) clearInterval(Wt); if (Ws) clearInterval(Ws);
      if (Wh) clearInterval(Wh);
      if (Wa) clearInterval(Wa);
      if (S.rafId) { cancelAnimationFrame(S.rafId); S.rafId = 0; }
      S.started = false;
      [HUD, RING, BET, WARN, TICK, GLOW, '__orion_coach_tab'].forEach(function (id) {
        var e = d.getElementById(id); if (e) e.remove();
      });
      S.rings = {}; S.ringPos = {};
    }
  };

  /* ---- replay harness ---------------------------------------------------
     Feed a recorded session's checkpoints back through the CURRENT policy and
     return what the coach would have decided at each one. Exposed on
     __orionBoot.replay() so a runner can compare against what actually
     happened, instead of watching live and patching one bug at a time.

     Each step sets the wallet/session state the rules read, then evaluates the
     real functions - no reimplementation, so the harness cannot drift. */
  function replaySession(session) {
    if (!session || !session.length) return { steps: [], summary: null };
    /* Start balance must be the FIRST NON-ZERO sample, not sample 0.

       A visit always opens with a few warm-up ticks where the wallet panel has
       not drawn yet and S.balance reads 0 (the same glitch touchSessionStartBal
       waits 20 ticks for). Taking session[0] therefore latched the start at 0
       for every real visit, and ratchetUpdate() bails on !(+st > 0) - so replay
       reported gain 0 / gaveBack 0 on visits that had a genuine banked peak.

       Live case 2026-12-22 20:21: start latched 31,421c, peaked 40,421c
       (+9,000). Live fired giveback at 34,421c (67% of the gain gone); the
       replay of the same rows said "hold" at every step because it used the
       40,421c peak as the start. */
    var startBal = null;
    for (var si = 0; si < session.length; si++) {
      if (+session[si].balance > 0) { startBal = +session[si].balance; break; }
    }
    S.sessionStartBal = startBal;
    S.ratchetHigh = null;
    S.ratchetArmHigh = null;
    S._ratchetHighAt = 0;
    S._affordTier = null;
    S._psLatch = null;
    S._tierChoice = null;
    S._betWriteTier = null;
    S._betPrevTier = null;
    S._betWriteAt = 0;
    S._betChangeAt = 0;
    S._tierShotsAtEnter = 0;
    TIER.me = {};
    TIER.tbl = {};
    var steps = [];
    var prev = null;
    for (var i = 0; i < session.length; i++) {
      var c = session[i];
      S.balance = +c.balance || 0;
      S.balCredit = +c.balance || 0;
      S.balStore = 0;
      S.spentSession = +c.spent || 0;
      S.paidSession = +c.paid || 0;
      S.myShots = +c.shots || 0;
      S.kills = +c.kills || 0;
      S.bet = normBet(c.bet || 1);
      S.sinceKill = 0;
      /* the recorded per-tier ledger IS the accumulated TIER.me the live coach
         had at this instant - feeding it keeps payback rules on real data */
      if (c.tierMe) {
        for (var tk in c.tierMe) {
          if (!Object.prototype.hasOwnProperty.call(c.tierMe, tk)) continue;
          var tv = c.tierMe[tk] || {};
          TIER.me[tk] = { spent: +(tv.spent || 0), won: +(tv.won || 0),
                          shots: +(tv.shots || 0), kills: +(tv.kills || 0) };
        }
      }
      /* a stake change resets the flat-table observation clock, exactly as
         noteBetWrite() does live - without this the flat rule counts shots
         across every tier and fires too early */
      if (prev != null && prev.bet !== S.bet) S._tierShotsAtEnter = S.myShots;
      _paybackBaseline = null;
      var afford = null, early = null, gb = null, lrc = null, flat = null, rat = null, tc = null;
      try { afford = maxAffordableBet(); } catch (e1) {}
      try { early = earlySessionRead(); } catch (e2) {}
      try { lrc = lossRateCall(); } catch (e3) {}
      try { rat = ratchetUpdate(); } catch (e4) {}
      try { gb = givebackCall(); } catch (e5) {}
      try { flat = flatTableCall(); } catch (e6) {}
      try { tc = tierChoiceForRoll(walletCentsSnap()); } catch (e7) {}
      /* Take-profit must be evaluated here and ranked first, because that is the
         live order in the leave chain (takeProfitCall() outranks giveback). The
         replay originally jumped straight to giveback, so a visit the live coach
         would have exited at +100% was scored as a giveback/flat leave instead -
         the harness was predicting a policy that never shipped. */
      var tp = null;
      try { tp = takeProfitCall(); } catch (e9) {}
      var pace = 1;
      try { pace = paceBrake(); } catch (e8) {}
      var stepVerdict = (tp ? 'leave:take_profit'
              : (gb ? 'leave:giveback' : (lrc ? 'leave:loss_rate'
              : (early && early.ready && early.confident && early.kind === 'weak' ? 'leave:early_weak'
              : (flat ? 'leave:flat_table' : 'hold')))));
      /* the override must show up here too, or a replay would not predict what
         the live frame actually executes */
      var extBet = null, extFire = null, extExternal = false;
      if (policyOverrideActive()) {
        var oo = S._policyOverride;
        S._policyOverrideHits++;
        extExternal = true;
        if (oo.leave) stepVerdict = 'leave:' + (oo.mode || 'stop_loss');
        else if (oo.fire === false) { extFire = false; }
        else if (oo.fire === true) { extFire = true; }
        if (oo.bet != null) extBet = normBet(oo.bet);
        var olg = S._policyOverrideLog || (S._policyOverrideLog = []);
        olg.push({ t: Date.now(), bet: extBet, fire: extFire, leave: !!oo.leave,
                   mode: oo.mode, reason: oo.reason, replay: true });
        while (olg.length > 48) olg.shift();
      }
      steps.push({
        i: i,
        durMs: +c.durMs || 0,
        startBal: S.sessionStartBal,
        balance: S.balance,
        spent: S.spentSession,
        paid: S.paidSession,
        bet: extBet != null ? extBet : S.bet,
        shots: S.myShots,
        kills: S.kills,
        rtp: S.spentSession > 0 ? (S.paidSession / S.spentSession) : null,
        afford: afford,
        pace: pace,
        thin: rollIsThin(),
        atTier: S._tierShotsAtEnter != null ? (S.myShots - S._tierShotsAtEnter) : S.myShots,
        ratchet: rat ? { high: rat.high, armHigh: rat.armHigh, gain: rat.gain,
                         armGain: rat.armGain, displayGain: rat.displayGain,
                         gaveBack: rat.gaveBack, armed: rat.armed,
                         protect: rat.protect } : null,
        giveback: gb ? { pct: Math.round(gb.gaveBack / gb.gain * 100) } : null,
        lossRate: lrc ? { rtp: lrc.rtp } : null,
        flatCall: flat ? { atTier: flat.atTier, need: flat.need } : null,
        early: early ? { rtp: early.rtp, kind: early.kind, conf: early.confident,
                         ready: !!early.ready } : null,
        takeProfit: tp ? { pct: tp.pct, gain: tp.gain } : null,
        tierChoice: tc && tc.pick ? { bet: tc.pick.bet, kr: tc.pick.kr,
                                      exp: tc.pick.expKills } : null,
        external: extExternal || undefined,
        externalBet: extBet,
        fire: extFire,
        verdict: stepVerdict
      });
      prev = { bet: S.bet };
    }
    var first = session[0], last = session[session.length - 1];
    return {
      steps: steps,
      summary: {
        startBal: +first.balance || 0,
        endBal: +last.balance || 0,
        peakBal: Math.max.apply(null, session.map(function (x) { return +x.balance || 0; })),
        spent: +last.spent || 0,
        paid: +last.paid || 0,
        shots: +last.shots || 0,
        kills: +last.kills || 0,
        leaveSteps: steps.filter(function (s) { return s.verdict.indexOf('leave') === 0; }),
        givebackSteps: steps.filter(function (s) { return s.giveback; }),
        protectSteps: steps.filter(function (s) { return s.ratchet && s.ratchet.protect; })
      }
    };
  }
  function gameReady() {
    try { return !!(w.cc && w.cc.director); } catch (e) { return false; }
  }
  /* The hall shell is play.orionstars.vip/hot_play/<brand>/index.html and it
     opens the actual game inside #frmDialog as an IFRAME. Injecting into the
     top document therefore sees no `cc` and the overlay never draws. Climb into
     whatever same-origin child frame actually owns the Cocos runtime. */
  function findGameWinIn(win, doc, depth) {
    if (!win || depth > 8) return null;
    try {
      if (win.cc && win.cc.director) return win;
    } catch (e0) {}
    var iframes = [];
    try {
      if (doc && doc.getElementsByTagName) iframes = doc.getElementsByTagName('iframe');
    } catch (e1) { iframes = []; }
    for (var fi = 0; fi < iframes.length && fi < 14; fi++) {
      var cw = null;
      try { cw = iframes[fi].contentWindow; } catch (e2) { continue; }
      if (!cw) continue;
      var hit = findGameWinIn(cw, cw.document, depth + 1);
      if (hit) return hit;
    }
    try {
      if (win.frames) {
        for (var k = 0; k < win.frames.length && k < 14; k++) {
          var fw = win.frames[k];
          if (!fw || fw === win) continue;
          var hit2 = findGameWinIn(fw, fw.document, depth + 1);
          if (hit2) return hit2;
        }
      }
    } catch (e3) {}
    return null;
  }

  function findGameWin() {
    try {
      if (w.cc && w.cc.director) return w;
    } catch (e) {}
    var root = null;
    try { root = window.top || window; } catch (eT) { root = window; }
    return findGameWinIn(root, root.document, 0);
  }

  function bindGameWin() {
    var gw = findGameWin();
    if (!gw) return null;
    if (gw !== w) w = gw;
    d = SHELL_D;
    return gw;
  }

  function bootGame() {
    if (!coachHeavyHooksAllowed()) return 'defer-hooks';
    var gw = bindGameWin();
    wrapWS(); start(); paint();
    return 'booted v9.7' + (gw && gw !== window ? ' (iframe)' : '');
  }
  var _reliefKickAt = 0;
  w.__orionBoot.kick = function () {
    var tKick = Date.now();
    if (tKick - _reliefKickAt > 120000) {
      _reliefKickAt = tKick;
      try { coachStorageRelief(false); } catch (eSr) {}
    }
    try { bindGameWin(); } catch (eBg) {}
    try { coachTouchPassThrough(); } catch (eTp) {}
    if (!coachMasterOn()) return 'coach-paused-pill';
    if (!coachHeavyHooksAllowed()) {
      try {
        bindGameWin();
        tableSceneTick();
        if (tableInGame() || panels()) ensureCoachRuntime();
        if (!S.started) ensure();
        paint();
      } catch (eDef) {}
      try { coachResumeRuntime(); } catch (eDef2) {}
      return 'defer-until-seated';
    }
    try { tableSceneTick(); } catch (eTs) {}
    hookJsonParse();
    patchWsProto();
    wrapWS();
    if (!S.started) {
      try { start(); ensure(); paint(); } catch (ePre) {}
    } else {
      try { ensure(); paint(); } catch (ePre2) {}
    }
  };
  /* Ledger wiring at load time: even before Cocos appears, checkpoints queued by
     hubSync() must be flushed and a hidden page must be able to write a final. */
  try { coachStorageRelief(true); } catch (eSR0) {}
  try { coachApplySettings(coachSettingsLoad()); } catch (eSet0) {}
  try { bindGameWin(); } catch (eBg0) {}
  if (coachMasterOn() && coachHeavyHooksAllowed()) {
    try { hubWire(); } catch (eHW) {}
    return (bindGameWin() ? bootGame() : 'coach-wait-cocos');
  }
  if (coachMasterOn()) {
    try {
      bindGameWin();
      if (findGameWin() || panels()) ensureCoachRuntime();
      ensure();
      paint();
      hubWire();
    } catch (eLight) {}
    try {
      var tab1 = coachRestoreTab();
      if (tab1 && (findGameWin() || fishTableWebActive())) tab1.style.display = 'none';
    } catch (eTab1) {}
    return 'coach-light-hud';
  }
  coachPauseRuntime();
  try {
    var tab0 = coachRestoreTab();
    tab0.style.display = 'block';
    tab0.textContent = 'Coach off';
    tab0.title = 'Tap to turn coach on';
    tab0.onclick = function () { coachSetMaster(true); };
  } catch (eTab) {}
  return 'coach-light';
})();


