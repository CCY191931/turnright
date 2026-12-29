/* =========================================================
 * time.js — 送達時間、到達時間、紅綠燈、不能走的路
 *
 * 這裡只有計算，不碰畫面也不連網路，所以可以單獨測試。
 * 時間一律用「今天的第幾分鐘」表示，例如 14:30 是 870。
 * ======================================================= */

/* ---------------------------------------------------------
 * 時間的寫法
 * ------------------------------------------------------- */
function hm(min) {
  const m = ((Math.round(min) % 1440) + 1440) % 1440;
  return pad2(Math.floor(m / 60)) + ':' + pad2(m % 60);
}

/** '16:30' → 990；看不懂就回 null，不要猜 */
function toMin(txt) {
  const m = /^\s*(\d{1,2})[:：](\d{2})\s*$/.exec(String(txt == null ? '' : txt));
  if (!m || +m[1] > 24 || +m[2] > 59 || (+m[1] === 24 && +m[2] > 0)) return null;
  return +m[1] * 60 + +m[2];
}

function minOf(ts) { const d = new Date(ts); return d.getHours() * 60 + d.getMinutes() + d.getSeconds() / 60; }
function nowMin() { return minOf(Date.now()); }
function up5(m) { return Math.ceil(m / 5 - 1e-9) * 5; }

/* 送達時間：a＝幾點後才能收，b＝幾點前要送到。兩個都沒有就是不限（null）。 */
function makeWin(from, to) {
  let a = toMin(from), b = toMin(to);
  if (a === 0) a = null;                  // 0 點後、24 點前等於沒有限制
  if (b === 1440) b = null;
  if (a == null && b == null) return null;
  if (a != null && b != null && a >= b) return null;
  return { a: a, b: b };
}

function winText(w) {
  if (!w) return '';
  if (w.a != null && w.b != null) return hm(w.a) + '–' + hm(w.b);
  return w.a != null ? hm(w.a) + ' 後' : hm(w.b) + ' 前';
}

/** 同一戶好幾件：一次送完，所以取大家都能收的時間；兜不起來就以「幾點後」為準 */
function doorWin(items) {
  let a = null, b = null;
  items.forEach(s => {
    if (!s.win) return;
    if (s.win.a != null) a = a == null ? s.win.a : Math.max(a, s.win.a);
    if (s.win.b != null) b = b == null ? s.win.b : Math.min(b, s.win.b);
  });
  if (a != null && b != null && a >= b) b = null;
  return a == null && b == null ? null : { a: a, b: b };
}

/* ---------------------------------------------------------
 * 到達時間
 *
 * doors：[{ win, ride }]，ride 是從上一站騎過來幾分鐘。
 * 早到就等到可以收的時間；每站停 stay 分鐘再出發。
 * floor：第一站最早也只能是「現在」，免得顯示已經過去的時間。
 * ------------------------------------------------------- */
function runTimes(t0, doors, back, stay, floor) {
  let t = t0;
  const list = doors.map((d, i) => {
    let at = t + d.ride;
    if (i === 0 && floor != null) at = Math.max(at, floor);
    const w = d.win || {};
    const wait = w.a != null ? Math.max(0, w.a - at) : 0;
    const late = w.b != null ? Math.max(0, at - w.b) : 0;
    t = at + wait + stay;
    return { at: at, wait: wait, late: late };
  });
  return { list: list, back: t + back };
}

/**
 * 晚幾分鐘出發，路上就不用等。
 * 不能因此害別站遲到；做不到完全不用等，就給不遲到的前提下最晚的時間。
 */
function delayFor(t0, doors, back, stay) {
  const sum = (r, k) => r.list.reduce((s, x) => s + x[k], 0);
  const base = runTimes(t0, doors, back, stay);
  if (sum(base, 'wait') < 1) return null;
  let best = null;
  for (let d = 5 - (t0 % 5 || 0); d <= 720; d += 5) {        // 出發時間湊成整 5 分
    const r = runTimes(t0 + d, doors, back, stay);
    if (sum(r, 'late') > sum(base, 'late') + 0.5) break;
    if (!best || sum(r, 'wait') < best.wait - 0.5) best = { depart: t0 + d, wait: sum(r, 'wait'), back: r.back };
    if (sum(r, 'wait') < 1) break;
  }
  return best;
}

/* ---------------------------------------------------------
 * 排順序時把送達時間算進去
 *
 * 先照原本的方法排（同一條路一起送、總距離最短），
 * 再看有標時間的那幾站：太早到就晚點繞回來，來不及就提前。
 * 沒有標時間的站不拆開，同一條路還是一次送完。
 * ------------------------------------------------------- */
const WAIT_M = 300;        // 現場多等 1 分鐘，等於多騎 300 公尺（時速約 18 公里）
const LATE_M = 3000;       // 遲到 1 分鐘比多騎 3 公里還糟

/** 沒量過的兩點之間，用直線距離粗估 */
function guessLeg(a, b) {
  const m = haversine(a, b) * 1400;
  return { m: m, s: m < 1 ? 0 : m / 5 + 10 };
}

/**
 * opt：{ start, end, t0, stay, leg(a,b)→{m,s}, key(stop)→同一戶的代號 }
 */
function fitWindows(ordered, opt) {
  if (!ordered.some(s => s.win)) return ordered.slice();
  let seq = [];
  ordered.forEach(s => {
    const k = opt.key(s), last = seq[seq.length - 1];
    if (last && last.key === k) last.items.push(s);
    else seq.push({ key: k, items: [s], p: s, road: s.parsed.groupKey, no: s.parsed.no || 0 });
  });
  seq.forEach(d => { d.win = doorWin(d.items); });

  const memo = new Map();
  let ids = 0;
  const id = p => { if (!memo.has(p)) memo.set(p, ids++); return memo.get(p); };
  const legs = new Map();
  const leg = (a, b) => {
    const k = id(a) * 4096 + id(b);
    let v = legs.get(k);
    if (!v) legs.set(k, v = opt.leg(a, b));
    return v;
  };
  const cost = (q, hurt) => {                 // hurt：順便記下哪幾站要等或會遲到
    let at = opt.start, t = opt.t0, c = 0;
    q.forEach(d => {
      const l = leg(at, d.p);
      c += l.m + l.s * M_PER_SEC;
      t += l.s / 60;
      if (d.win && d.win.b != null && t > d.win.b) { c += (t - d.win.b) * LATE_M; if (hurt) hurt.add(d); }
      if (d.win && d.win.a != null && t < d.win.a) { c += (d.win.a - t) * WAIT_M; t = d.win.a; if (hurt) hurt.add(d); }
      t += opt.stay;
      at = d.p;
    });
    const l = leg(at, opt.end);
    return c + l.m + l.s * M_PER_SEC;
  };

  // 可以放進去的位置：路和路之間，或自己那條路上照門牌該在的地方
  const okGap = (q, g, block) => {
    const a = q[g - 1], b = q[g];
    if (!a || !b || a.road !== b.road) return true;
    if (block.length > 1 || a.road !== block[0].road) return false;
    const n = block[0].no;
    return (a.no <= n && n <= b.no) || (a.no >= n && n >= b.no);
  };

  let cur = cost(seq);
  for (let round = 0; round < 80; round++) {
    let best = cur - 1, next = null;
    const hurt = new Set();
    cost(seq, hurt);
    seq.forEach((d, i) => {
      if (!hurt.has(d)) return;            // 時間剛好的不要動，才不會白白把同一條路拆開
      let lo = i, hi = i;
      while (lo > 0 && seq[lo - 1].road === d.road) lo--;
      while (hi < seq.length - 1 && seq[hi + 1].road === d.road) hi++;
      [[i, i], [lo, hi]].forEach(([x, y], n) => {
        if (n && lo === hi) return;
        const block = seq.slice(x, y + 1), rest = seq.slice(0, x).concat(seq.slice(y + 1));
        for (let g = 0; g <= rest.length; g++) {
          if (g === x || !okGap(rest, g, block)) continue;
          const q = rest.slice(0, g).concat(block, rest.slice(g)), c = cost(q);
          if (c < best) { best = c; next = q; }
        }
      });
    });
    if (!next) break;
    seq = next; cur = best;
  }
  return [].concat(...seq.map(d => d.items));
}

/* ---------------------------------------------------------
 * 路線上的點、方向、距離（小範圍，用平面算就夠準）
 * ------------------------------------------------------- */
function flat_(lat) { return { x: 111320 * Math.cos(lat * Math.PI / 180), y: 110540 }; }

/** 點到路線的最短距離（公尺），以及在哪一小段、那一段朝哪個方向 */
function nearPath(path, p) {
  const k = flat_(p.lat);
  let best = { d: Infinity, j: -1, brg: null, at: 0 }, run = 0;
  for (let j = 0; j < path.length - 1; j++) {
    const ax = (path[j].lng - p.lng) * k.x, ay = (path[j].lat - p.lat) * k.y;
    const dx = (path[j + 1].lng - path[j].lng) * k.x, dy = (path[j + 1].lat - path[j].lat) * k.y;
    const len = Math.hypot(dx, dy);
    const t = len ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / (len * len))) : 0;
    const d = Math.hypot(ax + dx * t, ay + dy * t);
    if (d < best.d && len > 0) best = { d: d, j: j, brg: (Math.atan2(dx, dy) * 180 / Math.PI + 360) % 360, at: run + len * t };
    run += len;
  }
  return best;
}

const DIR8 = ['北', '東北', '東', '東南', '南', '西南', '西', '西北'];
function dirName(brg) { return DIR8[Math.round(brg / 45) % 8]; }
function turnGap(a, b) { const d = Math.abs(a - b) % 360; return d > 180 ? 360 - d : d; }

/* ---------------------------------------------------------
 * 紅綠燈：路線經過幾個
 *
 * 資料來源：臺北市交通管制工程處「臺北市號誌位置」，政府資料開放授權條款第 1 版。
 * 大路口可能有好幾筆，靠得很近的算同一個。
 * ------------------------------------------------------- */
const SIG_NEAR_M = 18, SIG_SAME_M = 35;

/** sig：[[lat, lng], …]；回傳路線會經過的那幾個，照先後排 */
function signalsOn(path, sig) {
  if (!sig || !sig.length || path.length < 2) return [];
  let n = -90, s = 90, e = -180, w = 180;
  path.forEach(p => { n = Math.max(n, p.lat); s = Math.min(s, p.lat); e = Math.max(e, p.lng); w = Math.min(w, p.lng); });
  const m = 0.0003, hit = [];
  sig.forEach((g, i) => {
    if (g[0] > n + m || g[0] < s - m || g[1] > e + m || g[1] < w - m) return;
    const r = nearPath(path, { lat: g[0], lng: g[1] });
    if (r.d <= SIG_NEAR_M) hit.push({ i: i, at: r.at });
  });
  hit.sort((a, b) => a.at - b.at);
  return hit.filter((h, k) => !k || h.at - hit[k - 1].at > SIG_SAME_M).map(h => h.i);
}

/* ---------------------------------------------------------
 * 「這條不能走」：他在地圖上長按標的
 * { lat, lng, brg, both, day }；brg 是不能走的方向，both 是兩個方向都不行，
 * day 有值就是只有那一天。
 * ------------------------------------------------------- */
const BLOCK_NEAR_M = 14;

function hitsBlock(path, b) {
  if (path.length < 2) return false;
  const r = nearPath(path, b);
  if (r.d > BLOCK_NEAR_M) return false;
  if (b.brg == null) return true;
  const g = turnGap(r.brg, b.brg);
  return g < 50 || (!!b.both && g > 130);
}

/** 好幾種走法裡挑一種：不能走的先排除，再比「行車時間＋紅綠燈」 */
const LIGHT_MIN = 0.4;      // 只用來比較走法，不會加進到達時間
function pickRoute(list, sig, blocks) {
  const a = list.map((r, i) => {
    const lights = signalsOn(r.path, sig).length;
    const bad = (blocks || []).some(b => hitsBlock(r.path, b));
    return { i: i, r: r, lights: lights, bad: bad, score: r.min + lights * LIGHT_MIN + (bad ? 1000 : 0) };
  });
  // 差不到 0.2 分鐘就用 Google 排最前面的，免得換來換去
  let best = a[0];
  a.forEach(x => { if (x.score < best.score - 0.2) best = x; });
  return best;
}

/** 走法和原本不同的地方，取離原本最遠的一點，給導航當途經點 */
function viaPoint(path, base) {
  let best = null, far = 25;
  path.forEach(p => { const d = nearPath(base, p).d; if (d > far) { far = d; best = p; } });
  return best;
}
