/**
 * chart-of-accounts.js — the starting charts for a new instance.
 *
 * Both profiles run the SAME engine and the same five statement types. The
 * personal chart is simply shorter: no AR/AP control accounts, no cost of
 * sales, no owner equity structure beyond opening balance. Nothing about the
 * posting engine, the reports or the reconciliation logic branches on profile.
 *
 * Deliberately country-neutral — there are no GST/VAT/tax accounts here,
 * because tax handling is an explicit non-requirement.
 *
 * NUMBERING (a convention, not a constraint — codes are freely editable):
 *   1000–1999  Assets
 *   2000–2999  Liabilities
 *   3000–3999  Equity
 *   4000–4999  Revenue
 *   5000–5999  Cost of sales
 *   6000–6999  Operating expenses
 *   7000–7999  Other income / expense
 *
 * Accounts carrying a `systemRole` are the ones the engine looks up by purpose
 * rather than by code (see SYSTEM_ROLE in schema.js). Every profile must
 * supply FX_GAIN_LOSS, RETAINED_EARNINGS, SUSPENSE and OPENING_BALANCE, or the
 * engine has nowhere to put rounding residue, closed profit, unclassified bank
 * lines, or historical opening balances.
 */

import { ACCOUNT_TYPE, MULTI_CURRENCY, SYSTEM_ROLE } from '../schema.js';

const { ASSET, LIABILITY, EQUITY, REVENUE, EXPENSE } = ACCOUNT_TYPE;

/**
 * Shorthand builder. `currency` defaults to MULTI so a new instance works with
 * any base currency the user picks in the wizard; the wizard narrows the bank
 * accounts to the chosen base afterwards.
 * @param {string} code
 * @param {string} name
 * @param {string} type
 * @param {string} subType
 * @param {object} [extra]
 */
const acc = (code, name, type, subType, extra = {}) => ({
  code,
  name,
  type,
  subType,
  currency: MULTI_CURRENCY,
  description: '',
  isBank: false,
  systemRole: '',
  isArchived: false,
  ...extra,
});

/**
 * Business chart — a general small-company setup.
 * @type {object[]}
 */
export const BUSINESS_CHART = [
  // ---- Assets ----
  acc('1000', 'Business Bank Account', ASSET, 'BANK', { isBank: true }),
  acc('1010', 'Business Savings', ASSET, 'BANK', { isBank: true }),
  acc('1020', 'Petty Cash', ASSET, 'BANK', { isBank: true }),
  acc('1100', 'Accounts Receivable', ASSET, 'ACCOUNTS_RECEIVABLE', {
    systemRole: SYSTEM_ROLE.ACCOUNTS_RECEIVABLE,
    description: 'Control account for amounts owed by customers. Postings normally come from the transaction forms rather than being entered here directly.',
  }),
  acc('1150', 'Prepayments', ASSET, 'PREPAYMENT'),
  acc('1200', 'Inventory', ASSET, 'INVENTORY'),
  acc('1400', 'Equipment', ASSET, 'FIXED_ASSET', {
    description: 'Cost of equipment held. No depreciation schedule is maintained by this system.',
  }),
  acc('1500', 'Deposits Paid', ASSET, 'NONCURRENT_ASSET'),
  acc('1900', 'Suspense', ASSET, 'CURRENT_ASSET', {
    systemRole: SYSTEM_ROLE.SUSPENSE,
    description: 'Holding account for bank lines that cannot yet be classified. Should be empty at period end — anything left here is unfinished work.',
  }),

  // ---- Liabilities ----
  acc('2000', 'Accounts Payable', LIABILITY, 'ACCOUNTS_PAYABLE', {
    systemRole: SYSTEM_ROLE.ACCOUNTS_PAYABLE,
    description: 'Control account for amounts owed to suppliers.',
  }),
  acc('2100', 'Credit Card', LIABILITY, 'CREDIT_CARD', { isBank: true }),
  acc('2200', 'Accrued Expenses', LIABILITY, 'ACCRUAL'),
  acc('2300', 'Wages Payable', LIABILITY, 'CURRENT_LIABILITY'),
  acc('2600', 'Loans Payable', LIABILITY, 'NONCURRENT_LIABILITY'),

  // ---- Equity ----
  acc('3000', 'Owner Capital', EQUITY, 'EQUITY'),
  acc('3100', 'Owner Drawings', EQUITY, 'DRAWINGS'),
  acc('3200', 'Retained Earnings', EQUITY, 'RETAINED_EARNINGS', {
    systemRole: SYSTEM_ROLE.RETAINED_EARNINGS,
    description: 'Accumulated profit from closed periods. The Balance Sheet closes the P&L into this account rather than requiring a manual year-end journal.',
  }),
  acc('3900', 'Opening Balance Offset', EQUITY, 'EQUITY', {
    systemRole: SYSTEM_ROLE.OPENING_BALANCE,
    description: 'Contra account used when loading historical opening balances, so the opening entry balances. Should net to zero once every opening balance is entered.',
  }),

  // ---- Revenue ----
  acc('4000', 'Sales', REVENUE, 'REVENUE'),
  acc('4100', 'Services Income', REVENUE, 'REVENUE'),
  acc('4900', 'Other Income', REVENUE, 'OTHER_INCOME'),

  // ---- Cost of sales ----
  acc('5000', 'Cost of Goods Sold', EXPENSE, 'COST_OF_SALES'),
  acc('5100', 'Subcontractors', EXPENSE, 'COST_OF_SALES'),

  // ---- Operating expenses ----
  acc('6000', 'Wages & Salaries', EXPENSE, 'EXPENSE'),
  acc('6050', 'Rent', EXPENSE, 'EXPENSE'),
  acc('6100', 'Utilities', EXPENSE, 'EXPENSE'),
  acc('6150', 'Telephone & Internet', EXPENSE, 'EXPENSE'),
  acc('6200', 'Software & Subscriptions', EXPENSE, 'EXPENSE'),
  acc('6250', 'Office Supplies', EXPENSE, 'EXPENSE'),
  acc('6300', 'Travel', EXPENSE, 'EXPENSE'),
  acc('6350', 'Meals & Entertainment', EXPENSE, 'EXPENSE'),
  acc('6400', 'Marketing & Advertising', EXPENSE, 'EXPENSE'),
  acc('6450', 'Professional Fees', EXPENSE, 'EXPENSE'),
  acc('6500', 'Insurance', EXPENSE, 'EXPENSE'),
  acc('6550', 'Repairs & Maintenance', EXPENSE, 'EXPENSE'),
  acc('6600', 'Bank Fees', EXPENSE, 'EXPENSE'),
  acc('6900', 'Miscellaneous', EXPENSE, 'EXPENSE'),

  // ---- Other ----
  acc('7000', 'Interest Income', REVENUE, 'OTHER_INCOME'),
  acc('7100', 'Interest Expense', EXPENSE, 'OTHER_EXPENSE'),
  acc('7500', 'Foreign Exchange Gain/Loss', EXPENSE, 'OTHER_EXPENSE', {
    systemRole: SYSTEM_ROLE.FX_GAIN_LOSS,
    description: 'Realised exchange differences and conversion rounding. Small automatic postings here are normal and expected on multi-currency entries.',
  }),
  acc('7600', 'Unrealised FX Gain/Loss', EXPENSE, 'OTHER_EXPENSE', {
    systemRole: SYSTEM_ROLE.FX_UNREALISED,
    description: 'Balancing account for period-end revaluation of foreign currency balances.',
  }),
];

/**
 * Personal chart — same engine, fewer accounts. No AR/AP, no cost of sales.
 * @type {object[]}
 */
export const PERSONAL_CHART = [
  // ---- Assets ----
  acc('1000', 'Everyday Account', ASSET, 'BANK', { isBank: true }),
  acc('1010', 'Savings Account', ASSET, 'BANK', { isBank: true }),
  acc('1020', 'Cash in Wallet', ASSET, 'BANK', { isBank: true }),
  acc('1030', 'Investment Account', ASSET, 'BANK', { isBank: true }),
  acc('1500', 'Amounts Owed To Me', ASSET, 'CURRENT_ASSET', {
    description: 'Money lent to friends or family, or expenses awaiting reimbursement.',
  }),
  acc('1900', 'Suspense', ASSET, 'CURRENT_ASSET', {
    systemRole: SYSTEM_ROLE.SUSPENSE,
    description: 'Holding account for bank lines not yet categorised.',
  }),

  // ---- Liabilities ----
  acc('2100', 'Credit Card', LIABILITY, 'CREDIT_CARD', { isBank: true }),
  acc('2200', 'Amounts I Owe', LIABILITY, 'CURRENT_LIABILITY'),
  acc('2600', 'Loan / Mortgage', LIABILITY, 'NONCURRENT_LIABILITY'),

  // ---- Equity ----
  acc('3000', 'Net Worth Opening', EQUITY, 'EQUITY'),
  acc('3200', 'Accumulated Surplus', EQUITY, 'RETAINED_EARNINGS', {
    systemRole: SYSTEM_ROLE.RETAINED_EARNINGS,
    description: 'Accumulated surplus from closed periods — the personal equivalent of retained earnings.',
  }),
  acc('3900', 'Opening Balance Offset', EQUITY, 'EQUITY', {
    systemRole: SYSTEM_ROLE.OPENING_BALANCE,
    description: 'Contra account used when entering starting balances.',
  }),

  // ---- Income ----
  acc('4000', 'Salary', REVENUE, 'REVENUE'),
  acc('4100', 'Bonus', REVENUE, 'REVENUE'),
  acc('4200', 'Freelance / Side Income', REVENUE, 'REVENUE'),
  acc('4300', 'Investment Income', REVENUE, 'OTHER_INCOME'),
  acc('4400', 'Gifts Received', REVENUE, 'OTHER_INCOME'),
  acc('4900', 'Other Income', REVENUE, 'OTHER_INCOME'),

  // ---- Expenses ----
  acc('6000', 'Rent / Mortgage', EXPENSE, 'EXPENSE'),
  acc('6050', 'Utilities', EXPENSE, 'EXPENSE'),
  acc('6100', 'Groceries', EXPENSE, 'EXPENSE'),
  acc('6150', 'Dining Out', EXPENSE, 'EXPENSE'),
  acc('6200', 'Transport', EXPENSE, 'EXPENSE'),
  acc('6250', 'Phone & Internet', EXPENSE, 'EXPENSE'),
  acc('6300', 'Subscriptions', EXPENSE, 'EXPENSE'),
  acc('6350', 'Shopping & Clothing', EXPENSE, 'EXPENSE'),
  acc('6400', 'Health & Medical', EXPENSE, 'EXPENSE'),
  acc('6450', 'Insurance', EXPENSE, 'EXPENSE'),
  acc('6500', 'Entertainment', EXPENSE, 'EXPENSE'),
  acc('6550', 'Travel & Holidays', EXPENSE, 'EXPENSE'),
  acc('6600', 'Education', EXPENSE, 'EXPENSE'),
  acc('6650', 'Gifts & Donations', EXPENSE, 'EXPENSE'),
  acc('6700', 'Household', EXPENSE, 'EXPENSE'),
  acc('6900', 'Miscellaneous', EXPENSE, 'EXPENSE'),

  // ---- Other ----
  acc('7100', 'Interest & Bank Charges', EXPENSE, 'OTHER_EXPENSE'),
  acc('7500', 'Foreign Exchange Gain/Loss', EXPENSE, 'OTHER_EXPENSE', {
    systemRole: SYSTEM_ROLE.FX_GAIN_LOSS,
    description: 'Exchange differences and conversion rounding.',
  }),
  acc('7600', 'Unrealised FX Gain/Loss', EXPENSE, 'OTHER_EXPENSE', {
    systemRole: SYSTEM_ROLE.FX_UNREALISED,
  }),
];

/**
 * Starter tags. Tags are free-form and independent of the chart — these just
 * save the user typing on day one.
 */
export const BUSINESS_TAGS = ['Project', 'Client Billable', 'Recurring', 'One-off', 'Needs Receipt'];
export const PERSONAL_TAGS = ['Essential', 'Discretionary', 'Holiday', 'Shared', 'Reimbursable'];

/**
 * @param {string} profile one of INSTANCE_PROFILE
 * @returns {{accounts: object[], tags: string[]}}
 */
export function chartForProfile(profile) {
  return profile === 'PERSONAL'
    ? { accounts: PERSONAL_CHART, tags: PERSONAL_TAGS }
    : { accounts: BUSINESS_CHART, tags: BUSINESS_TAGS };
}

/**
 * Every system role the engine requires before an instance is usable.
 * The setup wizard asserts these are all present after seeding, so a
 * hand-edited chart cannot leave the engine without somewhere to post.
 */
export const REQUIRED_SYSTEM_ROLES = [
  SYSTEM_ROLE.FX_GAIN_LOSS,
  SYSTEM_ROLE.RETAINED_EARNINGS,
  SYSTEM_ROLE.SUSPENSE,
  SYSTEM_ROLE.OPENING_BALANCE,
];
