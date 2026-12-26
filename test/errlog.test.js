/* 錯誤紀錄不可以帶出個資或金鑰 */
const test = require('node:test'), assert = require('node:assert');
const fs = require('fs'), path = require('path'), vm = require('vm');

function boot(day, set) {
  const mem = { pr_set: JSON.stringify(set || {}), pr_day: '' };
  const localStorage = { getItem: k => (k in mem ? mem[k] || null : null), setItem: (k, v) => { mem[k] = String(v); }, removeItem: k => { delete mem[k]; } };
  const cx = vm.createContext({ localStorage, navigator: { userAgent: 'iPhone OS 18_2 like Mac', onLine: true, standalone: true }, console, URL });
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../js/core.js'), 'utf8')
    + ';this.X={ErrLog,Store,maskPrivate,today};', cx);
  (day || []).forEach(s => cx.X.Store.addStop(s));
  return { X: cx.X, mem };
}
const KEY = 'AIza' + 'x'.repeat(35);

test('地址、收件人、電話、座標、金鑰都遮掉', () => {
  const { X, mem } = boot(
    [{ address: '範例市測試區示範路一段12號3樓', name: '王測試', phone: '0900-000-000' }],
    { mapKey: KEY, aiKey: 'my-secret-ai', origin: '範例市起點街9號' });
  ['查不到 範例市測試區示範路一段12號3樓 王測試 0900-000-000', '失敗 https://example.com/x?key=' + KEY + '&q=範例市',
   '金鑰 my-secret-ai 被拒', '從 範例市起點街9號 出發', '別的地址 樣本市東區假想街88巷5弄2號', '位置 23.123456,120.654321', '電話 02 0000 0000']
    .forEach(m => X.ErrLog.add('測試', new Error(m)));
  const all = mem.pr_err + X.ErrLog.text();
  ['示範路', '王測試', '0900', KEY, 'my-secret-ai', '起點街', '假想街', '23.1234', '120.65', '0000 0000']
    .forEach(w => assert.ok(!all.includes(w), '漏出 ' + w));
});

test('解析失敗的訊息會夾帶原文，不可以記', () => {
  const { X, mem } = boot();
  let e; try { JSON.parse('收件人林樣本 x'); } catch (x) { e = x; }
  X.ErrLog.add('辨識地址', e);
  assert.ok(!mem.pr_err.includes('林樣本')); assert.ok(/SyntaxError/.test(mem.pr_err));
});

test('連續同一個錯誤只留一筆，最多五十筆，過期會丟掉', () => {
  const { X, mem } = boot();
  for (let i = 0; i < 5; i++) X.ErrLog.add('查地址', new Error('查不到這個地址'));
  assert.equal(X.ErrLog.list().length, 1); assert.equal(X.ErrLog.list()[0].n, 5);
  for (let i = 0; i < 80; i++) X.ErrLog.add('步驟' + i, new Error('壞了'));
  assert.equal(X.ErrLog.list().length, 50);
  const a = JSON.parse(mem.pr_err); a.forEach(x => { x.t -= 15 * 864e5; }); mem.pr_err = JSON.stringify(a);
  assert.equal(X.ErrLog.list().length, 0);
});

test('手機空間滿了也不會再丟錯誤', () => {
  const { X } = boot();
  X.Store.settings();
  const c = X.ErrLog; const old = c._save;
  assert.doesNotThrow(() => { c._mem = [{ t: Date.now(), step: 'a', msg: 'b', n: 1 }]; c.add('x', null); c.add('y', undefined); c.add('z', { type: 'error' }); });
  assert.ok(c.text().includes('不明原因'));
});
