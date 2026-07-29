/**
 * Attachments.js — the receipt panel inside a transaction.
 *
 * Deliberately shows the compression saving after an upload. A 4 MB photo
 * becoming 180 KB is worth telling the user about: it explains why the app
 * stays usable after a few hundred receipts, and pre-empts "did it lose
 * quality?" by showing the trade was made on purpose.
 */

import { html, useState, useEffect } from '../ui/html.js';
import { Banner, Chip } from './primitives.js';
import {
  attachFile, listAttachments, deleteAttachment, openAttachment,
  downloadAttachment, attachmentUrl, revokeUrl, formatSize, ACCEPTED_TYPES,
} from '../app/attachment-service.js';
import { session } from '../app/session.js';

/**
 * @param {{journalId: string, readOnly?: boolean}} props
 */
export function Attachments({ journalId, readOnly = false }) {
  const [items, setItems] = useState(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState(null);
  const [preview, setPreview] = useState(null);

  const load = () => listAttachments(journalId).then(setItems);
  useEffect(() => { if (journalId) load(); }, [journalId]);

  async function upload(event) {
    const files = [...(event.target.files || [])];
    event.target.value = '';
    if (!files.length) return;

    setBusy(true);
    setMessage(null);
    let saved = 0;
    const errors = [];

    for (const file of files) {
      const result = await attachFile(journalId, file);
      if (result.ok) saved += result.saved || 0;
      else errors.push(result.error);
    }

    await load();
    setBusy(false);

    if (errors.length) setMessage({ tone: 'danger', text: errors.join(' ') });
    else if (saved > 0) {
      setMessage({ tone: 'ok', text: `Attached. Compressed to save ${formatSize(saved)}.` });
    } else setMessage({ tone: 'ok', text: 'Attached.' });
  }

  async function remove(attachment) {
    if (!confirm(`Remove "${attachment.filename}"? This cannot be undone.`)) return;
    setBusy(true);
    await deleteAttachment(attachment.id);
    await load();
    setBusy(false);
  }

  async function showPreview(attachment) {
    if (!attachment.mimeType.startsWith('image/')) { openAttachment(attachment); return; }
    const url = await attachmentUrl(attachment.id);
    if (url) setPreview({ url, attachment });
  }

  function closePreview() {
    if (preview) revokeUrl(preview.url);
    setPreview(null);
  }

  if (!journalId) {
    return html`
      <p class="small muted">Save the transaction first, then you can attach receipts to it.</p>
    `;
  }

  const total = (items || []).reduce((sum, a) => sum + a.sizeBytes, 0);

  return html`
    <div>
      ${message ? html`<${Banner} tone=${message.tone}>${message.text}<//>` : null}

      ${items === null ? html`
        <p class="small muted">Loading…</p>
      ` : items.length === 0 ? html`
        <p class="small muted">
          No receipts attached.
          ${readOnly ? '' : ' Images are compressed automatically so they do not fill up your browser storage.'}
        </p>
      ` : html`
        <div class="stack--sm stack">
          ${items.map((attachment) => html`
            <div key=${attachment.id} class="flex"
              style="padding:8px 10px;background:var(--surface-alt);border-radius:9px">
              <span style=${{
                width: '30px', height: '30px', borderRadius: '7px', flex: 'none',
                background: 'var(--surface)', border: '1px solid var(--line)',
                display: 'flex', alignItems: 'center', justifyContent: 'center',
                fontSize: '13px',
              }}>${attachment.mimeType === 'application/pdf' ? 'PDF' : 'IMG'}</span>

              <div class="grow" style="min-width:0">
                <div class="small truncate">${attachment.filename}</div>
                <div class="tiny muted">
                  ${formatSize(attachment.sizeBytes)}
                  · ${attachment.uploadedAt.slice(0, 10)}
                  ${attachment.uploadedBy ? ` · ${userName(attachment.uploadedBy)}` : ''}
                </div>
              </div>

              <button class="btn btn--sm btn--ghost" onClick=${() => showPreview(attachment)}>View</button>
              <button class="btn btn--sm btn--ghost" onClick=${() => downloadAttachment(attachment)}>Save</button>
              ${!readOnly ? html`
                <button class="btn btn--sm btn--ghost" disabled=${busy}
                  onClick=${() => remove(attachment)} title="Remove">✕</button>
              ` : null}
            </div>
          `)}
        </div>
        <p class="tiny muted" style="margin-top:7px">
          ${items.length} file${items.length === 1 ? '' : 's'} · ${formatSize(total)}
        </p>
      `}

      ${!readOnly ? html`
        <label class="btn btn--sm" style="cursor:pointer;margin-top:10px">
          ${busy ? 'Attaching…' : 'Attach receipt…'}
          <input type="file" multiple accept=${ACCEPTED_TYPES} style="display:none"
            disabled=${busy} onChange=${upload} />
        </label>
      ` : null}

      ${preview ? html`
        <div class="modal-scrim" onClick=${closePreview}>
          <div class="modal modal--wide" onClick=${(e) => e.stopPropagation()}>
            <div class="modal__head">
              <h2 class="grow truncate">${preview.attachment.filename}</h2>
              <button class="btn btn--ghost btn--icon" onClick=${closePreview}>✕</button>
            </div>
            <div class="modal__body" style="text-align:center;background:var(--surface-alt)">
              <img src=${preview.url} alt=${preview.attachment.filename}
                style="max-width:100%;max-height:70vh;border-radius:8px" />
            </div>
            <div class="modal__foot">
              <span class="grow tiny muted">${formatSize(preview.attachment.sizeBytes)}</span>
              <button class="btn btn--sm" onClick=${() => downloadAttachment(preview.attachment)}>
                Save original
              </button>
            </div>
          </div>
        </div>
      ` : null}
    </div>
  `;
}

function userName(id) {
  const user = session.users.find((u) => u.id === id);
  return user ? user.name : '';
}
