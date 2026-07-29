/**
 * Xero -> Google Sheets sync, deployed as a web app.
 *
 * SETUP (one-time):
 * 1. In this Sheet: Extensions > Apps Script. Paste this whole file in as Code.gs.
 * 2. Add the OAuth2 library: Libraries (+) > paste script ID
 *      1B7FSrk5Zi6L1rSxxTDgDEUsPzlukDsi4KGuTMorsTQHhGBzBkMun4iDF
 *    > select latest version > identifier "OAuth2" > Add.
 * 3. Deploy > New deployment > type "Web app".
 *      Execute as: Me
 *      Who has access: Only myself (or Anyone, if you need others to open it)
 *    Click Deploy, copy the Web app URL. That URL is also your OAuth redirect URI.
 * 4. Go to https://developer.xero.com/app/manage > New app > "Web app".
 *      Redirect URI: paste the Web app URL from step 3, EXACTLY as shown.
 *    Copy the Client ID and Client secret it gives you.
 * 5. Back in Apps Script: Project Settings (gear icon) > Script Properties > add:
 *      XERO_CLIENT_ID     = <your client id>
 *      XERO_CLIENT_SECRET = <your client secret>
 * 6. Open the Web app URL in your browser, click "Authorize with Xero", log in,
 *    pick the Xero organisation to connect. You'll be redirected back and see
 *    "Success". Re-open the Web app URL any time after that to click "Sync now".
 *
 * Every sync clears and rewrites three tabs: Invoices, Contacts, BankTransactions.
 */

var XERO_API_BASE = 'https://api.xero.com/api.xro/2.0/';
var XERO_SCOPES = 'openid profile email accounting.transactions.read accounting.contacts.read accounting.settings.read offline_access';

// ---------- Web app entry point ----------

function doGet(e) {
  var service = getXeroService();

  if (e.parameter.action === 'oauthcallback' || e.parameter.code) {
    var isAuthorized = service.handleCallback(e);
    return HtmlService.createHtmlOutput(
      isAuthorized
        ? 'Success! Xero is connected. You can close this tab and reopen the web app URL to sync.'
        : 'Access denied. Go back and try authorizing again.'
    );
  }

  if (e.parameter.action === 'sync') {
    if (!service.hasAccess()) {
      return HtmlService.createHtmlOutput('Not authorized yet. <a href="' + getWebAppUrl() + '">Go back</a>');
    }
    try {
      var summary = syncAll();
      return HtmlService.createHtmlOutput(
        'Sync complete.<br>' + summary.join('<br>') +
        '<br><br><a href="' + getWebAppUrl() + '">Back</a>'
      );
    } catch (err) {
      return HtmlService.createHtmlOutput('Sync failed: ' + err + '<br><br><a href="' + getWebAppUrl() + '">Back</a>');
    }
  }

  if (!service.hasAccess()) {
    var authorizationUrl = service.getAuthorizationUrl();
    return HtmlService.createHtmlOutput(
      '<h3>Xero Sync</h3>' +
      '<p>Not connected yet.</p>' +
      '<a href="' + authorizationUrl + '">Authorize with Xero</a>'
    );
  }

  return HtmlService.createHtmlOutput(
    '<h3>Xero Sync</h3>' +
    '<p>Connected.</p>' +
    '<a href="' + getWebAppUrl() + '?action=sync">Sync now</a>' +
    '<br><br><a href="' + service.getAuthorizationUrl() + '">Re-authorize / switch organisation</a>'
  );
}

function getWebAppUrl() {
  return ScriptApp.getService().getUrl();
}

// ---------- OAuth2 ----------

function getXeroService() {
  var props = PropertiesService.getScriptProperties();
  return OAuth2.createService('xero')
    .setAuthorizationBaseUrl('https://login.xero.com/identity/connect/authorize')
    .setTokenUrl('https://identity.xero.com/connect/token')
    .setClientId(props.getProperty('XERO_CLIENT_ID'))
    .setClientSecret(props.getProperty('XERO_CLIENT_SECRET'))
    .setCallbackFunction('doGet')
    .setPropertyStore(props)
    .setScope(XERO_SCOPES)
    .setParam('response_type', 'code')
    .setTokenPayloadHandler(function(payload) {
      return payload;
    });
}

function resetXeroAuth() {
  getXeroService().reset();
}

// ---------- Xero tenant ----------

function getXeroTenantId() {
  var service = getXeroService();
  var response = UrlFetchApp.fetch('https://api.xero.com/connections', {
    headers: { Authorization: 'Bearer ' + service.getAccessToken() },
    muteHttpExceptions: true
  });
  var connections = JSON.parse(response.getContentText());
  if (!connections || !connections.length) {
    throw new Error('No Xero organisation connected. Authorize and pick an organisation first.');
  }
  return connections[0].tenantId;
}

// ---------- Sync orchestration ----------

function syncAll() {
  var service = getXeroService();
  var tenantId = getXeroTenantId();
  var summary = [];

  summary.push('Invoices: ' + syncInvoices(service, tenantId));
  summary.push('Contacts: ' + syncContacts(service, tenantId));
  summary.push('BankTransactions: ' + syncBankTransactions(service, tenantId));

  return summary;
}

function xeroGet(service, tenantId, endpoint, page) {
  var url = XERO_API_BASE + endpoint + (page ? '?page=' + page : '');
  var response = UrlFetchApp.fetch(url, {
    headers: {
      Authorization: 'Bearer ' + service.getAccessToken(),
      'Xero-tenant-id': tenantId,
      Accept: 'application/json'
    },
    muteHttpExceptions: true
  });
  var code = response.getResponseCode();
  if (code !== 200) {
    throw new Error(endpoint + ' request failed (' + code + '): ' + response.getContentText());
  }
  return JSON.parse(response.getContentText());
}

// ---------- Invoices ----------

function syncInvoices(service, tenantId) {
  var rows = [];
  var page = 1;
  while (true) {
    var data = xeroGet(service, tenantId, 'Invoices', page);
    var invoices = data.Invoices || [];
    if (!invoices.length) break;
    invoices.forEach(function(inv) {
      rows.push([
        inv.InvoiceID,
        inv.InvoiceNumber,
        inv.Type,
        inv.Status,
        inv.Contact ? inv.Contact.Name : '',
        inv.Date,
        inv.DueDate,
        inv.CurrencyCode,
        inv.SubTotal,
        inv.TotalTax,
        inv.Total,
        inv.AmountDue,
        inv.AmountPaid,
        inv.Reference || ''
      ]);
    });
    page++;
  }
  writeSheet('Invoices', [
    'InvoiceID', 'InvoiceNumber', 'Type', 'Status', 'Contact', 'Date', 'DueDate',
    'CurrencyCode', 'SubTotal', 'TotalTax', 'Total', 'AmountDue', 'AmountPaid', 'Reference'
  ], rows);
  return rows.length + ' rows';
}

// ---------- Contacts ----------

function syncContacts(service, tenantId) {
  var rows = [];
  var page = 1;
  while (true) {
    var data = xeroGet(service, tenantId, 'Contacts', page);
    var contacts = data.Contacts || [];
    if (!contacts.length) break;
    contacts.forEach(function(c) {
      rows.push([
        c.ContactID,
        c.Name,
        c.ContactStatus,
        c.EmailAddress || '',
        c.IsCustomer,
        c.IsSupplier,
        (c.Balances && c.Balances.AccountsReceivable) ? c.Balances.AccountsReceivable.Outstanding : '',
        (c.Balances && c.Balances.AccountsPayable) ? c.Balances.AccountsPayable.Outstanding : ''
      ]);
    });
    page++;
  }
  writeSheet('Contacts', [
    'ContactID', 'Name', 'Status', 'Email', 'IsCustomer', 'IsSupplier',
    'ReceivableOutstanding', 'PayableOutstanding'
  ], rows);
  return rows.length + ' rows';
}

// ---------- Bank transactions ----------

function syncBankTransactions(service, tenantId) {
  var rows = [];
  var page = 1;
  while (true) {
    var data = xeroGet(service, tenantId, 'BankTransactions', page);
    var txns = data.BankTransactions || [];
    if (!txns.length) break;
    txns.forEach(function(t) {
      rows.push([
        t.BankTransactionID,
        t.Type,
        t.Status,
        t.Contact ? t.Contact.Name : '',
        t.BankAccount ? t.BankAccount.Name : '',
        t.Date,
        t.CurrencyCode,
        t.SubTotal,
        t.TotalTax,
        t.Total,
        t.Reference || ''
      ]);
    });
    page++;
  }
  writeSheet('BankTransactions', [
    'BankTransactionID', 'Type', 'Status', 'Contact', 'BankAccount', 'Date',
    'CurrencyCode', 'SubTotal', 'TotalTax', 'Total', 'Reference'
  ], rows);
  return rows.length + ' rows';
}

// ---------- Sheet writer ----------

function writeSheet(name, header, rows) {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sheet = ss.getSheetByName(name) || ss.insertSheet(name);
  sheet.clear();
  sheet.getRange(1, 1, 1, header.length).setValues([header]).setFontWeight('bold');
  if (rows.length) {
    sheet.getRange(2, 1, rows.length, header.length).setValues(rows);
  }
  sheet.setFrozenRows(1);
}
