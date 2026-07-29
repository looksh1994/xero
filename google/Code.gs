/**
 * Web app entry point for the Ledger app.
 *
 * SETUP:
 * 1. In Google Sheets (or any Drive doc): Extensions > Apps Script.
 * 2. Create a script file named "Code" and paste in Code.gs.
 * 3. Create an HTML file named "Index" (File > New > HTML) and paste in Index.html.
 * 4. Deploy > New deployment > type "Web app".
 *      Execute as: Me
 *      Who has access: Only myself (or Anyone with the link, to share it)
 * 5. Open the Web app URL. Each browser/profile that opens it gets its own
 *    local ledger (data lives in that browser's IndexedDB, inside the Apps
 *    Script sandbox origin) — it is not shared between people or devices.
 */

function doGet() {
  return HtmlService.createHtmlOutputFromFile('Index')
    .setTitle('Ledger')
    .addMetaTag('viewport', 'width=device-width, initial-scale=1');
}
