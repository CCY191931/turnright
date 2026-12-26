/* =========================================================
 * ui.js — 畫面與互動
 * ======================================================= */

const $ = id => document.getElementById(id);
let MAP = null, PLAN = null;

/* ---------------------------------------------------------
 * 啟動
 * ------------------------------------------------------- */
document.addEventListener('DOMContentLoaded', async () => {
  await Store.restoreSettings();          // 平常馬上就過，只有設定是空的才會去找備份
  loadSettingsForm();
  bind();
  renderCounters();
  renderRecent();
  renderList();
  $('verLine').textContent = 'turnRight v' + APP_VERSION;
  updateTopSub();
  renderSegments();
  restorePlan();

  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('sw.js').catch(e => ErrLog.add('離線功能', e));
  }
  // 請系統不要在空間不足時清掉這個 App 的資料
  if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
  const st0 = Store.settings();
  if (!st0.mapKey || !st0.aiKey || !st0.origin) {
    switchView('set');
    setStatus('setStatus', !st0.mapKey || !st0.aiKey
      ? '先填出發地址、貼上兩組 API 金鑰才能開始，做法見 README'
      : '先填出發地址才能排路線', 'err');
  }
});

function bind() {
  document.querySelectorAll('#tabbar button').forEach(b => {
    b.onclick = () => switchView(b.dataset.v);
  });

  $('shootBtn').onclick = () => $('camInput').click();
  $('albumBtn').onclick = () => $('albumInput').click();
  // 先把檔案抄出來再清空，清空是為了下次選同一張也會觸發
  $('camInput').onchange = $('albumInput').onchange = e => { const f = [...e.target.files]; e.target.value = ''; shoot(f); };
  $('manualBtn').onclick = manualAdd;
  $('cSave').onclick = saveConfirm;
  $('cCancel').onclick = () => { CONFIRMQ.shift(); setStatus('shootStatus', ''); nextConfirm(); };

  $('listSearch').oninput = renderList;
  $('clearDone').onclick = () => {
    if (!confirm('把已送達的項目從清單移除？')) return;
    Store.stops().filter(s => s.done).forEach(s => removeFromPlan(s.id));
    Store.clearDone(); refreshAll(); planChanged();
  };
  $('clearAll').onclick = () => {
    if (!confirm('清空今天全部清單？這個動作無法復原。')) return;
    Store.clearAll(); PLAN = null; refreshAll(); renderSegments(); planMsg(''); drawMap();
  };

  $('planBtn').onclick = () => doPlan();

  $('saveSet').onclick = () => saveSettingsForm();
  // 填完就存，不靠他記得按「儲存設定」
  document.querySelectorAll('#v-set input, #v-set select').forEach(e => e.addEventListener('change', () => saveSettingsForm(true)));
  // 打到一半就切走或關掉 App，欄位不會送出 change，所以離開前再存一次
  const flush = () => { if (settingsDirty()) saveSettingsForm(true); };
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') flush(); });
  window.addEventListener('pagehide', flush);

  $('testSet').onclick = testConnections;
  $('errCopy').onclick = copyErrs;
  $('errClear').onclick = () => { ErrLog.clear(); renderErrs(); setStatus('errStatus', '已清除', 'ok'); };
  $('adjBtn').onclick = () => {
    $('segSheet').classList.toggle('closed');
    syncRouting(); fitMap();
    const g = document.querySelector('#segments .grp:not(.gdone)');     // 打開就停在現在這條路
    if (g && g.scrollIntoView) g.scrollIntoView({ block: 'start' });
  };
  $('mapAll').onclick = () => { MAPALL = !MAPALL; syncRouting(); drawMap(); };
  $('boundHere').onclick = boundsFromHere;
  $('boundClear').onclick = () => { $('sN').value = $('sS').value = $('sE').value = $('sW').value = ''; };
}

function switchView(v) {
  document.querySelectorAll('.view').forEach(s => s.classList.remove('active'));
  $('v-' + v).classList.add('active');
  document.querySelectorAll('#tabbar button').forEach(b => b.classList.toggle('on', b.dataset.v === v));
  $('topTitle').textContent = { shoot: '今日投遞', list: '投遞清單', route: '送件', set: '設定' }[v];
  $('v-' + v).scrollTop = 0;
  syncRouting();
  if (v === 'set') renderUsage();
  if (v === 'route') {
    if (MAPDIRTY) drawMap();       // 不在這一頁時先不畫，回來才補
    if (PLAN && !PLAN.roads && !PLAN.roadError) refreshRoads();
  }
}

/** 排序相關的訊息：還沒排時在按鈕下方，排好後在地圖上方 */
function planMsg(txt, cls) {
  setStatus('planStatus', txt, cls);
  const n = $('planNote');
  n.textContent = PLAN ? (txt || '') : '';
  n.className = 'plannote ' + (cls || '');
}

/** 排好之後固定顯示的提醒；沒有要提醒的就清空 */
function planNotes() {
  if (!PLAN) { planMsg(''); return; }
  const a = [];
  if (PLAN.basis === 'line') a.push('這次用直線距離排' + (PLAN.why ? '：' + PLAN.why : ''));
  if (PLAN.roadError) a.push('地圖上是順序示意，不是實際道路');
  if (PLAN.late) a.push('有 ' + PLAN.late + ' 件是排好後才加的，按「重新排序」會一起排');
  const out = unplaced().length;
  if (out) a.push('有 ' + out + ' 件沒排進路線');
  planMsg(a.join('。'), a.length ? 'err' : '');
  if (out) {
    const b = document.createElement('button');
    b.className = 'mini'; b.textContent = '去改地址'; b.onclick = goFixAddr;
    $('planNote').appendChild(b);
  }
}

/** 還沒送、也沒排進路線的包裹（多半是定位失敗） */
function unplaced() {
  const inPlan = new Set(PLAN ? PLAN.ordered.map(s => s.id) : []);
  return Store.stops().filter(s => !s.done && !inPlan.has(s.id));
}

function goFixAddr() {
  const s = unplaced()[0];
  $('listSearch').value = '';
  renderList();
  switchView('list');
  const r = s && document.querySelector('#listBody .row[data-id="' + s.id + '"]');
  if (r && r.scrollIntoView) r.scrollIntoView({ block: 'center' });
}

function setStatus(id, txt, cls) {
  const e = $(id);
  e.textContent = txt || '';
  e.className = 'status ' + (cls || '');
}

function updateTopSub() {
  const a = Store.stops();
  const left = a.filter(s => !s.done).length;
  $('topSub').textContent = a.length ? (a.length + ' 件，待送 ' + left) : '';
}

function refreshAll() {
  renderCounters(); renderRecent(); renderList(); updateTopSub(); renderNext();
  if (PLAN && !PLANNING) planNotes();
}

/* ---------------------------------------------------------
 * 浮動提示：連拍時不打斷，但留一個反悔的入口
 * ------------------------------------------------------- */
let TOAST_T = null;
function toast(text, actionLabel, run) {
  clearTimeout(TOAST_T);
  let el = $('toast');
  if (!el) { el = document.createElement('div'); el.id = 'toast'; el.className = 'toast'; document.body.appendChild(el); }
  el.innerHTML = '<span class="tx"></span>';
  el.querySelector('.tx').textContent = text;
  if (actionLabel) {
    const b = document.createElement('button');
    b.textContent = actionLabel;
    b.onclick = () => { clearTimeout(TOAST_T); el.remove(); run && run(); };
    el.appendChild(b);
  }
  TOAST_T = setTimeout(() => el.remove(), 5000);   // 規格：5 秒內可復原
}

/* ---------------------------------------------------------
 * 拍照 → 辨識
 * ------------------------------------------------------- */
let READING = false;
const CONFIRMQ = [];          // 等他確認的照片，一次只顯示一張

async function shoot(files) {
  if (READING || !files.length) return;
  READING = true;
  ['shootBtn', 'albumBtn', 'manualBtn'].forEach(id => { $(id).disabled = true; });
  // 打到一半又跑來拍照：空白的手動卡收掉，但還沒確認的照片要留著
  for (let i = CONFIRMQ.length - 1; i >= 0; i--) if (CONFIRMQ[i].manual) CONFIRMQ.splice(i, 1);
  $('confirmCard').hidden = true;

  const n = files.length, many = n > 1, added = [];
  const bad = [];
  let why = '', done = 0, from = 0;
  try {
    for (const f of files) {
      const pre = many ? '第 ' + (done + 1) + '／' + n + ' 張　' : '';
      try {
        const r = await readPhoto(f, t => setStatus('shootStatus', pre + t));
        if (r.rec) added.push(r.rec); else CONFIRMQ.push(r.ask);
      } catch (err) {
        why = err.message || '辨識失敗';
        // 金鑰、用量或網路的問題，後面每一張都會一樣，不要再浪費時間
        if (many && (err.net || /金鑰|權限|找不到模型|用量|餘額/.test(why))) { from = done + 1; break; }
        bad.push(done + 1);
      }
      done++;
    }
  } finally {
    READING = false;
    ['shootBtn', 'albumBtn', 'manualBtn'].forEach(id => { $(id).disabled = false; });
  }

  // 講清楚是第幾張，他才不會把讀好的又選一次
  if (from || bad.length) setStatus('shootStatus', (!many ? ''
    : (bad.length ? '第 ' + bad.join('、') + ' 張沒讀成功。' : '') + (from ? '第 ' + from + ' 張起還沒讀。' : '')) + why, 'err');
  else if (!many && CONFIRMQ.length && !added.length && !CONFIRMQ[CONFIRMQ.length - 1].address)
    setStatus('shootStatus', '照片裡找不到地址，再拍一次或改用打字', 'err');
  else setStatus('shootStatus', '');

  if (added.length === 1) {
    const rec = added[0], label = (rec.parsed && rec.parsed.groupLabel) || rec.address;
    toast(rec.geoError ? ('已加入，但定位失敗：' + rec.geoError)
          : rec.outOfBounds ? ('已加入，但超出責任範圍　' + label)
          : ('已加入　' + label),
          '改這筆', () => editStop(rec));
  } else if (added.length) {
    const ng = added.filter(r => r.geoError).length, ob = added.filter(r => r.outOfBounds).length;
    toast('已加入 ' + added.length + ' 件' + (ng ? '，' + ng + ' 件定位失敗' : '') + (ob ? '，' + ob + ' 件超出責任範圍' : ''),
          ng || ob ? '看清單' : '', () => switchView('list'));
  }
  nextConfirm();
}

/** 讀一張照片。讀得清楚就直接加入清單，不確定的交給他確認。 */
async function readPhoto(file, say) {
  let step = '讀照片';
  try {
    say('壓縮照片…');
    const img = await compressImage(file);
    say('辨識中…（' + Math.round(img.bytes / 1024) + ' KB）');
    step = '辨識地址';
    const r = await ocrAddress(img.base64);
    // 解析得出門牌、Gemini 沒標註疑慮，才算讀得清楚
    const parsed = r.address ? parseAddr(r.address) : null;
    if (parsed && parsed.ok && !r.note) {
      say('定位中…');
      step = '加入清單';
      return { rec: await addGeocoded(r.address, r.name, r.phone, parsed) };
    }
    if (!r.address && !r.note) r.note = '沒讀到地址';
    r.pic = 'data:image/jpeg;base64,' + img.base64;     // 只放在畫面上對照，不存進手機
    return { ask: r };
  } catch (err) {
    ErrLog.add(step, err);
    throw err;
  }
}

function manualAdd() {
  if (READING) return;
  if (!(CONFIRMQ[0] && CONFIRMQ[0].manual)) CONFIRMQ.unshift({ address: '', name: '', phone: '', note: '', manual: true });
  nextConfirm();
}

/** 顯示下一張要確認的；沒有了就收起來 */
function nextConfirm() {
  if (READING) return;            // 讀完會再叫一次
  if (CONFIRMQ.length) openConfirm(CONFIRMQ[0]);
  else { $('confirmCard').hidden = true; $('cPic').removeAttribute('src'); }
}

function openConfirm(r) {
  $('cAddr').value = r.address || '';
  $('cName').value = r.name || '';
  $('cPhone').value = r.phone || '';
  const w = $('cWarn');
  if (r.note) { w.textContent = '辨識提醒：' + r.note; w.hidden = false; }
  else w.hidden = true;
  const left = CONFIRMQ.length - 1;
  $('cHead').textContent = '確認地址' + (left > 0 ? '（後面還有 ' + left + ' 張）' : '');
  if (r.pic) { $('cPic').src = r.pic; $('cPic').hidden = false; }
  else { $('cPic').hidden = true; $('cPic').removeAttribute('src'); }
  $('confirmCard').hidden = false;
  $('cSave').disabled = false;
  if (r.pic) $('confirmCard').scrollIntoView && $('confirmCard').scrollIntoView({ block: 'start' });
  else if (!r.address) setTimeout(() => $('cAddr').focus(), 100);
}

/** 地址 → 定位 → 加入清單。連拍與確認卡共用。 */
async function addGeocoded(address, name, phone, parsed) {
  const rec = { address: address, name: name || '', phone: phone || '', parsed: parsed || parseAddr(address) };
  try {
    const pt = await geocode(address);
    rec.lat = pt.lat; rec.lng = pt.lng; rec.formatted = pt.formatted;
    rec.outOfBounds = !inBounds(pt, Store.settings().bounds);
  } catch (err) {
    rec.geoError = err.message || '定位失敗';
    ErrLog.add('查地址', err);
  }
  const saved = Store.addStop(rec);
  insertIntoPlan(saved);
  refreshAll();
  return saved;
}

async function saveConfirm() {
  const addr = $('cAddr').value.trim();
  if (!addr) { setStatus('shootStatus', '地址不可空白', 'err'); return; }

  const cur = CONFIRMQ[0];
  $('cSave').disabled = true;
  setStatus('shootStatus', '定位中…');

  const parsed = parseAddr(addr);
  const rec = {
    address: addr,
    name: $('cName').value.trim(),
    phone: $('cPhone').value.trim(),
    parsed: parsed
  };

  try {
    const pt = await geocode(addr);
    rec.lat = pt.lat; rec.lng = pt.lng;
    rec.formatted = pt.formatted;
    rec.outOfBounds = !inBounds(pt, Store.settings().bounds);
  } catch (err) {
    rec.geoError = err.message || '定位失敗';
    ErrLog.add('查地址', err);
  }

  insertIntoPlan(Store.addStop(rec));
  const at = CONFIRMQ.indexOf(cur);      // 定位的時候他可能又開了別張
  if (at >= 0) CONFIRMQ.splice(at, 1);
  nextConfirm();
  refreshAll();

  if (rec.geoError) setStatus('shootStatus', '已加入，但定位失敗：' + rec.geoError, 'err');
  else if (rec.outOfBounds) setStatus('shootStatus', '已加入 — 但這筆超出責任範圍', 'err');
  else setStatus('shootStatus', '已加入：' + (parsed.groupLabel || addr), 'ok');
}

/* ---------------------------------------------------------
 * 清單
 * ------------------------------------------------------- */
function renderCounters() {
  const a = Store.stops();
  const left = a.filter(s => !s.done).length;
  $('cntTotal').textContent = a.length ? left : 0;
  $('cntCap').innerHTML = a.length
    ? (left ? ('件待送，今天共登錄 <b>' + a.length + '</b> 件') : '全部送完了')
    : '今天還沒登錄包裹';
}

function renderRecent() {
  const a = Store.stops().slice().sort((x, y) => y.addedAt - x.addedAt).slice(0, 3);
  const el = $('recent');
  if (!a.length) { el.innerHTML = ''; return; }
  el.innerHTML = '<div class="sheethd"><div class="t">剛剛加入</div></div>'
    + a.map(s => rowHtml(s, null)).join('');
  wireRows(el);
}

function renderList() {
  const q = $('listSearch').value.trim().toLowerCase();
  let a = Store.stops().slice();
  if (PLAN) {
    const pos = new Map(PLAN.ordered.map((s, i) => [s.id, i]));
    a.sort((x, y) => (pos.has(x.id) ? pos.get(x.id) : 9e9) - (pos.has(y.id) ? pos.get(y.id) : 9e9));
  } else {
    a.sort((x, y) => x.addedAt - y.addedAt);
  }
  if (q) a = a.filter(s =>
    (s.address || '').toLowerCase().includes(q) || (s.name || '').toLowerCase().includes(q));

  const el = $('listBody');
  $('listCount').textContent = a.length ? (a.length + ' 件') : '';
  if (!a.length) {
    el.innerHTML = '<div class="empty">' + (q ? '沒有符合的地址或收件人。' : '還沒有包裹。<br>回拍照頁按下快門就會出現在這裡。') + '</div>';
    return;
  }
  const no = stopNos();
  el.innerHTML = a.map(s => rowHtml(s, no.get(s.id))).join('');
  wireRows(el);
}

function rowHtml(s, seq) {
  const bits = [];
  if (s.name) bits.push(esc(s.name));
  if (s.phone) bits.push('<a href="tel:' + esc(s.phone) + '">' + esc(s.phone) + '</a>');
  bits.push('<button class="mini" data-a="edit">改地址</button>');
  bits.push('<button class="mini" data-a="del">刪除</button>');
  const sep = '<span class="sep">|</span>';
  return '<div class="row' + (s.done ? ' done' : '') + '" data-id="' + s.id + '">'
    + '<div class="seq' + (seq ? '' : ' s') + '">' + (s.done ? '' : seq || '—') + '</div>'
    + '<div class="body">'
      + '<div class="addr">' + esc(s.address) + '</div>'
      + '<div class="meta">' + bits.join(sep) + '</div>'
      + (s.geoError ? '<div class="oob">定位失敗（' + esc(s.geoError) + '）'
          + (/金鑰/.test(s.geoError) ? '，設定好金鑰後按「改地址」、直接按確定' : '，改一下地址再試') + '</div>' : '')
      + (s.outOfBounds ? '<div class="oob">超出責任範圍</div>' : '')
    + '</div>'
    + '<div class="acts"><button class="tick" data-a="tick" aria-label="'
      + (s.done ? '取消已送達' : '標記已送達') + '"></button></div>'
    + '</div>';
}

function wireRows(root) {
  root.querySelectorAll('.row').forEach(r => {
    const id = r.dataset.id;
    r.querySelectorAll('button').forEach(b => {
      b.onclick = async ev => {
        ev.stopPropagation();
        const s = Store.getStop(id);
        if (!s) return;
        if (b.dataset.a === 'tick') {
          s.done = !s.done; Store.saveStops();
          insertIntoPlan(s);                 // 取消已送達、而它不在路線裡時，要接回來
          refreshAll(); renderSegments(); drawMap();
        }
        if (b.dataset.a === 'del')  { removeFromPlan(id); Store.removeStop(id); refreshAll(); planChanged(); }
        if (b.dataset.a === 'edit') await editStop(s);
      };
    });
  });
}

async function editStop(s) {
  const v = prompt('修改地址', s.address);
  if (v === null) return;
  const nv = v.trim();
  if (!nv) return;
  s.address = nv;
  s.parsed = parseAddr(nv);
  delete s.geoError;
  delete s.lat; delete s.lng;           // 舊地址的座標不能留著用
  if (!s.done) removeFromPlan(s.id);
  Store.saveStops(); refreshAll();
  try {
    const pt = await geocode(nv);
    s.lat = pt.lat; s.lng = pt.lng; s.formatted = pt.formatted;
    s.outOfBounds = !inBounds(pt, Store.settings().bounds);
  } catch (e) {
    s.geoError = e.message;
    ErrLog.add('查地址', e);
  }
  Store.saveStops();
  insertIntoPlan(s);
  refreshAll(); planChanged();
}

function esc(x) {
  return String(x == null ? '' : x).replace(/[&<>"]/g,
    c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
}

/* ---------------------------------------------------------
 * 路線規劃
 * ------------------------------------------------------- */
let PLANNING = false;

async function doPlan() {
  if (PLANNING) return;
  const st = Store.settings();
  const todo = Store.stops().filter(s => !s.done && s.lat != null);
  if (!todo.length) {
    const noGeo = Store.stops().some(s => !s.done);
    planMsg(noGeo ? '待送的地址都還沒定位成功，請先修正地址' : '沒有待送的包裹', 'err');
    return;
  }

  PLANNING = true;
  $('planBtn').disabled = true;
  if ($('replanBtn')) $('replanBtn').disabled = true;
  try {
    planMsg('排序中…');
    let origin;
    try { origin = await originPoint(); }
    catch (e) {
      if (e.message === NO_ORIGIN) {
        planMsg('');
        switchView('set');
        setStatus('setStatus', '先填出發地址才能排路線', 'err');
        $('sOrigin').focus();
      } else { ErrLog.add('查出發地址', e); planMsg('起點定位失敗：' + e.message, 'err'); }
      return;
    }

    let r, why = '';
    if (st.strategy === 'geo') {
      r = { ordered: planGeo(origin, todo).ordered, ways: {}, basis: 'geo' };
    } else {
      try {
        planMsg('查行車距離中…');
        r = await planDriving(origin, todo, st.side, measureMatrix, matrixLeft());
      } catch (e) {
        r = planStraight(origin, todo, st.side);
        why = whyNoDriving(e);
        ErrLog.add('查行車距離', e);
        console.warn('行車距離沒查成，改用直線距離', e);
      }
    }

    // 等 Google 回覆的時候，他可能又送掉、刪掉或加了幾件
    const alive = new Set(Store.stops().map(s => s.id));
    const had = new Set(todo.map(s => s.id));
    PLAN = {
      origin: { lat: origin.lat, lng: origin.lng },
      ordered: r.ordered.filter(s => alive.has(s.id)),
      ways: r.ways, basis: r.basis, why: why,
      manual: false, late: 0, roads: null, roadError: null
    };
    Store.stops().forEach(s => { if (!had.has(s.id) && !s.done) insertIntoPlan(s); });
  } finally {
    PLANNING = false;
    $('planBtn').disabled = false;
    if ($('replanBtn')) $('replanBtn').disabled = false;
  }

  planChanged();
  renderList();
}

/** 順序有變：存起來、重畫，再去拿新的實際道路 */
function planChanged() {
  if (PLAN && !PLAN.ordered.length) { PLAN = null; Store.clearPlan(); }
  if (PLAN) {
    PLAN.roads = null;            // 之前取回的道路不再對應
    PLAN.roadError = null;
    savePlan();
  }
  renderSegments();
  renderNext();
  planNotes();
  drawMap();
  if (PLAN) refreshRoads();
}

function savePlan() {
  Store.savePlan({ ids: PLAN.ordered.map(s => s.id), manual: PLAN.manual, basis: PLAN.basis, late: PLAN.late });
}

/* 連按 ↑↓ 時等手停下來才查一次道路，不要每按一下就查一次 */
let ROADS_T = null, ROADS_RUN = 0;
function refreshRoads() {
  clearTimeout(ROADS_T);
  const run = ++ROADS_RUN;
  if (!$('v-route').classList.contains('active')) return;    // 切到送件頁時會再叫一次
  ROADS_T = setTimeout(async () => {
    const p = PLAN;
    if (!p) return;
    let roads = null, err = null;
    try { roads = await fetchRoads(p.origin, p.ordered.slice()); }
    catch (e) { err = e.message || '取得路線失敗'; ErrLog.add('取得道路', e); }
    if (run !== ROADS_RUN || p !== PLAN) return;             // 等的時候順序又變了，這份作廢
    p.roads = roads; p.roadError = err;
    renderSegments(); planNotes(); drawMap();
  }, 900);
}

/** 重開 App：把今天排好、調過的順序接回來。那時沒有道路資料，切到送件頁才去拿。 */
async function restorePlan() {
  const p = Store.plan();
  if (!p) return;
  const by = new Map(Store.stops().map(s => [s.id, s]));
  const ordered = p.ids.map(id => by.get(id)).filter(s => s && s.lat != null);
  if (!ordered.length) return;
  let origin;
  try { origin = await originPoint(); }
  catch (e) { ErrLog.add('查出發地址', e); planMsg('起點定位失敗，連上網路後重開一次，排好的順序還在', 'err'); return; }
  if (PLAN || PLANNING) return;
  PLAN = {
    origin: { lat: origin.lat, lng: origin.lng }, ordered: ordered, ways: {},
    basis: p.basis, why: '', manual: p.manual, late: p.late, roads: null, roadError: null
  };
  renderSegments(); renderNext(); renderList(); planNotes(); drawMap(); refreshRoads();
}

/**
 * 排好之後又加了一件：不動原本的順序。
 * 同一條路還沒走完，就照門牌插進去；沒有這條路就放最後，並提醒可以重新排序。
 */
function insertIntoPlan(s) {
  if (!PLAN || s.lat == null || s.done || PLAN.ordered.includes(s)) return;
  const a = PLAN.ordered;
  let lo = -1, hi = -1;
  a.forEach((x, i) => {
    if (x.done || x.parsed.groupKey !== s.parsed.groupKey) return;
    if (lo < 0) { lo = i; hi = i; } else if (i === hi + 1) hi = i;
  });
  if (lo < 0) { a.push(s); PLAN.late++; }
  else {
    // 這一段現在是照哪種走法排的、順著還是倒著，看得出來就照樣插；看不出來就接在這條路後面
    const run = a.slice(lo, hi + 1);
    let at = hi + 1;
    [Store.settings().side, 'asc'].some(side => [1, -1].some(way => {
      const cmp = sideComparator(side);
      if (!run.every((x, i) => !i || cmp(run[i - 1], x) * way <= 0)) return false;
      const k = run.findIndex(x => cmp(x, s) * way > 0);
      if (k >= 0) at = lo + k;
      return true;
    }));
    a.splice(at, 0, s);
  }
  planChanged();
}

function removeFromPlan(id) {
  if (!PLAN) return;
  PLAN.ordered = PLAN.ordered.filter(s => s.id !== id);
}

function straightKm(p) {
  let km = 0, prev = p.origin;
  p.ordered.forEach(s => { km += haversine(prev, s); prev = s; });
  return km + haversine(prev, p.origin);
}

/**
 * 每段最多 10 站 = 起點 + 9 個中途點 + 終點，剛好不觸發 Pro 計費。
 * 最後補一段從最後一站回起點。平行發送以免等太久。
 */
async function fetchRoads(origin, ordered) {
  const segs = chunk(ordered, 10);
  const jobs = segs.map((seg, i) => {
    const from = i === 0 ? origin : segs[i - 1][segs[i - 1].length - 1];
    return routeSegment(from, seg.slice(0, -1), seg[seg.length - 1]);
  });
  const last = ordered[ordered.length - 1];
  jobs.push(routeSegment(last, [], origin));

  const out = await Promise.all(jobs);
  return {
    legs: out.slice(0, segs.length),
    back: out[out.length - 1],
    km: out.reduce((a, b) => a + b.km, 0),
    min: out.reduce((a, b) => a + b.min, 0)
  };
}

function renderSegments() {
  const el = $('segments');
  $('planPad').style.display = PLAN ? 'none' : '';
  if (!PLAN || PLAN.ordered.every(s => s.done)) $('segSheet').classList.add('closed');
  syncRouting();
  if (!PLAN) { el.innerHTML = ''; return; }

  const left = PLAN.ordered.filter(s => !s.done);
  if (!left.length) {
    el.innerHTML = '';
    return;
  }

  // 依目前順序把「連在一起的同一條路」歸成一段。
  // 被「未送達」排到最後的那件會自成一段，不能併回原本的路，否則順序就跑掉了。
  const order = [];
  PLAN.ordered.forEach(s => {
    const k = s.parsed.groupKey, last = order[order.length - 1];
    if (last && last.key === k) last.items.push(s);
    else order.push({ key: k, label: s.parsed.groupLabel, items: [s] });
  });

  const rd = PLAN.roads;
  const st = Store.settings();
  let h = '<div class="ghint"><button class="ghost small" id="replanBtn">重新排序</button>'
    + '<span>' + order.length + ' 條路，' + (rd ? '全程 ' + rd.km.toFixed(1) + ' 公里、行車 ' + Math.round(rd.min) + ' 分鐘'
                                                : '直線共 ' + straightKm(PLAN).toFixed(1) + ' 公里')
    + '。按 ↑↓ 調整哪條路先走，調過的順序會記住。</span></div>'
    + (PLAN.roadError ? '<div class="roadwarn">地圖上畫的是順序示意直線。' + esc(PLAN.roadError) + '</div>' : '');

  const no = stopNos();
  order.forEach((g, gi) => {
    const undone = g.items.filter(x => !x.done).length;
    const from = gi === 0 ? PLAN.origin : order[gi - 1].items[order[gi - 1].items.length - 1];
    const way = wayText(g);
    h += '<div class="grp' + (undone ? '' : ' gdone') + '">'
      + '<div class="ghd">'
        + '<div><div class="gname">' + esc(g.label) + '</div>'
        + '<div class="gsub">' + g.items.length + ' 件'
        + (undone < g.items.length ? '，已送 ' + (g.items.length - undone) : '') + '</div>'
        + (way ? '<div class="gway">' + way + '</div>' : '') + '</div>'
        + '<div class="gacts">'
          + '<button class="gmv" data-mv="up" data-g="' + gi + '"' + (gi === 0 ? ' disabled' : '') + ' aria-label="往前移">↑</button>'
          + '<button class="gmv" data-mv="down" data-g="' + gi + '"' + (gi === order.length - 1 ? ' disabled' : '') + ' aria-label="往後移">↓</button>'
          + '<a class="gnav" href="' + navUrl(from, g.items.slice(0, 10), st.mode) + '" target="_blank" rel="noopener">'
            + '導航<small>整條路 ' + navCapacity(g.items.length) + ' 站'
            + (g.items.length > 10 ? '（共 ' + g.items.length + '）' : '') + '</small></a>'
        + '</div></div>';
    g.items.forEach(s => { h += rowHtml(s, no.get(s.id)); });
    h += '</div>';
  });

  el.innerHTML = h;
  $('replanBtn').onclick = () => {
    if (PLAN.manual && !confirm('重新排序會蓋掉你自己調過的順序，要繼續嗎？')) return;
    doPlan();
  };
  wireRows(el);
  el.querySelectorAll('.gmv').forEach(b => {
    b.onclick = () => {
      const gi = +b.dataset.g, to = b.dataset.mv === 'up' ? gi - 1 : gi + 1;
      if (to < 0 || to >= order.length) return;
      const tmp = order[gi]; order[gi] = order[to]; order[to] = tmp;
      PLAN.ordered = [];
      order.forEach(g => g.items.forEach(s => PLAN.ordered.push(s)));
      PLAN.manual = true;
      planChanged();
      renderList();
    };
  });
}

/** 這條路怎麼走：單行道，或是從大號往小號走，都要先講，免得他以為排錯 */
function wayText(g) {
  const w = PLAN.ways && PLAN.ways[g.key];
  const a = g.items[0].parsed.no || 0, b = g.items[g.items.length - 1].parsed.no || 0;
  if (w && w.oneWay && g.items.length > 1) return '疑似單行道，依順向排' + (a > b ? '，從大號走到小號' : '');
  return (Store.settings().side === 'asc' && a > b) ? '從大號走到小號' : '';
}

/* ---------------------------------------------------------
 * 送件主畫面：看整段動線
 * 地圖上標 1、2、3，下面的清單用同一組號碼。
 * 1 永遠是下一站，送完一站，後面的就往前遞補。
 * ------------------------------------------------------- */

/** 還沒送的站，照順序。同一戶的好幾件算同一站，一起送、一起跳過 */
function doorsLeft() {
  const m = new Map();
  if (PLAN) PLAN.ordered.forEach(s => {
    if (s.done) return;
    const k = doorKey(s);
    if (m.has(k)) m.get(k).items.push(s);
    else m.set(k, { n: m.size + 1, key: k, s: s, items: [s] });
  });
  return [...m.values()];
}

/** 每一件是第幾站，清單、抽屜、地圖都用這一份 */
function stopNos() {
  const m = new Map();
  doorsLeft().forEach(x => x.items.forEach(s => m.set(s.id, x.n)));
  return m;
}

/** 頁首換成還有幾站幾件；抽屜開著時，右邊的按鈕變成「完成」 */
function syncRouting() {
  const on = !!PLAN && $('v-route').classList.contains('active');
  document.body.classList.toggle('routing', on);
  if (!on) return;
  const d = doorsLeft();
  const n = (v, unit) => '<span><b>' + v + '</b> ' + unit + '</span>';
  $('rtSum').innerHTML = !d.length ? '<span class="t">送件</span>'
    : '還有' + n(d.length, '站') + n(d.reduce((a, x) => a + x.items.length, 0), '件')
      + (PLAN.roads ? n(splitRoads().km.toFixed(1), '公里') : '');
  $('adjBtn').hidden = !d.length;
  $('adjBtn').textContent = $('segSheet').classList.contains('closed') ? '調整順序' : '完成';
  $('mapAll').hidden = d.length <= MAP_NEAR;
  $('mapAll').textContent = MAPALL ? '看接下來 ' + MAP_NEAR + ' 站' : '看全程';
}

let STOPS_TOP = '';            // 清單的第一站是誰，換人了才捲回最上面

function renderStops() {
  const el = $('stopList'), d = doorsLeft();
  if (!d.length) { el.innerHTML = ''; STOPS_TOP = ''; return; }

  // 連在一起的同一條路放在同一個標題下
  const groups = [];
  d.forEach(x => {
    const k = x.s.parsed.groupKey, last = groups[groups.length - 1];
    if (last && last.key === k) last.doors.push(x);
    else groups.push({ key: k, label: x.s.parsed.groupLabel || '地址待確認', doors: [x] });
  });

  const keep = STOPS_TOP === d[0].key ? el.scrollTop : 0;
  STOPS_TOP = d[0].key;
  el.innerHTML = groups.map(g => {
    const way = wayText({ key: g.key, items: g.doors.map(x => x.s) });
    return '<div class="rd"><span class="rn">' + plateNum(g.label) + '</span>'
      + '<span class="rc"><b>' + g.doors.length + '</b> 站</span>'
      + (way ? '<span class="rw">' + way + '</span>' : '') + '</div>'
      + g.doors.map(x => stopRow(x, d.length)).join('');
  }).join('');
  el.scrollTop = keep;
  el.querySelectorAll('.st').forEach(b => { b.onclick = () => focusStop(+b.dataset.n); });
}

function stopRow(x, total) {
  const p = x.s.parsed || {};
  const fl = p.floor ? p.floor + ' 樓' + (p.floorSub ? '之 ' + p.floorSub : '') : '';
  return '<button type="button" class="st' + (x.n === 1 ? ' now' : '') + (x.n === total ? ' end' : '') + '" data-n="' + x.n + '">'
    + '<span class="sn">' + x.n + '</span>'
    + (p.ok
        ? '<span class="sa"><b>' + p.no + '</b>' + plateNum((p.sub ? '之 ' + p.sub + ' ' : '') + '號')
          + (fl ? '<small>' + plateNum(fl) + '</small>' : '') + '</span>'
        : '<span class="sa raw">' + plateNum(x.s.address) + '</span>')
    + '<span class="sc"><b>' + x.items.length + '</b> 件</span></button>';
}

/** 點清單裡的一站：地圖移過去，把那個號碼標出來 */
let FOCUS = 0, FOCUS_T = null;
function focusStop(n) {
  const x = doorsLeft()[n - 1];
  if (!x || !MAP || !PINS) return;
  FOCUS = n;
  MAP.panTo({ lat: x.s.lat, lng: x.s.lng });
  if (MAP.getZoom() < 16) MAP.setZoom(16);
  PINS.draw();
  clearTimeout(FOCUS_T);
  FOCUS_T = setTimeout(() => { FOCUS = 0; if (PINS) PINS.draw(); }, 5000);
}

/** 最下面一排：下一站怎麼去、送完按一下 */
function renderNext() {
  renderStops();
  syncRouting();
  const el = $('nextCard');
  if (!PLAN) { el.innerHTML = ''; el.className = ''; return; }

  const left = doorsLeft();
  if (!left.length) {
    const out = unplaced().length;
    el.className = 'act fin';
    el.innerHTML = '<div class="fintx">' + (out ? '還有 <b>' + out + '</b> 件沒排進路線' : '今天的都送完了') + '</div>'
      + (out ? '<button class="doneBtn" id="nFix">去改地址</button>' : '');
    if (out) $('nFix').onclick = goFixAddr;
    return;
  }

  const s = left[0].s, door = left[0].items, p = s.parsed || {};
  el.className = 'act';
  el.innerHTML =
      '<button class="obtn" id="nSkip">未送達</button>'
    + '<a class="obtn" id="nGo" href="' + navToUrl(s, Store.settings().mode) + '" target="_blank" rel="noopener">導航</a>'
    + '<button class="doneBtn" id="nDone">'
      + '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3.4"'
      + ' stroke-linecap="round" stroke-linejoin="round"><path d="M4 12.5l5.5 5.5L20 6"/></svg>'
      + '已送達</button>';

  $('nDone').onclick = () => {
    const mark = v => {
      door.forEach(x => { x.done = v; });
      Store.saveStops(); refreshAll(); renderSegments(); drawMap();
    };
    mark(true);
    toast('已送達' + (door.length > 1 ? ' ' + door.length + ' 件' : '') + '　' + (p.groupLabel || s.address),
          '復原', () => mark(false));
  };
  $('nSkip').onclick = () => {
    const was = door.map(x => PLAN.ordered.indexOf(x));
    const rest = () => PLAN.ordered.filter(x => !door.includes(x));
    PLAN.ordered = rest().concat(door);
    planChanged(); renderList();
    toast('未送達' + (door.length > 1 ? ' ' + door.length + ' 件' : '') + '，排到最後', '復原', () => {
      if (!PLAN || !door.every(x => PLAN.ordered.includes(x))) return;
      const a = rest();
      door.forEach((x, k) => a.splice(was[k], 0, x));     // 由前往後放回原位
      PLAN.ordered = a;
      planChanged(); renderList();
    });
  };
}

/* 門牌上的數字改用 Barlow，並在中文與數字之間留一點空隙 */
function plateNum(t) {
  return esc(String(t)).replace(/(\d+)/g, ' <em>$1</em> ').replace(/\s+/g, ' ').trim();
}

/** 同一戶：路段、號、之幾號、樓層都相同才算同一站，不同樓層分開送 */
function doorKey(s) {
  const p = s.parsed || {};
  return p.ok ? [p.groupKey, p.no, p.sub || 0, p.floor || 0, p.floorSub || 0].join('|') : 'addr|' + s.address;
}

/* ---------------------------------------------------------
 * 地圖（Google Maps JavaScript API）
 *
 * 用 Google 的地圖而不是 Leaflet／OSM，是因為 Maps Platform 條款
 * 3.2.3(e) 不允許把 Core Services（Geocoding、Routes）的結果
 * 放在非 Google 的地圖上。
 * ------------------------------------------------------- */

/* 低彩度底圖、藏掉店家圖示，讓藍色路線和門牌成為畫面上唯一的重點 */
const MAP_STYLE = [
  { elementType: 'geometry', stylers: [{ saturation: -82 }, { lightness: 8 }] },
  { elementType: 'labels.icon', stylers: [{ visibility: 'off' }] },
  { elementType: 'labels.text.fill', stylers: [{ color: '#6B7280' }] },
  { elementType: 'labels.text.stroke', stylers: [{ color: '#FFFFFF' }, { weight: 3 }] },
  { featureType: 'poi', stylers: [{ visibility: 'off' }] },
  { featureType: 'transit', stylers: [{ visibility: 'off' }] },
  { featureType: 'water', elementType: 'geometry', stylers: [{ color: '#DCE3EA' }] },
  { featureType: 'landscape', elementType: 'geometry', stylers: [{ color: '#F2F3F4' }] },
  { featureType: 'road', elementType: 'geometry.fill', stylers: [{ color: '#FFFFFF' }] },
  { featureType: 'road', elementType: 'geometry.stroke', stylers: [{ color: '#E6E8EA' }] },
  { featureType: 'road.arterial', elementType: 'labels', stylers: [{ visibility: 'simplified' }] },
  { featureType: 'administrative', elementType: 'geometry', stylers: [{ visibility: 'off' }] }
];

let MAPOBJ = [];        // 這次畫上去的線與標記，重畫時要清掉
let PlateOverlay = null;
let MAPFAIL = false;
let MAPDIRTY = false;   // 送件頁沒顯示時先記著，切過來再畫
let MAPBOUNDS = null;
let PINS = null;         // 站點號碼那一層
let MAPALL = false;     // 看全程，還是只框接下來這幾站
const MAP_NEAR = 10;

/* 地圖只建立一次。換站、切分頁都只是更新上面的東西，
   重新 new 一次 Map 會多算一次 Dynamic Maps 的費用。 */
let MAPWAIT = null;
function ensureMap() {
  if (MAP) return Promise.resolve(MAP);
  // 還在載入時又被叫到，就等同一個，不要建出第二張地圖
  if (!MAPWAIT) MAPWAIT = createMap_().finally(() => { MAPWAIT = null; });
  return MAPWAIT;
}

async function createMap_() {
  const maps = await loadMaps();
  const { Map } = await maps.importLibrary('maps');
  MAP = new Map($('map'), {
    center: { lat: 23.7, lng: 121 },      // 一畫路線就會移過去，這裡只是載入時的畫面
    zoom: 7,
    disableDefaultUI: true,
    zoomControl: true,
    // 縮放鈕放右上，右下與左下要留給 Google 的標誌與版權文字
    zoomControlOptions: { position: google.maps.ControlPosition.RIGHT_TOP },
    clickableIcons: false,
    keyboardShortcuts: false,
    gestureHandling: 'greedy',
    styles: MAP_STYLE
  });
  definePlateOverlay();
  definePinLayer();
  return MAP;
}

/* 用 OverlayView 畫 HTML 標記，才能跟下方的清單是同一套視覺 */
function definePlateOverlay() {
  if (PlateOverlay) return;
  PlateOverlay = class extends google.maps.OverlayView {
    constructor(pos, html, cls) { super(); this.pos = pos; this.html = html; this.cls = cls; }
    onAdd() {
      this.div = document.createElement('div');
      this.div.className = 'mk ' + this.cls;
      this.div.innerHTML = this.html;
      this.getPanes().floatPane.appendChild(this.div);
    }
    draw() {
      if (!this.div) return;
      const pt = this.getProjection().fromLatLngToDivPixel(this.pos);
      if (!pt) return;
      this.div.style.left = pt.x + 'px';
      this.div.style.top = pt.y + 'px';
    }
    onRemove() { if (this.div) { this.div.remove(); this.div = null; } }
  };
}

/* 站點號碼。擠在一起放不下時，前面的號碼優先，後面的先變成小點，
   放大地圖就會再出現。同一棟樓的幾站位置一樣，合成一塊寫「2–4」。 */
let PinLayer = null;
function definePinLayer() {
  if (PinLayer) return;
  PinLayer = class extends google.maps.OverlayView {
    constructor(pins) { super(); this.pins = pins; }
    onAdd() {
      const pane = this.getPanes().floatPane;
      this.pins.forEach(p => {
        p.div = document.createElement('div');
        pane.appendChild(p.div);
      });
    }
    draw() {
      const pr = this.getProjection();
      if (!pr) return;
      const used = [];
      const hit = p => FOCUS && p.nos.includes(FOCUS);
      this.pins.slice().sort((a, b) => hit(b) - hit(a) || (a.nos[0] || 9e9) - (b.nos[0] || 9e9)).forEach(p => {
        const pt = p.div && pr.fromLatLngToDivPixel(new google.maps.LatLng(p.lat, p.lng));
        if (!pt) return;
        const now = p.nos[0] === 1, label = p.nos.length ? pinLabel(p.nos) : '';
        const w = Math.max(now ? 46 : 32, (now ? 24 : 20) + label.length * (now ? 12 : 9)), h = now ? 40 : 32;
        const box = { x: pt.x - w / 2, y: pt.y - h / 2, w: w, h: h };
        const show = label && (now || hit(p)
          || !used.some(b => b.x < box.x + box.w && box.x < b.x + b.w && b.y < box.y + box.h && box.y < b.y + b.h));
        if (show) used.push(box);
        p.div.className = 'mk ' + (show ? 'mk-plate ' + (now ? 'now z3' : hit(p) ? 'hit z3' : 'z2')
                                        : 'mk-sm ' + (label ? 'z1' : 'done z0'));
        p.div.textContent = show ? label : '';
        p.div.style.left = pt.x + 'px';
        p.div.style.top = pt.y + 'px';
      });
    }
    onRemove() { this.pins.forEach(p => { if (p.div) p.div.remove(); p.div = null; }); }
  };
}

/** 2,3,4 → 2–4；不連號就列出來，太多只寫第一個 */
function pinLabel(nos) {
  const a = nos[0], b = nos[nos.length - 1];
  if (nos.length === 1) return String(a);
  if (b - a === nos.length - 1) return a + '–' + b;
  return nos.length === 2 ? a + ', ' + b : a + '…';
}

/** 同一個位置的站合成一個標記；已經送完的只留灰點 */
function pinsOf(doors) {
  const m = new Map();
  const at = s => s.lat.toFixed(5) + ',' + s.lng.toFixed(5);
  doors.forEach(x => {
    const k = at(x.s);
    if (m.has(k)) m.get(k).nos.push(x.n);
    else m.set(k, { lat: x.s.lat, lng: x.s.lng, nos: [x.n] });
  });
  PLAN.ordered.forEach(s => {
    if (s.done && !m.has(at(s))) m.set(at(s), { lat: s.lat, lng: s.lng, nos: [] });
  });
  return [...m.values()];
}

/**
 * 把道路分成「走過的」和「接下來的」，順便算還剩幾公里（含最後回起點）。
 * 走到哪以最前面連續送完的那一站為準，照順序沿著路線往前找，
 * 來回經過同一條路時才不會切錯地方。
 */
function splitRoads() {
  const rd = PLAN.roads;
  const legs = rd.legs.concat([rd.back]).map(l => ({ km: l.km, path: (l.path || []).map(p =>
    ({ lat: p[0] !== undefined ? p[0] : p.lat, lng: p[1] !== undefined ? p[1] : p.lng })) }));
  let i = PLAN.ordered.findIndex(s => !s.done);
  if (i < 0) return { gone: legs.map(l => l.path), next: [], km: 0 };
  if (i === 0) return { gone: [], next: legs.map(l => l.path), km: rd.km };

  const li = Math.floor((i - 1) / 10), leg = legs[li];
  let at = { j: 0, t: 0 };
  for (let k = li * 10; k < i; k++) at = alongPath(leg.path, PLAN.ordered[k], at);
  const a = leg.path[at.j], b = leg.path[at.j + 1];
  const gone = leg.path.slice(0, at.j + 1), next = leg.path.slice(at.j + 1);
  if (a && b) {
    const c = { lat: a.lat + (b.lat - a.lat) * at.t, lng: a.lng + (b.lng - a.lng) * at.t };
    gone.push(c); next.unshift(c);
  }
  const len = p => p.reduce((sum, q, k) => k ? sum + haversine(p[k - 1], q) : 0, 0);
  const whole = len(leg.path);
  return {
    gone: legs.slice(0, li).map(l => l.path).concat([gone]),
    next: [next].concat(legs.slice(li + 1).map(l => l.path)),
    km: legs.slice(li + 1).reduce((s, l) => s + l.km, 0) + (whole ? leg.km * len(next) / whole : 0)
  };
}

/** 從 from 往後，路線上第一個貼近這一站的位置（跟最近的差 15 公尺以內就算） */
function alongPath(path, s, from) {
  const kx = 111320 * Math.cos(s.lat * Math.PI / 180), ky = 110540;
  const c = [];
  let min = Infinity;
  for (let j = from.j; j < path.length - 1; j++) {
    const ax = (path[j].lng - s.lng) * kx, ay = (path[j].lat - s.lat) * ky;
    const dx = (path[j + 1].lng - path[j].lng) * kx, dy = (path[j + 1].lat - path[j].lat) * ky;
    const q = dx * dx + dy * dy;
    let t = q ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / q)) : 0;
    if (j === from.j) t = Math.max(t, from.t);
    const d = Math.hypot(ax + dx * t, ay + dy * t);
    c.push({ j: j, t: t, d: d });
    if (d < min) min = d;
  }
  return c.find(x => x.d <= min + 15) || from;
}

function clearMapObjects() {
  PINS = null;
  MAPOBJ.forEach(o => { try { o.setMap(null); } catch (e) {} });
  MAPOBJ = [];
}

function mapOffline(msg) {
  MAPFAIL = true;
  const el = $('map');
  if (el) el.innerHTML = '<div class="mapoff">' + esc(msg) + '</div>';
}

/* 地圖大小變了（抽屜或下一站收合）就把整條路線重新框一次。
   Google 地圖自己會跟著容器改大小，不需要另外通知它。 */
function fitMap() {
  if (!MAP || !MAPBOUNDS) return;
  // 下方留多一點，才不會壓到 Google 的標誌與版權文字
  requestAnimationFrame(() => MAP.fitBounds(MAPBOUNDS, { top: 40, right: 34, bottom: 44, left: 34 }));
}

async function drawMap() {
  if (!$('v-route').classList.contains('active')) { MAPDIRTY = true; return; }
  MAPDIRTY = false;
  if (!PLAN) { clearMapObjects(); return; }
  let map;
  try {
    map = await ensureMap();
  } catch (e) {
    // 沒網路或金鑰有問題時地圖不顯示，但下一站、清單、已送達都照常能用
    ErrLog.add('載入地圖', e);
    mapOffline('地圖載入不了，投遞功能不受影響');
    return;
  }
  if (MAPFAIL) { MAPFAIL = false; }
  clearMapObjects();
  if (!PLAN) return;                 // 等地圖載入的時候，清單可能已經被清空

  const o = { lat: PLAN.origin.lat, lng: PLAN.origin.lng };
  const doors = doorsLeft();
  const GREY = '#A9B0B8', BLUE = '#123E9C';

  if (PLAN.roads) {
    const sp = splitRoads();
    const line = (path, color, z) => path.length > 1 && MAPOBJ.push(new google.maps.Polyline({
      path: path, map: map, strokeColor: color, strokeWeight: 6, strokeOpacity: 1, zIndex: z }));
    sp.gone.forEach(p => line(p, GREY, 1));
    sp.next.forEach(p => line(p, BLUE, 2));
  } else {
    // 畫不出實際道路時，用虛線直線表示順序，不要假裝那是真的路
    const line = (path, color, z) => path.length > 1 && MAPOBJ.push(new google.maps.Polyline({
      path: path, map: map, strokeColor: color, strokeOpacity: 0, zIndex: z,
      icons: [{ icon: { path: google.maps.SymbolPath.CIRCLE, scale: 2.4,
                        fillColor: color, fillOpacity: 0.6, strokeOpacity: 0 },
                offset: '0', repeat: '9px' }]
    }));
    const pts = [o].concat(PLAN.ordered.map(s => ({ lat: s.lat, lng: s.lng })), [o]);
    const i = PLAN.ordered.findIndex(s => !s.done), at = i < 0 ? pts.length - 1 : i;
    line(pts.slice(0, at + 1), GREY, 1);
    line(pts.slice(at), BLUE, 2);
  }

  MAPOBJ.push(mk(o, '<div class="mk-dep">起</div>', 'z1'));
  PINS = new PinLayer(pinsOf(doors));
  PINS.setMap(map);
  MAPOBJ.push(PINS);

  const B = new google.maps.LatLngBounds();
  frameOf(doors, o).forEach(p => {
    // 四周各多留約 60 公尺，只剩一站時才不會放大到看不出在哪
    B.extend({ lat: p.lat - 0.00055, lng: p.lng - 0.0006 });
    B.extend({ lat: p.lat + 0.00055, lng: p.lng + 0.0006 });
  });
  MAPBOUNDS = B;
  fitMap();
}

/** 地圖要框住哪些點：平常是接下來 10 站，看全程或送完時是全部 */
function frameOf(doors, o) {
  if (MAPALL || !doors.length) return PLAN.ordered.concat([o]);
  const a = doors.slice(0, MAP_NEAR).map(x => x.s);
  // 人現在大概的位置：剛送完的那一站，還沒開始就是起點。太遠就不框，免得號碼擠成一團
  const i = PLAN.ordered.findIndex(s => !s.done), here = i > 0 ? PLAN.ordered[i - 1] : o;
  const span = Math.max(0.3, ...a.map(s => haversine(a[0], s)));
  return haversine(here, a[0]) <= span ? a.concat([here]) : a;
}

function mk(pos, html, cls) {
  const ov = new PlateOverlay(new google.maps.LatLng(pos.lat, pos.lng), html, cls);
  ov.setMap(MAP);
  return ov;
}

/* ---------------------------------------------------------
 * 設定
 * ------------------------------------------------------- */
function loadSettingsForm() {
  const s = Store.settings();
  $('sOrigin').value = s.origin || '';
  $('sMapKey').value = s.mapKey || '';
  $('sAiKey').value = s.aiKey || '';
  $('sModel').value = s.model || DEFAULTS.model;
  $('sMode').value = s.mode || 'DRIVE';
  $('sAvoidHw').checked = !!s.avoidHw;
  $('sStrategy').value = s.strategy || 'hybrid';
  $('sSide').value = s.side || 'asc';
  if (s.bounds) {
    $('sN').value = s.bounds.north; $('sS').value = s.bounds.south;
    $('sE').value = s.bounds.east;  $('sW').value = s.bounds.west;
  }
  showOriginState();
  renderKeep();
  renderUsage();
  renderErrs();
}

function showOriginState() {
  const s = Store.settings();
  $('originStatus').textContent = !s.origin ? '' : Store.geoCache()[normalizeAddr(s.origin)] ? '已定位' : '尚未定位';
}

/* 錯誤紀錄：畫面上只列最近五筆，複製時全部帶走 */
function renderErrs() {
  const el = $('errList');
  if (!el) return;
  const a = ErrLog.list().slice().reverse();
  $('errClear').hidden = !a.length;
  if (!a.length) { el.innerHTML = '<div class="hintline">目前沒有錯誤</div>'; return; }
  const p = n => String(n).padStart(2, '0');
  el.innerHTML = a.slice(0, 5).map(x => {
    const d = new Date(x.t);
    return '<div class="errrow"><span class="et">' + p(d.getMonth() + 1) + '/' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes())
      + '</span><span class="em"><b>' + esc(x.step) + '</b>　' + esc(x.msg) + (x.n > 1 ? '（' + x.n + ' 次）' : '') + '</span></div>';
  }).join('') + (a.length > 5 ? '<div class="hintline">還有 ' + (a.length - 5) + ' 筆，複製時會一起帶走</div>' : '');
}

async function copyErrs() {
  const txt = ErrLog.text();
  let done = false;
  try { await navigator.clipboard.writeText(txt); done = true; } catch (e) {}
  if (!done) {
    // 舊一點的瀏覽器：選起來再用舊方法複製
    const ta = document.createElement('textarea');
    ta.value = txt; ta.readOnly = true;
    ta.style.cssText = 'position:fixed;left:0;top:0;opacity:0;font-size:16px';
    document.body.appendChild(ta);
    ta.select(); ta.setSelectionRange(0, txt.length);
    try { done = document.execCommand('copy'); } catch (e) {}
    ta.remove();
  }
  setStatus('errStatus', done ? '已複製，貼到訊息裡傳出去就好' : '複製不了，請改用截圖', done ? 'ok' : 'err');
}

function renderUsage() {
  const u = Store.usage();
  $('useLine').textContent = '行車距離：今天查了 ' + u.dayN + ' 筆（上限 ' + MATRIX_DAILY_CAP + '），這個月 ' + u.monthN + ' 筆';
}

/** 告訴他現在記住了什麼，存不住的時候也要講 */
function renderKeep() {
  const s = Store.settings(), el = $('keepLine');
  if (!Store.canKeep()) { el.textContent = '這個瀏覽器存不住資料，關掉就會不見。請用 Safari 一般視窗打開，再加到主畫面'; return; }
  const a = [s.origin && '出發地址', s.mapKey && '地圖金鑰', s.aiKey && 'Gemini 金鑰'].filter(Boolean);
  el.textContent = a.length ? '這支手機已記住：' + a.join('、') : '填完會自動儲存';
}

function settingsDirty() {
  const s = Store.settings();
  return $('sOrigin').value.trim() !== (s.origin || '') || $('sMapKey').value.trim() !== (s.mapKey || '')
    || $('sAiKey').value.trim() !== (s.aiKey || '') || ($('sModel').value.trim() || DEFAULTS.model) !== s.model;
}

let KEY_CHANGED = false;       // 地圖載入後金鑰又換了，要重新整理才生效

/** auto＝填完自動存：不跳視窗、範圍還沒填完就先不動它 */
function saveSettingsForm(auto) {
  const s = Store.settings();
  const newOrigin = $('sOrigin').value.trim();
  const patch = {
    origin: newOrigin,
    mapKey: $('sMapKey').value.trim(),
    aiKey: $('sAiKey').value.trim(),
    model: $('sModel').value.trim() || DEFAULTS.model,
    mode: $('sMode').value,
    avoidHw: $('sAvoidHw').checked,
    strategy: $('sStrategy').value,
    side: $('sSide').value
  };
  const originChanged = newOrigin !== s.origin;
  const sortChanged = ['mode', 'avoidHw', 'strategy', 'side'].some(k => patch[k] !== s[k]);

  const b = { north: $('sN').value.trim(), south: $('sS').value.trim(),
              east: $('sE').value.trim(),  west: $('sW').value.trim() };
  const filled = Object.values(b).filter(v => v !== '');
  if (auto && (filled.length % 4 || (filled.length && (+b.north <= +b.south || +b.east <= +b.west)))) { /* 範圍還沒填好，保留原本的 */ }
  else if (filled.length === 0) patch.bounds = null;
  else if (filled.length < 4) { setStatus('setStatus', '責任範圍四個欄位要嘛全填，要嘛全空', 'err'); return; }
  else if (+b.north <= +b.south) { setStatus('setStatus', '北邊界緯度要大於南邊界', 'err'); return; }
  else if (+b.east <= +b.west)   { setStatus('setStatus', '東邊界經度要大於西邊界', 'err'); return; }
  else patch.bounds = b;

  if (patch.mapKey !== s.mapKey && _mapsLoaded) KEY_CHANGED = true;
  try { Store.saveSettings(patch); }
  catch (e) { ErrLog.add('儲存設定', e); renderKeep(); setStatus('setStatus', '存不進這支手機，可能是空間滿了或無痕模式', 'err'); return; }
  // 起點換了，原本的順序就不成立；其他設定改了不動順序，重新排序時才套用
  if (originChanged && PLAN) { PLAN = null; Store.clearPlan(); refreshAll(); renderSegments(); planMsg(''); drawMap(); }
  if (auto) { showOriginState(); renderKeep(); }      // 不重填表單，免得蓋掉他正在打的欄位
  else loadSettingsForm();

  if (KEY_CHANGED) {
    setStatus('setStatus', '已儲存。地圖金鑰換了，要重新整理頁面才會生效。', 'err');
    if (!auto && confirm('地圖金鑰已更換，需要重新整理頁面才生效。現在重新整理？')) location.reload();
    return;
  }
  _mapsPromise = null;
  const word = auto ? '已自動儲存' : '已儲存';
  setStatus('setStatus', PLAN && sortChanged ? word + '。今天排好的順序沒有動，按「重新排序」才會套用新設定' : word, 'ok');
}

async function testConnections() {
  setStatus('setStatus', '測試中…');
  saveSettingsForm();
  const msgs = [];

  try {
    const pt = await originPoint();
    msgs.push('✓ Google 地圖：起點定位成功');
    $('originStatus').textContent = '已定位' + (pt.formatted ? '：' + pt.formatted : '');
  } catch (e) { if (e.message !== NO_ORIGIN) ErrLog.add('測試連線・地圖', e); msgs.push('✗ ' + (e.message === NO_ORIGIN ? NO_ORIGIN : 'Google 地圖：' + e.message)); }

  // 1x1 白點：只是要讓 Google 回一次話，確認金鑰與模型名稱可用。
  // 空白圖片本來就辨識不出地址，Google 也可能嫌圖太小而回 400，這兩種都算通過；其他錯誤都要講出來。
  const px = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
  const probe = async () => {
    try { await ocrAddress(px); return null; }
    catch (e) {
      const m = e.message || '';
      const fine = !e.net && (!e.status || (e.status === 400 && !/金鑰/.test(m))) && !/金鑰/.test(m);
      return fine ? null : (m || '沒有回應');
    }
  };

  let gerr = await probe();
  if (gerr && /找不到模型/.test(gerr)) {
    // 模型代號被 Google 汰換了：問一次這把金鑰有哪些可用，換上去再試一次
    try {
      const alt = pickOcrModel(await listModels());
      if (!alt) throw new Error('這把金鑰沒有可用的辨識模型');
      Store.saveSettings({ model: alt });
      $('sModel').value = alt;
      const again = await probe();
      if (again) throw new Error(again);
      gerr = null;
      msgs.push('✓ Gemini：原本的模型已停用，已自動改用「' + alt + '」');
    } catch (e2) { gerr = e2.message || gerr; }
  }
  if (gerr) { ErrLog.add('測試連線・Gemini', gerr); msgs.push('✗ Gemini：' + gerr); }
  else if (!msgs.some(m => /Gemini/.test(m))) msgs.push('✓ Gemini：金鑰與模型可用');

  const bad = msgs.some(m => m[0] === '✗');
  setStatus('setStatus', msgs.join('　'), bad ? 'err' : 'ok');
}

function boundsFromHere() {
  if (!navigator.geolocation) { setStatus('setStatus', '這支瀏覽器不支援定位', 'err'); return; }
  setStatus('setStatus', '取得目前位置…');
  navigator.geolocation.getCurrentPosition(p => {
    const d = 0.018;  // 約 2 公里
    $('sN').value = (p.coords.latitude + d).toFixed(4);
    $('sS').value = (p.coords.latitude - d).toFixed(4);
    $('sE').value = (p.coords.longitude + d).toFixed(4);
    $('sW').value = (p.coords.longitude - d).toFixed(4);
    setStatus('setStatus', '已帶入目前位置 ±2 公里，請自行調整後儲存', 'ok');
  }, err => { ErrLog.add('取得位置', '代碼 ' + err.code + ' ' + err.message); setStatus('setStatus', '取得位置失敗：' + err.message, 'err'); }, { timeout: 8000 });
}
