/* 送達時間、到達時間、紅綠燈、不能走的路。全部用假資料 */
const { test } = require('node:test'), assert = require('node:assert/strict'), path = require('path');
const { load, city, parcels, rng32 } = require('./sim.js');
const DIR = path.join(__dirname, '..', 'js');
const key = s => s.address;
const same = (a, b) => assert.equal(JSON.stringify(a), JSON.stringify(b));

test('時間寫法：看不懂就當作沒填，不亂猜', () => {
  const X = load(DIR);
  same(X.makeWin('16:30', ''), { a: 990, b: null });
  same(X.makeWin('', '15:30'), { a: null, b: 930 });
  same(X.makeWin('14:00', '16:00'), { a: 840, b: 960 });
  ['', '下午', '25:00', '12:75'].forEach(t => assert.equal(X.makeWin(t, ''), null));
  assert.equal(X.makeWin('16:00', '14:00'), null);
  assert.equal(X.makeWin('00:00', '24:00'), null);
  assert.equal(X.winText({ a: 990, b: null }), '16:30 後');
  assert.equal(X.winText({ a: 840, b: 960 }), '14:00–16:00');
  same(X.doorWin([{ win: { a: 600, b: null } }, {}, { win: { a: 660, b: 900 } }]), { a: 660, b: 900 });
});

test('到達時間：停留、等待、遲到都算進去', () => {
  const X = load(DIR);
  const r = X.runTimes(870, [{ ride: 15 }, { ride: 1, win: { a: null, b: 880 } }, { ride: 5, win: { a: 990, b: null } }], 12, 3);
  assert.deepEqual(r.list.map(x => X.hm(x.at)), ['14:45', '14:49', '14:57']);
  assert.equal(r.list[1].late, 9);
  assert.equal(r.list[2].wait, 93);
  assert.equal(X.hm(r.back), '16:45');
  assert.equal(X.hm(X.runTimes(870, [{ ride: 15 }], 0, 3, 900).list[0].at), '15:00');   // 不顯示過去的時間
});

test('晚點出發：等待歸零，而且不害別站遲到', () => {
  const X = load(DIR);
  const d = [{ ride: 15 }, { ride: 57, win: { a: 990, b: null } }];
  const x = X.delayFor(870, d, 15, 3);
  assert.equal(X.hm(x.depart), '15:15'); assert.equal(x.wait, 0); assert.equal(X.hm(x.back), '16:48');
  const y = X.delayFor(870, [{ ride: 15, win: { a: null, b: 900 } }, d[1]], 15, 3);
  assert.equal(X.hm(y.depart), '14:45'); assert.equal(y.wait, 30);
  assert.equal(X.delayFor(870, [{ ride: 5 }], 5, 3), null);
});

const shop = (X, road, no, east, win) => {
  const a = '測試市測試區' + road + no + '號';
  return { address: a, parsed: X.parseAddr(a), lat: 24 + (road === '甲街' ? 0 : 0.004), lng: 121 + east / 101700, win: win || null };
};
const opt = (X, t0) => ({ start: { lat: 24, lng: 120.999 }, end: { lat: 24, lng: 120.999 }, t0, stay: 3, leg: X.guessLeg, key });

test('太早到的那件拆出來晚點送，同一條路的其他件不拆', () => {
  const X = load(DIR);
  const a = [1, 3, 5, 7].map((n, i) => shop(X, '甲街', n, i * 40, n === 5 ? { a: 990, b: null } : null));
  const b = [2, 4, 6, 8].map((n, i) => shop(X, '乙街', n, 150 - i * 40));
  const r = X.fitWindows(a.concat(b), opt(X, 870));
  assert.equal(r.length, 8);
  assert.equal(r[7], a[2]);
  same([...r.slice(0, 3)].map(s => s.parsed.no), [1, 3, 7]);
});

test('有標時間但本來就來得及的，不拆開', () => {
  const X = load(DIR);
  const a = [1, 3, 5, 7].map((n, i) => shop(X, '甲街', n, i * 40, n === 3 ? { a: null, b: 1000 } : n === 5 ? { a: 990, b: null } : null));
  const r = X.fitWindows(a.concat([2, 4].map((n, i) => shop(X, '乙街', n, 150 - i * 40))), opt(X, 870));
  same([...r].map(s => s.parsed.no), [1, 3, 7, 2, 4, 5]);
});

test('來不及的往前移；沒有標時間就完全不動', () => {
  const X = load(DIR);
  const a = Array.from({ length: 12 }, (_, i) => shop(X, '甲街', i * 2 + 1, i * 30));
  const b = [2, 4, 6].map((n, i) => shop(X, '乙街', n, 300 - i * 40, n === 4 ? { a: null, b: 890 } : null));
  const r = X.fitWindows(a.concat(b), opt(X, 870));
  assert.ok(r.indexOf(b[1]) <= 3, '乙街4號要在前面，現在第 ' + (r.indexOf(b[1]) + 1));
  b[1].win = null;
  const q = a.concat(b); assert.deepEqual(X.fitWindows(q, opt(X, 870)), q);
});

test('模擬街道 80 組：不掉件、不重複，總成本不比原本差', async () => {
  const X = load(DIR); let w0 = 0, w1 = 0, l0 = 0, l1 = 0, slow = 0;
  for (let k = 1; k <= 80; k++) {
    const r = rng32(900 + k), c = city(r), o = c.point('h0', 300), ps = parcels(X, c, r, 12, 6);
    ps.forEach(s => { const x = r(); s.win = x < 0.12 ? { a: 930 + Math.floor(r() * 8) * 15, b: null } : x < 0.2 ? { a: null, b: 900 + Math.floor(r() * 6) * 15 } : null; });
    const meas = async (A, B) => A.map(a => B.map(b => { const m = c.drive(a, b); return isFinite(m) ? { m, s: m / 5 } : null; }));
    const p = await X.planDriving(o, ps, 'asc', meas, 2000);
    const op = { start: o, end: o, t0: 870, stay: 3, leg: p.leg, key }, t = Date.now();
    const q = X.fitWindows(p.ordered, op); slow = Math.max(slow, Date.now() - t);
    assert.equal(new Set(q).size, ps.length); assert.equal(q.length, ps.length);
    const score = seq => { let at = o, tm = 870, w = 0, l = 0; seq.forEach((s, i) => { tm += c.drive(at, s) / 5 / 60; const W = s.win || {};
      if (W.b != null && tm > W.b) l += tm - W.b; if (W.a != null && tm < W.a) { w += W.a - tm; tm = W.a; }
      if (!i || key(seq[i - 1]) !== key(s)) tm += 3; at = s; }); return [w, l]; };
    const x = score(p.ordered), y = score(q); w0 += x[0]; w1 += y[0]; l0 += x[1]; l1 += y[1];
  }
  console.log('等待 ' + Math.round(w0) + ' → ' + Math.round(w1) + ' 分，遲到 ' + Math.round(l0) + ' → ' + Math.round(l1) + ' 分，最慢 ' + slow + ' 毫秒');
  assert.ok(w1 < w0 * 0.6 && l1 <= l0);
});

const line = (...p) => p.map(([x, y]) => ({ lat: 24 + y / 110540, lng: 121 + x / (111320 * Math.cos(24 * Math.PI / 180)) }));
const pt = (x, y) => { const p = line([x, y])[0]; return [p.lat, p.lng]; };

test('紅綠燈：在路上的才算，同一個大路口只算一個', () => {
  const X = load(DIR), road = line([0, 0], [300, 0], [300, 300]);
  const sig = [pt(100, 5), pt(120, -8), pt(300, 150), pt(150, 60), pt(-200, 0)];
  same([...X.signalsOn(road, sig)], [0, 2]);
  same([...X.signalsOn(road, null)], []);
});

test('不能走的路：分方向；挑走法時避開，並給導航途經點', () => {
  const X = load(DIR), up = line([0, 0], [0, 300]), down = up.slice().reverse(), side = line([0, 0], [120, 0], [120, 300], [0, 300]);
  const b = { ...line([0, 150])[0], brg: 0 };
  assert.ok(X.hitsBlock(up, b)); assert.ok(!X.hitsBlock(down, b)); assert.ok(X.hitsBlock(down, { ...b, both: true }));
  assert.ok(!X.hitsBlock(line([-100, 150], [100, 150]), b), '只是橫越過去不算');
  const list = [{ path: up, min: 1 }, { path: side, min: 1.6 }];
  assert.equal(X.pickRoute(list, null, []).i, 0);
  assert.equal(X.pickRoute(list, null, [b]).i, 1);
  assert.equal(X.pickRoute(list, [pt(0, 60), pt(0, 140), pt(0, 220)], []).i, 1);
  const v = X.viaPoint(side, up); assert.ok(v && v.lng > 121.001);
  assert.equal(X.viaPoint(up, up), null);
  assert.equal(X.dirName(0), '北'); assert.equal(X.dirName(225), '西南');
  assert.match(X.navToUrl({ lat: 24, lng: 121 }, 'TWO_WHEELER', v), /waypoints=24\.\d{6},121\.\d{6}$/);
});

test('多問走法的請求：不帶中途點、不用會跳級的選項、每天有上限', async () => {
  const X = load(DIR), seen = [];
  X.ctx.window.google = X.ctx.google = { maps: { importLibrary: async () => ({ Route: { computeRoutes: async q => { seen.push(q);
    return { routes: [{ path: [{ lat: 24, lng: 121 }, { lat: 24.01, lng: 121 }], distanceMeters: 900, durationMillis: 60000, description: '甲街' }] }; } } }) } };
  const r = await X.routeChoices({ lat: 24, lng: 121 }, { lat: 24.01, lng: 121 });
  assert.equal(r[0].name, '甲街'); assert.equal(r[0].min, 1);
  assert.equal(seen[0].computeAlternativeRoutes, true);
  ['intermediates', 'routingPreference', 'departureTime', 'extraComputations'].forEach(k => assert.ok(!(k in seen[0]), k));
  assert.equal(seen[0].travelMode, 'DRIVING');
  for (let i = 0; i < 199; i++) X.Store.addAltUse();
  await assert.rejects(X.routeChoices({ lat: 24, lng: 121 }, { lat: 24, lng: 121 }));
});
