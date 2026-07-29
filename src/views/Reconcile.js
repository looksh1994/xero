/**
 * Reconcile.js — the bank reconciliation workspace.
 *
 * Layout follows the actual task: one statement line at a time, with the
 * system's best guess beside it and the user deciding. The unit of work is a
 * single line, because that is the unit of doubt.
 */

import { html, useState, useEffect, useMemo } from '../ui/html.js';
import { session } from '../app/session.js';
import { Money, Chip, EmptyState, Banner, Modal, Field } from '../components/primitives.js';
import { AmountInput, AccountSelect, ContactSelect, TagPicker } from '../components/inputs.js';
import {
  parseStatement, splitDuplicates, statementTemplateRows, STATEMENT_TEMPLATE_COLUMNS,
} from '../domain/reconciliation/parse.js';
import { downloadCsv } from '../app/export-csv.js';
import {
  suggestMatches, isAutoSelectable, reconciliationStatus,
  findTransferCounterparts, CONFIDENCE,
} from '../domain/reconciliation/matching.js';
import { applyRules } from '../domain/reconciliation/rules.js';
import {
  planAutoReconcile, buildMemory, summarizePlan, METHOD_LABEL,
} from '../domain/reconciliation/autopilot.js';
import {
  importStatementLines, matchToExisting, createFromBankLine, matchAsTransfer,
  parkInSuspense, ignoreLine, unmatchLine, saveReconciliation, undoImportBatch,
  applyAutoPlan, undoAutoBatch,
} from '../app/reconcile-service.js';
import { TABLES, BANK_LINE_STATUS } from '../data/schema.js';
import { todayIso } from '../app/journal-service.js';
import { formatDate } from '../utils/dates.js';

export function Reconcile() {
  const [accountId, setAccountId] = useState('');
  const [bankLines, setBankLines] = useState(null);
  const [journals, setJournals] = useState([]);
  const [rules, setRules] = useState([]);
  const [importing, setImporting] = useState(null);
  const [plan, setPlan] = useState(null);
  const [message, setMessage] = useState(null);
  const [tab, setTab] = useState('todo');
  const [reloadKey, setReloadKey] = useState(0);

  const banks = session.bankAccounts();
  useEffect(() => { if (!accountId && banks.length) setAccountId(banks[0].id); }, [banks.length]);

  useEffect(() => {
    let alive = true;
    Promise.all([
      session.store.all(TABLES.BANK_STATEMENT_LINES),
      session.store.queryJournals({}),
      session.store.all(TABLES.BANK_RULES),
    ]).then(([l, j, r]) => { if (alive) { setBankLines(l); setJournals(j); setRules(r); } });
    return () => { alive = false; };
  }, [reloadKey]);

  const refresh = () => setReloadKey((k) => k + 1);

  const ownLines = useMemo(
    () => (bankLines || []).filter((l) => l.accountId === accountId)
      .sort((a, b) => b.date.localeCompare(a.date)),
    [bankLines, accountId],
  );

  const todo = ownLines.filter((l) => l.status === BANK_LINE_STATUS.UNMATCHED);
  const done = ownLines.filter((l) => l.status !== BANK_LINE_STATUS.UNMATCHED);

  const status = useMemo(
    () => (bankLines ? reconciliationStatus(journals, bankLines, accountId) : null),
    [journals, bankLines, accountId],
  );

  const matchedJournalIds = useMemo(
    () => new Set((bankLines || []).filter((l) => l.matchedJournalId).map((l) => l.matchedJournalId)),
    [bankLines],
  );

  /**
   * What has been coded how, learned from lines already reconciled. Rebuilt
   * from the ledger rather than stored, so a correction to a past coding
   * corrects what gets proposed next time without any separate upkeep.
   */
  const memory = useMemo(
    () => buildMemory(bankLines || [], journals),
    [bankLines, journals],
  );

  function reviewAutoPlan() {
    const result = planAutoReconcile(todo, {
      journals,
      allBankLines: bankLines,
      matchedJournalIds,
      contactsById: session.contactsById,
      rules,
      memory,
    });
    setPlan({ ...result, selected: new Set(result.proposals.map((p) => p.bankLine.id)) });
  }

  if (!banks.length) {
    return html`
      <${Banner} tone="warn" title="No bank accounts">
        Mark at least one account as a bank account in the chart of accounts to
        reconcile against a statement.
      <//>
    `;
  }

  if (!bankLines) return html`<div class="card"><div class="card__body muted">Loading…</div></div>`;

  const account = session.account(accountId);

  return html`
    <div class="stack">
      ${message ? html`
        <${Banner} tone=${message.tone}>
          ${message.text}
          ${message.undoBatchId ? html`
            <button class="btn btn--sm" style="margin-top:8px;display:block"
              onClick=${async () => {
                const undone = await undoAutoBatch(message.undoBatchId);
                setMessage({
                  tone: 'ok',
                  text: `Undone: ${undone.unlinked} line(s) put back, ${undone.reversed} created transaction(s) reversed.`
                    + (undone.failures.length ? ` ${undone.failures.length} could not be reversed.` : ''),
                });
                refresh();
              }}>
              Undo this run
            </button>
          ` : null}
        <//>
      ` : null}

      <div class="flex">
        <select class="select" style="max-width:280px" value=${accountId}
          onChange=${(e) => setAccountId(e.target.value)}>
          ${banks.map((a) => html`<option key=${a.id} value=${a.id}>${a.code} · ${a.name}</option>`)}
        </select>
        <div class="spacer"></div>
        <a class="btn btn--sm" href="#/rules">Bank rules (${rules.length})</a>
        <button class="btn btn--sm" onClick=${() => downloadTemplate(account)}>
          Download template
        </button>
        <label class="btn btn--primary" style="cursor:pointer">
          Import statement…
          <input type="file" accept=".csv,.ofx,.qfx,.txt,text/csv" style="display:none"
            onChange=${async (e) => {
              const file = e.target.files && e.target.files[0];
              e.target.value = '';
              if (!file) return;
              const text = await file.text();
              const parsed = parseStatement(text, { currency: account.currency });
              const existing = new Set(bankLines.filter((l) => l.accountId === accountId).map((l) => l.dedupeHash));
              const { fresh, duplicates } = splitDuplicates(parsed.lines, accountId, existing);
              setImporting({ file: file.name, parsed, fresh, duplicates });
            }} />
        </label>
      </div>

      ${status ? html`<${StatusStrip} status=${status} account=${account} onSaved=${(m) => { setMessage(m); refresh(); }} />` : null}

      <div class="flex" style="gap:6px">
        <button class="btn btn--sm ${tab === 'todo' ? 'btn--primary' : ''}" onClick=${() => setTab('todo')}>
          To reconcile (${todo.length})
        </button>
        <button class="btn btn--sm ${tab === 'done' ? 'btn--primary' : ''}" onClick=${() => setTab('done')}>
          Reconciled (${done.length})
        </button>
        <div class="spacer"></div>
        <button class="btn btn--sm" disabled=${todo.length === 0} onClick=${reviewAutoPlan}>
          Auto-reconcile…
        </button>
      </div>

      ${tab === 'todo' ? (todo.length === 0 ? html`
        <div class="card">
          <${EmptyState}
            title=${ownLines.length ? 'Everything is reconciled' : 'No statement lines yet'}
            body=${ownLines.length
              ? 'Every imported line has been matched or excluded.'
              : 'Import the CSV or OFX file your bank gives you — or fill in the template below.'}
            action=${ownLines.length ? null : html`
              <button class="btn btn--sm" onClick=${() => downloadTemplate(account)}>
                Download template
              </button>
            `} />
          ${ownLines.length ? null : html`<${TemplateHelp} />`}
        </div>
      ` : html`
        <div class="stack--sm stack">
          <${MatchHeader} />
          ${todo.map((line) => html`
            <${LineCard} key=${line.id} bankLine=${line} journals=${journals}
              allBankLines=${bankLines} rules=${rules}
              matchedJournalIds=${matchedJournalIds}
              onDone=${(m) => { if (m) setMessage(m); refresh(); }} />
          `)}
        </div>
      `) : html`
        <div class="card">
          ${done.length === 0 ? html`
            <${EmptyState} title="Nothing reconciled yet" />
          ` : html`
            <table class="table">
              <thead>
                <tr>
                  <th style="width:100px">Date</th>
                  <th>Description</th>
                  <th style="width:130px" class="num">Amount</th>
                  <th style="width:110px">Status</th>
                  <th style="width:100px"></th>
                </tr>
              </thead>
              <tbody>
                ${done.map((line) => html`
                  <tr key=${line.id}>
                    <td class="small nowrap">${line.date}</td>
                    <td class="small">${line.description}</td>
                    <td><${Money} minor=${line.amountMinor} currency=${line.currency} /></td>
                    <td>
                      ${line.status === BANK_LINE_STATUS.MATCHED
                        ? html`<${Chip} tone="mint">Matched<//>`
                        : html`<${Chip}>Excluded<//>`}
                      ${line.autoMethod ? html`
                        <div class="tiny muted" style="margin-top:2px" title="Reconciled automatically">
                          auto · ${METHOD_LABEL[line.autoMethod] || line.autoMethod}
                        </div>
                      ` : null}
                    </td>
                    <td class="num">
                      <button class="btn btn--sm btn--ghost"
                        onClick=${async () => { await unmatchLine(line); refresh(); }}>Undo</button>
                    </td>
                  </tr>
                `)}
              </tbody>
            </table>
          `}
        </div>
      `}

      ${importing ? html`
        <${ImportPreview} data=${importing} accountId=${accountId} currency=${account.currency}
          onCancel=${() => setImporting(null)}
          onDone=${(m) => { setImporting(null); setMessage(m); refresh(); }} />
      ` : null}

      ${plan ? html`
        <${AutoReconcilePanel} plan=${plan} currency=${account.currency}
          onToggle=${(id) => {
            const selected = new Set(plan.selected);
            if (selected.has(id)) selected.delete(id); else selected.add(id);
            setPlan({ ...plan, selected });
          }}
          onSelectAll=${(on) => setPlan({
            ...plan,
            selected: on ? new Set(plan.proposals.map((p) => p.bankLine.id)) : new Set(),
          })}
          onCancel=${() => setPlan(null)}
          onDone=${(m) => { setPlan(null); setMessage(m); refresh(); }} />
      ` : null}
    </div>
  `;
}

/* ------------------------------------------------------------------ */

/**
 * A statement file the parser is guaranteed to read: ISO dates, and separate
 * Money In / Money Out columns so no one has to know their bank's sign
 * convention. Named after the account so two downloads do not collide.
 */
function downloadTemplate(account) {
  const safeAccount = String(account ? account.name : 'bank').replace(/[^a-z0-9]+/gi, '-').toLowerCase();
  downloadCsv(`${safeAccount}-statement-template`, statementTemplateRows(todayIso()));
}

/**
 * What the importer accepts, stated plainly. The template is the safe path,
 * but a file straight from the bank usually works untouched — saying which
 * headings are understood saves the user renaming columns for no reason.
 */
function TemplateHelp() {
  return html`
    <div class="card__body" style="border-top:1px solid var(--line)">
      <p class="small muted">
        The template has the columns <strong>${STATEMENT_TEMPLATE_COLUMNS.join(', ')}</strong>.
        Put one transaction per row, and fill in either Money In or Money Out —
        never both. Dates are written as YYYY-MM-DD, which removes the
        03/04 ambiguity between day-first and month-first entirely.
      </p>
      <p class="small muted" style="margin-top:8px">
        You do not have to use it. A CSV downloaded from your bank is usually
        read as-is: the importer recognises a <em>Date</em> column, a
        <em>Description</em>, <em>Narrative</em>, <em>Details</em>, <em>Memo</em>
        or <em>Payee</em> column, and either a single signed <em>Amount</em>
        column or a <em>Debit</em>/<em>Credit</em> pair. Header rows below the
        bank's own summary junk are found automatically, and every row that
        cannot be read is listed before anything is imported.
      </p>
    </div>
  `;
}

/* ------------------------------------------------------------------ */

function StatusStrip({ status, account, onSaved }) {
  const [busy, setBusy] = useState(false);
  const tied = status.difference === 0 && status.unmatchedCount === 0;

  return html`
    <div class="card">
      <div class="card__body" style="padding:14px 18px">
        <div class="grid grid--4">
          ${[
            ['Statement total', status.statementBalance, 'Everything imported, excluding lines you excluded'],
            ['Reconciled', status.reconciledBalance, 'Ledger entries you have confirmed against the statement'],
            ['Not yet reconciled', status.unreconciled, 'Posted in your books but not tied to a statement line'],
            ['Ledger balance', status.ledgerBalance, 'Everything posted to this account'],
          ].map(([label, value, hint]) => html`
            <div key=${label} title=${hint}>
              <div class="tiny muted">${label}</div>
              <div style="font-size:16px;font-weight:600;margin-top:1px">
                <${Money} minor=${value} currency=${account.currency} />
              </div>
            </div>
          `)}
        </div>

        <div class="flex" style="margin-top:12px;padding-top:12px;border-top:1px solid var(--line)">
          <div class="grow small">
            ${tied
              ? html`<span style="color:var(--positive)">✓ This account ties out — every statement line is accounted for.</span>`
              : html`<span class="muted">
                  ${status.unmatchedCount} line${status.unmatchedCount === 1 ? '' : 's'} still to reconcile.
                  ${status.difference !== 0 ? html`
                    Difference of <${Money} minor=${status.difference} currency=${account.currency} /> between
                    the statement and what you have confirmed.
                  ` : ''}
                </span>`}
          </div>
          <button class="btn btn--sm" disabled=${busy || !tied}
            onClick=${async () => {
              setBusy(true);
              await saveReconciliation(account.id, todayIso(), status.statementBalance, status.ledgerBalance);
              setBusy(false);
              onSaved({ tone: 'ok', text: 'Reconciliation checkpoint saved.' });
            }}>
            Save checkpoint
          </button>
        </div>
      </div>
    </div>
  `;
}

/* ------------------------------------------------------------------ */

/** The two column headings that sit above the list of matching rows. */
function MatchHeader() {
  return html`
    <div class="matchhead">
      <div class="matchhead__side">Review your bank statement lines…</div>
      <div></div>
      <div class="matchhead__side">…then match them to your books</div>
    </div>
  `;
}

/**
 * One statement line, laid out as the reconciliation actually is: the bank's
 * record on the left, the ledger's on the right, and a single OK between them
 * that asserts the two are the same event.
 *
 * The right pane's tabs are the four things that can be true of a line — it
 * is already in the books (Match), it is not yet (Create), it is money moving
 * between your own accounts (Transfer), or it is not yours to post at all
 * (Set aside). Only one can apply, so only one is ever confirmed.
 */
function LineCard({ bankLine, journals, allBankLines, rules, matchedJournalIds, onDone }) {
  const suggestions = useMemo(() => suggestMatches(bankLine, journals, {
    alreadyMatchedJournalIds: matchedJournalIds,
    contactsById: session.contactsById,
  }), [bankLine, journals, matchedJournalIds]);

  const transfers = useMemo(
    () => findTransferCounterparts(bankLine, allBankLines),
    [bankLine, allBankLines],
  );

  const ruleHit = useMemo(() => applyRules(rules, bankLine), [rules, bankLine]);
  const auto = isAutoSelectable(suggestions);
  const moneyIn = bankLine.amountMinor > 0;
  const magnitude = Math.abs(bankLine.amountMinor);

  const [busy, setBusy] = useState(false);
  const [details, setDetails] = useState(false);
  const [showAll, setShowAll] = useState(false);
  const [splitting, setSplitting] = useState(false);
  const [tab, setTab] = useState(
    suggestions.length ? 'match' : (transfers.length ? 'transfer' : 'create'),
  );

  /* Preselected only when the evidence is strong enough to stand on its own.
     Pre-ticking an ambiguous guess turns OK into a trap: the fastest path
     through the screen would then be the one that files the wrong answer. */
  const [pick, setPick] = useState(auto ? suggestions[0].journal.id : '');
  const [transferPick, setTransferPick] = useState(transfers.length === 1 ? transfers[0].id : '');
  const [aside, setAside] = useState('');

  const [account, setAccount] = useState(ruleHit ? ruleHit.actions.accountId : '');
  const [contactId, setContactId] = useState(ruleHit ? ruleHit.actions.contactId || '' : '');
  const [narration, setNarration] = useState(
    (ruleHit && ruleHit.actions.narration) || bankLine.description,
  );
  /* Tags are set in the split dialog rather than inline: they are a reporting
     dimension, not part of deciding what this line is. */
  const tagIds = (ruleHit && ruleHit.actions.tagIds) || [];

  async function act(fn, successMessage) {
    setBusy(true);
    const result = await fn();
    setBusy(false);
    if (result && result.ok === false) { onDone({ tone: 'danger', text: result.error }); return; }
    onDone(successMessage ? { tone: 'ok', text: successMessage } : null);
  }

  const ready = tab === 'match' ? !!pick
    : tab === 'create' ? !!account
      : tab === 'transfer' ? !!transferPick
        : !!aside;

  function confirm() {
    if (tab === 'match') {
      return act(() => matchToExisting(bankLine, pick), 'Matched.');
    }
    if (tab === 'transfer') {
      const other = transfers.find((t) => t.id === transferPick);
      return act(
        () => matchAsTransfer(moneyIn ? other : bankLine, moneyIn ? bankLine : other),
        'Transfer recorded.',
      );
    }
    if (tab === 'aside') {
      return aside === 'exclude'
        ? act(() => ignoreLine(bankLine))
        : act(() => parkInSuspense(bankLine), 'Parked in suspense.');
    }
    return act(() => createFromBankLine(bankLine, {
      allocations: [{ accountId: account, amountMinor: magnitude, description: narration }],
      contactId,
      narration,
      tagIds,
    }), 'Transaction recorded and matched.');
  }

  const tabs = [
    ['match', `Match${suggestions.length ? ` (${suggestions.length})` : ''}`, false],
    ['create', 'Create', false],
    ['transfer', 'Transfer', transfers.length === 0],
    ['aside', 'Set aside', false],
  ];

  return html`
    <div class="matchrow">
      <div class="matchpane">
        <div class="matchpane__body">
          <div class="matchline">
            <div class="matchline__main">
              <div class="tiny muted">${formatDate(bankLine.date)}</div>
              <div class="small strong" style="margin-top:2px">
                ${bankLine.description || '(no description)'}
              </div>
              ${bankLine.reference ? html`
                <div class="tiny muted" style="margin-top:2px">Ref: ${bankLine.reference}</div>
              ` : null}
              <button class="matchmore" style="padding-left:0"
                onClick=${() => setDetails(!details)}>
                ${details ? 'Less' : 'More'} details
              </button>
              ${details ? html`
                <div class="tiny muted" style="margin-top:2px">
                  ${moneyIn ? 'Money in' : 'Money out'} · ${bankLine.currency}
                  ${bankLine.createdAt ? ` · imported ${formatDate(bankLine.createdAt.slice(0, 10))}` : ''}
                </div>
              ` : null}
            </div>
            <div class="matchline__amt">
              <div class="matchline__amt--head">Spent</div>
              <div class="small" style="margin-top:4px">
                ${moneyIn ? '' : html`<${Money} minor=${magnitude} currency=${bankLine.currency} />`}
              </div>
            </div>
            <div class="matchline__amt">
              <div class="matchline__amt--head">Received</div>
              <div class="small" style="margin-top:4px">
                ${moneyIn ? html`<${Money} minor=${magnitude} currency=${bankLine.currency} />` : ''}
              </div>
            </div>
          </div>
        </div>
      </div>

      <div class="matchrow__ok">
        <button class="btn btn--sm btn--primary" disabled=${busy || !ready} onClick=${confirm}>
          OK
        </button>
      </div>

      <div class="matchpane ${ready ? 'matchpane--ready' : ''}">
        <div class="matchtabs">
          ${tabs.map(([id, label, off]) => html`
            <button key=${id} class="matchtab ${tab === id ? 'matchtab--on' : ''}"
              disabled=${off} onClick=${() => setTab(id)}>${label}</button>
          `)}
        </div>
        <div class="matchpane__body">
          ${tab === 'match' ? html`
            ${suggestions.length === 0 ? html`
              <p class="small muted">
                Nothing in the books looks like this line. Code it under
                <strong>Create</strong>, or set it aside if it is not yours to post.
              </p>
            ` : html`
              <div class="tiny muted" style="margin-bottom:4px">
                ${auto
                  ? 'Matching transaction found'
                  : `${suggestions.length} possible match${suggestions.length === 1 ? '' : 'es'} — choose one`}
              </div>
              ${(showAll ? suggestions : suggestions.slice(0, 1)).map((s) => html`
                <${Candidate} key=${s.journal.id} suggestion=${s} currency=${bankLine.currency}
                  amountMinor=${magnitude}
                  on=${pick === s.journal.id}
                  onPick=${() => setPick(pick === s.journal.id ? '' : s.journal.id)} />
              `)}
              ${suggestions.length > 1 && !showAll ? html`
                <button class="matchmore" onClick=${() => setShowAll(true)}>
                  ${suggestions.length - 1} other possible match${suggestions.length - 1 === 1 ? '' : 'es'} found
                </button>
              ` : null}
            `}
          ` : null}

          ${tab === 'create' ? html`
            ${ruleHit ? html`
              <div class="tiny muted" style="margin-bottom:6px">
                Prefilled from bank rule "${ruleHit.rule.name}".
              </div>
            ` : null}
            <div class="row row--tight" style="margin-bottom:8px">
              <div>
                <${ContactSelect} value=${contactId} onChange=${setContactId}
                  placeholder=${moneyIn ? 'Received from' : 'Paid to'} />
              </div>
              <div>
                <input class="input" value=${narration} placeholder="Description"
                  onInput=${(e) => setNarration(e.target.value)} />
              </div>
            </div>
            <${AccountSelect} value=${account}
              filter=${(a) => a.id !== bankLine.accountId}
              onChange=${setAccount} />
            <div class="flex" style="margin-top:8px">
              <button class="matchmore" style="padding-left:0"
                onClick=${() => setSplitting(true)}>Split across accounts, or add tags…</button>
              <div class="spacer"></div>
              <span class="small strong">
                <${Money} minor=${magnitude} currency=${bankLine.currency} />
              </span>
            </div>
          ` : null}

          ${tab === 'transfer' ? html`
            ${transfers.length === 0 ? html`
              <p class="small muted">No opposite line on another account matches this one.</p>
            ` : html`
              <div class="tiny muted" style="margin-bottom:4px">
                An opposite line exists elsewhere. Recording it as a transfer uses
                both lines at once — coding them separately counts the movement twice.
              </div>
              ${transfers.map((t) => html`
                <button key=${t.id} class="matchopt ${transferPick === t.id ? 'matchopt--on' : ''}"
                  onClick=${() => setTransferPick(transferPick === t.id ? '' : t.id)}>
                  <span class="matchopt__mark"></span>
                  <span class="matchopt__main">
                    <span class="small strong">${session.accountName(t.accountId)}</span>
                    <span class="tiny muted" style="display:block">
                      ${formatDate(t.date)} · ${t.description || '(no description)'}
                    </span>
                  </span>
                  <span class="matchopt__amt small">
                    <${Money} minor=${Math.abs(t.amountMinor)} currency=${t.currency} />
                  </span>
                </button>
              `)}
            `}
          ` : null}

          ${tab === 'aside' ? html`
            ${[
              ['exclude', 'Exclude this line', 'A duplicate or a bank error — it stays out of the reconciled balance and posts nothing.'],
              ['suspense', "Can't classify yet", 'Posts to suspense so the account ties out today, and stays on the list of things to come back to.'],
            ].map(([id, label, why]) => html`
              <button key=${id} class="matchopt ${aside === id ? 'matchopt--on' : ''}"
                onClick=${() => setAside(aside === id ? '' : id)}>
                <span class="matchopt__mark"></span>
                <span class="matchopt__main">
                  <span class="small strong">${label}</span>
                  <span class="tiny muted" style="display:block">${why}</span>
                </span>
              </button>
            `)}
          ` : null}
        </div>
      </div>

      ${splitting ? html`
        <${CodingDialog} bankLine=${bankLine}
          prefill=${{ accountId: account, contactId, narration, tagIds }}
          onCancel=${() => setSplitting(false)}
          onDone=${(m) => { setSplitting(false); onDone(m); }} />
      ` : null}
    </div>
  `;
}

/**
 * One candidate ledger entry on the Match tab. The amount comes from the
 * statement line: a suggestion only exists when the two are equal, so showing
 * the journal's own total would be the same figure computed twice.
 */
function Candidate({ suggestion: s, currency, amountMinor, on, onPick }) {
  const tone = s.confidence === CONFIDENCE.EXACT ? 'mint'
    : s.confidence === CONFIDENCE.LIKELY ? 'butter' : 'sky';
  const label = s.confidence === CONFIDENCE.EXACT ? 'Exact'
    : s.confidence === CONFIDENCE.LIKELY ? 'Likely' : 'Possible';

  return html`
    <button class="matchopt ${on ? 'matchopt--on' : ''}" onClick=${onPick}>
      <span class="matchopt__mark"></span>
      <span class="matchopt__main">
        <span class="tiny muted">${formatDate(s.journal.date)}</span>
        <span class="small strong" style="display:block">
          ${s.journal.narration || s.journal.reference || '(no description)'}
        </span>
        ${s.journal.contactId ? html`
          <span class="tiny muted" style="display:block">${session.contactName(s.journal.contactId)}</span>
        ` : null}
        <span class="tiny muted" style="display:block">${s.reasons.join(' · ')}</span>
        <span style="display:inline-block;margin-top:4px">
          <${Chip} tone=${tone}>${label}<//>
        </span>
      </span>
      <span class="matchopt__amt small">
        <${Money} minor=${amountMinor} currency=${currency} />
      </span>
    </button>
  `;
}

/* ------------------------------------------------------------------ */

/** Code a statement line to one or more accounts. */
function CodingDialog({ bankLine, prefill, onCancel, onDone }) {
  const magnitude = Math.abs(bankLine.amountMinor);
  const [rows, setRows] = useState(() => [{
    accountId: prefill ? prefill.accountId : '',
    amountMinor: magnitude,
    description: '',
  }]);
  const [contactId, setContactId] = useState(prefill ? prefill.contactId : '');
  const [narration, setNarration] = useState(
    (prefill && prefill.narration) || bankLine.description,
  );
  const [tagIds, setTagIds] = useState(prefill ? prefill.tagIds : []);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const allocated = rows.reduce((sum, r) => sum + Math.abs(r.amountMinor || 0), 0);
  const remaining = magnitude - allocated;
  const moneyIn = bankLine.amountMinor > 0;

  const setRow = (i, patch) => setRows(rows.map((r, idx) => (idx === i ? { ...r, ...patch } : r)));

  async function save() {
    setBusy(true); setError('');
    const result = await createFromBankLine(bankLine, { allocations: rows, contactId, narration, tagIds });
    setBusy(false);
    if (!result.ok) { setError(result.error); return; }
    onDone({ tone: 'ok', text: 'Transaction recorded and matched.' });
  }

  return html`
    <${Modal} title="Code this line" wide=${true} busy=${busy}
      confirmLabel="Record transaction"
      onConfirm=${remaining === 0 && rows.every((r) => r.accountId) ? save : null}
      onCancel=${onCancel}>

      ${error ? html`<${Banner} tone="danger">${error}<//>` : null}

      <div class="flex" style="margin-bottom:14px;padding:10px 12px;background:var(--surface-alt);border-radius:9px">
        <div class="grow">
          <div class="small strong">${bankLine.description}</div>
          <div class="tiny muted">${formatDate(bankLine.date)} · ${moneyIn ? 'Money in' : 'Money out'}</div>
        </div>
        <div style="font-size:16px;font-weight:600">
          <${Money} minor=${bankLine.amountMinor} currency=${bankLine.currency} />
        </div>
      </div>

      <div class="row">
        <div style="flex:2">
          <${Field} label="Description">
            <input class="input" value=${narration} onInput=${(e) => setNarration(e.target.value)} />
          <//>
        </div>
        <${Field} label=${moneyIn ? 'Received from' : 'Paid to'}>
          <${ContactSelect} value=${contactId} onChange=${setContactId} />
        <//>
      </div>

      <div class="field__label">
        ${rows.length > 1 ? 'Split across accounts' : 'Account'}
      </div>
      <table class="table" style="margin-bottom:10px">
        <tbody>
          ${rows.map((row, i) => html`
            <tr key=${i}>
              <td>
                <${AccountSelect} value=${row.accountId}
                  filter=${(a) => a.id !== bankLine.accountId}
                  onChange=${(v) => setRow(i, { accountId: v })} />
              </td>
              <td style="width:190px">
                <input class="input" placeholder="Line description" value=${row.description}
                  onInput=${(e) => setRow(i, { description: e.target.value })} />
              </td>
              <td style="width:140px">
                <${AmountInput} value=${row.amountMinor} currency=${bankLine.currency}
                  onChange=${(v) => setRow(i, { amountMinor: v })} />
              </td>
              <td style="width:36px">
                ${rows.length > 1 ? html`
                  <button class="btn btn--ghost btn--icon"
                    onClick=${() => setRows(rows.filter((_, idx) => idx !== i))}>✕</button>
                ` : null}
              </td>
            </tr>
          `)}
        </tbody>
      </table>

      <div class="flex">
        <button class="btn btn--sm btn--ghost"
          onClick=${() => setRows([...rows, { accountId: '', amountMinor: Math.max(0, remaining), description: '' }])}>
          + Split across another account
        </button>
        <div class="spacer"></div>
        <span class="small ${remaining === 0 ? 'muted' : ''}"
          style=${remaining === 0 ? null : { color: 'var(--danger-ink)' }}>
          ${remaining === 0
            ? 'Fully allocated'
            : html`<${Money} minor=${remaining} currency=${bankLine.currency} /> left to allocate`}
        </span>
      </div>

      <div style="margin-top:14px">
        <${Field} label="Tags">
          <${TagPicker} selected=${tagIds} onChange=${setTagIds} />
        <//>
      </div>
    <//>
  `;
}

/* ------------------------------------------------------------------ */

const METHOD_TONE = {
  LEDGER_MATCH: 'mint',
  TRANSFER: 'sky',
  RULE: 'butter',
  MEMORY: 'lavender',
};

/**
 * The whole auto-reconcile plan, before any of it happens.
 *
 * Presented as a list to be READ, not a progress bar to be watched. Each row
 * says what will be done and on what evidence, and can be struck out on its
 * own — the point of automation here is to reduce the number of decisions, not
 * to remove the user from them. The lines it could not decide are shown too,
 * with the question that needs answering, because "17 lines done" is only
 * meaningful next to "and here is what is left".
 */
function AutoReconcilePanel({ plan, currency, onToggle, onSelectAll, onCancel, onDone }) {
  const [busy, setBusy] = useState(false);
  const { proposals, skipped, selected } = plan;
  const chosen = proposals.filter((p) => selected.has(p.bankLine.id));
  const summary = summarizePlan(chosen);

  async function confirm() {
    setBusy(true);
    const result = await applyAutoPlan(chosen);
    setBusy(false);
    onDone({
      tone: result.failures.length ? 'warn' : 'ok',
      text: `Auto-reconciled ${result.applied} line${result.applied === 1 ? '' : 's'}`
        + ` — ${result.matched} matched to entries already in the books,`
        + ` ${result.created} newly recorded.`
        + (result.failures.length ? ` ${result.failures.length} could not be applied: ${result.failures[0].error}` : ''),
      undoBatchId: result.applied ? result.batchId : null,
    });
  }

  return html`
    <${Modal} title="Auto-reconcile" wide=${true} busy=${busy}
      confirmLabel=${`Reconcile ${chosen.length} line${chosen.length === 1 ? '' : 's'}`}
      onConfirm=${chosen.length ? confirm : null} onCancel=${onCancel}>

      ${proposals.length === 0 ? html`
        <${Banner} tone="info" title="Nothing can be decided automatically yet">
          Every remaining line needs a judgement only you can make. The list
          below says what each one is waiting on. Auto-reconcile gets better as
          you code more lines by hand: repeated payees become memory, and a
          bank rule generalises a payee immediately.
        <//>
      ` : html`
        <${Banner} tone="info" title=${`${proposals.length} line${proposals.length === 1 ? '' : 's'} can be reconciled without a decision`}>
          Nothing is written until you confirm, and the whole run can be undone
          in one click afterwards. Untick anything you would rather look at
          yourself.
          <div class="flex" style="gap:6px;margin-top:8px">
            ${summary.map((s) => html`
              <${Chip} key=${s.method} tone=${METHOD_TONE[s.method]}>${s.label}: ${s.count}<//>
            `)}
          </div>
        <//>

        <div class="flex" style="margin:14px 0 6px">
          <h3 style="margin:0" class="grow">Will be reconciled</h3>
          <button class="btn btn--sm btn--ghost" onClick=${() => onSelectAll(chosen.length !== proposals.length)}>
            ${chosen.length === proposals.length ? 'Untick all' : 'Tick all'}
          </button>
        </div>

        <table class="table">
          <thead>
            <tr>
              <th style="width:34px"></th>
              <th style="width:100px">Date</th>
              <th>Line</th>
              <th style="width:120px" class="num">Amount</th>
              <th style="width:230px">What will happen</th>
            </tr>
          </thead>
          <tbody>
            ${proposals.map((p) => html`
              <tr key=${p.bankLine.id} style=${selected.has(p.bankLine.id) ? null : { opacity: 0.45 }}>
                <td>
                  <input type="checkbox" checked=${selected.has(p.bankLine.id)}
                    onChange=${() => onToggle(p.bankLine.id)}
                    aria-label=${`Include ${p.bankLine.description}`} />
                </td>
                <td class="small nowrap">${p.bankLine.date}</td>
                <td class="small">
                  ${p.bankLine.description || '(no description)'}
                  <div class="tiny muted">${p.reasons.join(' · ')}</div>
                </td>
                <td><${Money} minor=${p.bankLine.amountMinor} currency=${currency} /></td>
                <td class="small">
                  <${Chip} tone=${METHOD_TONE[p.method]}>${METHOD_LABEL[p.method]}<//>
                  <div class="tiny muted" style="margin-top:3px">${describeAction(p)}</div>
                </td>
              </tr>
            `)}
          </tbody>
        </table>
      `}

      ${skipped.length ? html`
        <h3 style="margin:18px 0 6px">Left for you (${skipped.length})</h3>
        <table class="table">
          <tbody>
            ${skipped.slice(0, 40).map((s) => html`
              <tr key=${s.bankLine.id}>
                <td class="small nowrap" style="width:100px">${s.bankLine.date}</td>
                <td class="small">${s.bankLine.description || '(no description)'}</td>
                <td style="width:120px"><${Money} minor=${s.bankLine.amountMinor} currency=${currency} /></td>
                <td class="tiny muted" style="width:300px">${s.reason}</td>
              </tr>
            `)}
          </tbody>
        </table>
        ${skipped.length > 40 ? html`
          <p class="tiny muted" style="margin-top:8px">…and ${skipped.length - 40} more.</p>
        ` : null}
      ` : null}
    <//>
  `;
}

/** One line of plain English for what a proposal will do to the ledger. */
function describeAction(proposal) {
  const { action } = proposal;
  if (action.kind === 'MATCH') {
    return `Link to "${action.journal.narration || action.journal.reference || action.journal.date}"`;
  }
  if (action.kind === 'TRANSFER') {
    return `Record as a transfer with ${session.accountName(action.counterpart.accountId)}`;
  }
  return `Record against ${session.accountName(action.accountId)}`
    + (action.contactId ? ` · ${session.contactName(action.contactId)}` : '');
}

/* ------------------------------------------------------------------ */

/** Show what a statement file contains before anything is written. */
function ImportPreview({ data, accountId, currency, onCancel, onDone }) {
  const [busy, setBusy] = useState(false);
  const { parsed, fresh, duplicates } = data;
  const canImport = fresh.length > 0;

  async function confirm() {
    setBusy(true);
    const result = await importStatementLines(accountId, fresh, currency);
    setBusy(false);
    onDone({
      tone: 'ok',
      text: `Imported ${result.count} line${result.count === 1 ? '' : 's'}.`
        + (duplicates.length ? ` ${duplicates.length} duplicate(s) skipped.` : ''),
    });
  }

  return html`
    <${Modal} title="Import statement" wide=${true} busy=${busy}
      confirmLabel=${`Import ${fresh.length} line${fresh.length === 1 ? '' : 's'}`}
      onConfirm=${canImport ? confirm : null} onCancel=${onCancel}>

      <p class="small muted" style="margin-bottom:12px">${data.file} · dates read as ${parsed.dateFormat}</p>

      ${parsed.warnings.map((w) => html`<${Banner} key=${w} tone="warn">${w}<//>`)}

      ${parsed.rejected.length ? html`
        <${Banner} tone="danger" title=${`${parsed.rejected.length} row(s) could not be read`}>
          These are listed rather than skipped silently — a statement missing rows
          can never be reconciled, and you would have no way to find out why.
          <ul>
            ${parsed.rejected.slice(0, 8).map((r) => html`
              <li key=${r.rowNumber}>Row ${r.rowNumber}: ${r.reason}</li>
            `)}
          </ul>
        <//>
      ` : null}

      ${duplicates.length ? html`
        <${Banner} tone="info">
          ${duplicates.length} line(s) are already imported and will be skipped.
        <//>
      ` : null}

      ${fresh.length === 0 ? html`
        <${Banner} tone="warn" title="Nothing new to import from this file">
          ${parsed.lines.length === 0 ? html`
            <div>
              No transaction rows could be read. If this file is an unusual
              shape, copy the rows into the template instead — it uses the
              columns ${STATEMENT_TEMPLATE_COLUMNS.join(', ')}.
              <button class="btn btn--sm" style="margin-top:8px;display:block"
                onClick=${() => downloadTemplate(session.account(accountId))}>
                Download template
              </button>
            </div>
          ` : 'Every line in it has already been imported.'}
        <//>
      ` : html`
        <table class="table">
          <thead>
            <tr>
              <th style="width:110px">Date</th>
              <th>Description</th>
              <th style="width:130px" class="num">Amount</th>
            </tr>
          </thead>
          <tbody>
            ${fresh.slice(0, 60).map((line, i) => html`
              <tr key=${i}>
                <td class="small nowrap">${line.date}</td>
                <td class="small">${line.description}</td>
                <td><${Money} minor=${line.amountMinor} currency=${currency} /></td>
              </tr>
            `)}
          </tbody>
        </table>
        ${fresh.length > 60 ? html`
          <p class="tiny muted" style="margin-top:8px">…and ${fresh.length - 60} more.</p>
        ` : null}
      `}
    <//>
  `;
}
