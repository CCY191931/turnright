/* =========================================================
 * core.js — 設定儲存、台灣地址解析、排序演算法
 * ======================================================= */

const APP_VERSION = '2.0.0';

/* 條款上限：lat/lng 暫存不得超過 30 個連續日曆天 */
const GEO_TTL_MS = 30 * 24 * 60 * 60 * 1000;

/* ---------------------------------------------------------
 * 設定與資料（存在這支手機的 localStorage）
 * ------------------------------------------------------- */
const DEFAULTS = {
  origin: '',            // 出發地址，由使用者在設定頁填
  bounds: null,
  mapKey: '',
  aiKey: '',
  model: 'gemini-flash-lite-latest',
  mode: 'TWO_WHEELER',
  avoidHw: true,
  strategy: 'hybrid',
  side: 'asc',
  stay: 3                // 每站停幾分鐘，算到達時間用
};

/* 設定的備份，放在瀏覽器的另一個儲存空間（IndexedDB），一樣只在這支手機裡。
   任何一步失敗都當作沒有備份，不影響正常使用。 */
const SetBackup = {
  _db() {
    return new Promise((res, rej) => {
      const q = indexedDB.open('turnright', 1);
      q.onupgradeneeded = () => q.result.createObjectStore('kv');
      q.onsuccess = () => res(q.result);
      q.onerror = q.onblocked = () => rej(q.error);
    });
  },
  _chain: Promise.resolve(),
  put(txt) {
    if (typeof indexedDB === 'undefined') return this._chain;
    // 排隊寫，連續存兩次時才不會舊的蓋掉新的
    this._chain = this._chain.then(() => this._db()).then(db => new Promise(res => {
      const t = db.transaction('kv', 'readwrite');
      t.objectStore('kv').put(txt, 'settings');
      t.oncomplete = t.onerror = t.onabort = () => { db.close(); res(); };
    })).catch(() => {});
    return this._chain;
  },
  get() {
    if (typeof indexedDB === 'undefined') return Promise.resolve(null);
    const read = this._db().then(db => new Promise(res => {
      const q = db.transaction('kv').objectStore('kv').get('settings');
      q.onsuccess = () => { db.close(); res(q.result || null); };
      q.onerror = () => { db.close(); res(null); };
    })).catch(() => null);
    return Promise.race([read, new Promise(r => setTimeout(() => r(null), 1500))]);   // 卡住也不能擋住開 App
  }
};

const Store = {
  _s: null,
  _d: null,

  settings() {
    if (!this._s) {
      try { this._s = Object.assign({}, DEFAULTS, JSON.parse(localStorage.getItem('pr_set') || '{}')); }
      catch (e) { this._s = Object.assign({}, DEFAULTS); }
      // v1.5.0 以前把起點座標連同地址一直留著，沒有期限。
      // 現在起點跟一般地址一樣走 geoCache，30 天到期就重查，舊的直接刪掉。
      if ('originGeo' in this._s) {
        delete this._s.originGeo;
        localStorage.setItem('pr_set', JSON.stringify(this._s));
      }
    }
    return this._s;
  },
  saveSettings(patch) {
    this._s = Object.assign(this.settings(), patch || {}, { savedAt: Date.now() });
    const txt = JSON.stringify(this._s);
    SetBackup.put(txt);                    // 先送備份，下面那行就算失敗也還有一份
    localStorage.setItem('pr_set', txt);
    return this._s;
  },

  /** 開 App 時設定整個是空的，就看備份有沒有。有帶回來回傳 true */
  async restoreSettings() {
    const s = this.settings();
    if (s.savedAt || s.mapKey || s.aiKey || s.origin) { SetBackup.put(JSON.stringify(s)); return false; }   // 舊版存的也補一份
    let b = null;
    try { b = JSON.parse(await SetBackup.get() || 'null'); } catch (e) {}
    if (!b || !(b.mapKey || b.aiKey || b.origin)) return false;
    this._s = Object.assign({}, DEFAULTS, b);
    try { localStorage.setItem('pr_set', JSON.stringify(this._s)); } catch (e) {}
    ErrLog.add('讀取設定', '主要的那份不見了，已從備份帶回來');
    return true;
  },

  /** 這個瀏覽器到底存不存得住（無痕模式、關掉網站資料時會存不住） */
  canKeep() {
    try {
      localStorage.setItem('pr_try', '1');
      const ok = localStorage.getItem('pr_try') === '1';
      localStorage.removeItem('pr_try');
      return ok;
    } catch (e) { return false; }
  },

  /** 今日清單；跨日自動開新的一天 */
  stops() {
    if (!this._d) {
      let raw = null;
      try { raw = JSON.parse(localStorage.getItem('pr_day') || 'null'); } catch (e) {}
      if (!raw || raw.date !== today()) raw = { date: today(), items: [] };
      this._d = raw;
    }
    return this._d.items;
  },
  saveStops() {
    this._d.date = today();
    localStorage.setItem('pr_day', JSON.stringify(this._d));
  },
  addStop(o) {
    o.id = 'p' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
    o.done = false;
    o.addedAt = Date.now();
    this.stops().push(o);
    this.saveStops();
    return o;
  },
  getStop(id) { return this.stops().find(s => s.id === id); },
  removeStop(id) {
    const a = this.stops();
    const i = a.findIndex(s => s.id === id);
    if (i >= 0) { a.splice(i, 1); this.saveStops(); }
  },
  clearDone() {
    this._d.items = this.stops().filter(s => !s.done);
    this.saveStops();
  },
  clearAll() { this._d.items = []; this.saveStops(); this.clearPlan(); },

  /** 今天排好的順序。只存先後（包裹編號），不存 Google 給的距離、時間與道路座標，
   *  條款沒有允許保存那些。manual＝他自己調過，重新排序前要先問。 */
  plan() {
    let p = null;
    try { p = JSON.parse(localStorage.getItem('pr_plan') || 'null'); } catch (e) {}
    return (p && p.date === today() && Array.isArray(p.ids)) ? p : null;
  },
  savePlan(p) {
    localStorage.setItem('pr_plan', JSON.stringify({
      date: today(), ids: p.ids, manual: !!p.manual, basis: p.basis || 'line', late: p.late || 0,
      depart: p.depart, from: p.from || null, ack: p.ack || []
    }));
  },
  clearPlan() { localStorage.removeItem('pr_plan'); },

  /** 今天填的出發時間（第幾分鐘），隔天自動清掉 */
  depart() { this.stops(); return this._d.depart == null ? null : this._d.depart; },
  setDepart(m) { this.stops(); this._d.depart = m; this.saveStops(); },

  /** 他標的「這條不能走」。只有今天的，過了今天就丟掉 */
  blocks() {
    let a = null;
    try { a = JSON.parse(localStorage.getItem('pr_block') || '[]'); } catch (e) {}
    return Array.isArray(a) ? a.filter(b => b && isFinite(b.lat) && isFinite(b.lng) && (!b.day || b.day === today())) : [];
  },
  saveBlocks(a) { localStorage.setItem('pr_block', JSON.stringify(a)); },

  /** 行車距離的查詢筆數。只是計數，用來擋住程式出錯時一直查。 */
  usage() {
    let u = null;
    try { u = JSON.parse(localStorage.getItem('pr_use') || 'null'); } catch (e) {}
    const d = today(), m = d.slice(0, 7);
    if (!u || u.month !== m) u = { month: m, monthN: 0, date: d, dayN: 0 };
    if (u.date !== d) { u.date = d; u.dayN = 0; u.altN = 0; }
    return u;
  },
  addUsage(n) {
    const u = this.usage();
    u.dayN += n; u.monthN += n;
    localStorage.setItem('pr_use', JSON.stringify(u));
  },

  /** 多問幾種走法用掉的次數，跟上面分開算 */
  addAltUse() {
    const u = this.usage();
    u.altN = (u.altN || 0) + 1;
    localStorage.setItem('pr_use', JSON.stringify(u));
  },

  /** 地址→座標快取。Google Maps Platform 條款只允許暫存 lat/lng
   *  最多 30 個連續日曆天，所以每次讀取都把過期的清掉。 */
  geoCache() {
    let c;
    try { c = JSON.parse(localStorage.getItem('pr_geo') || '{}'); }
    catch (e) { return {}; }
    const cutoff = Date.now() - GEO_TTL_MS;
    let dropped = 0;
    Object.keys(c).forEach(k => {
      const v = c[k];
      // 舊版沒有存時間，一律視為過期，寧可重新呼叫一次
      if (!v || typeof v.t !== 'number' || v.t < cutoff) { delete c[k]; dropped++; }
    });
    if (dropped) localStorage.setItem('pr_geo', JSON.stringify(c));
    const out = {};
    Object.keys(c).forEach(k => { out[k] = c[k]; });
    return out;
  },
  cacheGeo(addr, pt) {
    const c = this.geoCache();
    c[addr] = { lat: pt.lat, lng: pt.lng, t: Date.now() };
    const keys = Object.keys(c);
    if (keys.length > 3000) delete c[keys[0]];
    localStorage.setItem('pr_geo', JSON.stringify(c));
  }
};

/* ---------------------------------------------------------
 * 錯誤紀錄：只存在這支手機，不會自動傳出去，由他按「複製」帶走
 *
 * 只記時間、哪一步、原因。地址、收件人、電話、座標、金鑰在寫入前就先遮掉，
 * 所以複製出來的內容可以直接傳給別人看。
 * ------------------------------------------------------- */
const ERR_MAX = 50;
const ERR_TTL_MS = 14 * 24 * 60 * 60 * 1000;

const ErrLog = {
  _mem: null,          // 手機空間滿了存不進去時，至少這次開著還看得到

  list() {
    if (this._mem) return this._mem;
    let a = null;
    try { a = JSON.parse(localStorage.getItem('pr_err') || '[]'); } catch (e) {}
    const cutoff = Date.now() - ERR_TTL_MS;
    return Array.isArray(a) ? a.filter(x => x && x.t > cutoff) : [];
  },

  /** 記錄本身絕對不能再丟錯誤，否則會蓋掉原本的問題 */
  add(step, err) {
    try {
      const msg = maskPrivate(errText_(err));
      const a = this.list();
      const last = a[a.length - 1];
      // 同一個錯誤連續發生只留一筆、記次數，免得把其他的擠掉
      if (last && last.step === step && last.msg === msg && last.v === APP_VERSION) { last.n = (last.n || 1) + 1; last.t = Date.now(); }
      else a.push({ t: Date.now(), v: APP_VERSION, step: step, msg: msg, n: 1,
                    off: typeof navigator !== 'undefined' && navigator.onLine === false });
      this._save(a.slice(-ERR_MAX));
    } catch (e) {}
    try { if (typeof renderErrs === 'function') renderErrs(); } catch (e) {}
  },

  clear() { this._save([]); },

  _save(a) {
    try { localStorage.setItem('pr_err', JSON.stringify(a)); this._mem = null; }
    catch (e) { this._mem = a; }
  },

  /** 複製用的純文字，新的在上面 */
  text() {
    const p = n => String(n).padStart(2, '0');
    const when = t => { const d = new Date(t); return p(d.getMonth() + 1) + '/' + p(d.getDate()) + ' '
      + p(d.getHours()) + ':' + p(d.getMinutes()) + ':' + p(d.getSeconds()); };
    const st = Store.settings(), a = this.list().slice().reverse(), s = Store.stops();
    const ios = /OS (\d+)[_.](\d+)/.exec(navigator.userAgent);
    return [
      'turnRight v' + APP_VERSION + ' 錯誤紀錄（' + when(Date.now()) + '）',
      '手機：' + (ios ? 'iOS ' + ios[1] + '.' + ios[2] : navigator.platform || '不明')
        + '，' + (navigator.standalone ? '主畫面圖示' : '瀏覽器') + '，' + (navigator.onLine === false ? '沒有網路' : '有網路'),
      '設定：' + st.mode + '／' + st.strategy + '／' + st.side + '／' + maskPrivate(st.model || '')
        + '，地圖金鑰' + (st.mapKey ? '有' : '沒有') + '，Gemini 金鑰' + (st.aiKey ? '有' : '沒有')
        + '，出發地址' + (st.origin ? '有' : '沒有')
        + '，' + (st.savedAt ? when(st.savedAt) + ' 存的' : '還沒存過') + (Store.canKeep() ? '' : '，這個瀏覽器存不住資料'),
      '今天：' + s.length + ' 件，已送 ' + s.filter(x => x.done).length + '，定位失敗 ' + s.filter(x => x.geoError).length
        + '，行車距離查了 ' + Store.usage().dayN + ' 筆',
      ''
    ].concat(a.length ? a.map(x => when(x.t) + '　' + x.step + '：' + x.msg
      + (x.n > 1 ? '（連續 ' + x.n + ' 次）' : '') + (x.off ? '（當時沒有網路）' : '')
      + (x.v !== APP_VERSION ? '（v' + x.v + '）' : '')) : ['沒有錯誤']).join('\n');
  }
};

function errText_(err) {
  if (!err) return '不明原因';
  // 解析失敗的訊息會夾帶原文片段，裡面可能就是收件人資料，所以整句不要
  if (err.name === 'SyntaxError') return '回傳的格式看不懂（SyntaxError）' + errAt_(err);
  const m = typeof err === 'string' ? err : (err.message || (err.type ? '事件 ' + err.type : String(err)));
  const known = /[\u4e00-\u9fff]/.test(m);   // 自己寫的中文訊息就不用附程式位置
  return (err.name && err.name !== 'Error' && !known ? err.name + ' ' : '') + m
    + (err.detail ? '〔' + err.detail + '〕' : '') + (known ? '' : errAt_(err));
}

/** 程式出錯的位置，只取檔名和行號 */
function errAt_(err) {
  const a = String(err && err.stack || '').match(/[\w-]+\.js(?:\?[^:\s)]*)?:\d+(?::\d+)?/g);
  return a ? '〔' + a.slice(0, 3).map(x => x.replace(/\?[^:]*/, '')).join(' < ') + '〕' : '';
}

/** 把個資和金鑰遮掉 */
function maskPrivate(txt) {
  let s = String(txt);
  const st = Store.settings();
  const hide = (v, tag) => { v = String(v || '').trim(); if (v.length >= 2) s = s.split(v).join(tag); };
  hide(st.mapKey, '[金鑰]'); hide(st.aiKey, '[金鑰]'); hide(st.origin, '[地址]');
  Store.stops().forEach(x => {
    hide(x.formatted, '[地址]'); hide(x.address, '[地址]'); hide(x.phone, '[電話]'); hide(x.name, '[姓名]');
  });
  return s
    .replace(/(https?:\/\/[^\s?#]+)[?#]\S*/g, '$1')
    .replace(/AIza[\w-]{10,}|AQ\.[\w-]{10,}/g, '[金鑰]')
    .replace(/([?&]key=)[^&\s]+/gi, '$1[金鑰]')
    .replace(/[\u4e00-\u9fff\d０-９-]*[路街道巷弄][\u4e00-\u9fff\d０-９-]*[號号](?:[\d０-９一二三四五六七八九十]+樓)?(?:之\d+)?/g, '[地址]')
    .replace(/-?\d{1,3}\.\d{4,}/g, '[座標]')
    .replace(/(?:\+886[-\s]?|0)\d(?:[-\s]?\d){7,9}/g, '[電話]')
    .slice(0, 400);
}

// 沒有被接住的錯誤：畫面上通常只是「按了沒反應」，這裡補記一筆
if (typeof window !== 'undefined' && window.addEventListener) {
  window.addEventListener('error', e => {
    if (!e.message || /ResizeObserver loop/.test(e.message)) return;    // 圖檔載入失敗、瀏覽器的無害提醒
    ErrLog.add('程式錯誤', e.error || (e.message + (e.filename ? '〔' + e.filename.split(/[?#]/)[0].split('/').pop() + ':' + e.lineno + '〕' : '')));
  });
  window.addEventListener('unhandledrejection', e => ErrLog.add('程式錯誤', e.reason));
}

function today() {
  const d = new Date();
  return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate());
}
function pad2(n) { return n < 10 ? '0' + n : String(n); }

/* ---------------------------------------------------------
 * 台灣地址解析
 * ------------------------------------------------------- */
const CN_NUM = { 一:1, 二:2, 三:3, 四:4, 五:5, 六:6, 七:7, 八:8, 九:9, 十:10 };

function cn2num(s) {
  if (!s) return 0;
  if (/^\d+$/.test(s)) return parseInt(s, 10);
  if (s.length === 1) return CN_NUM[s] || 0;
  // 十一 ~ 九十九
  if (s[0] === '十') return 10 + (CN_NUM[s[1]] || 0);
  if (s[1] === '十') return (CN_NUM[s[0]] || 0) * 10 + (CN_NUM[s[2]] || 0);
  return 0;
}

/** 全形數字、常見寫法正規化 */
function normalizeAddr(raw) {
  let s = String(raw || '').trim();
  s = s.replace(/[\uFF10-\uFF19]/g, c => String.fromCharCode(c.charCodeAt(0) - 0xFEE0)); // 全形數字
  s = s.replace(/[\uFF0D\u2010-\u2015\u2212]/g, '-');                                    // 各種破折號
  s = s.replace(/台/g, '臺').replace(/臺灣/g, '');
  s = s.replace(/^\s*\d{3,6}\s*/, '');                                                   // 開頭郵遞區號
  s = s.replace(/(\d+)號之(\d+)/g, '$1-$2號');                                            // 8號之2 → 8-2號
  s = s.replace(/(\d+)之(\d+)號/g, '$1-$2號');                                            // 8之2號 → 8-2號
  s = s.replace(/\s+/g, '');
  return s;
}

/**
 * 解析成可排序的結構。
 * 回傳 {city, dist, road, sec, lane, alley, no, sub, floor, groupKey, ok}
 */
function parseAddr(raw) {
  const s = normalizeAddr(raw);
  const out = { raw: raw, norm: s, ok: false };

  const mCity = s.match(/^(.{1,3}?[縣市])/);
  if (mCity) out.city = mCity[1];
  const rest1 = mCity ? s.slice(mCity[1].length) : s;

  const mDist = rest1.match(/^(.{1,4}?[鄉鎮市區])/);
  if (mDist) out.dist = mDist[1];
  let rest = mDist ? rest1.slice(mDist[1].length) : rest1;

  rest = rest.replace(/^.{1,6}?[村里]/, '').replace(/^\d{1,3}鄰/, '');

  const mRoad = rest.match(/^(.{1,12}?(?:大道|路|街|道|巷弄))/);
  if (mRoad) { out.road = mRoad[1]; rest = rest.slice(mRoad[1].length); }

  const mSec = rest.match(/^([一二三四五六七八九十\d]{1,3})段/);
  if (mSec) { out.sec = cn2num(mSec[1]); rest = rest.slice(mSec[0].length); }

  const mLane = rest.match(/^(\d{1,4})巷/);
  if (mLane) { out.lane = parseInt(mLane[1], 10); rest = rest.slice(mLane[0].length); }

  const mAlley = rest.match(/^(\d{1,4})弄/);
  if (mAlley) { out.alley = parseInt(mAlley[1], 10); rest = rest.slice(mAlley[0].length); }

  const mNo = rest.match(/^(\d{1,5})(?:-(\d{1,4}))?號/);
  if (mNo) {
    out.no = parseInt(mNo[1], 10);
    out.sub = mNo[2] ? parseInt(mNo[2], 10) : 0;
    rest = rest.slice(mNo[0].length);
    out.ok = true;
  }

  const mFl = rest.match(/^([一二三四五六七八九十\d]{1,3})[樓F](?:之(\d{1,3}))?/i);
  if (mFl) {
    out.floor = cn2num(mFl[1]);
    if (mFl[2]) out.floorSub = parseInt(mFl[2], 10);   // 顯示用，不參與排序
  }

  out.groupKey = [out.city || '', out.dist || '', out.road || '',
                  out.sec || 0, out.lane || 0, out.alley || 0].join('|');
  out.groupLabel = (out.road || out.norm.slice(0, 10))
    + (out.sec ? numToCn(out.sec) + '段' : '')
    + (out.lane ? out.lane + '巷' : '')
    + (out.alley ? out.alley + '弄' : '');
  return out;
}

function numToCn(n) {
  const t = ['', '一', '二', '三', '四', '五', '六', '七', '八', '九', '十'];
  return n <= 10 ? t[n] : String(n);
}

/* ---------------------------------------------------------
 * 距離與排序
 * ------------------------------------------------------- */
function haversine(a, b) {
  const R = 6371, rad = d => d * Math.PI / 180;
  const dLat = rad(b.lat - a.lat), dLng = rad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 +
            Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

/** 最近鄰起始解 */
function nearestNeighbour(start, pts) {
  const left = pts.slice(), order = [];
  let cur = start;
  while (left.length) {
    let bi = 0, bd = Infinity;
    for (let i = 0; i < left.length; i++) {
      const d = haversine(cur, left[i]);
      if (d < bd) { bd = d; bi = i; }
    }
    cur = left[bi]; order.push(cur); left.splice(bi, 1);
  }
  return order;
}

/** 2-opt 改良；回到起點的封閉路徑 */
function twoOpt(start, order, end) {
  const cost = seq => {
    if (!seq.length) return 0;
    let c = haversine(start, seq[0]);
    for (let i = 0; i < seq.length - 1; i++) c += haversine(seq[i], seq[i + 1]);
    return c + haversine(seq[seq.length - 1], end);
  };
  let best = order.slice(), bc = cost(best), moved = true, guard = 0;
  const cap = best.length > 60 ? 12 : 60;
  while (moved && guard++ < cap) {
    moved = false;
    for (let i = 0; i < best.length - 1; i++) {
      for (let j = i + 1; j < best.length; j++) {
        const cand = best.slice(0, i).concat(
          best.slice(i, j + 1).reverse(), best.slice(j + 1));
        const c = cost(cand);
        if (c < bc - 1e-9) { best = cand; bc = c; moved = true; }
      }
    }
  }
  return { order: best, cost: bc };
}

/* ---------------------------------------------------------
 * 混合排序：同一條路綁一組 → 決定每條路從哪一頭進 → 排路的先後
 *
 * 距離由外面給（見下方 makeDist）：查得到就是行車距離，
 * 查不到就是直線距離，排法本身不用管是哪一種。
 * 行車距離去程和回程可能不同，所以這裡一律分方向計算。
 * ------------------------------------------------------- */

/* 兩個方向差超過這個程度，才當成單行道 */
const ONEWAY_MIN_M = 60;
const ONEWAY_RATIO = 0.08;

/* 距離為主、時間為輔：每快 1 分鐘，最多接受多騎 30 公尺 */
const M_PER_SEC = 0.5;

/** 依路段分組。lo／hi 是這條路上今天最小號與最大號的包裹。 */
function groupByRoad(stops) {
  const m = new Map();
  stops.forEach(s => {
    const k = s.parsed.groupKey;
    if (!m.has(k)) m.set(k, { key: k, label: s.parsed.groupLabel, items: [] });
    m.get(k).items.push(s);
  });
  const gs = [...m.values()];
  gs.forEach(g => {
    g.items.sort(sideComparator('asc'));
    g.lo = g.items[0];
    g.hi = g.items[g.items.length - 1];
    g.oneWay = null;          // null＝雙向，'asc'＝只能小號往大號，'desc'＝只能大號往小號
  });
  return gs;
}

/** 用頭到尾、尾到頭兩個行車距離判斷單行道 */
function detectOneWay(loToHi, hiToLo, straightM) {
  const short = Math.min(loToHi, hiToLo), long = Math.max(loToHi, hiToLo);
  if (!isFinite(short) || !isFinite(long)) return null;
  // 順向也要繞很遠，代表定位點可能落在別條路上，不下判斷
  if (short > straightM * 1.6 + 80) return null;
  if (long - short < Math.max(ONEWAY_MIN_M, short * ONEWAY_RATIO)) return null;
  return loToHi < hiToLo ? 'asc' : 'desc';
}

/** 整段反過來走，但同一個門牌裡的樓層順序不變 */
function reverseDoors(items) {
  const doors = [];
  items.forEach(s => {
    const last = doors[doors.length - 1];
    if (last && last[0].parsed.no === s.parsed.no
             && (last[0].parsed.sub || 0) === (s.parsed.sub || 0)) last.push(s);
    else doors.push([s]);
  });
  return [].concat(...doors.reverse());
}

/** 每條路可以怎麼走：雙向的路兩頭都能進，單行道只剩順向一種 */
function walkOptions(g, side, dist) {
  const mk = (items, rev) => {
    const a = items[0], b = items[items.length - 1];
    // 只有依號碼一路走到底時，頭尾距離才等於路上騎的距離
    const inner = (side === 'asc' || g.oneWay) && a !== b ? dist(a, b) : 0;
    return { g: g, items: items, a: a, b: b, rev: rev, inner: inner };
  };
  const asc = g.items;                                   // groupByRoad 已依號碼排好
  if (g.lo === g.hi) return [mk(asc, false)];
  if (g.oneWay === 'asc') return [mk(asc, false)];       // 單行道暫停「單號去、雙號回」
  if (g.oneWay === 'desc') return [mk(reverseDoors(asc), true)];
  const fwd = side === 'asc' ? asc : asc.slice().sort(sideComparator(side));
  return [mk(fwd, false), mk(reverseDoors(fwd), true)];
}

/**
 * 排路的先後與進出方向，從 start 出發、最後回到 end（沒給就是回到 start）。
 * dist(a, b) 是「從 a 騎到 b」的成本，a→b 和 b→a 可以不同。
 * 回傳 { cost, walk }，walk 是依先後排好的走法。
 */
function orderRoads(start, groups, side, dist, end) {
  end = end || start;
  const n = groups.length;
  const opts = [], of = [], mate = [];
  groups.forEach((g, i) => {
    of[i] = walkOptions(g, side, dist).map(o => { o.i = i; opts.push(o); return opts.length - 1; });
    of[i].forEach((o, x) => { mate[o] = of[i][of[i].length - 1 - x]; });   // 單行道的 mate 是自己
  });
  const S = opts.map(o => dist(start, o.a));
  const E = opts.map(o => dist(o.b, end));
  const I = opts.map(o => o.inner);
  const W = opts.map(p => opts.map(q => (p.g === q.g ? 0 : dist(p.b, q.a))));

  // 12 條路以內直接算出最短的排法（每一組「走過哪些路、停在哪頭」只留最好的一種）
  if (n <= 12) {
    const K = opts.length, full = (1 << n) - 1;
    const C = new Float64Array((full + 1) * K).fill(Infinity), P = new Int16Array((full + 1) * K).fill(-1);
    for (let o = 0; o < K; o++) C[(1 << opts[o].i) * K + o] = S[o] + I[o];
    for (let m = 1; m <= full; m++) for (let p = 0; p < K; p++) {
      const c = C[m * K + p];
      if (c === Infinity) continue;
      for (let q = 0; q < K; q++) {
        const b = 1 << opts[q].i;
        if (m & b) continue;
        const x = (m | b) * K + q, v = c + W[p][q] + I[q];
        if (v < C[x]) { C[x] = v; P[x] = p; }
      }
    }
    let o = 0, m = full;
    for (let p = 1; p < K; p++) if (C[full * K + p] + E[p] < C[full * K + o] + E[o]) o = p;
    const cost = C[full * K + o] + E[o], walk = [];
    while (o >= 0) { walk.unshift(opts[o]); const p = P[m * K + o]; m ^= 1 << opts[o].i; o = p; }
    return { cost: cost, walk: walk };
  }

  // p 接到 q 的成本；-1 代表起點
  const link = (p, q) => (p < 0 ? (q < 0 ? 0 : S[q]) : (q < 0 ? E[p] : W[p][q]));
  const costOf = seq => {
    let c = 0, at = -1;
    seq.forEach(o => { c += link(at, o) + I[o]; at = o; });
    return c + link(at, -1);
  };

  // 超過 12 條路就用逐步改良，結果很接近最短，但不保證是最短
  // 先後固定時，一次算出每條路最好從哪頭進（兩種走法各留一個最佳值往後推）
  const bestEnds = seq => {
    let prev = [-1], cost = [0];
    const back = [];
    seq.map(o => of[opts[o].i]).concat([[-1]]).forEach(cur => {
      const c2 = [], bk = [];
      cur.forEach(o => {
        let best = Infinity, bi = 0;
        prev.forEach((p, y) => { const c = cost[y] + link(p, o); if (c < best) { best = c; bi = y; } });
        c2.push(best + (o < 0 ? 0 : I[o])); bk.push(bi);
      });
      back.push([cur, bk]); prev = cur; cost = c2;
    });
    const out = [];
    let x = 0;
    for (let i = back.length - 1; i >= 0; i--) { out.unshift(back[i][0][x]); x = back[i][1][x]; }
    out.pop();
    return out;
  };

  // 起始解：每次都去最近的下一條；first 可以指定第一條路
  const greedy = first => {
    const left = new Set(groups.map((g, i) => i)), seq = [];
    let at = -1;
    while (left.size) {
      let bo = -1, bd = Infinity;
      (at < 0 && first != null ? [first] : [...left]).forEach(gi => of[gi].forEach(o => {
        const d = link(at, o);
        if (bo < 0 || d < bd) { bd = d; bo = o; }
      }));
      seq.push(bo); at = bo; left.delete(opts[bo].i);
    }
    return seq;
  };

  const EPS = 1e-6;
  const improve = seq0 => {
    let seq = bestEnds(seq0), guard = 0;
    for (;;) {
      if (guard++ > 400) break;
      // F：順著走到第 i 條的累計；R：同一段倒過來走的累計。去回不等長，兩個都要
      const F = [0], R = [0];
      for (let i = 1; i < n; i++) {
        F[i] = F[i - 1] + link(seq[i - 1], seq[i]);
        R[i] = R[i - 1] + link(mate[seq[i]], mate[seq[i - 1]]);
      }
      const inn = [0];
      seq.forEach((o, i) => { inn[i + 1] = inn[i] + I[mate[o]] - I[o]; });
      const at = i => (i < 0 || i >= n ? -1 : seq[i]);
      let gain = -EPS, mv = null;
      // 一、把第 i 到第 j 條整段倒過來（i＝j 就是單獨換一頭進）
      for (let i = 0; i < n; i++) for (let j = i; j < n; j++) {
        const d = link(at(i - 1), mate[seq[j]]) + (R[j] - R[i]) + link(mate[seq[i]], at(j + 1))
                - link(at(i - 1), seq[i]) - (F[j] - F[i]) - link(seq[j], at(j + 1))
                + inn[j + 1] - inn[i];
        if (d < gain) { gain = d; mv = [0, i, j]; }
      }
      // 二、把連續一到三條路搬到別處，順著放或倒著放
      for (let len = 1; len <= 3 && len < n; len++) for (let i = 0; i + len <= n; i++) {
        const j = i + len - 1, a = at(i - 1), b = at(j + 1);
        const off = link(a, b) - link(a, seq[i]) - link(seq[j], b);
        const turn = (R[j] - R[i]) - (F[j] - F[i]) + inn[j + 1] - inn[i];
        for (let k = -1; k < n; k++) {
          if (k >= i - 1 && k <= j) continue;
          const p = at(k), q = at(k + 1), base = off - link(p, q);
          const d1 = base + link(p, seq[i]) + link(seq[j], q);
          const d2 = base + link(p, mate[seq[j]]) + link(mate[seq[i]], q) + turn;
          if (d1 < gain) { gain = d1; mv = [1, i, j, k, false]; }
          if (d2 < gain) { gain = d2; mv = [1, i, j, k, true]; }
        }
      }
      if (!mv) {
        const again = bestEnds(seq);
        if (costOf(again) < costOf(seq) - EPS) { seq = again; continue; }
        break;
      }
      const flip = s => s.slice().reverse().map(o => mate[o]);
      const i = mv[1], j = mv[2], seg = seq.slice(i, j + 1);
      if (mv[0] === 0) seq = seq.slice(0, i).concat(flip(seg), seq.slice(j + 1));
      else {
        const put = mv[4] ? flip(seg) : seg, k = mv[3];
        seq = k < i ? seq.slice(0, k + 1).concat(put, seq.slice(k + 1, i), seq.slice(j + 1))
                    : seq.slice(0, i).concat(seq.slice(j + 1, k + 1), put, seq.slice(k + 1));
      }
    }
    return { seq: seq, cost: costOf(seq) };
  };

  let best = improve(greedy(null));
  const better = r => { if (r.cost < best.cost - EPS) best = r; };
  // 換幾個起手的路再試，再打散重排，避免卡在不夠好的排法
  groups.map((g, i) => i).slice(0, 12).forEach(f => better(improve(greedy(f))));
  {
    let seed = 7;                                   // 固定亂數，同一批地址每次結果都一樣
    const rnd = k => { seed = (seed * 1103515245 + 12345) % 2147483648; return Math.floor(seed / 65536) % k; };
    for (let t = 0; t < (n > 40 ? 20 : 80); t++) {
      const c = [1 + rnd(n - 1), 1 + rnd(n - 1), 1 + rnd(n - 1)].sort((x, y) => x - y), q = best.seq;
      better(improve(q.slice(0, c[0]).concat(q.slice(c[1], c[2]), q.slice(c[0], c[1]), q.slice(c[2]))));
    }
  }
  return { cost: best.cost, walk: best.seq.map(o => opts[o]) };
}

/** 直線距離（公尺） */
function straightM(a, b) { return haversine(a, b) * 1000; }

/** 把 orderRoads 的結果攤成包裹順序 */
function toPlan(r, basis) {
  const ways = {};
  r.walk.forEach(o => {
    ways[o.g.key] = { rev: o.rev, oneWay: !!o.g.oneWay };
  });
  return { ordered: [].concat(...r.walk.map(o => o.items)), ways: ways, basis: basis };
}

/** 沒有行車距離可用時：同樣的排法，改用直線距離，也不判斷單行道 */
function planStraight(start, stops, side, end) {
  return toPlan(orderRoads(start, groupByRoad(stops), side || 'asc', straightM, end), 'line');
}

/**
 * 用行車距離排。measure(origins, dests) 由 api.js 提供，
 * 回傳 rows[i][j] = { m: 公尺, s: 秒 }，走不到的是 null。
 * limit 是今天還能查幾筆；不夠用就丟錯，由呼叫端退回直線距離。
 */
async function planDriving(start, stops, side, measure, limit, end) {
  side = side || 'asc';
  end = end || start;
  const groups = groupByRoad(stops);
  const known = new Map();          // 只活在這次排序裡，排完就丟，不寫進手機
  // 用座標當代號（約 1 公尺）：同一個門牌的好幾件只問一次
  const id = p => p.lat.toFixed(5) + ',' + p.lng.toFixed(5);
  const pair = (a, b) => id(a) + '>' + id(b);
  const same = (a, b) => id(a) === id(b);
  let left = limit;

  const ask = async (origins, dests) => {
    left -= origins.length * dests.length;
    const rows = await measure(origins, dests);
    origins.forEach((a, i) => dests.forEach((b, j) => {
      const c = rows[i][j];
      // 走不到的給一個很大的成本，不是無限大，免得只剩這條路時排不出來
      known.set(pair(a, b), c ? { m: c.m, s: c.s, cost: c.m + c.s * M_PER_SEC }
                              : { m: Infinity, cost: straightM(a, b) * 5 + 5000 });
    }));
  };

  // 一、每條路量頭尾兩個方向，判斷單行道
  const long = groups.filter(g => g.lo !== g.hi && !same(g.lo, g.hi));
  if (long.length * 2 > left) throw new Error(QUOTA_MSG);
  await pool(long, 6, async g => {
    await Promise.all([ask([g.lo], [g.hi]), ask([g.hi], [g.lo])]);
    const a = known.get(pair(g.lo, g.hi)).m, b = known.get(pair(g.hi, g.lo)).m;
    const st = straightM(g.lo, g.hi);
    if (g.items[0].parsed.road && st >= 40) g.oneWay = detectOneWay(a, b, st);
  });

  // 二、路和路之間：只量最近的 6 條，額度不夠時少量幾條
  const ends = g => {
    const w = walkOptions(g, side, () => 0);
    const uniq = arr => arr.filter((p, i) => arr.findIndex(q => same(p, q)) === i);
    return { ins: uniq(w.map(o => o.a)), outs: uniq(w.map(o => o.b)) };
  };
  const en = groups.map(ends);
  const gap = (x, y) => Math.min(...en[x].outs.map(a => Math.min(...en[y].ins.map(b => straightM(a, b)))));
  const near = groups.map((g, i) => groups.map((h, j) => j).filter(j => j !== i)
    .sort((x, y) => gap(i, x) - gap(i, y)));
  const batches = k => groups.map((g, i) => ({
    from: en[i].outs,
    to: [end].concat(...near[i].slice(0, k).map(j => en[j].ins))
  })).concat([{ from: [start], to: [].concat(...en.map(e => e.ins)) }]);
  let jobs = null;
  for (let k = 6; k >= 3 && !jobs; k--) {
    const b = batches(k);
    if (b.reduce((t, x) => t + x.from.length * x.to.length, 0) <= left) jobs = b;
  }
  if (!jobs) throw new Error(QUOTA_MSG);
  await pool(jobs, 6, async j => {
    for (const to of chunk(j.to, Math.floor(600 / j.from.length))) await ask(j.from, to);
  });

  // 沒量過的兩條路先用直線距離推估，刻意估得偏遠，量過的才會優先
  const dist = (a, b) => {
    if (same(a, b)) return 0;
    const v = known.get(pair(a, b));
    return v ? v.cost : straightM(a, b) * 1.7 + 200;
  };
  const measured = (a, b) => same(a, b) || known.has(pair(a, b));

  // 三、排；如果排出來的接法有沒量過的，補量那幾段再排一次
  let r = orderRoads(start, groups, side, dist, end);
  for (let round = 0; round < 3; round++) {
    const miss = [];
    for (let i = 0; i < r.walk.length - 1; i++) {
      const a = r.walk[i].b, b = r.walk[i + 1].a;
      if (!measured(a, b)) miss.push([a, b]);
    }
    if (!miss.length || miss.length > left) break;
    await pool(miss, 6, x => ask([x[0]], [x[1]]));
    r = orderRoads(start, groups, side, dist, end);
  }
  const plan = toPlan(r, 'road');
  // 給 fitWindows 用：量過的用行車距離，沒量過的粗估。一樣只活在這次排序裡
  plan.leg = (a, b) => {
    const v = !same(a, b) && known.get(pair(a, b));
    return v && isFinite(v.m) ? { m: v.m, s: v.s } : guessLeg(a, b);
  };
  return plan;
}

const QUOTA_MSG = '今天的查詢次數用完了';

/** 同時最多跑 n 個，任何一個失敗就整批失敗 */
async function pool(items, n, run) {
  let i = 0, stop = false;
  const worker = async () => {
    while (i < items.length && !stop) {
      try { await run(items[i++]); }
      catch (e) { stop = true; throw e; }      // 一個失敗，其他的就不要再送出去
    }
  };
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, worker));
}

/** 純地理排序（一律用直線距離） */
function planGeo(start, stops) {
  if (stops.length < 2) return { ordered: stops.slice(), groups: null };
  const r = twoOpt(start, nearestNeighbour(start, stops), start);
  return { ordered: r.order, groups: null };
}

function avg(a) { return a.reduce((x, y) => x + y, 0) / a.length; }

/**
 * 同一條路（或巷弄）內的門牌走法
 *  asc      依號碼遞增，不分單雙 —— 騎車邊走邊投兩側
 *  oddfirst 單號遞增走完，再走雙號遞增 —— 走完一邊換另一邊
 *  loop     單號遞增、雙號遞減 —— 繞一圈回到路口
 */
function sideComparator(side) {
  return (a, b) => {
    const pa = a.parsed, pb = b.parsed;
    const na = pa.no || 0, nb = pb.no || 0;
    const oa = na % 2, ob = nb % 2;

    if (side !== 'asc' && oa !== ob) return ob - oa;      // 單號那一組排前面

    if (na !== nb) {
      const desc = (side === 'loop' && oa === 0);         // loop 的雙號側遞減
      return desc ? nb - na : na - nb;
    }
    if ((pa.sub || 0) !== (pb.sub || 0)) return (pa.sub || 0) - (pb.sub || 0);
    return (pa.floor || 0) - (pb.floor || 0);
  };
}

/** 責任範圍檢查 */
function inBounds(pt, b) {
  if (!b) return true;
  const n = +b.north, s = +b.south, e = +b.east, w = +b.west;
  if ([n, s, e, w].some(v => !isFinite(v))) return true;
  return pt.lat <= n && pt.lat >= s && pt.lng <= e && pt.lng >= w;
}

/** 把順序切成每段最多 n 站，供分段導航 */
function chunk(arr, n) {
  const out = [];
  for (let i = 0; i < arr.length; i += n) out.push(arr.slice(i, i + n));
  return out;
}
