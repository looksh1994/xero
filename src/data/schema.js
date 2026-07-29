/**
 * schema.js — the single source of truth for data shapes and enums.
 *
 * PHASE 2 CONSTRAINT (drives every decision in this file):
 * Each TABLE below must map 1:1 to a Google Sheets tab, where one record is
 * one row and one field is one cell. That forces three rules:
 *
 *   1. FLAT RECORDS. No nested objects or arrays as fields. A journal's lines
 *      live in their own JOURNAL_LINES table keyed by journalId — not as an
 *      array inside the journal. Many-to-many relationships get a junction
 *      table (JOURNAL_TAGS) rather than a comma-joined string.
 *   2. CELL-SAFE PRIMITIVES. Every field is a string, a number, or a boolean.
 *      Dates are 'YYYY-MM-DD' strings (sortable, timezone-free — a transaction
 *      dated the 31st must not become the 30th because of a UTC offset).
 *      Timestamps are ISO-8601 UTC strings.
 *   3. ONE ESCAPE HATCH, USED SPARINGLY. A few records need genuinely variable
 *      structure (bank rule conditions, audit diffs, recurring templates).
 *      Those fields hold a JSON string and are suffixed `Json` so it is obvious
 *      they are opaque to queries. They are never used for anything a report
 *      needs to filter or aggregate on.
 *
 * The one deliberate exception is ATTACHMENTS.blob, which holds a Blob in
 * IndexedDB. In Phase 2 that field becomes a Google Drive file ID string; the
 * DataStore interface hides the difference behind get/put attachment methods.
 */

/** Table names. Also the IndexedDB object store names, and the Phase 2 tab names. */
export const TABLES = {
  SETTINGS: 'settings',
  USERS: 'users',
  ACCOUNTS: 'accounts',
  CONTACTS: 'contacts',
  JOURNALS: 'journals',
  JOURNAL_LINES: 'journalLines',
  TAGS: 'tags',
  JOURNAL_TAGS: 'journalTags',
  ALLOCATIONS: 'allocations',
  BANK_STATEMENT_LINES: 'bankStatementLines',
  BANK_RULES: 'bankRules',
  RECONCILIATIONS: 'reconciliations',
  RECURRING_TEMPLATES: 'recurringTemplates',
  EXCHANGE_RATES: 'exchangeRates',
  ATTACHMENTS: 'attachments',
  AUDIT_LOG: 'auditLog',
};

/* ------------------------------------------------------------------ *
 * Chart of Accounts classification
 * ------------------------------------------------------------------ */

/**
 * The five statement classes. NORMAL_BALANCE below says which side increases
 * each one, which is what report sign-flipping keys off.
 */
export const ACCOUNT_TYPE = {
  ASSET: 'ASSET',
  LIABILITY: 'LIABILITY',
  EQUITY: 'EQUITY',
  REVENUE: 'REVENUE',
  EXPENSE: 'EXPENSE',
};

/**
 * Which side of the ledger increases each account type.
 * DEBIT (+1) for assets and expenses; CREDIT (-1) for liabilities, equity,
 * revenue. Reports use this to present a credit-balance account as a positive
 * number to the reader — e.g. revenue is stored with a negative (credit)
 * balance internally but displayed positive on the P&L.
 * @type {Record<string, 1|-1>}
 */
export const NORMAL_BALANCE = {
  ASSET: 1,
  EXPENSE: 1,
  LIABILITY: -1,
  EQUITY: -1,
  REVENUE: -1,
};

/** Account types that appear on the Balance Sheet (vs. the P&L). */
export const BALANCE_SHEET_TYPES = [ACCOUNT_TYPE.ASSET, ACCOUNT_TYPE.LIABILITY, ACCOUNT_TYPE.EQUITY];
/** Account types that appear on the Profit & Loss. */
export const PROFIT_LOSS_TYPES = [ACCOUNT_TYPE.REVENUE, ACCOUNT_TYPE.EXPENSE];

/**
 * Sub-types, grouped by parent type. These drive statement ordering and the
 * current/non-current split that the Balance Sheet and the indirect Cash Flow
 * (working-capital movements) both depend on.
 * @type {Record<string, {code: string, label: string, current: boolean|null, order: number}[]>}
 */
export const ACCOUNT_SUBTYPES = {
  ASSET: [
    { code: 'BANK',              label: 'Bank & Cash',            current: true,  order: 10 },
    { code: 'CURRENT_ASSET',     label: 'Current Asset',          current: true,  order: 20 },
    { code: 'ACCOUNTS_RECEIVABLE', label: 'Accounts Receivable',  current: true,  order: 30 },
    { code: 'INVENTORY',         label: 'Inventory',              current: true,  order: 40 },
    { code: 'PREPAYMENT',        label: 'Prepayment',             current: true,  order: 50 },
    { code: 'NONCURRENT_ASSET',  label: 'Non-current Asset',      current: false, order: 60 },
    { code: 'FIXED_ASSET',       label: 'Fixed Asset',            current: false, order: 70 },
  ],
  LIABILITY: [
    { code: 'CURRENT_LIABILITY',  label: 'Current Liability',     current: true,  order: 10 },
    { code: 'ACCOUNTS_PAYABLE',   label: 'Accounts Payable',      current: true,  order: 20 },
    { code: 'CREDIT_CARD',        label: 'Credit Card',           current: true,  order: 30 },
    { code: 'ACCRUAL',            label: 'Accrual',               current: true,  order: 40 },
    { code: 'NONCURRENT_LIABILITY', label: 'Non-current Liability', current: false, order: 50 },
  ],
  EQUITY: [
    { code: 'EQUITY',             label: 'Equity',                current: null,  order: 10 },
    { code: 'RETAINED_EARNINGS',  label: 'Retained Earnings',     current: null,  order: 20 },
    { code: 'DRAWINGS',           label: 'Owner Drawings',        current: null,  order: 30 },
  ],
  REVENUE: [
    { code: 'REVENUE',            label: 'Revenue',               current: null,  order: 10 },
    { code: 'OTHER_INCOME',       label: 'Other Income',          current: null,  order: 20 },
  ],
  EXPENSE: [
    { code: 'COST_OF_SALES',      label: 'Cost of Sales',         current: null,  order: 10 },
    { code: 'EXPENSE',            label: 'Operating Expense',     current: null,  order: 20 },
    { code: 'OTHER_EXPENSE',      label: 'Other Expense',         current: null,  order: 30 },
  ],
};

/** Flat lookup: subtype code -> its definition plus the owning type. */
export const SUBTYPE_INDEX = Object.freeze(
  Object.entries(ACCOUNT_SUBTYPES).reduce((acc, [type, list]) => {
    for (const st of list) acc[st.code] = { ...st, type };
    return acc;
  }, /** @type {Record<string, {code:string,label:string,current:boolean|null,order:number,type:string}>} */ ({})),
);

/**
 * Roles for accounts the engine itself needs to find by purpose rather than by
 * code, because the user is free to renumber and rename their chart. Stored on
 * Account.systemRole. At most one account may hold each role.
 */
export const SYSTEM_ROLE = {
  /** Where FX rounding residue and realised FX differences are posted. */
  FX_GAIN_LOSS: 'FX_GAIN_LOSS',
  /** Balancing account for revaluing foreign balances at period end. */
  FX_UNREALISED: 'FX_UNREALISED',
  /** Accumulated prior-period profit; the Balance Sheet closes P&L into this. */
  RETAINED_EARNINGS: 'RETAINED_EARNINGS',
  /** Default AR control account for customer receivables. */
  ACCOUNTS_RECEIVABLE: 'ACCOUNTS_RECEIVABLE',
  /** Default AP control account for supplier payables. */
  ACCOUNTS_PAYABLE: 'ACCOUNTS_PAYABLE',
  /** Holding account for bank lines that cannot yet be classified. */
  SUSPENSE: 'SUSPENSE',
  /** Opening-balance contra account used when loading historical data. */
  OPENING_BALANCE: 'OPENING_BALANCE',
};

/** Sentinel currency for accounts that may hold any currency (e.g. AR control). */
export const MULTI_CURRENCY = 'MULTI';

/* ------------------------------------------------------------------ *
 * Journals
 * ------------------------------------------------------------------ */

/**
 * Transaction kinds. All of them are journals underneath — these are only
 * labels describing which UI wrapper created the entry, so we can round-trip
 * a Spend Money entry back into the Spend Money form for editing rather than
 * dumping the user into the raw journal grid.
 */
export const JOURNAL_TYPE = {
  SPEND: 'SPEND',
  RECEIVE: 'RECEIVE',
  TRANSFER: 'TRANSFER',
  MANUAL: 'MANUAL',
  OPENING_BALANCE: 'OPENING_BALANCE',
  FX_REVALUATION: 'FX_REVALUATION',
};

export const JOURNAL_STATUS = {
  /** Saved but not in the ledger. Excluded from every report. */
  DRAFT: 'DRAFT',
  /** In the ledger. Included in reports. */
  POSTED: 'POSTED',
  /** Reversed/cancelled. Excluded from reports; kept for the audit trail. */
  VOID: 'VOID',
};

/** AR/AP settlement state, derived from ALLOCATIONS — see domain/outstanding.js. */
export const SETTLEMENT_STATUS = {
  NOT_APPLICABLE: 'NOT_APPLICABLE',
  UNPAID: 'UNPAID',
  PARTIAL: 'PARTIAL',
  PAID: 'PAID',
};

export const CONTACT_TYPE = {
  CUSTOMER: 'CUSTOMER',
  SUPPLIER: 'SUPPLIER',
  BOTH: 'BOTH',
};

export const BANK_LINE_STATUS = {
  /** Imported, nothing proposed or confirmed yet. */
  UNMATCHED: 'UNMATCHED',
  /** Confirmed against a journal; counts toward the reconciled balance. */
  MATCHED: 'MATCHED',
  /** User explicitly excluded it (duplicate import, bank error). */
  IGNORED: 'IGNORED',
};

export const AUDIT_ACTION = {
  CREATE: 'CREATE',
  UPDATE: 'UPDATE',
  DELETE: 'DELETE',
  VOID: 'VOID',
  POST: 'POST',
  LOCK_PERIOD: 'LOCK_PERIOD',
  UNLOCK_PERIOD: 'UNLOCK_PERIOD',
  IMPORT: 'IMPORT',
  RECONCILE: 'RECONCILE',
};

export const RECURRENCE_FREQUENCY = {
  DAILY: 'DAILY',
  WEEKLY: 'WEEKLY',
  MONTHLY: 'MONTHLY',
  YEARLY: 'YEARLY',
};

/** Which Chart of Accounts to seed at first run. Chosen in the setup wizard. */
export const INSTANCE_PROFILE = {
  BUSINESS: 'BUSINESS',
  PERSONAL: 'PERSONAL',
};

/* ------------------------------------------------------------------ *
 * Record shapes (JSDoc typedefs — VS Code type-checks against these)
 * ------------------------------------------------------------------ */

/**
 * Key/value configuration. One row per key so Phase 2 can edit a single
 * setting without rewriting a whole JSON blob cell.
 * Known keys: orgName, instanceProfile, baseCurrency, fiscalYearStartMonth,
 * lockDate, activeUserId, fxProvider, fxLastFetchedAt, schemaVersion.
 * @typedef {object} Setting
 * @property {string} key
 * @property {string} value  always stringified; callers coerce
 */

/**
 * @typedef {object} User
 * @property {string} id
 * @property {string} name
 * @property {string} email
 * @property {boolean} isActive
 * @property {string} createdAt ISO-8601 UTC
 */

/**
 * @typedef {object} Account
 * @property {string} id
 * @property {string} code            user-facing account number, unique
 * @property {string} name
 * @property {string} type            one of ACCOUNT_TYPE
 * @property {string} subType         one of ACCOUNT_SUBTYPES[type][].code
 * @property {string} currency        ISO code, or MULTI_CURRENCY
 * @property {string} description
 * @property {boolean} isBank         true if reconcilable (statement imports)
 * @property {string} systemRole      one of SYSTEM_ROLE, or '' for none
 * @property {boolean} isArchived     archived accounts are hidden, never deleted
 * @property {string} createdAt
 * @property {string} updatedAt
 */

/**
 * @typedef {object} Contact
 * @property {string} id
 * @property {string} name
 * @property {string} type            one of CONTACT_TYPE
 * @property {string} email
 * @property {string} phone
 * @property {string} address
 * @property {string} defaultCurrency ISO code, or '' to fall back to base
 * @property {string} notes
 * @property {boolean} isArchived
 * @property {string} createdAt
 * @property {string} updatedAt
 */

/**
 * A journal header. Its lines live in JOURNAL_LINES.
 * @typedef {object} Journal
 * @property {string} id
 * @property {string} date            'YYYY-MM-DD' — the accounting date
 * @property {string} type            one of JOURNAL_TYPE
 * @property {string} status          one of JOURNAL_STATUS
 * @property {string} reference       user reference / cheque no. / bank ref
 * @property {string} narration       description shown in listings
 * @property {string} contactId       '' if none
 * @property {string} currency        the transaction's own currency
 * @property {boolean} isOutstanding  true if this is an AR/AP item to settle
 * @property {string} dueDate         'YYYY-MM-DD', '' if not applicable
 * @property {string} sourceTemplateId  recurring template that generated it
 * @property {string} sourceBankLineId  bank line it was created from
 * @property {string} reversesJournalId the journal this one reverses
 * @property {string} createdBy       User.id
 * @property {string} createdAt
 * @property {string} updatedBy
 * @property {string} updatedAt
 */

/**
 * One posting. SIGN CONVENTION: amountMinor and baseAmountMinor are SIGNED,
 * positive = debit, negative = credit. See domain/posting.js for the rationale.
 * @typedef {object} JournalLine
 * @property {string} id
 * @property {string} journalId
 * @property {number} lineNo          1-based display order
 * @property {string} accountId
 * @property {string} description
 * @property {string} currency        the line's own currency
 * @property {number} amountMinor     signed, in `currency`'s minor units
 * @property {number} fxRate          `currency` -> base. Exactly 1 when currency === base
 * @property {number} baseAmountMinor signed, in base currency minor units
 * @property {string} contactId       optional per-line contact (AR/AP detail)
 */

/**
 * @typedef {object} Tag
 * @property {string} id
 * @property {string} name
 * @property {string} color           hex from the macaron palette
 * @property {boolean} isArchived
 * @property {string} createdAt
 */

/**
 * Junction table — tags attach to the transaction, not the line.
 * @typedef {object} JournalTag
 * @property {string} id
 * @property {string} journalId
 * @property {string} tagId
 */

/**
 * Links a payment journal to the outstanding journal it settles. The sum of
 * allocations against a journal is what turns it PAID / PARTIAL / UNPAID.
 * @typedef {object} Allocation
 * @property {string} id
 * @property {string} paymentJournalId
 * @property {string} targetJournalId
 * @property {number} amountMinor      positive, in base currency minor units
 * @property {string} date             'YYYY-MM-DD'
 * @property {string} createdAt
 */

/**
 * An imported bank statement row, before it becomes a journal.
 * @typedef {object} BankStatementLine
 * @property {string} id
 * @property {string} accountId       the bank Account it belongs to
 * @property {string} date            'YYYY-MM-DD'
 * @property {string} description     as printed by the bank
 * @property {string} reference
 * @property {string} currency
 * @property {number} amountMinor     signed: positive = money in, negative = out
 * @property {string} status          one of BANK_LINE_STATUS
 * @property {string} matchedJournalId  '' until matched
 * @property {string} importBatchId   groups one file upload, for undo
 * @property {string} dedupeHash      date+amount+description, to spot re-imports
 * @property {string} createdAt
 * @property {string} [autoBatchId]   groups one auto-reconcile run, for undo
 * @property {string} [autoMethod]    AUTO_METHOD — which evidence decided it, ''
 *                                    when a human did. Kept so an auditor can
 *                                    tell automated postings from typed ones.
 * @property {string} [autoCreatedJournalId] set only when the run CREATED the
 *                                    entry; a pre-existing one it merely linked
 *                                    to must survive an undo untouched.
 */

/**
 * A user-defined auto-categorisation rule.
 * conditionsJson: {"all"|"any": [{field, op, value}, ...]}
 * actionsJson:    {accountId, contactId, tagIds:[], narration}
 * @typedef {object} BankRule
 * @property {string} id
 * @property {string} name
 * @property {string} accountId       '' = applies to all bank accounts
 * @property {number} priority        lower number wins
 * @property {string} conditionsJson
 * @property {string} actionsJson
 * @property {boolean} isActive
 * @property {string} createdAt
 */

/**
 * A saved reconciliation checkpoint: "at this date the bank said X and we
 * agreed". Lets the user prove the books tie out at a point in time.
 * @typedef {object} Reconciliation
 * @property {string} id
 * @property {string} accountId
 * @property {string} statementDate   'YYYY-MM-DD'
 * @property {number} statementBalanceMinor
 * @property {number} ledgerBalanceMinor
 * @property {number} differenceMinor
 * @property {string} reconciledBy
 * @property {string} reconciledAt
 */

/**
 * A recurring transaction. templateJson holds the journal skeleton (lines with
 * accountId/amount/description) — variable structure, so it is opaque JSON.
 * autoPost is false by default: due items queue for one-click confirmation
 * rather than posting themselves into a live ledger.
 * @typedef {object} RecurringTemplate
 * @property {string} id
 * @property {string} name
 * @property {string} journalType     one of JOURNAL_TYPE
 * @property {string} templateJson
 * @property {string} frequency       one of RECURRENCE_FREQUENCY
 * @property {number} interval        every N periods
 * @property {string} startDate       'YYYY-MM-DD'
 * @property {string} endDate         'YYYY-MM-DD' or ''
 * @property {string} nextRunDate     'YYYY-MM-DD'
 * @property {string} lastGeneratedDate
 * @property {boolean} autoPost       false = queue for confirmation
 * @property {boolean} isActive
 * @property {string} createdAt
 */

/**
 * A daily rate. Composite natural key is (date, fromCurrency, toCurrency).
 * @typedef {object} ExchangeRate
 * @property {string} id
 * @property {string} date            'YYYY-MM-DD'
 * @property {string} fromCurrency
 * @property {string} toCurrency
 * @property {number} rate            units of `to` per 1 unit of `from`
 * @property {string} source          'api' | 'manual'
 * @property {string} fetchedAt
 */

/**
 * @typedef {object} Attachment
 * @property {string} id
 * @property {string} journalId
 * @property {string} filename
 * @property {string} mimeType
 * @property {number} sizeBytes
 * @property {Blob} [blob]            IndexedDB only; Phase 2 uses driveFileId
 * @property {string} driveFileId     '' in Phase 1
 * @property {string} uploadedBy
 * @property {string} uploadedAt
 */

/**
 * changesJson: [{field, from, to}, ...] — the old -> new diff.
 * @typedef {object} AuditEntry
 * @property {string} id
 * @property {string} timestamp       ISO-8601 UTC
 * @property {string} userId
 * @property {string} entityType      a TABLES value
 * @property {string} entityId
 * @property {string} action          one of AUDIT_ACTION
 * @property {string} summary         human-readable one-liner
 * @property {string} changesJson
 */

/**
 * A journal plus its lines, as the domain layer passes it around. This shape
 * is NEVER persisted — the store splits it into JOURNALS + JOURNAL_LINES rows.
 * @typedef {Journal & {lines: JournalLine[]}} JournalWithLines
 */
