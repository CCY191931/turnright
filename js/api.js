/* =========================================================
 * api.js — 影像壓縮、Gemini OCR、Google 地理編碼與路線
 * 所有金鑰都只從 localStorage 讀，不送往任何第三方
 * ======================================================= */

/* ---------------------------------------------------------
 * 影像：縮到最長邊 1280px、JPEG 0.8
 * 手機拍的 4000px 原圖直接上傳既慢又耗 token
 * ------------------------------------------------------- */
async function compressImage(file, maxEdge = 1280, quality = 0.8) {
  let bmp;
  try {
    bmp = await createImageBitmap(file, { imageOrientation: 'from-image' });
  } catch (e) {
    bmp = await new Promise((res, rej) => {
      const img = new Image();
      img.onload = () => res(img);
      img.onerror = () => rej(new Error('這張照片打不開，換一張試試'));
      img.src = URL.createObjectURL(file);
    });
  }
  const w = bmp.width, h = bmp.height;
  const scale = Math.min(1, maxEdge / Math.max(w, h));
  const cw = Math.round(w * scale), ch = Math.round(h * scale);

  const cv = document.createElement('canvas');
  cv.width = cw; cv.height = ch;
  cv.getContext('2d').drawImage(bmp, 0, 0, cw, ch);
  if (bmp.close) bmp.close();                       // 一次選很多張時，手機記憶體才夠
  else if (bmp.src) URL.revokeObjectURL(bmp.src);

  const blob = await new Promise(r => cv.toBlob(r, 'image/jpeg', quality));
  const b64 = await new Promise(r => {
    const fr = new FileReader();
    fr.onload = () => r(String(fr.result).split(',')[1]);
    fr.readAsDataURL(blob);
  });
  return { base64: b64, bytes: blob.size, w: cw, h: ch };
}

/* ---------------------------------------------------------
 * OCR：Gemini 視覺辨識，只抓收件人資料
 * ------------------------------------------------------- */
const OCR_PROMPT = [
  '這是一張台灣包裹或郵件標籤的照片。請讀出「收件人」的資料，不是寄件人的。',
  '',
  '規則：',
  '1. address 填完整收件地址，從縣市寫到門牌號與樓層。不要含郵遞區號、姓名、電話。',
  '2. 寄件人欄位通常在上方或標示「寄件人」「發件人」「From」，請略過。',
  '3. 收件人欄位通常標示「收件人」「受件人」「To」「收」。只有一組地址時就用那一組。',
  '4. 門牌用阿拉伯數字，段用國字（例如 測試路二段100號）。',
  '5. 照片看不清楚或沒有地址時，address 填空字串。',
  '6. note 填你不確定的地方（例如某個字模糊、有兩組地址），沒有就填空字串。',
  '7. from、to 填標籤上註明的「希望送達／指定配達時間」，用 24 小時制 HH:MM。',
  '   「17:30 後送」填 from=17:30；「13 時前」填 to=13:00；「14-18 時」填 from=14:00、to=18:00。',
  '   沒有註明、寫不指定、或只有日期時，兩個都填空字串。',
  '   寄件時間、列印時間、收件時間、營業時間都不是送達時間，不要填。',
  '8. 只輸出 JSON，不要任何其他文字或程式碼框。',
  '',
  '輸出格式：{"address":"","name":"","phone":"","from":"","to":"","note":""}'
].join('\n');

async function ocrAddress(base64) {
  const st = Store.settings();
  if (!st.aiKey) throw new Error('尚未設定 Gemini API 金鑰');

  const model = (st.model || DEFAULTS.model).trim();
  const url = 'https://generativelanguage.googleapis.com/v1beta/models/'
            + encodeURIComponent(model) + ':generateContent';

  const body = {
    contents: [{
      parts: [
        { text: OCR_PROMPT },
        { inline_data: { mime_type: 'image/jpeg', data: base64 } }
      ]
    }],
    generationConfig: { temperature: 0, responseMimeType: 'application/json' }
  };

  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-goog-api-key': st.aiKey },
    body: JSON.stringify(body)
  }).catch(e => { throw Object.assign(new Error('連不上網路，請再試一次'), { net: true, detail: e.message }); });

  if (!res.ok) {
    const t = await res.text().catch(() => '');
    throw geminiFail_(res.status, t, model);
  }

  const j = await res.json();
  const txt = (((j.candidates || [])[0] || {}).content || {}).parts
    ? j.candidates[0].content.parts.map(p => p.text || '').join('')
    : '';
  if (!txt) throw new Error('辨識沒有回傳內容，請再拍一次');

  let out;
  try { out = JSON.parse(txt); }
  catch (e) {
    const m = txt.match(/\{[\s\S]*\}/);
    if (!m) throw new Error('辨識結果看不懂，請再拍一次');
    out = JSON.parse(m[0]);
  }
  return {
    address: String(out.address || '').trim(),
    name: String(out.name || '').trim(),
    phone: String(out.phone || '').trim(),
    win: makeWin(out.from, out.to),
    note: String(out.note || '').trim()
  };
}

/* 列出這把金鑰實際可用的模型。
   Google 會汰換模型代號，把名字寫死遲早會 404，所以讓 App 自己問一次。 */
async function listModels() {
  const st = Store.settings();
  if (!st.aiKey) throw new Error('尚未設定 Gemini API 金鑰');
  const res = await fetch(
    'https://generativelanguage.googleapis.com/v1beta/models?pageSize=200',
    { headers: { 'x-goog-api-key': st.aiKey } }
  );
  if (!res.ok) {
    const t = await res.text().catch(() => '');
    throw geminiFail_(res.status, t, '(列出模型)');
  }
  const j = await res.json();
  return (j.models || [])
    .filter(m => (m.supportedGenerationMethods || []).indexOf('generateContent') >= 0)
    .map(m => String(m.name || '').replace(/^models\//, ''))
    .filter(Boolean);
}

/* 從可用清單挑一個最適合拍照辨識的：優先最便宜的 flash-lite，其次 flash。
   排除預覽版、實驗版，以及專做圖片生成／語音的變體。 */
function pickOcrModel(names) {
  const ok = (names || []).filter(n =>
    !/preview|-exp|experimental|thinking|-image|-tts|audio|embedding/.test(n));
  const score = n =>
    /flash-lite/.test(n) ? 0 :
    /flash/.test(n)      ? 1 :
    /pro/.test(n)        ? 2 : 3;
  // 同類型時取字串較大的，版本號較新的會排前面
  ok.sort((a, b) => score(a) - score(b) || (a < b ? 1 : a > b ? -1 : 0));
  return ok[0] || null;
}

/** 畫面上顯示白話，detail 留給錯誤紀錄。只取 Google 的狀態代碼，不留整段回應 */
function geminiFail_(status, text, model) {
  const e = new Error(geminiErr(status, text, model));
  const m = /"status":\s*"([A-Z_]+)"/.exec(text || '');
  e.status = status;
  e.detail = 'HTTP ' + status + (m ? ' ' + m[1] : '');
  return e;
}

function geminiErr(status, text, model) {
  if (status === 400 && /API key not valid/i.test(text)) return 'Gemini 金鑰無效，請到設定頁重貼';
  if (status === 402) return 'Gemini 的預付餘額用完了，到 AI Studio 儲值後就能用';
  if (status === 403) return 'Gemini 金鑰沒有權限，確認已啟用 Generative Language API';
  if (status === 404) return '找不到模型「' + model + '」，請到設定頁換一個模型名稱';
  if (status === 429) return '超過用量上限，稍等一下再拍，或改用付費方案';
  if (status >= 500) return 'Google 伺服器忙碌，請再試一次';
  return '辨識失敗（HTTP ' + status + '）';
}

/* ---------------------------------------------------------
 * Google Maps JS API（金鑰可用「HTTP 來源」鎖網域，較安全）
 * 載入函式庫不計費；真的建立地圖（ui.js 的 ensureMap）才算一次地圖載入
 * ------------------------------------------------------- */
let _mapsPromise = null;
let _mapsLoaded = false;

function loadMaps() {
  // 已經載入過就直接用，避免重複注入（Google 會拒絕第二次）
  if (window.google && window.google.maps && window.google.maps.importLibrary) {
    _mapsLoaded = true;
    return Promise.resolve(window.google.maps);
  }
  if (_mapsPromise) return _mapsPromise;
  const key = Store.settings().mapKey;
  if (!key) return Promise.reject(new Error('尚未設定 Google Maps API 金鑰'));

  _mapsPromise = new Promise((resolve, reject) => {
    const cb = '__mapsReady' + Date.now();
    window[cb] = () => { delete window[cb]; _mapsLoaded = true; resolve(window.google.maps); };
    const s = document.createElement('script');
    s.src = 'https://maps.googleapis.com/maps/api/js'
          + '?key=' + encodeURIComponent(key)
          + '&v=weekly&libraries=maps,geocoding,routes&language=zh-TW&region=TW'
          + '&loading=async&callback=' + cb;
    s.async = true;
    s.onerror = () => { _mapsPromise = null; reject(new Error('Google Maps 載入失敗，檢查網路或金鑰')); };
    document.head.appendChild(s);
    window.gm_authFailure = () => {
      _mapsPromise = null;
      // 函式庫載入之後才被拒絕的話，下面的 reject 已經沒人在等，要自己記
      if (_mapsLoaded) ErrLog.add('載入地圖', 'Google Maps 金鑰被拒絕');
      reject(new Error('Google Maps 金鑰被拒絕：檢查金鑰、來源限制與帳單是否啟用'));
    };
  });
  return _mapsPromise;
}

/**
 * 地址 → 座標，優先吃快取（30 天到期自動刪除）。
 * renewAfter：快取比這個舊就提早重查；重查失敗但還沒到期時，先用舊的。
 */
async function geocode(address, renewAfter) {
  const key = normalizeAddr(address);
  const hit = Store.geoCache()[key];
  if (hit && !(renewAfter && Date.now() - hit.t > renewAfter)) return hit;
  try { return await geocodeFresh_(address, key); }
  catch (e) { if (hit) return hit; throw e; }
}

/* 起點每天都用得到，放到第 20 天就先更新，免得剛好在沒網路的時候到期 */
const ORIGIN_RENEW_MS = 20 * 24 * 60 * 60 * 1000;
const NO_ORIGIN = '還沒填出發地址';
async function originPoint() {
  const a = (Store.settings().origin || '').trim();
  if (!a) throw new Error(NO_ORIGIN);
  return geocode(a, ORIGIN_RENEW_MS);
}

async function geocodeFresh_(address, key) {

  const maps = await loadMaps();
  const { Geocoder } = await maps.importLibrary('geocoding');
  const gc = new Geocoder();

  const res = await gc.geocode({
    address: address,
    region: 'tw',
    componentRestrictions: { country: 'TW' }
  }).catch(err => {
    const s = String(err && err.message || err);
    if (/ZERO_RESULTS/i.test(s)) throw new Error('查不到這個地址');
    if (/OVER_QUERY_LIMIT/i.test(s)) throw new Error('超過地址查詢上限，稍後再試');
    if (/REQUEST_DENIED/i.test(s)) throw Object.assign(new Error('地址查詢被拒絕：確認已啟用 Geocoding API'), { detail: s });
    throw new Error('地址查詢失敗：' + s);
  });

  const r = (res.results || [])[0];
  if (!r) throw new Error('查不到這個地址');

  const loc = r.geometry.location;
  const pt = {
    lat: typeof loc.lat === 'function' ? loc.lat() : loc.lat,
    lng: typeof loc.lng === 'function' ? loc.lng() : loc.lng,
    formatted: r.formatted_address,
    precision: r.geometry.location_type || ''
  };
  Store.cacheGeo(key, pt);
  return pt;
}

/* ---------------------------------------------------------
 * Routes API：取回一段路的實際道路座標與距離時間
 *
 * 刻意維持在 Essentials 計費級距（每月前 10,000 次免費）：
 *   - 中途點每段最多 9 個（10 個以上會跳 Pro）
 *   - 不用 optimizeWaypointOrder（順序本機自己算）
 *   - 不要求路況感知、不設 avoidTolls
 * path 這個欄位不會提高級距。
 * ------------------------------------------------------- */
const JS_MODE = {
  DRIVING: 'DRIVING', WALKING: 'WALKING', BICYCLING: 'BICYCLING',
  TWO_WHEELER: 'DRIVING'   // 見下方說明：地圖上的線用汽車算，導航才用機車
};

/* Google 地圖網址的交通方式。機車（two-wheeler）在台灣有支援，
   而且 Maps URL 不需要金鑰也不計費，所以導航這一端可以放心用。 */
const URL_MODE = {
  DRIVING: 'driving', WALKING: 'walking',
  BICYCLING: 'bicycling', TWO_WHEELER: 'two-wheeler'
};

/* 避開高速公路與快速道路：汽車、機車都要。步行與自行車沒有這個選項。 */
function routeModifiers_(st) {
  return (st.avoidHw && (st.mode === 'DRIVING' || st.mode === 'TWO_WHEELER'))
    ? { avoidHighways: true } : null;
}

/* 每日查詢上限（筆）。20 條路排一次約 600 筆，Google 每月前 10,000 筆免費。 */
const MATRIX_DAILY_CAP = 1000;
const MATRIX_TIMEOUT_MS = 15000;

function matrixLeft() { return Math.max(0, MATRIX_DAILY_CAP - Store.usage().dayN); }

/* ---------------------------------------------------------
 * 行車距離表：從每個 origin 到每個 dest，各查一筆
 *
 * 維持在 Essentials 級距：不開即時路況、不指定車頭方向或路側、
 * 不用機車路線（那是 Enterprise，每月只有 1,000 筆免費）。
 * 結果只回傳給排序用，不存進手機，條款沒有允許保存距離與時間。
 * ------------------------------------------------------- */
async function measureMatrix(origins, dests) {
  const n = origins.length * dests.length;
  if (n > matrixLeft()) throw new Error(QUOTA_MSG);
  const st = Store.settings();
  const maps = await loadMaps();
  const { RouteMatrix } = await maps.importLibrary('routes');
  if (!RouteMatrix || !RouteMatrix.computeRouteMatrix) throw new Error('這個專案還沒啟用 Routes API');

  const ll = p => ({ lat: p.lat, lng: p.lng });
  const mod = routeModifiers_(st);
  Store.addUsage(n);                       // 先記再送，失敗也算，寧可多算
  const res = await withTimeout(RouteMatrix.computeRouteMatrix({
    origins: origins.map(p => (mod ? { waypoint: ll(p), routeModifiers: mod } : ll(p))),
    destinations: dests.map(ll),
    travelMode: JS_MODE[st.mode] || 'DRIVING',
    fields: ['distanceMeters', 'durationMillis', 'condition']
  }), MATRIX_TIMEOUT_MS);

  const rows = res && res.matrix && res.matrix.rows;
  if (!rows || rows.length !== origins.length) throw new Error('行車距離沒有回傳');
  return rows.map(r => r.items.map(it =>
    (it && !it.error && it.condition === 'ROUTE_EXISTS')
      ? { m: it.distanceMeters || 0, s: (it.durationMillis || 0) / 1000 }
      : null));
}

function withTimeout(p, ms) {
  let t;
  return Promise.race([
    p, new Promise((_, rej) => { t = setTimeout(() => rej(new Error('等太久沒有回應')), ms); })
  ]).finally(() => clearTimeout(t));
}

/** 查行車距離失敗的原因，用他看得懂的話說 */
function whyNoDriving(e) {
  const m = String(e && e.message || e);
  if (m === QUOTA_MSG) return m;
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return '沒有網路';
  if (/PERMISSION_DENIED|REQUEST_DENIED|not enabled|啟用|403/i.test(m)) return 'Routes API 還沒啟用，或金鑰沒有權限';
  if (/RESOURCE_EXHAUSTED|OVER_QUERY_LIMIT|quota|429/i.test(m)) return 'Google 的查詢上限到了';
  if (/金鑰/.test(m)) return m;
  if (/載入失敗|沒有回應|network|fetch/i.test(m)) return '連不上 Google';
  return '查不到行車距離';
}

async function routeSegment(origin, mids, destination) {
  const st = Store.settings();
  const maps = await loadMaps();
  const lib = await maps.importLibrary('routes');
  const Route = lib.Route;
  if (!Route || !Route.computeRoutes) throw new Error('這個專案還沒啟用 Routes API');

  const ll = p => ({ lat: p.lat, lng: p.lng });
  const req = {
    origin: ll(origin),
    destination: ll(destination),
    travelMode: JS_MODE[st.mode] || 'DRIVING',
    fields: ['path', 'distanceMeters', 'durationMillis', 'legs'],
    language: 'zh-TW',
    region: 'TW'
  };
  if (mids && mids.length) req.intermediates = mids.map(ll);
  const mod = routeModifiers_(st);
  if (mod) req.routeModifiers = mod;

  const res = await Route.computeRoutes(req);
  const r = (res && res.routes || [])[0];
  if (!r) throw new Error('這一段算不出路線');

  // legs 是站和站之間各自的時間與道路，算每一站幾點到要用。數量對不上就不用它
  const legs = r.legs && r.legs.length === (mids ? mids.length : 0) + 1
    ? r.legs.map(l => ({ km: (l.distanceMeters || 0) / 1000,
                         min: (l.durationMillis != null ? l.durationMillis : l.staticDurationMillis || 0) / 60000,
                         path: toPts_(l.path) }))
    : null;
  return {
    path: toLatLngs_(r.path),
    km: (r.distanceMeters || 0) / 1000,
    min: (r.durationMillis || 0) / 60000,
    legs: legs
  };
}

/* 多問幾種走法：Google 規定不能有中途點，所以一次只問一段，只用在下一站和經過「不能走」的那幾段。
   算 Compute Routes 的一次查詢，另外設每日上限。 */
const ALT_DAILY_CAP = 200;
async function routeChoices(origin, destination) {
  if ((Store.usage().altN || 0) >= ALT_DAILY_CAP) throw new Error(QUOTA_MSG);
  const st = Store.settings();
  const maps = await loadMaps();
  const { Route } = await maps.importLibrary('routes');
  if (!Route || !Route.computeRoutes) throw new Error('這個專案還沒啟用 Routes API');
  const req = {
    origin: { lat: origin.lat, lng: origin.lng },
    destination: { lat: destination.lat, lng: destination.lng },
    travelMode: JS_MODE[st.mode] || 'DRIVING',
    computeAlternativeRoutes: true,
    fields: ['path', 'distanceMeters', 'durationMillis', 'description'],
    language: 'zh-TW', region: 'TW'
  };
  const mod = routeModifiers_(st);
  if (mod) req.routeModifiers = mod;
  Store.addAltUse();
  const res = await withTimeout(Route.computeRoutes(req), MATRIX_TIMEOUT_MS);
  return (res && res.routes || []).map(r => ({
    path: toPts_(r.path), km: (r.distanceMeters || 0) / 1000,
    min: (r.durationMillis || 0) / 60000, name: String(r.description || '').trim()
  })).filter(r => r.path.length > 1);
}

function toPts_(path) { return toLatLngs_(path).map(p => ({ lat: p[0], lng: p[1] })); }

/** 紅綠燈位置，跟 App 一起放在網站上。沒有這個檔案就當作沒有這項功能 */
async function loadSignals() {
  try {
    const r = await fetch('data/signals.json');
    if (!r.ok) return null;
    const j = await r.json();
    if (typeof document !== 'undefined' && document.getElementById('sigDate')) document.getElementById('sigDate').textContent = j.date ? '（' + j.date + ' 的版本）' : '';
    return Array.isArray(j.points) && j.points.length ? j.points : null;
  } catch (e) { return null; }
}

/** path 可能是 LatLngAltitude 物件或帶 lat()/lng() 方法，兩種都接 */
function toLatLngs_(path) {
  if (!path || !path.length) return [];
  const out = [];
  for (const p of path) {
    const lat = typeof p.lat === 'function' ? p.lat() : p.lat;
    const lng = typeof p.lng === 'function' ? p.lng() : p.lng;
    if (isFinite(lat) && isFinite(lng)) out.push([lat, lng]);
  }
  return out;
}

/* ---------------------------------------------------------
 * Google 地圖導航連結（一段最多 9 個途經點）
 * ------------------------------------------------------- */
/** 單點導航：不給起點，Google 會用他當下的位置 */
/* 6 位小數約 0.1 公尺，夠精確了；浮點數原樣帶出來會有一長串沒意義的尾數 */
function ll6(p) { return p.lat.toFixed(6) + ',' + p.lng.toFixed(6); }

function navToUrl(stop, mode, via) {
  return 'https://www.google.com/maps/dir/?api=1&travelmode=' + (URL_MODE[mode] || 'driving')
       + '&destination=' + ll6(stop) + (via ? '&waypoints=' + ll6(via) : '');
}

function navUrl(origin, stops, mode) {
  const last = stops[stops.length - 1];
  const mids = stops.slice(0, -1).slice(0, 9);   // Google 的上限就是 9 個中繼點
  let u = 'https://www.google.com/maps/dir/?api=1'
        + '&origin=' + ll6(origin)
        + '&destination=' + ll6(last)
        + '&travelmode=' + (URL_MODE[mode] || 'driving');
  if (mids.length) u += '&waypoints=' + mids.map(ll6).join('%7C');
  return u;
}

/* 這條路一次能交給 Google 地圖幾站。超過的要讓使用者知道，不能默默吃掉。 */
function navCapacity(n) { return Math.min(n, 10); }
