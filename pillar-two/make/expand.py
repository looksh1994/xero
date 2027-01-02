"""Grow the 20-entity base workbook to 100 entities and 40 countries.

Every sheet keeps its layout; only the repeating blocks listed in BLOCKS grow.
References, named ranges, formats and validation follow, as they would after an
"insert rows" in Excel. New lines continue the pattern of lines 18 and 19.
Writes workbook.xlsx (the download template) and model.json (used by the page).
"""
import copy, json, re, sys
from collections import OrderedDict
import openpyxl
from openpyxl.formatting.formatting import ConditionalFormattingList
from openpyxl.utils import get_column_letter as L, column_index_from_string as C
from openpyxl.worksheet.cell_range import CellRange

N, NC, NS = 100, 40, 30
# sheet -> [(axis, first, last, step, new count, kind)]
BLOCKS = {
 'Home': [('r',28,47,1,N,'e')], 'Countries': [('r',8,22,1,NC,'c')], 'Entities': [('r',9,28,1,N,'e')],
 'GroupChart': [('r',7,66,3,N,'e')], 'GloBE_Income': [('c',5,24,1,N,'e')], 'Covered_Tax': [('c',5,24,1,N,'e')],
 'SBIE': [('r',8,27,1,N,'e')], 'SafeHarbour': [('r',8,22,1,NC,'c'),('r',28,42,1,NC,'c')],
 'TopUp': [('r',8,27,1,N,'e'),('r',35,54,1,N,'e')], 'DTT': [('r',19,26,1,NS,'s'),('r',34,53,1,N,'e')],
 'MTT': [('r',7,26,1,N,'e'),('r',31,50,1,N,'e')],
 'Ownership': [('r',7,26,1,N,'e'),('c',17,36,1,N,'e'),('c',38,57,1,N,'e')],
}
TOK = re.compile(r'"(?:[^"]|"")*"|((?:\'[^\']+\'|[A-Za-z_][\w.]*)!)?(\$?)([A-Z]{1,3})(\$?)(\d+)(?::(\$?)([A-Z]{1,3})(\$?)(\d+))?(?![\w(])')

def grow(sheet, axis, x, end=False):
    add = 0
    for a, f, l, st, n, _ in BLOCKS.get(sheet, []):
        if a != axis: continue
        g = n*st - (l-f+1)
        if l < x or (end and l == x): add += g
    return x + add

def fix(f, sheet):
    def sub(m):
        if m.group(0)[0] == '"': return m.group(0)
        s = (m.group(1) or '')[:-1].strip("'") or sheet
        o = (m.group(1) or '') + m.group(2) + L(grow(s,'c',C(m.group(3)))) + m.group(4) + str(grow(s,'r',int(m.group(5))))
        if m.group(7): o += ':' + m.group(6) + L(grow(s,'c',C(m.group(7)),m.group(3)!=m.group(7))) + m.group(8) + str(grow(s,'r',int(m.group(9)),m.group(5)!=m.group(9)))
        return o
    return TOK.sub(sub, f)

NUM = re.compile(r'(?<![A-Za-z_.\d])(\$?)([A-Z]{1,3})(\$?)(\d+)(?![\w(])|\d+(?:\.\d+)?')
def series(a, b, k):
    """Continue the pattern a (k=0), b (k=1) to step k."""
    if a == b or not isinstance(a, str): return a if a == b or a is None else a + (b-a)*k
    A, Bm = list(NUM.finditer(a)), list(NUM.finditer(b))
    assert len(A) == len(Bm) and NUM.sub('#',a) == NUM.sub('#',b), (a, b)
    out, p = '', 0
    for x, y in zip(A, Bm):
        out += a[p:x.start()]; p = x.end()
        if x.group(2):
            c0, c1, r0, r1 = C(x.group(2)), C(y.group(2)), int(x.group(4)), int(y.group(4))
            code = a[x.start()-1:x.start()] == '"' or a == x.group(0)   # entity code such as E18
            r = r0+(r1-r0)*k
            out += x.group(1)+L(c0+(c1-c0)*k)+x.group(3)+(str(r).zfill(2) if code else str(r))
        elif '.' in x.group(0): out += x.group(0)
        else: out += str(int(x.group(0))+(int(y.group(0))-int(x.group(0)))*k)
    return out + a[p:]

src = openpyxl.load_workbook(sys.argv[1]); base = json.load(open(sys.argv[2])); out = sys.argv[3]
inputs = {s+'!'+a for s, d in base['s'].items() for a, v in d['c'].items() if v[2]}
known = {s+'!'+a for s, d in base['s'].items() for a in d['c']}
isin, inmodel = set(), set()

for ws in src:
    t = ws.title; B = BLOCKS.get(t, [])
    old = ws._cells; merges = [str(m) for m in ws.merged_cells.ranges]
    for m in merges: ws.unmerge_cells(m)
    old = dict(ws._cells); ws._cells = {}
    rd = {r: d for r, d in ws.row_dimensions.items()}; cd = {k: d for k, d in ws.column_dimensions.items()}
    def put(src_cell, r, c, v, okey):
        n = ws.cell(r, c); n._style = copy.copy(src_cell._style); n.value = v
        if src_cell.hyperlink:
            h = copy.copy(src_cell.hyperlink); h.ref = n.coordinate; n.hyperlink = h; n._style = copy.copy(src_cell._style)
        k = t+'!'+okey; nk = t+'!'+n.coordinate
        if k in inputs: isin.add(nk)
        if k in known: inmodel.add(nk)
    for (r, c), x in sorted(old.items()):
        v = fix(x.value, t) if isinstance(x.value, str) and x.value.startswith('=') else x.value
        put(x, grow(t,'r',r), grow(t,'c',c), v, x.coordinate)
    # new lines
    for a, f, l, st, n, kind in B:
        if t == 'Ownership' and a == 'c': continue                 # matrices written below
        cnt = (l-f+1)//st; i0, i1 = cnt-3, cnt-2
        base_line = lambda i, o: grow(t, a, f) + i*st + o
        cells = {}
        for (r, c), x in old.items():
            p = r if a == 'r' else c
            if f+i0*st <= p <= l: cells[(p-f)//st, (p-f) % st, c if a == 'r' else r] = x
        for (i, o, q), x in cells.items():
            if i != i0: continue
            y = cells[i1, o, q]; q2 = grow(t, 'c' if a == 'r' else 'r', q)
            pos = lambda ln: (ln, q2) if a == 'r' else (q2, ln)
            v0, v1 = (ws.cell(*pos(base_line(j, o))).value for j in (i0, i1))
            if t == 'Ownership' and q >= 17: continue          # matrices written below
            for k in range(cnt-1, n):
                v = series(v0, v1, k-i0) if not isinstance(v0, bool) else v0
                if t == 'GroupChart' and k == n-1 and isinstance(v, str): v = re.sub(r'[T-Z]%d>0' % base_line(n, 0), '0>0', v)
                if k == cnt-1 and t != 'GroupChart':
                    want = ws.cell(*pos(base_line(k, o))).value
                    assert v == want, (t, a, k, o, q, v, want); continue
                put(y, *pos(base_line(k, o)), v, y.coordinate)
    if t == 'Ownership':
        q0, a0, r0 = C('Q'), grow(t,'c',C('AL')), 7; lr = r0+N-1; lq, la = q0+N-1, a0+N-1
        sty = {(i, j): (old[r0+min(i,19), q0+min(j,19)], old[r0+min(i,19), C('AL')+min(j,19)]) for i in range(N) for j in range(N)}
        for i in range(N):
            r = r0+i
            for j in range(N):
                cq, ca = L(q0+j), L(a0+j)
                v = f'=$B{r}' if i == j else 0 if j > i else f'=IF($B{r}=0,0,IF($O{r}=0,0,Entities!$F{r+2}*INDEX({cq}$7:{cq}${r-1},$O{r}))+IF($P{r}=0,0,Entities!$H{r+2}*INDEX({cq}$7:{cq}${r-1},$P{r})))'
                tail = f'-SUMPRODUCT(MMULT({L(a0+j+1)}{r}:{L(la)}{r},{cq}{r0+j+1}:{cq}{lr}))' if j < N-1 else ''
                w = f'=IF(OR($B{r}=0,$D{r}="EX",$N${r0+j}=0,$C{r}=$C${r0+j}),0,ROUND(MAX(0,{cq}{r}{tail}),10))'
                for v2, col, sc in ((v, q0+j, sty[i,j][0]), (w, a0+j, sty[i,j][1])):
                    if i < 20 and j < 18: assert ws.cell(r, col).value == v2, (r, col, ws.cell(r, col).value, v2)
                    else: put(sc, r, col, v2, sc.coordinate)
            # path codes need three digits so that A100 sorts after A099
            ws.cell(r, 7).value = re.sub(r'"A(\d+)"\)$', lambda m: f'"A{int(m[1]):03d}")', re.sub(r'&"A\d+"\)', f'&"A{i+1:03d}")', ws.cell(r, 7).value.replace('"A01"', '"A001"')))
        for j in range(N):
            for s0, c0 in ((old[6, C('AJ')], q0), (old[6, C('BE')], a0)): put(s0, 6, c0+j, f'E{j+1:02d}', s0.coordinate)
    # merged cells
    def per(rng, fn):
        cr = CellRange(rng); fn(cr)
        for a, f, l, st, n, kind in B:
            cnt = (l-f+1)//st; lo, hi = (cr.min_row, cr.max_row) if a == 'r' else (cr.min_col, cr.max_col)
            if lo >= f+(cnt-1)*st and hi <= l:
                for k in range(cnt, n): yield a, (k-cnt+1)*st, cr
    def shifted(cr, a, d):
        x = CellRange(cr.coord); x.shift(row_shift=d if a == 'r' else 0, col_shift=d if a == 'c' else 0); return x.coord
    def moved(rng):
        cr = CellRange(rng); return CellRange(min_col=grow(t,'c',cr.min_col), max_col=grow(t,'c',cr.max_col,cr.max_col > cr.min_col), min_row=grow(t,'r',cr.min_row), max_row=grow(t,'r',cr.max_row,cr.max_row > cr.min_row)).coord
    for m in merges:
        ws.merge_cells(moved(m))
        for a, d, cr in per(m, lambda c: None): ws.merge_cells(shifted(cr, a, d))
    # conditional formats
    cf = ws.conditional_formatting; ws.conditional_formatting = ConditionalFormattingList()
    for rngs, rules in list(cf._cf_rules.items()):
        for rng in str(rngs.sqref).split():
            extra = list(per(rng, lambda c: None)) if t == 'GroupChart' else []
            for rule in rules:
                q = copy.copy(rule); q.formula = [fix('='+x, t)[1:] for x in rule.formula]; ws.conditional_formatting.add(moved(rng), q)
                for a, d, cr in extra:
                    z = copy.copy(q); z.formula = [re.sub(r'(\$?[A-Z]{1,2}\$?)(\d+)', lambda m: m[1]+str(int(m[2])+d), x) for x in q.formula]; ws.conditional_formatting.add(shifted(cr, a, d), z)
    for dv in ws.data_validations.dataValidation:
        dv.sqref = type(dv.sqref)(' '.join(moved(x) for x in str(dv.sqref).split()))
        if dv.type == 'list' and dv.formula1[0] != '"': dv.formula1 = fix('='+dv.formula1, t)[1:]
    if ws.print_area: ws.print_area = 'A1:P%d' % (6+3*N) if t == 'GroupChart' else ws.print_area
    # heights, widths, and the lines that stay hidden until they are used
    from openpyxl.worksheet.dimensions import RowDimension, ColumnDimension, DimensionHolder
    hr = {r: d.height for r, d in rd.items() if d.height}; ws.row_dimensions.clear()
    for r, h in hr.items(): ws.row_dimensions[grow(t,'r',r)].height = h
    wc = {}
    for k, d in cd.items():
        for c in range(d.min or C(k), (d.max or C(k))+1): wc[c] = (d.width, d.hidden)
    ws.column_dimensions = DimensionHolder(worksheet=ws)
    for c, (w, h) in wc.items(): x = L(grow(t,'c',c)); ws.column_dimensions[x] = ColumnDimension(ws, index=x, width=w, hidden=h)
    for a, f, l, st, n, kind in B:
        cnt = (l-f+1)//st; f2 = grow(t,a,f)
        for k in range(cnt, n):
            for o in range(st):
                x = f2+k*st+o
                if a == 'r':
                    h = hr.get(f+(cnt-1)*st+o)
                    if h: ws.row_dimensions[x].height = h
                    ws.row_dimensions[x].hidden = True
                else: w = wc.get(l, (None, False)); ws.column_dimensions[L(x)] = ColumnDimension(ws, index=L(x), width=w[0] or 13, hidden=True)

for n, d in src.defined_names.items(): d.attr_text = fix('='+d.attr_text, '')[1:]
def text(s, a, v):
    c = src[s][a]; assert c.value and not str(c.value).startswith('='), (s, a); c.value = v
text('Entities', 'A2', f'One line per entity, up to {N}. E01 must be the ultimate parent. Lines after E20 are hidden until used: select the lines around them, then Unhide.')
text('Manual', 'B7', f'{N} entities, {NC} countries, 7 levels in the group chart. Lines after the 20th are hidden until used.')
src['Checks']['C23'].value = src['Checks']['C23'].value.replace('<=8', f'<={NS}')
text('Checks', 'D23', f'DTT section B lists the first {NS}; the total is still complete')
def block(s, i): a, f, l, st, n, k = BLOCKS[s][i]; return grow(s, a, f)
text('Filing', 'J12', f"Amount in MTT, cell H{grow('MTT','r',27)}")

# review sheet: filled in by the page, read back when the workbook is opened again
from openpyxl.styles import Font, PatternFill, Alignment
rv = src.create_sheet('Review', src.sheetnames.index('Checks')+1); rv.sheet_view.showGridLines = False
for c, w in zip('ABCDE', (26, 16, 46, 22, 60)): rv.column_dimensions[c].width = w
rv['A1'] = 'Review notes'; rv['A1'].font = Font(name='Arial', size=16, bold=True, color='1F3A5F')
rv['A2'] = 'Report details, sign-off and the source of each figure. Written by the Singapore Pillar Two tool.'; rv['A2'].font = Font(name='Arial', size=10, color='5A6675')
rv['A3'] = '◄ Home'; rv['A3'].hyperlink = openpyxl.worksheet.hyperlink.Hyperlink(ref='A3', location="'Home'!A1"); rv['A3'].font = Font(name='Arial', size=10, color='2A7F78', underline='single')
for i, h in enumerate(('Section', 'Cell', 'Item', 'Value', 'Source or note'), 1):
    c = rv.cell(5, i, h); c.font = Font(name='Arial', size=10, bold=True, color='FFFFFF'); c.fill = PatternFill('solid', fgColor='1F3A5F')
c = rv.cell(6, 1, 'REVIEW_ROWS'); c.font = Font(name='Arial', size=10); c.alignment = Alignment(wrap_text=True, vertical='top')
rv.page_setup.orientation = 'landscape'; rv.page_setup.fitToWidth = 1; rv.page_setup.fitToHeight = 0; rv.sheet_properties.pageSetUpPr = openpyxl.worksheet.properties.PageSetupProperties(fitToPage=True)
src.save(out+'/workbook.xlsx')

nf = list(base['nf']); M = OrderedDict(nf=nf, s=OrderedDict(), names=OrderedDict())
for n in base['names']: M['names'][n] = src.defined_names[n].attr_text
from datetime import datetime
def val(v): return (v-datetime(1899,12,30)).days if isinstance(v, datetime) else v
for s in base['s']:
    ws = src[s]; c = OrderedDict()
    for row in ws.iter_rows():
        for x in row:
            k = s+'!'+x.coordinate
            if k not in inmodel: continue
            f = x.number_format
            if f not in nf: nf.append(f)
            c[x.coordinate] = [val(x.value), nf.index(f), 1 if k in isin else 0]
    dv = []
    for d in ws.data_validations.dataValidation:
        if d.type == 'list': dv.append([str(d.sqref), d.formula1])
    M['s'][s] = dict(c=c, dv=dv)
M['sample'] = {k: v for k, v in base['sample'].items()}
M['blk'] = {s: [[a, grow(s,a,f), st, (l-f+1)//st, n, k] for a, f, l, st, n, k in b] for s, b in BLOCKS.items()}
M['lim'] = dict(e=N, c=NC, s=NS)
json.dump(M, open(out+'/model.json', 'w'), ensure_ascii=False, separators=(',', ':'))
print('cells', sum(len(v['c']) for v in M['s'].values()), 'formats', nf)
