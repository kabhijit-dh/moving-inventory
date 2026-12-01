import { state } from './state.js';
import { getClientId } from './config.js';
import { getAuthenticatedPhotoUrl } from './photo.js';

function esc(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function renderHeaderAndNav() {
  const badge = document.getElementById('sync-badge');
  badge.textContent = state.syncLabel;
  badge.className = `sync-badge sync-${state.syncStatus}`;

  const bannerEl = document.getElementById('global-banner');
  if (state.banner) {
    bannerEl.className = `banner banner-${state.banner.type}`;
    bannerEl.innerHTML = `
      <span>${esc(state.banner.message)}</span>
      <div style="display:flex;gap:6px;flex-shrink:0;">
        ${state.banner.retryFn ? '<button type="button" id="banner-retry-btn" class="btn btn-secondary btn-sm">Retry</button>' : ''}
        <button type="button" id="banner-close-btn" class="btn btn-secondary btn-sm" aria-label="Dismiss">&times;</button>
      </div>
    `;
  } else if (state.manualWarnings.length > 0) {
    bannerEl.className = 'banner banner-warn';
    bannerEl.innerHTML = `<span>${esc(state.manualWarnings[0])}</span>`;
  } else {
    bannerEl.className = 'banner hidden';
    bannerEl.innerHTML = '';
  }

  const nav = document.getElementById('bottom-nav');
  if (state.connected) {
    nav.classList.remove('hidden');
    nav.querySelectorAll('.nav-btn').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.tab === state.activeTab && !state.selectedBoxId);
    });
  } else {
    nav.classList.add('hidden');
  }
}

export function renderSetupScreen(handlers) {
  const main = document.getElementById('main-content');
  const savedClientId = getClientId();
  main.innerHTML = `
    <div class="card">
      <h2 class="card-title">Connect Google Drive &amp; Sheets</h2>
      <p class="muted">
        All inventory records are stored as ordinary files in your Google Drive (<code>MovingInventory/Inventory</code> and JPEG photos). No external database is used.
      </p>
      <div class="form-group">
        <label for="setup-client-id">Google OAuth Web Client ID</label>
        <input type="text" id="setup-client-id" value="${esc(savedClientId)}" placeholder="1234567890-abc...apps.googleusercontent.com" />
        <p class="muted" style="margin-top:4px;font-size:0.8rem;">
          Created in Google Cloud Console with Drive &amp; Sheets APIs enabled.
        </p>
      </div>
      <button type="button" id="btn-connect-google" class="btn btn-primary btn-block">
        Sign in &amp; Connect Google Drive
      </button>
    </div>
  `;

  document.getElementById('btn-connect-google').addEventListener('click', () => {
    const val = document.getElementById('setup-client-id').value.trim();
    handlers.onConnect(val);
  });
}

export function renderReconnectChoice(candidates, handlers) {
  const main = document.getElementById('main-content');
  const c = candidates[0];
  const createdStr = c.createdTime ? new Date(c.createdTime).toLocaleString() : 'Unknown date';
  main.innerHTML = `
    <div class="card">
      <h2 class="card-title">Existing Inventory Found</h2>
      <p>An existing <strong>${esc(c.rootFolderName)}</strong> folder and <strong>Inventory</strong> spreadsheet were found in your Google Drive (created ${esc(createdStr)}).</p>
      <div class="btn-row">
        <button type="button" id="btn-reconnect-existing" class="btn btn-primary btn-block">
          Reconnect to Existing Inventory
        </button>
        <button type="button" id="btn-create-fresh" class="btn btn-secondary btn-block">
          Create a Brand-New Inventory
        </button>
      </div>
    </div>
  `;

  document.getElementById('btn-reconnect-existing').addEventListener('click', () => handlers.onReconnect(c));
  document.getElementById('btn-create-fresh').addEventListener('click', () => handlers.onCreateNew());
}

export function renderSearchTab(handlers) {
  const main = document.getElementById('main-content');
  const rawQuery = state.searchQuery;
  const query = rawQuery.trim().toLowerCase();

  let resultsHtml = '';
  if (!query) {
    resultsHtml = `
      <div class="card">
        <p class="muted" style="margin:0;">
          Type above to search across Box IDs, box descriptions, item descriptions, and item notes.
        </p>
        <p class="muted" style="margin:8px 0 0;">
          Currently tracking <strong>${state.boxes.length}</strong> box(es) and <strong>${state.items.length}</strong> item record(s).
        </p>
      </div>
    `;
  } else {
    const matchingBoxes = state.boxes.filter(
      (b) =>
        b.boxId.toLowerCase().includes(query) ||
        (b.description || '').toLowerCase().includes(query)
    );
    const matchingItems = state.items.filter(
      (it) =>
        it.description.toLowerCase().includes(query) ||
        (it.notes || '').toLowerCase().includes(query)
    );

    if (matchingBoxes.length === 0 && matchingItems.length === 0) {
      resultsHtml = `<div class="card"><p class="muted" style="margin:0;">No boxes or items match "${esc(rawQuery.trim())}".</p></div>`;
    } else {
      const boxCards = matchingBoxes
        .map(
          (b) => `
          <div class="card" data-open-box="${esc(b.boxId)}" style="cursor:pointer;">
            <div class="card-header">
              <h3 class="card-title">Box ${esc(b.boxId)}</h3>
              <span class="pill pill-box">BOX</span>
            </div>
            ${b.description ? `<div>${esc(b.description)}</div>` : ''}
            <div class="pill-row">
              ${b.destination ? `<span class="pill">Dest: ${esc(b.destination)}</span>` : ''}
              ${b.status ? `<span class="pill">Status: ${esc(b.status)}</span>` : ''}
            </div>
          </div>
        `
        )
        .join('');

      const itemCards = matchingItems
        .map(
          (it) => `
          <div class="card" data-open-box="${esc(it.boxId)}" style="cursor:pointer;">
            <div class="card-header">
              <h3 class="card-title">${esc(it.description)} &times; ${esc(it.quantity)}</h3>
              <span class="pill">ITEM in Box ${esc(it.boxId)}</span>
            </div>
            ${it.notes ? `<div class="muted">${esc(it.notes)}</div>` : ''}
          </div>
        `
        )
        .join('');

      resultsHtml = boxCards + itemCards;
    }
  }

  main.innerHTML = `
    <div class="search-input-wrap">
      <input
        type="search"
        id="universal-search-input"
        class="search-input"
        placeholder="Search boxes, items, or notes..."
        value="${esc(rawQuery)}"
        autocomplete="off"
      />
      ${rawQuery ? '<button type="button" id="clear-search-btn" class="clear-search-btn" aria-label="Clear search">&times;</button>' : ''}
    </div>
    <div id="search-results">${resultsHtml}</div>
  `;

  const input = document.getElementById('universal-search-input');
  input.focus();
  input.setSelectionRange(input.value.length, input.value.length);
  input.addEventListener('input', (e) => {
    handlers.onSearchInput(e.target.value);
  });

  const clearBtn = document.getElementById('clear-search-btn');
  if (clearBtn) {
    clearBtn.addEventListener('click', () => handlers.onSearchInput(''));
  }

  main.querySelectorAll('[data-open-box]').forEach((el) => {
    el.addEventListener('click', () => handlers.onOpenBox(el.dataset.openBox));
  });
}

export function renderBoxesTab(handlers) {
  const main = document.getElementById('main-content');
  const sortedBoxes = [...state.boxes].sort((a, b) =>
    a.boxId.localeCompare(b.boxId, undefined, { numeric: true, sensitivity: 'base' })
  );

  const listHtml =
    sortedBoxes.length === 0
      ? `<div class="card"><p class="muted" style="margin:0;">No boxes created yet. Tap <strong>+ New Box</strong> to start.</p></div>`
      : sortedBoxes
          .map((b) => {
            const itemCount = state.items.filter((it) => it.boxId === b.boxId).length;
            const photoCount = state.photos.filter((p) => p.boxId === b.boxId).length;
            return `
              <div class="card" data-open-box="${esc(b.boxId)}" style="cursor:pointer;">
                <div class="card-header">
                  <h3 class="card-title">Box ${esc(b.boxId)}</h3>
                  <span class="muted">${itemCount} item(s) &middot; ${photoCount} photo(s)</span>
                </div>
                ${b.description ? `<div>${esc(b.description)}</div>` : ''}
                <div class="pill-row">
                  ${b.destination ? `<span class="pill">Dest: ${esc(b.destination)}</span>` : ''}
                  ${b.status ? `<span class="pill">Status: ${esc(b.status)}</span>` : ''}
                </div>
              </div>
            `;
          })
          .join('');

  main.innerHTML = `
    <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:12px;">
      <h2 style="margin:0;font-size:1.1rem;">All Boxes (${sortedBoxes.length})</h2>
      <button type="button" id="btn-new-box" class="btn btn-primary btn-sm">+ New Box</button>
    </div>
    ${listHtml}
  `;

  document.getElementById('btn-new-box').addEventListener('click', () => handlers.onShowCreateBox());
  main.querySelectorAll('[data-open-box]').forEach((el) => {
    el.addEventListener('click', () => handlers.onOpenBox(el.dataset.openBox));
  });
}

export function renderBoxDetail(boxId, handlers) {
  const main = document.getElementById('main-content');
  const box = state.boxes.find((b) => b.boxId === boxId);
  if (!box) {
    main.innerHTML = `
      <div class="card">
        <p>Box "${esc(boxId)}" was not found.</p>
        <button type="button" id="btn-back-boxes" class="btn btn-secondary">Back</button>
      </div>
    `;
    document.getElementById('btn-back-boxes').addEventListener('click', () => handlers.onCloseBoxDetail());
    return;
  }

  const boxItems = state.items.filter((it) => it.boxId === box.boxId);
  const boxPhotos = state.photos.filter((p) => p.boxId === box.boxId);

  const itemsHtml =
    boxItems.length === 0
      ? `<p class="muted" style="margin:6px 0 0;">No items in this box yet.</p>`
      : boxItems
          .map(
            (it) => `
            <div class="item-row">
              <div class="item-top">
                <span class="item-desc">${esc(it.description)}</span>
                <span class="item-qty">Qty: ${esc(it.quantity)}</span>
              </div>
              ${it.notes ? `<div class="muted" style="margin-top:2px;">${esc(it.notes)}</div>` : ''}
              <div class="btn-row">
                <button type="button" class="btn btn-secondary btn-sm" data-edit-item="${esc(it.itemId)}">Edit</button>
                <button type="button" class="btn btn-secondary btn-sm" data-move-item="${esc(it.itemId)}">Move</button>
                <button type="button" class="btn btn-danger-outline btn-sm" data-del-item="${esc(it.itemId)}">Delete</button>
              </div>
            </div>
          `
          )
          .join('');

  const photosHtml =
    boxPhotos.length === 0
      ? `<p class="muted" style="margin:6px 0 0;">No photographs attached to this box.</p>`
      : `<div class="photo-grid">
          ${boxPhotos
            .map(
              (p) => `
              <div class="photo-tile">
                <img data-drive-photo="${esc(p.driveFileId)}" alt="Box ${esc(box.boxId)} photo" />
                <button type="button" class="photo-del-btn" data-del-photo="${esc(p.photoId)}" aria-label="Delete photo">&times;</button>
              </div>
            `
            )
            .join('')}
        </div>`;

  main.innerHTML = `
    <div style="margin-bottom:10px;">
      <button type="button" id="btn-back-detail" class="btn btn-secondary btn-sm">&larr; Back</button>
    </div>

    <div class="card">
      <div class="card-header">
        <h2 class="card-title">Box ${esc(box.boxId)}</h2>
        <div style="display:flex;gap:6px;">
          <button type="button" id="btn-edit-box" class="btn btn-secondary btn-sm">Edit Box</button>
          <button type="button" id="btn-delete-box" class="btn btn-danger-outline btn-sm">Delete Box</button>
        </div>
      </div>
      ${box.description ? `<p style="margin:4px 0 8px;">${esc(box.description)}</p>` : '<p class="muted" style="margin:4px 0 8px;">No description</p>'}
      <div class="pill-row">
        <span class="pill">Destination: ${esc(box.destination || '—')}</span>
        <span class="pill">Status: ${esc(box.status || '—')}</span>
      </div>
    </div>

    <div class="card">
      <div class="card-header">
        <h3 class="card-title">Items (${boxItems.length})</h3>
        <button type="button" id="btn-add-to-this-box" class="btn btn-primary btn-sm">+ Add Items</button>
      </div>
      ${itemsHtml}
    </div>

    <div class="card">
      <div class="card-header">
        <h3 class="card-title">Photographs (${boxPhotos.length})</h3>
      </div>
      <div class="btn-row" style="margin-top:4px;">
        <label class="btn btn-secondary btn-sm" style="margin:0;cursor:pointer;">
          &#128247; Take Photo
          <input type="file" id="input-camera-photo" accept="image/*" capture="environment" class="hidden" />
        </label>
        <label class="btn btn-secondary btn-sm" style="margin:0;cursor:pointer;">
          &#128444;&#65039; Choose from Gallery
          <input type="file" id="input-gallery-photo" accept="image/*" multiple class="hidden" />
        </label>
      </div>
      ${photosHtml}
    </div>
  `;

  document.getElementById('btn-back-detail').addEventListener('click', () => handlers.onCloseBoxDetail());
  document.getElementById('btn-edit-box').addEventListener('click', () => handlers.onShowEditBox(box));
  document.getElementById('btn-delete-box').addEventListener('click', () => handlers.onDeleteBox(box));
  document.getElementById('btn-add-to-this-box').addEventListener('click', () => handlers.onJumpToAddItems(box.boxId));

  main.querySelectorAll('[data-edit-item]').forEach((btn) => {
    btn.addEventListener('click', () => handlers.onShowEditItem(btn.dataset.editItem));
  });
  main.querySelectorAll('[data-move-item]').forEach((btn) => {
    btn.addEventListener('click', () => handlers.onShowMoveItem(btn.dataset.moveItem));
  });
  main.querySelectorAll('[data-del-item]').forEach((btn) => {
    btn.addEventListener('click', () => handlers.onDeleteItem(btn.dataset.delItem));
  });

  document.getElementById('input-camera-photo').addEventListener('change', (e) => {
    if (e.target.files?.length) handlers.onUploadPhotos(box.boxId, Array.from(e.target.files));
    e.target.value = '';
  });
  document.getElementById('input-gallery-photo').addEventListener('change', (e) => {
    if (e.target.files?.length) handlers.onUploadPhotos(box.boxId, Array.from(e.target.files));
    e.target.value = '';
  });

  main.querySelectorAll('[data-del-photo]').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      handlers.onDeletePhoto(btn.dataset.delPhoto);
    });
  });

  // Load authenticated Drive thumbnails asynchronously
  main.querySelectorAll('img[data-drive-photo]').forEach(async (img) => {
    const fileId = img.dataset.drivePhoto;
    try {
      const url = await getAuthenticatedPhotoUrl(fileId);
      img.src = url;
      img.addEventListener('click', () => handlers.onInspectPhoto(url));
    } catch {
      img.alt = 'Failed to load image';
    }
  });
}

export function renderAddItemsTab(handlers) {
  const main = document.getElementById('main-content');
  if (state.boxes.length === 0) {
    main.innerHTML = `
      <div class="card">
        <h2 class="card-title">No Boxes Yet</h2>
        <p class="muted">Create a box first before adding items.</p>
        <button type="button" id="btn-go-create-box" class="btn btn-primary">Create a Box</button>
      </div>
    `;
    document.getElementById('btn-go-create-box').addEventListener('click', () => handlers.onShowCreateBox());
    return;
  }

  const sortedBoxes = [...state.boxes].sort((a, b) =>
    a.boxId.localeCompare(b.boxId, undefined, { numeric: true, sensitivity: 'base' })
  );
  if (!state.addItemsSelectedBoxId || !sortedBoxes.some((b) => b.boxId === state.addItemsSelectedBoxId)) {
    state.addItemsSelectedBoxId = sortedBoxes[0].boxId;
  }

  const isRapid = state.addItemsMode === 'rapid';

  main.innerHTML = `
    <div class="segmented" role="tablist">
      <button type="button" id="mode-rapid-btn" class="${isRapid ? 'active' : ''}">Rapid Entry</button>
      <button type="button" id="mode-normal-btn" class="${!isRapid ? 'active' : ''}">Normal Entry</button>
    </div>

    <div class="card">
      <div class="form-group">
        <label for="add-item-box">Target Box *</label>
        <select id="add-item-box">
          ${sortedBoxes
            .map(
              (b) =>
                `<option value="${esc(b.boxId)}" ${b.boxId === state.addItemsSelectedBoxId ? 'selected' : ''}>Box ${esc(b.boxId)}${b.description ? ' — ' + esc(b.description) : ''}</option>`
            )
            .join('')}
        </select>
      </div>

      <div class="form-group">
        <label for="add-item-desc">Item Description *</label>
        <input type="text" id="add-item-desc" placeholder="e.g., Dinner plates" autocomplete="off" />
      </div>

      <div class="form-group">
        <label for="add-item-qty">Quantity *</label>
        <input type="number" id="add-item-qty" step="any" min="0.000001" value="1" inputmode="decimal" />
      </div>

      <div class="form-group">
        <label for="add-item-notes">Notes (optional)</label>
        <input type="text" id="add-item-notes" placeholder="e.g., Wrapped in bubble wrap" />
      </div>

      <div id="add-item-feedback" class="muted" style="min-height:20px;margin-bottom:8px;"></div>

      ${
        isRapid
          ? `<button type="button" id="btn-add-another" class="btn btn-primary btn-block">Add Another</button>`
          : `<div class="btn-row">
               <button type="button" id="btn-save-item-normal" class="btn btn-primary" style="flex:1;">Save</button>
               <button type="button" id="btn-cancel-item-normal" class="btn btn-secondary" style="flex:1;">Cancel</button>
             </div>`
      }
    </div>
  `;

  document.getElementById('mode-rapid-btn').addEventListener('click', () => handlers.onSwitchAddMode('rapid'));
  document.getElementById('mode-normal-btn').addEventListener('click', () => handlers.onSwitchAddMode('normal'));

  const boxSelect = document.getElementById('add-item-box');
  boxSelect.addEventListener('change', (e) => {
    state.addItemsSelectedBoxId = e.target.value;
  });

  const readForm = () => ({
    boxId: boxSelect.value,
    description: document.getElementById('add-item-desc').value,
    quantity: document.getElementById('add-item-qty').value,
    notes: document.getElementById('add-item-notes').value
  });

  if (isRapid) {
    document.getElementById('btn-add-another').addEventListener('click', async () => {
      const ok = await handlers.onSaveNewItem(readForm(), { rapid: true });
      if (ok) {
        const descEl = document.getElementById('add-item-desc');
        const qtyEl = document.getElementById('add-item-qty');
        const notesEl = document.getElementById('add-item-notes');
        const fbEl = document.getElementById('add-item-feedback');
        const savedName = descEl.value.trim();
        descEl.value = '';
        qtyEl.value = '1';
        notesEl.value = '';
        fbEl.style.color = 'var(--success)';
        fbEl.textContent = `Saved "${savedName}" to Box ${boxSelect.value}. Ready for next item.`;
        descEl.focus();
      }
    });
  } else {
    document.getElementById('btn-save-item-normal').addEventListener('click', async () => {
      await handlers.onSaveNewItem(readForm(), { rapid: false });
    });
    document.getElementById('btn-cancel-item-normal').addEventListener('click', () => {
      document.getElementById('add-item-desc').value = '';
      document.getElementById('add-item-qty').value = '1';
      document.getElementById('add-item-notes').value = '';
      handlers.onCancelNormalAdd();
    });
  }
}

export function renderSettingsTab(handlers) {
  const main = document.getElementById('main-content');
  const sheetUrl = state.driveIds?.spreadsheetId
    ? `https://docs.google.com/spreadsheets/d/${encodeURIComponent(state.driveIds.spreadsheetId)}`
    : '#';
  const folderUrl = state.driveIds?.rootFolderId
    ? `https://drive.google.com/drive/folders/${encodeURIComponent(state.driveIds.rootFolderId)}`
    : '#';

  main.innerHTML = `
    <div class="card">
      <h2 class="card-title">Google Drive &amp; Sheets</h2>
      <p class="muted" style="margin:6px 0 12px;">
        Inspect or edit your live inventory files directly in Google Drive at any time.
      </p>
      <div class="btn-row">
        <a href="${sheetUrl}" target="_blank" rel="noopener" class="btn btn-secondary" style="flex:1;">Open Google Sheet</a>
        <a href="${folderUrl}" target="_blank" rel="noopener" class="btn btn-secondary" style="flex:1;">Open Drive Folder</a>
      </div>
      <div class="btn-row">
        <button type="button" id="btn-sync-now" class="btn btn-secondary btn-block">Sync Now</button>
      </div>
    </div>

    <div class="card">
      <h2 class="card-title">Manual Backup &amp; Recovery</h2>
      <p class="muted" style="margin:6px 0 12px;">
        Creates a new independent dated folder inside <code>MovingInventory/Backups/</code> containing a full copy of the spreadsheet and all JPEG photos.
      </p>
      <button type="button" id="btn-backup-now" class="btn btn-primary btn-block">Back up now</button>
      <div id="backup-progress" class="muted" style="margin-top:8px;"></div>
      <div class="btn-row">
        <button type="button" id="btn-list-backups" class="btn btn-secondary btn-block">Restore from a Backup</button>
      </div>
      <div id="backup-list-container" style="margin-top:10px;"></div>
    </div>

    <div class="card">
      <h2 class="card-title">Connection &amp; Reconfiguration</h2>
      <p class="muted" style="margin:6px 0 12px;">
        OAuth Client ID: <code>${esc(getClientId())}</code>
      </p>
      <div class="btn-row">
        <button type="button" id="btn-reauth" class="btn btn-secondary" style="flex:1;">Re-authorise Google</button>
        <button type="button" id="btn-disconnect" class="btn btn-danger-outline" style="flex:1;">Disconnect Local Config</button>
      </div>
    </div>
  `;

  document.getElementById('btn-sync-now').addEventListener('click', () => handlers.onManualSync());
  document.getElementById('btn-backup-now').addEventListener('click', () => handlers.onBackupNow());
  document.getElementById('btn-list-backups').addEventListener('click', () => handlers.onShowBackups());
  document.getElementById('btn-reauth').addEventListener('click', () => handlers.onReauth());
  document.getElementById('btn-disconnect').addEventListener('click', () => handlers.onDisconnect());
}

export function showModal(html) {
  const backdrop = document.getElementById('modal-backdrop');
  const card = document.getElementById('modal-card');
  card.innerHTML = html;
  backdrop.classList.remove('hidden');
}

export function closeModal() {
  const backdrop = document.getElementById('modal-backdrop');
  const card = document.getElementById('modal-card');
  card.innerHTML = '';
  backdrop.classList.add('hidden');
}
