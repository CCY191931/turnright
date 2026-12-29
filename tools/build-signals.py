#!/usr/bin/env python3
"""把「臺北市號誌位置」的檔案轉成 App 用的 data/signals.json。

用法：python3 tools/build-signals.py 下載的檔案.csv 2023-07-06
資料來源：臺北市交通管制工程處，政府資料開放授權條款第 1 版
https://data.gov.tw/dataset/121890
"""
import csv, json, math, re, sys
from pathlib import Path

src, date = Path(sys.argv[1]), sys.argv[2]
raw = src.read_bytes()
for enc in ('utf-8-sig', 'cp950'):
    try:
        text = raw.decode(enc); break
    except UnicodeDecodeError:
        continue
else:
    sys.exit('看不懂這個檔案的編碼')
rows = list(csv.reader(text.splitlines(), delimiter='\t' if '\t' in text.split('\n')[0] else ','))
head = [h.strip() for h in rows[0]]
ix, iy, ip = (next(i for i, h in enumerate(head) if k in h) for k in ('經度', '緯度', '地點'))

drop = {'座標空白或不在臺北': 0, '機房、測試與車道管制設備': 0, '閃光號誌': 0, '同一個路口重複': 0}
out = []
for r in rows[1:]:
    if len(r) <= max(ix, iy, ip):
        drop['座標空白或不在臺北'] += 1; continue
    name = re.sub(r'\s+', ' ', r[ip]).strip()
    try:
        x, y = float(r[ix]), float(r[iy])
    except ValueError:
        x = y = 0
    if not (121.4 < x < 121.7 and 24.9 < y < 25.25):
        drop['座標空白或不在臺北'] += 1; continue
    if re.search(r'交控中心|工程隊|測試|機房|LCS', name):
        drop['機房、測試與車道管制設備'] += 1; continue
    if '單閃' in name or '閃光' in name:
        drop['閃光號誌'] += 1; continue
    kx = 111320 * math.cos(math.radians(y))
    if any(abs(b - y) < .0002 and math.hypot((a - x) * kx, (b - y) * 110540) < 12 for b, a in out):
        drop['同一個路口重複'] += 1; continue
    out.append((round(y, 5), round(x, 5)))
out.sort()
dst = Path(__file__).resolve().parent.parent / 'data' / 'signals.json'
dst.write_text(json.dumps({
    'source': '臺北市交通管制工程處「臺北市號誌位置」', 'url': 'https://data.gov.tw/dataset/121890',
    'license': '政府資料開放授權條款－第1版', 'date': date, 'points': out}, ensure_ascii=False, separators=(',', ':')) + '\n', encoding='utf-8')
print('原始 %d 筆，留下 %d 個路口，%.0f KB' % (len(rows) - 1, len(out), dst.stat().st_size / 1024), drop)
