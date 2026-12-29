/* 模擬街道：棋盤狀路網＋單行道＋一條要繞路才過得去的鐵路。
   這裡的距離都是自己造的，用來檢查排法對不對，不代表真實道路。 */
const fs = require('fs'), path = require('path'), vm = require('vm');

function load(dir) {
  const mem = {};
  const ctx = {
    console, setTimeout, clearTimeout,
    localStorage: { getItem: k => (k in mem ? mem[k] : null), setItem: (k, v) => { mem[k] = String(v); },
                    removeItem: k => { delete mem[k]; } },
    navigator: { onLine: true }, window: {}
  };
  vm.createContext(ctx);
  const src = ['core.js', 'time.js', 'api.js'].map(f => fs.readFileSync(path.join(dir, f), 'utf8')).join('\n');
  const names = ['Store', 'parseAddr', 'haversine', 'planHybrid', 'planDriving', 'planStraight', 'orderRoads',
                 'measureMatrix', 'geocode', 'routeSegment', 'routeChoices', 'fitWindows', 'runTimes', 'delayFor', 'makeWin', 'winText',
                 'doorWin', 'signalsOn', 'hitsBlock', 'pickRoute', 'viaPoint', 'guessLeg', 'dirName', 'toMin', 'hm', 'navToUrl'];
  // 新舊兩版的函式不完全一樣，沒有的就留 null（比較新舊版時會用到）
  vm.runInContext(src + '\n;globalThis.X={' + names.map(n => n + ':typeof ' + n + '==="undefined"?null:' + n).join(',') + '}', ctx);
  ctx.X.mem = mem; ctx.X.ctx = ctx;
  return ctx.X;
}

const LAT0 = 24, LNG0 = 121, M_LAT = 1 / 111195, M_LNG = 1 / (111195 * Math.cos(LAT0 * Math.PI / 180));
const CN = ['一','二','三','四','五','六','七','八','九'];

/* nx 條直街、ny 條橫路；oneway=單行道比例；rail=第幾條橫路上方是鐵路（只有兩個路口能過） */
function city(rng, { nx = 9, ny = 8, bx = 110, by = 90, oneway = 0.4, rail = true } = {}) {
  const N = nx * ny, id = (x, y) => y * nx + x;
  const D = Array.from({ length: N }, (_, i) => Array.from({ length: N }, (_, j) => (i === j ? 0 : Infinity)));
  const dir = {};                                   // 'h3' / 'v2' → 0 雙向、1 順向、-1 逆向
  const pick = () => (rng() < oneway ? (rng() < 0.5 ? 1 : -1) : 0);
  for (let y = 0; y < ny; y++) dir['h' + y] = pick();
  for (let x = 0; x < nx; x++) dir['v' + x] = pick();
  // 外圈都是雙向，確保每個點都到得了
  dir.h0 = dir['h' + (ny - 1)] = dir.v0 = dir['v' + (nx - 1)] = 0;
  const railY = rail ? Math.floor(ny / 2) - 1 : -9, cross = [1, nx - 2];
  if (rail) cross.forEach(x => { dir['v' + x] = 0; });
  const link = (a, b, len, d) => { if (d >= 0) D[a][b] = len; if (d <= 0) D[b][a] = len; };
  const cut = (x, y) => y === railY && !cross.includes(x) && x !== 0 && x !== nx - 1;
  for (let y = 0; y < ny; y++) for (let x = 0; x < nx; x++) {
    if (x + 1 < nx) link(id(x, y), id(x + 1, y), bx, dir['h' + y]);
    if (y + 1 < ny && !cut(x, y)) link(id(x, y), id(x, y + 1), by, dir['v' + x]);
  }
  for (let k = 0; k < N; k++) for (let i = 0; i < N; i++) for (let j = 0; j < N; j++)
    if (D[i][k] + D[k][j] < D[i][j]) D[i][j] = D[i][k] + D[k][j];

  const point = (road, t) => {                      // t：從路頭起算幾公尺
    const h = road[0] === 'h', k = +road.slice(1);
    const x = h ? t : k * bx, y = h ? k * by : t;
    return { road, t, lat: LAT0 + y * M_LAT, lng: LNG0 + x * M_LNG };
  };
  const ends = p => {
    const h = p.road[0] === 'h', k = +p.road.slice(1), step = h ? bx : by;
    const i = Math.min(Math.floor(p.t / step), (h ? nx : ny) - 2);
    const a = h ? id(i, k) : id(k, i), b = h ? id(i + 1, k) : id(k, i + 1);
    return { a, b, i, da: p.t - i * step, db: (i + 1) * step - p.t, d: dir[p.road] };
  };
  const drive = (p, q) => {
    const e = ends(p), f = ends(q);
    let best = Infinity;
    if (p.road === q.road && e.i === f.i) {
      if (q.t >= p.t && e.d >= 0) best = q.t - p.t;
      if (q.t <= p.t && e.d <= 0) best = Math.min(best, p.t - q.t);
    }
    const outs = [], ins = [];
    if (e.d >= 0) outs.push([e.b, e.db]); if (e.d <= 0) outs.push([e.a, e.da]);
    if (f.d >= 0) ins.push([f.a, f.da]);  if (f.d <= 0) ins.push([f.b, f.db]);
    outs.forEach(o => ins.forEach(n => { best = Math.min(best, o[1] + D[o[0]][n[0]] + n[1]); }));
    return best;
  };
  const len = r => (r[0] === 'h' ? (nx - 1) * bx : (ny - 1) * by);
  return { dir, point, drive, len, cut: (r, t) => false, railY, by,
           roads: Object.keys(dir), nx, ny };
}

/* 自編地址：路名是編的，門牌每 10 公尺一號 */
function parcels(X, c, rng, nRoads, perRoad) {
  const roads = c.roads.slice().sort(() => rng() - 0.5).slice(0, nRoads);
  const out = [];
  roads.forEach(r => {
    const k = +r.slice(1), name = (r[0] === 'h' ? '測試橫' : '測試直') + CN[k] + '路';
    const n = 1 + Math.floor(rng() * perRoad);
    // 直街過鐵路會斷開，同一條路只放在鐵路同一側
    const L = c.len(r), split = r[0] === 'v' && c.railY > 0 ? (c.railY + 0.5) * c.by : 0;
    const lo = split && rng() < 0.5 ? split + c.by : 0, hi = split && !lo ? split - c.by : L;
    for (let i = 0; i < n; i++) {
      const t = Math.round((lo + rng() * (hi - lo)) / 10) * 10, no = Math.max(1, Math.round(t / 10) * 2 - (rng() < 0.5 ? 1 : 0));
      const addr = '臺北市測試區' + name + no + '號';
      const p = c.point(r, Math.min(t, L));
      out.push({ id: 's' + out.length, address: addr, parsed: X.parseAddr(addr), lat: p.lat, lng: p.lng, road: p.road, t: p.t });
    }
  });
  return out;
}

const total = (c, o, seq) => {
  let m = 0, at = o;
  seq.forEach(s => { m += c.drive(at, s); at = s; });
  return m + c.drive(at, o);
};
function rng32(a) { return () => { a |= 0; a = a + 0x6D2B79F5 | 0; let t = Math.imul(a ^ a >>> 15, 1 | a);
  t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; }; }

module.exports = { load, city, parcels, total, rng32 };
