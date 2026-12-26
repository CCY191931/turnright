/* node --test test/   （不需要金鑰、不連網路） */
const test = require('node:test'), assert = require('node:assert');
const path = require('path');
const { load, city, parcels, total, rng32 } = require('./sim');
const DIR = path.join(__dirname, '..', 'js');

const measureOf = (c, log) => async (os, ds) => {
  if (log) log.n += os.length * ds.length;
  return os.map(a => ds.map(b => { const m = c.drive(a, b); return isFinite(m) ? { m, s: m / 6 } : null; }));
};
const ids = a => a.map(s => s.id).sort().join();

test('每件都排進去、同一條路不拆開、筆數不超過上限', async () => {
  const X = load(DIR);
  for (let k = 1; k <= 40; k++) {
    const r = rng32(k), c = city(r), o = c.point('h0', 300), ps = parcels(X, c, r, 1 + k % 16, 8), log = { n: 0 };
    const p = await X.planDriving(o, ps, ['asc', 'oddfirst', 'loop'][k % 3], measureOf(c, log), 1000);
    assert.equal(ids(p.ordered), ids(ps));
    const runs = p.ordered.filter((s, i, a) => !i || a[i - 1].parsed.groupKey !== s.parsed.groupKey).length;
    assert.equal(runs, new Set(ps.map(s => s.parsed.groupKey)).size);
    assert.ok(log.n <= 1000, '用了 ' + log.n);
    assert.equal(p.basis, 'road');
  }
});

test('單行道判斷正確，而且只順著走', async () => {
  const X = load(DIR); let n = 0;
  for (let k = 1; k <= 60; k++) {
    const r = rng32(100 + k), c = city(r), o = c.point('h0', 300), ps = parcels(X, c, r, 12, 8);
    const p = await X.planDriving(o, ps, ['asc', 'oddfirst', 'loop'][k % 3], measureOf(c), 1000);
    const by = {};
    p.ordered.forEach(s => (by[s.parsed.groupKey] = by[s.parsed.groupKey] || []).push(s));
    Object.keys(by).forEach(g => {
      const a = by[g], d = c.dir[a[0].road], span = Math.max(...a.map(s => s.t)) - Math.min(...a.map(s => s.t));
      if (span <= 40) return;
      assert.equal(p.ways[g].oneWay, d !== 0, a[0].road + ' 判斷錯誤');
      if (!d) return;
      n++;
      for (let i = 1; i < a.length; i++) assert.ok((a[i].t - a[i - 1].t) * d >= -10, '逆向');
    });
  }
  assert.ok(n > 50);
});

test('小案例和窮舉的最佳解比對', async () => {
  const X = load(DIR); let worst = 1, exact = 0, all = 0;
  for (let k = 1; k <= 60; k++) {
    const r = rng32(500 + k), c = city(r), o = c.point('h0', 300), ps = parcels(X, c, r, 3 + k % 4, 4);
    const p = await X.planDriving(o, ps, 'asc', measureOf(c), 1000);
    const gs = new Map(); p.ordered.forEach(s => { const g = s.parsed.groupKey; if (!gs.has(g)) gs.set(g, []); gs.get(g).push(s); });
    const L = [...gs.keys()].map(g => { const f = gs.get(g), b = f.slice().reverse(); return p.ways[g].oneWay || f.length < 2 ? [f] : [f, b]; });
    let best = Infinity;
    const go = (left, at, m) => {
      if (m >= best) return;
      if (!left.length) { best = Math.min(best, m + c.drive(at, o)); return; }
      left.forEach((g, i) => g.forEach(w => {
        let q = m, a = at; w.forEach(s => { q += c.drive(a, s); a = s; });
        go(left.filter((_, j) => j !== i), a, q);
      }));
    };
    go(L, o, 0);
    const mine = total(c, o, p.ordered);
    all++; if (mine <= best + 1) exact++;
    worst = Math.max(worst, mine / best);
  }
  console.log('    最佳解命中 ' + exact + '/' + all + '，最差多 ' + ((worst - 1) * 100).toFixed(1) + '%');
  assert.ok(worst < 1.02);
});

test('兩條路直線很近但隔著鐵路，不會被當成鄰居', async () => {
  const X = load(DIR), r = rng32(3), c = city(r, { oneway: 0 });
  const y = c.railY, mk = (road, t, name, no, id) => { const p = c.point(road, t), a = '臺北市測試區' + name + no + '號';
    return { id, address: a, parsed: X.parseAddr(a), lat: p.lat, lng: p.lng, road, t }; };
  const o = c.point('h0', 440);
  const near = mk('h' + y, 440, '南側路', 1, 'a'), over = mk('h' + (y + 1), 440, '北側路', 1, 'b'),
        side = mk('h' + y, 780, '東側路', 1, 'c');
  const p = await X.planDriving(o, [near, over, side], 'asc', measureOf(c), 1000);
  const st = X.planStraight(o, [near, over, side], 'asc');
  assert.ok(total(c, o, p.ordered) <= total(c, o, st.ordered));
  assert.ok(c.drive(near, over) > 5 * X.haversine(near, over) * 1000);
});

test('路尾比較近就從路尾進', async () => {
  const X = load(DIR), c = city(rng32(1), { oneway: 0, rail: false }), o = c.point('h0', 880);
  const ps = [1, 21, 41, 81, 81].map((no, i) => { const a = '臺北市測試區橫三路' + no + '號' + (i === 4 ? '5樓' : i === 3 ? '2樓' : '');
    const p = c.point('h2', 100 + i * 150 - (i === 4 ? 150 : 0)); return { id: 'x' + i, address: a, parsed: X.parseAddr(a), lat: p.lat, lng: p.lng, road: 'h2', t: p.t }; });
  // 只有一條路時去回一樣長；加一條西邊的路，才分得出從哪頭進
  const w = c.point('h2', 0), a2 = '臺北市測試區直零路9號', p2 = c.point('v0', 300);
  ps.push({ id: 'w', address: a2, parsed: X.parseAddr(a2), lat: p2.lat, lng: p2.lng, road: 'v0', t: 300 });
  const p = await X.planDriving(o, ps, 'asc', measureOf(c), 1000);
  const seq = p.ordered.map(s => s.id).join(' ');
  assert.ok(seq === 'x3 x4 x2 x1 x0 w' || seq === 'w x0 x1 x2 x3 x4', seq);
});

test('邊界：0 額度、1 件、只有 1 條路、30 條路', async () => {
  const X = load(DIR), r = rng32(9), c = city(r, { nx: 9, ny: 9 }), o = c.point('h0', 300);
  await assert.rejects(X.planDriving(o, parcels(X, c, r, 5, 5), 'asc', measureOf(c), 10), /用完/);
  const one = parcels(X, c, r, 1, 1);
  assert.equal((await X.planDriving(o, one, 'asc', measureOf(c), 1000)).ordered.length, 1);
  assert.equal((await X.planDriving(o, parcels(X, c, r, 1, 9), 'loop', measureOf(c), 1000)).basis, 'road');
  // 30 條路、100 件
  const big = [];
  for (let i = 0; i < 100; i++) { const p = c.point('h' + (i % 9), (i * 37) % 880), a = '臺北市測試區測' + '甲乙丙丁戊己庚辛壬癸'[i % 10] + '子丑寅'[i % 3] + '路' + (i + 1) + '號';
    big.push({ id: 'b' + i, address: a, parsed: X.parseAddr(a), lat: p.lat, lng: p.lng, road: p.road, t: p.t }); }
  const log = { n: 0 }, t0 = Date.now();
  const p = await X.planDriving(o, big, 'asc', measureOf(c, log), 1000);
  console.log('    30 條路 100 件：' + (Date.now() - t0) + ' 毫秒，查 ' + log.n + ' 筆');
  assert.equal(p.ordered.length, 100);
});

test('有一半的路查不到時還是排得出來；整批失敗時丟錯', async () => {
  const X = load(DIR), r = rng32(12), c = city(r), o = c.point('h0', 300), ps = parcels(X, c, r, 10, 6);
  const m = measureOf(c);
  const half = async (a, b) => (await m(a, b)).map((row, i) => row.map((v, j) => ((i + j) % 2 ? null : v)));
  assert.equal((await X.planDriving(o, ps, 'asc', half, 1000)).ordered.length, ps.length);
  let calls = 0;
  await assert.rejects(X.planDriving(o, ps, 'asc', async () => { calls++; throw new Error('斷線'); }, 1000), /斷線/);
  assert.ok(calls <= 12, '失敗後還送了 ' + calls);
});

test('送給 Google 的請求：機車也避開快速道路、不用會跳級的選項、會記筆數', async () => {
  const X = load(DIR); const seen = [];
  const lib = { RouteMatrix: { computeRouteMatrix: async q => { seen.push(q);
      return { matrix: { rows: q.origins.map(() => ({ items: q.destinations.map(() => ({ condition: 'ROUTE_EXISTS', distanceMeters: 100, durationMillis: 6e4 })) })) } }; } },
    Route: { computeRoutes: async q => { seen.push(q); return { routes: [{ path: [], distanceMeters: 1, durationMillis: 1 }] }; } } };
  X.ctx.window.google = { maps: { importLibrary: async () => lib } };
  const a = { lat: 25, lng: 121.5 }, b = { lat: 25.01, lng: 121.5 };
  assert.deepEqual(JSON.parse(JSON.stringify(await X.measureMatrix([a], [b, a]))), [[{ m: 100, s: 60 }, { m: 100, s: 60 }]]);
  await X.routeSegment(a, [], b);
  assert.equal(seen[0].origins[0].routeModifiers.avoidHighways, true);
  assert.equal(seen[1].routeModifiers.avoidHighways, true);
  assert.equal(seen[0].travelMode, 'DRIVING');
  ['routingPreference', 'departureTime', 'extraComputations'].forEach(k => assert.ok(!(k in seen[0])));
  assert.equal(X.Store.usage().dayN, 2);
  X.Store.addUsage(998);
  await assert.rejects(X.measureMatrix([a], [b]), /用完/);
  X.Store.saveSettings({ avoidHw: false }); await X.routeSegment(a, [], b);
  assert.ok(!seen[2].routeModifiers);
});

test('起點座標：舊版留下的會刪掉，30 天到期就重查，20 天提早更新', async () => {
  const X = load(DIR); X.mem.pr_set = JSON.stringify({ origin: '甲', originGeo: { lat: 1, lng: 1, formatted: 'x' } });
  X.Store.settings();
  assert.ok(!('originGeo' in JSON.parse(X.mem.pr_set)));
  const day = 864e5; let n = 0, fail = false;
  X.ctx.window.google = { maps: { importLibrary: async () => ({ Geocoder: class { async geocode() { n++; if (fail) throw new Error('x');
    return { results: [{ geometry: { location: { lat: 2, lng: 2 } }, formatted_address: 'f' }] }; } } }) } };
  const put = d => { X.mem.pr_geo = JSON.stringify({ '甲': { lat: 1, lng: 1, t: Date.now() - d * day } }); };
  put(5);  assert.equal((await X.geocode('甲', 20 * day)).lat, 1); assert.equal(n, 0);
  put(25); assert.equal((await X.geocode('甲', 20 * day)).lat, 2);
  put(25); fail = true; assert.equal((await X.geocode('甲', 20 * day)).lat, 1);
  put(31); await assert.rejects(X.geocode('甲', 20 * day)); assert.ok(!JSON.parse(X.mem.pr_geo)['甲']);
});
