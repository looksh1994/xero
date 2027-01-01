# Project notes

## fx-tax-tool (FX tax analysis for Singapore tax work)
Standing requirements from the user:
- Deliver a single, offline HTML file. Client data must never leave the computer.
- Input: management accounts (BS, P&L, GL) from Xero, QuickBooks or client ERPs, in any format, including scanned PDF.
- Show the original GL and the debit / credit behind every FX difference.
- Analyse realised and unrealised differences and agree them to the P&L.
- Conclude revenue (trade) or capital nature with reference to IRAS guidance. Settlement of trade receivables / payables is trade; bank revaluation is capital unless the account is designated. Conversion between own bank accounts defaults to capital (user can override).
- Ledger defaults (trade / non-trade) are user-editable on a settings page, and the tax treatment follows.
- Unclear items are shown separately with no tax adjustment.
- Exports: JSON, PDF and Excel. The Excel holds all original data and the summary, all formula-linked.
- When unsure, ask the user.

Rebuild `fx-tax-tool/fx-tax-analyser.html` with `npm run build` after changing `src/`.
