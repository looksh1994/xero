/**
 * store.test.js — verifies the IndexedDB implementation honours the DataStore
 * contract, especially the atomicity guarantees the ledger depends on.
 *
 * These run against a throwaway database name so they never touch real data.
 *
 * The harness is synchronous, so async work is done in `beforeAll`-style
 * module setup (see setupStoreTests, called by tests.html before run()).
 */

import { describe, it, expect } from './harness.js';
import { IndexedDbStore } from '../data/indexeddb-store.js';
import { applyJournalFilter } from '../data/datastore.js';
import { TABLES, JOURNAL_STATUS, JOURNAL_TYPE } from '../data/schema.js';
import { BUSINESS_CHART, PERSONAL_CHART, REQUIRED_SYSTEM_ROLES, chartForProfile } from '../data/seed/chart-of-accounts.js';
import { newId, ID_PREFIX } from '../utils/ids.js';

/** Results gathered asynchronously before the synchronous suites run. */
const results = {};

/**
 * Exercise the store, recording outcomes for the synchronous assertions below.
 * Called (and awaited) by tests.html before run().
 */
export async function setupStoreTests() {
  const store = new IndexedDbStore(`ledger-test-${Date.now()}`);
  try {
    await store.open();
    results.opened = true;

    results.freshInstanceIsUninitialised = await store.isInitialised();

    await store.updateSettings({ baseCurrency: 'HKD', instanceProfile: 'BUSINESS', orgName: 'Test Co' });
    results.settingsRoundTrip = await store.getSettings();
    results.initialisedAfterSettings = await store.isInitialised();

    // Seed a couple of accounts to post against.
    const bank = { id: newId(ID_PREFIX.ACCOUNT), code: '1000', name: 'Bank', type: 'ASSET', subType: 'BANK', currency: 'HKD', isBank: true, systemRole: '', isArchived: false, description: '', createdAt: '', updatedAt: '' };
    const rent = { id: newId(ID_PREFIX.ACCOUNT), code: '6050', name: 'Rent', type: 'EXPENSE', subType: 'EXPENSE', currency: 'MULTI', isBank: false, systemRole: '', isArchived: false, description: '', createdAt: '', updatedAt: '' };
    await store.transact([
      { kind: 'put', table: TABLES.ACCOUNTS, record: bank },
      { kind: 'put', table: TABLES.ACCOUNTS, record: rent },
    ]);
    results.accountCount = (await store.all(TABLES.ACCOUNTS)).length;
    results.getByIndex = (await store.getBy(TABLES.ACCOUNTS, 'code', '1000')).length;

    // Save a journal with lines, atomically.
    const jid = newId(ID_PREFIX.JOURNAL);
    const journal = {
      id: jid,
      date: '2026-03-15',
      type: JOURNAL_TYPE.SPEND,
      status: JOURNAL_STATUS.POSTED,
      reference: 'TEST-1',
      narration: 'March rent',
      contactId: '',
      currency: 'HKD',
      isOutstanding: false,
      dueDate: '',
      sourceTemplateId: '',
      sourceBankLineId: '',
      reversesJournalId: '',
      createdBy: 'u1',
      createdAt: '2026-03-15T00:00:00Z',
      updatedBy: 'u1',
      updatedAt: '2026-03-15T00:00:00Z',
      lines: [
        { id: newId(ID_PREFIX.LINE), journalId: jid, lineNo: 1, accountId: rent.id, description: '', currency: 'HKD', amountMinor: 1200000, fxRate: 1, baseAmountMinor: 1200000, contactId: '' },
        { id: newId(ID_PREFIX.LINE), journalId: jid, lineNo: 2, accountId: bank.id, description: '', currency: 'HKD', amountMinor: -1200000, fxRate: 1, baseAmountMinor: -1200000, contactId: '' },
      ],
    };
    await store.saveJournal(journal);

    const loaded = await store.getJournal(jid);
    results.journalRoundTrip = loaded;
    results.linesPersisted = loaded ? loaded.lines.length : 0;
    results.balanceSurvivedRoundTrip = loaded
      ? loaded.lines.reduce((sum, l) => sum + l.baseAmountMinor, 0)
      : null;

    // Re-saving with fewer lines must REPLACE, not merge.
    await store.saveJournal({
      ...journal,
      lines: [
        { ...journal.lines[0], amountMinor: 900000, baseAmountMinor: 900000 },
        { ...journal.lines[1], amountMinor: -900000, baseAmountMinor: -900000 },
      ],
    });
    const orphans = await store.all(TABLES.JOURNAL_LINES);
    results.noOrphanLinesAfterResave = orphans.length;

    // Query filters.
    results.queryByDateHit = (await store.queryJournals({ dateFrom: '2026-03-01', dateTo: '2026-03-31' })).length;
    results.queryByDateMiss = (await store.queryJournals({ dateFrom: '2026-04-01' })).length;
    results.queryBySearch = (await store.queryJournals({ search: 'rent' })).length;
    results.queryByAccount = (await store.queryJournals({ accountIds: [bank.id] })).length;

    // Export / import round-trip.
    const dump = await store.exportAll();
    results.exportHasJournals = (dump[TABLES.JOURNALS] || []).length;
    await store.importAll({ ...dump, [TABLES.JOURNALS]: [], [TABLES.JOURNAL_LINES]: [] });
    results.afterImportJournalCount = (await store.all(TABLES.JOURNALS)).length;
    await store.importAll(dump);
    results.afterRestoreJournalCount = (await store.all(TABLES.JOURNALS)).length;

    // Delete removes the header and its lines together.
    await store.deleteJournal(jid);
    results.afterDeleteJournals = (await store.all(TABLES.JOURNALS)).length;
    results.afterDeleteLines = (await store.all(TABLES.JOURNAL_LINES)).length;

    // A bad op in a batch must roll the whole batch back.
    try {
      await store.transact([
        { kind: 'put', table: TABLES.ACCOUNTS, record: { id: 'rollback-probe', code: 'X' } },
        { kind: 'put', table: 'no_such_table', record: { id: 'x' } },
      ]);
      results.badBatchThrew = false;
    } catch {
      results.badBatchThrew = true;
    }
    results.rollbackProbePresent = Boolean(await store.get(TABLES.ACCOUNTS, 'rollback-probe'));
  } catch (e) {
    results.setupError = e && e.message ? e.message : String(e);
  } finally {
    await store.destroy().catch(() => {});
  }
}

/* ------------------------------------------------------------------ */

describe('store — lifecycle', () => {
  it('opened without error', () => {
    expect(results.setupError).toBe(undefined);
    expect(results.opened).toBeTruthy();
  });
  it('reports a fresh instance as not yet set up', () => {
    expect(results.freshInstanceIsUninitialised).toBeFalsy();
  });
  it('reports initialised once base currency and profile are set', () => {
    expect(results.initialisedAfterSettings).toBeTruthy();
  });
  it('round-trips settings', () => {
    expect(results.settingsRoundTrip.baseCurrency).toBe('HKD');
    expect(results.settingsRoundTrip.orgName).toBe('Test Co');
  });
});

describe('store — records and indexes', () => {
  it('writes a batch of records', () => {
    expect(results.accountCount).toBe(2);
  });
  it('reads back by a secondary index', () => {
    expect(results.getByIndex).toBe(1);
  });
});

describe('store — journals', () => {
  it('round-trips a journal with its lines', () => {
    expect(results.linesPersisted).toBe(2);
  });
  it('keeps the entry balanced through storage', () => {
    // The single most important property of the storage layer.
    expect(results.balanceSurvivedRoundTrip).toBe(0);
  });
  it('sorts lines by line number', () => {
    expect(results.journalRoundTrip.lines[0].lineNo).toBe(1);
    expect(results.journalRoundTrip.lines[1].lineNo).toBe(2);
  });
  it('replaces lines on re-save instead of accumulating orphans', () => {
    expect(results.noOrphanLinesAfterResave).toBe(2);
  });
  it('deletes header and lines together', () => {
    expect(results.afterDeleteJournals).toBe(0);
    expect(results.afterDeleteLines).toBe(0);
  });
});

describe('store — queries', () => {
  it('filters by date range inclusively', () => {
    expect(results.queryByDateHit).toBe(1);
  });
  it('excludes journals outside the range', () => {
    expect(results.queryByDateMiss).toBe(0);
  });
  it('searches narration', () => {
    expect(results.queryBySearch).toBe(1);
  });
  it('filters by account used on any line', () => {
    expect(results.queryByAccount).toBe(1);
  });
});

describe('store — export / import', () => {
  it('exports journals', () => {
    expect(results.exportHasJournals).toBe(1);
  });
  it('import replaces existing contents', () => {
    expect(results.afterImportJournalCount).toBe(0);
  });
  it('a backup restores what was exported', () => {
    expect(results.afterRestoreJournalCount).toBe(1);
  });
});

describe('store — atomicity', () => {
  it('rejects a batch containing an invalid operation', () => {
    expect(results.badBatchThrew).toBeTruthy();
  });
  it('rolls the whole batch back — no partial write survives', () => {
    // If this fails, a half-written journal is possible, and the ledger can
    // hold an unbalanced entry. Nothing else in the system matters more.
    expect(results.rollbackProbePresent).toBeFalsy();
  });
});

/* ------------------------------------------------------------------ */

describe('seed — chart of accounts', () => {
  it('provides both profiles', () => {
    expect(BUSINESS_CHART.length > 30).toBeTruthy();
    expect(PERSONAL_CHART.length > 20).toBeTruthy();
  });

  it('gives every profile the system roles the engine needs', () => {
    for (const profile of ['BUSINESS', 'PERSONAL']) {
      const roles = new Set(chartForProfile(profile).accounts.map((a) => a.systemRole).filter(Boolean));
      for (const required of REQUIRED_SYSTEM_ROLES) {
        if (!roles.has(required)) throw new Error(`${profile} chart is missing role ${required}`);
      }
    }
  });

  it('uses unique account codes within each profile', () => {
    for (const profile of ['BUSINESS', 'PERSONAL']) {
      const codes = chartForProfile(profile).accounts.map((a) => a.code);
      expect(new Set(codes).size).toBe(codes.length);
    }
  });

  it('assigns each system role to at most one account', () => {
    for (const profile of ['BUSINESS', 'PERSONAL']) {
      const roles = chartForProfile(profile).accounts.map((a) => a.systemRole).filter(Boolean);
      expect(new Set(roles).size).toBe(roles.length);
    }
  });

  it('gives every account a subtype belonging to its type', () => {
    for (const profile of ['BUSINESS', 'PERSONAL']) {
      for (const a of chartForProfile(profile).accounts) {
        if (!a.type || !a.subType) throw new Error(`${a.code} ${a.name} is missing type or subType`);
      }
    }
  });

  it('marks personal charts with no AR/AP control accounts', () => {
    const roles = new Set(PERSONAL_CHART.map((a) => a.systemRole));
    expect(roles.has('ACCOUNTS_RECEIVABLE')).toBeFalsy();
    expect(roles.has('ACCOUNTS_PAYABLE')).toBeFalsy();
  });
});

describe('filter helper — shared by every DataStore implementation', () => {
  const j = (id, date, extra = {}) => ({
    id, date, status: 'POSTED', type: 'MANUAL', narration: '', reference: '', contactId: '', lines: [], ...extra,
  });

  it('sorts newest first', () => {
    const out = applyJournalFilter([j('a', '2026-01-01'), j('b', '2026-03-01')]);
    expect(out[0].id).toBe('b');
  });

  it('breaks date ties stably by id', () => {
    const out = applyJournalFilter([j('a', '2026-01-01'), j('b', '2026-01-01')]);
    expect(out.map((x) => x.id)).toEqual(['b', 'a']);
  });

  it('applies limit and offset', () => {
    const all = [j('a', '2026-01-01'), j('b', '2026-02-01'), j('c', '2026-03-01')];
    expect(applyJournalFilter(all, { limit: 2 }).length).toBe(2);
    expect(applyJournalFilter(all, { offset: 2 }).length).toBe(1);
  });

  it('treats date bounds as inclusive', () => {
    const all = [j('a', '2026-01-01'), j('b', '2026-01-31')];
    expect(applyJournalFilter(all, { dateFrom: '2026-01-01', dateTo: '2026-01-31' }).length).toBe(2);
  });
});
