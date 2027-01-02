"""Recalculate the 100-entity workbook in LibreOffice and compare with the page's engine."""
import json, subprocess, sys, openpyxl, os
from datetime import datetime
src, big, tmp = sys.argv[1:4]; d = json.load(open(big)); wb = openpyxl.load_workbook(src)
for k, v in d['over'].items(): s, a = k.split('!'); wb[s][a].value = v
wb.save(tmp+'/in.xlsx'); os.makedirs(tmp+'/out', exist_ok=True)
subprocess.run(['soffice','--headless','--convert-to','xlsx','--outdir',tmp+'/out',tmp+'/in.xlsx'], check=True, capture_output=True, timeout=540)
r = openpyxl.load_workbook(tmp+'/out/in.xlsx', data_only=True); n = bad = 0
for k, v in d['all'].items():
    s, a = k.split('!'); x = r[s][a].value
    if isinstance(x, datetime): x = (x-datetime(1899,12,30)).days
    if isinstance(x, str) and x == '': x = None
    if v == '': v = None
    if isinstance(v, bool): v = int(v)
    n += 1
    ok = abs(x-v) <= 1e-6*max(1, abs(v)) if isinstance(x,(int,float)) and isinstance(v,(int,float)) else (x or None) == (v or None)
    if not ok:
        bad += 1
        if bad < 12: print(k, 'page', repr(v), 'excel', repr(x))
print(n, 'cells compared,', bad, 'differences'); sys.exit(bad > 0)
