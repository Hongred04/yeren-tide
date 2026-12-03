# -*- coding: utf-8 -*-
"""
波段研究数据补抓（baostock 路线）：
腾讯 ifzq 被本机 WAF 拉黑后的备用通道。baostock 走 TCP 直连，
不受 HTTP 层风控影响（a-share-data skill 2026-11-22 实测可用）。

拉 swing-universe.json（639 只活跃股）的后复权日线（2023-01-01 起），
写入独立缓存 data/relay-data/klines-hfq-baostock-v3.json（与 validate-swing.js
同格式：{code:[{date,open,high,low,close,vol}...]}）。volume 股→手
（/100，与腾讯缓存口径一致；研究脚本只用比值，单位一致性仅为卫生）。

用法：python tools/fetch-swing-data-bs.py
"""
import io
import json
import os
import sys
import time

import baostock as bs

ROOT = os.path.dirname(os.path.abspath(__file__))
UNI = json.load(io.open(os.path.join(ROOT, 'swing-universe.json'), encoding='utf-8'))
CACHE_FILE = os.path.join(ROOT, 'relay-data', 'klines-hfq-baostock-v3.json')

CACHE = {}
if os.path.exists(CACHE_FILE):
    CACHE = json.load(io.open(CACHE_FILE, encoding='utf-8'))

START = '2023-01-01'


def bs_code(code):
    return ('sh.' if code.startswith(('6', '9', '5')) else 'sz.') + code


def fetch_one(code):
    rs = bs.query_history_k_data_plus(
        bs_code(code),
        'date,open,high,low,close,volume',
        start_date=START, end_date='2027-12-31',
        frequency='d', adjustflag='1')   # baostock: 1=后复权, 2=前复权, 3=不复权
    rows = []
    while rs.error_code == '0' and rs.next():
        r = rs.get_row_data()
        try:
            d, o, h, l, c, v = r[0], float(r[1]), float(r[2]), float(r[3]), float(r[4]), float(r[5])
        except (ValueError, IndexError):
            continue
        if c <= 0 or v <= 0:
            continue
        if not (l <= min(o, c) and h >= max(o, c)):
            raise ValueError('Invalid OHLC: ' + code + ' ' + d)
        rows.append({'date': d, 'open': o, 'high': h, 'low': l, 'close': c, 'vol': v / 100.0})
    return rows


def main():
    lg = bs.login()
    if lg.error_code != '0':
        sys.exit('baostock 登录失败: ' + lg.error_msg)
    codes = [x['code'] for x in UNI]
    todo = [c for c in codes if not (CACHE.get(c) and len(CACHE[c]) > 100)]
    print('宇宙 %d 只，待抓 %d 只（baostock hfq，%s 起）' % (len(codes), len(todo), START))
    done = fail = 0
    t0 = time.time()
    for code in todo:
        try:
            rows = fetch_one(code)
            if len(rows) > 100:
                CACHE[code] = rows
                if done % 20 == 0:
                    json.dump(CACHE, io.open(CACHE_FILE, 'w', encoding='utf-8'))
            else:
                fail += 1
        except Exception as e:
            fail += 1
            if fail < 5:
                print('  ! %s %s' % (code, e))
        done += 1
        if done % 30 == 0:
            print('  … %d/%d（失败 %d，%.0fs）' % (done, len(todo), fail, time.time() - t0))
    json.dump(CACHE, io.open(CACHE_FILE, 'w', encoding='utf-8'))
    bs.logout()
    print('✓ hfq 缓存就绪 %d 只（本轮失败 %d，用时 %.0fs）' % (len(CACHE), fail, time.time() - t0))


if __name__ == '__main__':
    main()
