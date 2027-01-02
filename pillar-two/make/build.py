"""Join the source files into one HTML file that works offline. Run: python3 make/build.py"""
import base64, gzip, json, os, subprocess, sys
here = os.path.dirname(os.path.abspath(__file__)); root = os.path.dirname(here); src = os.path.join(root, 'src')
r = lambda p: open(os.path.join(src, p), encoding='utf-8', newline='').read()
subprocess.run([sys.executable, here+'/expand.py', here+'/base-20-entities.xlsx', here+'/base-model.json', here], check=True)
b = lambda p, z=False: base64.b64encode(gzip.compress(open(os.path.join(here, p), 'rb').read(), 9, mtime=0) if z else open(os.path.join(here, p), 'rb').read()).decode()
data = f'const MODEL="{b("model.json", True)}",TEMPLATE="{b("workbook.xlsx")}",SRC={r("sources.json").strip()};'
app = "(()=>{" + '\n'.join(r(f) for f in ('1-core.js', '2-view.js', '3-tools.js', '4-files.js', '5-report.js', '6-main.js')) + "})();"
js = lambda s: '<script>' + s.replace('</script', '<\\/script') + '</script>'
out = r('page.html') + js(r('fflate.js')) + js(r('jspdf.js')) + js(r('autotable.js')) + '\n' + js(data) + js(r('engine.js')) + js(app) + '</body></html>\n'
p = os.path.join(root, 'Singapore_Pillar_Two_Tool.html'); open(p, 'w', encoding='utf-8', newline='').write(out); print(p, len(out)//1024, 'KB')
