# Singapore Pillar Two tool

`Singapore_Pillar_Two_Tool.html` is the whole tool. Open it in a browser; it works offline.

- `src/` page and scripts. `make/` the original 20-entity workbook, `expand.py` (makes it 100 entities and 40 countries) and `build.py`.
- Rebuild: `python3 make/build.py` (needs openpyxl).
- Test: `sh tests/run.sh` (needs Node with Playwright, and LibreOffice). It compares results with the original workbook and with LibreOffice, and checks the page in a browser.
