import json
import pathlib
root=pathlib.Path(__file__).resolve().parents[1]
ev=json.loads((root/'reports/label-evidence.json').read_text(encoding='utf-8'))
types=['低位放量涨停','老龙反抽','主力洗盘','突破回踩','二波低吸','分歧转一致','龙头首阴','缩量回踩阴线','高位放量滞涨','跌破20日线','断板首日','断板次日大幅高开']
sig={}
for key in types:
    item=ev['labels'][key];s=item['horizons']['5']
    sig[key]={'n':s['n'],'days':s['days'],'net':s['net'],'lift':s['dailyLift'],'t':s['hacT'],
              'ci':s['dailyCI'],'status':item['status'],
              'regimes':{k:{'n':v['n'],'days':v['days'],'win':v.get('winNet')} for k,v in item['regimes'].items()}}
data={'generated':'2026-12-01','window':['2023-01-03','2026-11-27'],
      'regimeBounds':{'ztP60':55,'ztP40':48},'sig':sig}
p=root/'www/js/engine.js';s=p.read_text(encoding='utf-8');a=s.index('  var SIGNAL_EVIDENCE = {')
start=s.index('{',a);depth=0;quoted=False;escaped=False;b=None
for i in range(start,len(s)):
    c=s[i]
    if quoted:
        if escaped: escaped=False
        elif c=='\\': escaped=True
        elif c=='"': quoted=False
    elif c=='"': quoted=True
    elif c=='{': depth+=1
    elif c=='}':
        depth-=1
        if depth==0: b=i+2;break
assert b is not None and s[b-1]==';'
compact=lambda x:json.dumps(x,ensure_ascii=False,separators=(',',':'))
rows=['  var SIGNAL_EVIDENCE = {',"    generated: '2026-12-01',",
      "    window: ['2023-01-03','2026-11-27'],",'    regimeBounds: {ztP60:55,ztP40:48},','    sig: {']
rows.extend('      '+compact(k)+': '+compact(v)+(',' if i<len(sig)-1 else '') for i,(k,v) in enumerate(sig.items()))
rows.extend(['    }','  };'])
s=s[:a]+'\n'.join(rows)+s[b:]
p.write_text(s,encoding='utf-8')
print('Embedded '+str(len(sig))+' summaries from audit output')
