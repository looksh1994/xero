/**
 * harness.js — a ~100-line test runner.
 *
 * There is no Node on this machine, so the accounting core is verified in the
 * browser instead. tests.html loads this, runs every suite, and renders a
 * pass/fail report. Keeping it dependency-free means the tests work forever,
 * offline, with no install step.
 */

/** @type {{name: string, fn: Function}[]} */
const suites = [];
let current = null;

/**
 * Register a suite.
 * @param {string} name
 * @param {() => void} fn
 */
export function describe(name, fn) {
  suites.push({ name, fn });
}

/**
 * Register a test inside the active suite.
 * @param {string} name
 * @param {() => void} fn
 */
export function it(name, fn) {
  if (!current) throw new Error('it() called outside describe()');
  current.tests.push({ name, fn });
}

/** Assertions. Each throws an Error whose message explains the mismatch. */
export const expect = (actual) => ({
  toBe(expected) {
    if (!Object.is(actual, expected)) {
      throw new Error(`expected ${fmt(expected)} but got ${fmt(actual)}`);
    }
  },
  toEqual(expected) {
    const a = JSON.stringify(actual);
    const b = JSON.stringify(expected);
    if (a !== b) throw new Error(`expected ${b} but got ${a}`);
  },
  toBeCloseTo(expected, tolerance = 1e-9) {
    if (Math.abs(actual - expected) > tolerance) {
      throw new Error(`expected ~${fmt(expected)} (±${tolerance}) but got ${fmt(actual)}`);
    }
  },
  toBeNull() {
    if (actual !== null) throw new Error(`expected null but got ${fmt(actual)}`);
  },
  toBeTruthy() {
    if (!actual) throw new Error(`expected truthy but got ${fmt(actual)}`);
  },
  toBeFalsy() {
    if (actual) throw new Error(`expected falsy but got ${fmt(actual)}`);
  },
  toContain(needle) {
    if (!Array.isArray(actual) && typeof actual !== 'string') {
      throw new Error(`toContain: expected array or string, got ${fmt(actual)}`);
    }
    if (!actual.includes(needle)) throw new Error(`expected ${fmt(actual)} to contain ${fmt(needle)}`);
  },
  toThrow(messageSubstring) {
    if (typeof actual !== 'function') throw new Error('toThrow: expected a function');
    let threw = false;
    let message = '';
    try { actual(); } catch (e) { threw = true; message = e && e.message ? e.message : String(e); }
    if (!threw) throw new Error('expected the function to throw, but it did not');
    if (messageSubstring && !message.includes(messageSubstring)) {
      throw new Error(`expected the error to mention "${messageSubstring}", got "${message}"`);
    }
  },
  notToThrow() {
    if (typeof actual !== 'function') throw new Error('notToThrow: expected a function');
    try { actual(); } catch (e) { throw new Error(`expected no throw, but got: ${e && e.message}`); }
  },
});

function fmt(value) {
  if (typeof value === 'string') return JSON.stringify(value);
  if (typeof value === 'object' && value !== null) return JSON.stringify(value);
  return String(value);
}

/**
 * Run every registered suite.
 * @returns {{passed: number, failed: number, suites: object[]}}
 */
export function run() {
  let passed = 0;
  let failed = 0;
  const results = [];

  for (const suite of suites) {
    current = { name: suite.name, tests: [] };
    suite.fn();
    const suiteResult = { name: suite.name, tests: [] };
    for (const test of current.tests) {
      try {
        test.fn();
        suiteResult.tests.push({ name: test.name, ok: true });
        passed++;
      } catch (e) {
        suiteResult.tests.push({ name: test.name, ok: false, error: e && e.message ? e.message : String(e) });
        failed++;
      }
    }
    results.push(suiteResult);
    current = null;
  }
  return { passed, failed, suites: results };
}
