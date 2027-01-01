# FX tax analyser

`fx-tax-analyser.html` is the finished tool: one file, opened in Chrome or Edge, working offline.

It reads a client's GL, P&L and balance sheet (Excel, CSV, PDF, scanned PDF or image), rebuilds the
debit and credit behind each exchange difference, proposes a revenue or capital nature, and exports a
formula-linked Excel workbook, a PDF and a re-openable JSON.

    npm install && npm run build   # rebuild the HTML file
    npm test                       # engine tests

- `src/ledger.js` reads ledgers and rebuilds journals
- `src/classify.js` holds ledger categories, tax nature, realised / unrealised rules and the P&L comparison
- `src/excel.js` writes the workbook; each figure links back to the original sheet cell
