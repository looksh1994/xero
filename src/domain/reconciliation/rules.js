/**
 * rules.js — bank rules: user-defined auto-categorisation.
 *
 * A rule says "when a statement line looks like THIS, code it like THAT".
 * They exist because most bank lines are the same handful of recurring
 * payments, and coding them by hand every month is the tedious part of
 * bookkeeping.
 *
 * ── RULES PROPOSE, THEY DO NOT POST ──
 *
 * A rule produces a pre-filled draft, not a ledger entry. The user still
 * confirms. A mis-typed rule that silently posted a year of rent to the wrong
 * account would be discovered only at year end, and unpicking it would be far
 * more work than the confirming clicks ever saved.
 *
 * ── FIRST MATCH WINS ──
 *
 * Rules are evaluated in priority order and the first match is used. The
 * alternative — merging every matching rule — produces unpredictable results
 * that are very hard to debug when two rules disagree.
 */

import { normalizeDescription } from './matching.js';

/** Fields a condition can test. */
export const RULE_FIELD = {
  DESCRIPTION: 'description',
  REFERENCE: 'reference',
  AMOUNT: 'amount',
};

/** Comparison operators. */
export const RULE_OP = {
  CONTAINS: 'contains',
  NOT_CONTAINS: 'not_contains',
  EQUALS: 'equals',
  STARTS_WITH: 'starts_with',
  ENDS_WITH: 'ends_with',
  GREATER_THAN: 'gt',
  LESS_THAN: 'lt',
  IS_MONEY_IN: 'money_in',
  IS_MONEY_OUT: 'money_out',
};

export const OP_LABEL = {
  contains: 'contains',
  not_contains: 'does not contain',
  equals: 'is exactly',
  starts_with: 'starts with',
  ends_with: 'ends with',
  gt: 'is more than',
  lt: 'is less than',
  money_in: 'is money in',
  money_out: 'is money out',
};

/**
 * Evaluate one condition against a statement line.
 * @param {object} condition {field, op, value}
 * @param {import('../../data/schema.js').BankStatementLine} line
 * @returns {boolean}
 */
export function testCondition(condition, line) {
  const { field, op, value } = condition;

  if (op === RULE_OP.IS_MONEY_IN) return line.amountMinor > 0;
  if (op === RULE_OP.IS_MONEY_OUT) return line.amountMinor < 0;

  if (field === RULE_FIELD.AMOUNT) {
    // Compare magnitudes: a user writing "more than 100" means the size of the
    // transaction, not its direction. Direction has its own operators.
    const amount = Math.abs(line.amountMinor);
    const target = Math.abs(Number(value) || 0);
    if (op === RULE_OP.GREATER_THAN) return amount > target;
    if (op === RULE_OP.LESS_THAN) return amount < target;
    if (op === RULE_OP.EQUALS) return amount === target;
    return false;
  }

  const haystackRaw = field === RULE_FIELD.REFERENCE ? (line.reference || '') : (line.description || '');
  // Match on normalised text so a rule for "STARBUCKS" still catches
  // "STARBUCKS #4821 04MAR LONDON".
  const haystack = normalizeDescription(haystackRaw);
  const needle = normalizeDescription(String(value || ''));
  if (!needle) return false;

  switch (op) {
    case RULE_OP.CONTAINS: return haystack.includes(needle);
    case RULE_OP.NOT_CONTAINS: return !haystack.includes(needle);
    case RULE_OP.EQUALS: return haystack === needle;
    case RULE_OP.STARTS_WITH: return haystack.startsWith(needle);
    case RULE_OP.ENDS_WITH: return haystack.endsWith(needle);
    default: return false;
  }
}

/**
 * Does a whole rule match?
 * @param {import('../../data/schema.js').BankRule} rule
 * @param {import('../../data/schema.js').BankStatementLine} line
 * @returns {boolean}
 */
export function testRule(rule, line) {
  if (!rule.isActive) return false;
  if (rule.accountId && rule.accountId !== line.accountId) return false;

  let spec;
  try { spec = JSON.parse(rule.conditionsJson || '{}'); }
  catch { return false; }

  const conditions = spec.all || spec.any || [];
  if (!conditions.length) return false;

  // An empty `all` would vacuously match everything, which is why the length
  // check above comes first — a half-built rule must never catch every line.
  return spec.any
    ? conditions.some((c) => testCondition(c, line))
    : conditions.every((c) => testCondition(c, line));
}

/**
 * The first rule that matches, in priority order.
 * @param {import('../../data/schema.js').BankRule[]} rules
 * @param {import('../../data/schema.js').BankStatementLine} line
 * @returns {import('../../data/schema.js').BankRule|null}
 */
export function firstMatchingRule(rules, line) {
  const ordered = [...rules].sort((a, b) => (a.priority || 0) - (b.priority || 0));
  for (const rule of ordered) if (testRule(rule, line)) return rule;
  return null;
}

/**
 * What a rule proposes for a line.
 * @param {import('../../data/schema.js').BankRule} rule
 * @returns {{accountId: string, contactId: string, tagIds: string[], narration: string}}
 */
export function ruleActions(rule) {
  let actions = {};
  try { actions = JSON.parse(rule.actionsJson || '{}'); } catch { actions = {}; }
  return {
    accountId: actions.accountId || '',
    contactId: actions.contactId || '',
    tagIds: Array.isArray(actions.tagIds) ? actions.tagIds : [],
    narration: actions.narration || '',
  };
}

/**
 * Apply the best matching rule to a line, if any.
 * @param {import('../../data/schema.js').BankRule[]} rules
 * @param {import('../../data/schema.js').BankStatementLine} line
 * @returns {{rule: object, actions: object}|null}
 */
export function applyRules(rules, line) {
  const rule = firstMatchingRule(rules, line);
  return rule ? { rule, actions: ruleActions(rule) } : null;
}

/**
 * Count how many of the supplied lines a rule would catch.
 * Shown live while editing, so the user sees the blast radius before saving —
 * a rule matching 400 lines is almost certainly too broad.
 *
 * @param {import('../../data/schema.js').BankRule} rule
 * @param {import('../../data/schema.js').BankStatementLine[]} lines
 * @returns {{count: number, samples: object[]}}
 */
export function previewRule(rule, lines) {
  const matched = lines.filter((line) => testRule(rule, line));
  return { count: matched.length, samples: matched.slice(0, 5) };
}

/**
 * Validate a rule before saving.
 * @param {object} rule
 * @returns {string[]}
 */
export function validateRule(rule) {
  const problems = [];
  if (!rule.name || !rule.name.trim()) problems.push('Give the rule a name.');

  let spec = null;
  try { spec = JSON.parse(rule.conditionsJson || '{}'); }
  catch { problems.push('The rule conditions are corrupt.'); }

  if (spec) {
    const conditions = spec.all || spec.any || [];
    if (!conditions.length) problems.push('Add at least one condition.');
    for (const condition of conditions) {
      const needsValue = ![RULE_OP.IS_MONEY_IN, RULE_OP.IS_MONEY_OUT].includes(condition.op);
      if (needsValue && !String(condition.value || '').trim()) {
        problems.push('Every condition needs a value to compare against.');
        break;
      }
    }
  }

  const actions = ruleActions(rule);
  if (!actions.accountId) problems.push('Choose the account to code matching transactions to.');

  return problems;
}

/**
 * Human-readable summary of a rule's conditions.
 * @param {import('../../data/schema.js').BankRule} rule
 * @returns {string}
 */
export function describeRule(rule) {
  let spec;
  try { spec = JSON.parse(rule.conditionsJson || '{}'); } catch { return 'Invalid rule'; }

  const conditions = spec.all || spec.any || [];
  if (!conditions.length) return 'No conditions';

  const joiner = spec.any ? ' or ' : ' and ';
  return conditions.map((c) => {
    if (c.op === RULE_OP.IS_MONEY_IN) return 'money in';
    if (c.op === RULE_OP.IS_MONEY_OUT) return 'money out';
    const field = c.field === RULE_FIELD.AMOUNT ? 'amount'
      : c.field === RULE_FIELD.REFERENCE ? 'reference' : 'description';
    return `${field} ${OP_LABEL[c.op] || c.op} "${c.value}"`;
  }).join(joiner);
}

/** A blank rule for the editor. */
export function blankRule() {
  return {
    name: '',
    accountId: '',
    priority: 100,
    conditionsJson: JSON.stringify({ all: [{ field: RULE_FIELD.DESCRIPTION, op: RULE_OP.CONTAINS, value: '' }] }),
    actionsJson: JSON.stringify({ accountId: '', contactId: '', tagIds: [], narration: '' }),
    isActive: true,
  };
}
