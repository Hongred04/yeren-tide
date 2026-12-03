"""Read-only source audit and a reproducible adjusted research cache from qlib."""
import hashlib
import json
import math
import pathlib
import struct

ROOT = pathlib.Path(__file__).resolve().parents[1]
config=ROOT / '.verification/data-paths.json'
PATHS = json.loads(config.read_text(encoding='utf-8')) if config.exists() else {
    'data': str(ROOT / 'data/relay-data'), 'qlib': str(ROOT / 'data/investment-dl/extracted')}
DATA = pathlib.Path(PATHS['data'])
QLIB = pathlib.Path(PATHS['qlib'])
CAL = (QLIB / 'calendars/day.txt').read_text().splitlines()
START = CAL.index('2023-01-03')
WARM = START - 250
OUT = ROOT / 'reports'
OUT.mkdir(exist_ok=True)

def valid(b):
    return all(math.isfinite(v) and v > 0 for v in b) and b[3] <= min(b[0], b[1]) + 1e-5 and b[2] + 1e-5 >= max(b[0], b[1])

health = {}
for filename in ['klines-all.json', 'klines-hfq.json']:
    source = json.loads((DATA / filename).read_text(encoding='utf-8'))
    bad_codes, invalid, count = [], 0, 0
    for code, rows in source.items():
        bad = 0
        for r in rows:
            p = [r['open'], r['close'], r['high'], r['low']] if isinstance(r, dict) else [r[1], r[4], r[2], r[3]]
            count += 1
            if not valid(p): bad += 1
        invalid += bad
        if bad: bad_codes.append({'code': code, 'invalid': bad, 'rows': len(rows)})
    health[filename] = {'codes': len(source), 'rows': count, 'invalid': invalid, 'badCodes': bad_codes,
                        'sha256': hashlib.sha256((DATA / filename).read_bytes()).hexdigest()}

# Freeze the available 1533-code research universe; it is an active-stock selection, not survivorship-free.
codes = sorted(json.loads((DATA / 'klines-all.json').read_text(encoding='utf-8')))
result = {}
errors, qbad = [], 0

def load(directory, name):
    data = (directory / (name + '.day.bin')).read_bytes()
    values = struct.unpack('<' + 'f' * (len(data) // 4), data)
    return int(values[0]), values[1:]

for code in codes:
    market = 'sh' if code.startswith(('6', '5', '9')) and not code.startswith('920') else 'bj' if code.startswith(('4', '8', '920')) else 'sz'
    try:
        series = {k: load(QLIB / 'features' / (market + code), k) for k in ['open', 'close', 'high', 'low', 'volume', 'factor', 'adjclose']}
    except (FileNotFoundError, ValueError) as exc:
        errors.append({'code': code, 'error': str(exc)})
        continue
    rows = []
    for day in range(WARM, len(CAL)):
        values = {}
        for key, (offset, array) in series.items():
            values[key] = array[day-offset] if 0 <= day-offset < len(array) else math.nan
        o,c,h,l,v,f,a = [values[k] for k in ['open','close','high','low','volume','factor','adjclose']]
        if not valid([o,c,h,l]) or not all(math.isfinite(x) and x > 0 for x in [v,f,a]):
            if math.isfinite(c) and c > 0 and not valid([o,c,h,l]): qbad += 1
            continue
        # qlib OHLC = raw * factor; adjclose is the consistent adjusted close.
        # Scaling all OHLC by adjclose / close preserves each bar and adjusted returns.
        scale = a / c
        rows.append([CAL[day], o*scale, h*scale, l*scale, a, v, c/f, day])
    if len(rows) >= 251: result[code] = rows

(OUT / 'audit-bars.json').write_text(json.dumps(result, separators=(',', ':')), encoding='utf-8')
health['qlib'] = {'codes': len(result), 'invalidOHLC': qbad, 'errors': errors,
    'calendarStart': CAL[0], 'calendarEnd': CAL[-1], 'researchStart': CAL[START],
    'adjustment': 'OHLC*(adjclose/close); rawClose=close/factor; volume unscaled',
    'selection': 'Frozen current klines-all universe; active-stock and survivorship bias remains',
    'universeSha256': hashlib.sha256('\n'.join(sorted(result)).encode()).hexdigest()}
(OUT / 'data-health.json').write_text(json.dumps(health, ensure_ascii=False, indent=2), encoding='utf-8')
print(json.dumps({k: {x:v for x,v in d.items() if x not in ['badCodes','errors']} for k,d in health.items()}, ensure_ascii=False))
