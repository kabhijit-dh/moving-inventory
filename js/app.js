import {
  DRIVE_NAMES,
  POLL_INTERVAL_MS,
  clearSavedDriveIds,
  getClientId,
  getSavedDriveIds,
  saveDriveIds,
  setClientId
} from './config.js';
import { getValidAccessToken, initAuth, requestAccessToken, revokeToken } from './auth.js';
import {
  copyDriveFile,
  createFolder,
  deleteDriveFile,
  discoverExistingInventory,
  getFileMetadata,
  getOrCreateSubfolder,
  listBackupFolders,
  listChildren,
  renameFileOrFolder,
  uploadJpegToFolder
} from './drive.js';
import {
  createInventorySpreadsheet,
  ensureRequiredWorksheets,
  generateId,
  readAllSheets,
  writeAllSheets,
  writeBoxesSheet,
  writeItemsSheet,
  writePhotosSheet
} from './sheets.js';
import { compressImageToJpeg, evictCachedPhotoUrl } from './photo.js';
import { clearBanner, notify, setBanner, setSyncStatus, state, subscribe } from './state.js';
import {
  closeModal,
  renderAddItemsTab,
  renderBoxDetail,
  renderBoxesTab,
  renderHeaderAndNav,
  renderReconnectChoice,
  renderSearchTab,
  renderSettingsTab,
  renderSetupScreen,
  showModal
} from './ui.js';

let pollTimer = null;
let isSyncing = false;

function esc(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

// Render dispatcher
function renderApp() {
  renderHeaderAndNav();

  // Wire banner buttons if present
  const retryBtn = document.getElementById('banner-retry-btn');
  if (retryBtn && state.banner?.retryFn) {
    retryBtn.addEventListener('click', () => state.banner.retryFn());
  }
  const closeBtn = document.getElementById('banner-close-btn');
  if (closeBtn) {
    closeBtn.addEventListener('click', () => clearBanner());
  }

  if (!state.connected) {
    return;
  }

  if (state.selectedBoxId) {
    renderBoxDetail(state.selectedBoxId, handlers);
    return;
  }

  switch (state.activeTab) {
    case 'search':
      renderSearchTab(handlers);
      break;
    case 'boxes':
      renderBoxesTab(handlers);
      break;
    case 'add-items':
      renderAddItemsTab(handlers);
      break;
    case 'settings':
      renderSettingsTab(handlers);
      break;
  }
}

subscribe(renderApp);

/**
 * Synchronises state from Google Sheets.
 * If forceFullRead is false, checks Drive file modifiedTime first to avoid unnecessary reads.
 */
async function syncFromSheets({ forceFullRead = false } = {}) {
  if (!state.connected || !state.driveIds || isSyncing) return;
  isSyncing = true;
  setSyncStatus('busy', 'Syncing...');

  try {
    const meta = await getFileMetadata(state.driveIds.spreadsheetId);
    if (meta.trashed) {
      throw new Error('The Inventory spreadsheet is in Google Drive Trash.');
    }

    if (forceFullRead || meta.modifiedTime !== state.lastKnownModifiedTime) {
      const data = await readAllSheets(state.driveIds.spreadsheetId);
      state.boxes = data.boxes;
      state.items = data.items;
      state.photos = data.photos;
      state.manualWarnings = data.manualWarnings;
      const updatedMeta = await getFileMetadata(state.driveIds.spreadsheetId);
      state.lastKnownModifiedTime = updatedMeta.modifiedTime;
    }

    setSyncStatus('ok', 'Synced');
  } catch (err) {
    setSyncStatus('error', 'Sync failed');
    setBanner({
      type: 'error',
      message: err.message || 'Unable to sync with Google Sheets.',
      retryFn: () => {
        clearBanner();
        syncFromSheets({ forceFullRead: true });
      }
    });
  } finally {
    isSyncing = false;
  }
}

function startPolling() {
  stopPolling();
  pollTimer = setInterval(() => {
    if (document.visibilityState === 'visible') {
      syncFromSheets({ forceFullRead: false });
    }
  }, POLL_INTERVAL_MS);
}

function stopPolling() {
  if (pollTimer) {
    clearInterval(pollTimer);
    pollTimer = null;
  }
}

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && state.connected) {
    syncFromSheets({ forceFullRead: true });
  }
});

/**
 * First-time creation of MovingInventory folder, Inventory spreadsheet, Photographs, and Backups.
 */
async function createFreshInventoryStorage() {
  setSyncStatus('busy', 'Setting up Drive...');
  const rootFolder = await createFolder(DRIVE_NAMES.ROOT_FOLDER);
  const photosFolder = await createFolder(DRIVE_NAMES.PHOTOS_FOLDER, rootFolder.id);
  const backupsFolder = await createFolder(DRIVE_NAMES.BACKUPS_FOLDER, rootFolder.id);
  const spreadsheetId = await createInventorySpreadsheet(rootFolder.id);

  const ids = {
    rootFolderId: rootFolder.id,
    spreadsheetId,
    photosFolderId: photosFolder.id,
    backupsFolderId: backupsFolder.id
  };
  saveDriveIds(ids);
  await finishConnection(ids);
}

async function finishConnection(ids) {
  state.driveIds = ids;
  await ensureRequiredWorksheets(ids.spreadsheetId);
  state.connected = true;
  clearBanner();
  await syncFromSheets({ forceFullRead: true });
  startPolling();
}

/**
 * Conflict resolution prompt when a box or item was modified externally in Google Sheets.
 */
function promptConflictResolution({ title, localSummary, sheetSummary }) {
  return new Promise((resolve) => {
    showModal(`
      <h3 style="margin-top:0;">Conflict Detected: ${esc(title)}</h3>
      <p class="muted">This record was modified directly in Google Sheets while you were editing it.</p>
      <div class="conflict-box">
        <h4>Your PWA Change</h4>
        <div>${localSummary}</div>
      </div>
      <div class="conflict-box">
        <h4>Current Google Sheets Version</h4>
        <div>${sheetSummary}</div>
      </div>
      <div class="btn-row">
        <button type="button" id="btn-conflict-pwa" class="btn btn-primary" style="flex:1;">Keep PWA Change</button>
        <button type="button" id="btn-conflict-sheet" class="btn btn-secondary" style="flex:1;">Accept Google Sheets Version</button>
      </div>
    `);
    document.getElementById('btn-conflict-pwa').addEventListener('click', () => {
      closeModal();
      resolve('pwa');
    });
    document.getElementById('btn-conflict-sheet').addEventListener('click', () => {
      closeModal();
      resolve('sheet');
    });
  });
}

/**
 * Helper to execute a write operation with explicit failure retention & retry.
 */
async function executeWriteOperation(label, writeFn) {
  setSyncStatus('busy', 'Saving...');
  try {
    await writeFn();
    const meta = await getFileMetadata(state.driveIds.spreadsheetId);
    state.lastKnownModifiedTime = meta.modifiedTime;
    clearBanner();
    setSyncStatus('ok', 'Synced');
    return true;
  } catch (err) {
    setSyncStatus('error', 'Save failed');
    setBanner({
      type: 'error',
      message: `${label} failed: ${err.message}`,
      retryFn: async () => {
        await executeWriteOperation(label, writeFn);
      }
    });
    return false;
  }
}

const handlers = {
  async onConnect(clientIdInput) {
    if (!clientIdInput) {
      setBanner({ type: 'error', message: 'Please enter your Google OAuth Web Client ID.' });
      return;
    }
    setClientId(clientIdInput);
    try {
      setSyncStatus('busy', 'Authorising...');
      await initAuth();
      await requestAccessToken({ prompt: 'consent' });

      const savedIds = getSavedDriveIds();
      if (savedIds?.spreadsheetId) {
        try {
          const meta = await getFileMetadata(savedIds.spreadsheetId);
          if (!meta.trashed) {
            await finishConnection(savedIds);
            return;
          }
        } catch {
          clearSavedDriveIds();
        }
      }

      const existing = await discoverExistingInventory();
      if (existing.length > 0) {
        setSyncStatus('idle', 'Action required');
        renderReconnectChoice(existing, {
          onReconnect: async (chosen) => {
            saveDriveIds(chosen);
            await finishConnection(chosen);
          },
          onCreateNew: async () => {
            await createFreshInventoryStorage();
          }
        });
      } else {
        await createFreshInventoryStorage();
      }
    } catch (err) {
      setSyncStatus('error', 'Auth failed');
      setBanner({ type: 'error', message: err.message });
    }
  },

  onSearchInput(val) {
    state.searchQuery = val;
    notify();
  },

  onOpenBox(boxId) {
    state.selectedBoxId = boxId;
    notify();
  },

  onCloseBoxDetail() {
    state.selectedBoxId = null;
    notify();
  },

  onShowCreateBox() {
    showModal(`
      <h3 style="margin-top:0;">Create New Box</h3>
      <div class="form-group">
        <label for="modal-box-id">Box ID *</label>
        <input type="text" id="modal-box-id" placeholder="e.g., K1, B2" autocomplete="off" />
      </div>
      <div class="form-group">
        <label for="modal-box-desc">Description (optional)</label>
        <input type="text" id="modal-box-desc" placeholder="e.g., Daily-use kitchen utensils" />
      </div>
      <div class="form-group">
        <label for="modal-box-dest">Destination (optional)</label>
        <input type="text" id="modal-box-dest" placeholder="e.g., New House, Storage Unit 1" />
      </div>
      <div class="form-group">
        <label for="modal-box-status">Status (optional)</label>
        <input type="text" id="modal-box-status" placeholder="e.g., Packing, Packed, Loaded" />
      </div>
      <div id="modal-box-err" class="muted" style="color:var(--danger);margin-bottom:8px;"></div>
      <div class="btn-row">
        <button type="button" id="btn-save-new-box" class="btn btn-primary" style="flex:1;">Create Box</button>
        <button type="button" id="btn-cancel-modal" class="btn btn-secondary" style="flex:1;">Cancel</button>
      </div>
    `);

    document.getElementById('modal-box-id').focus();
    document.getElementById('btn-cancel-modal').addEventListener('click', closeModal);
    document.getElementById('btn-save-new-box').addEventListener('click', async () => {
      const boxId = document.getElementById('modal-box-id').value.trim();
      const description = document.getElementById('modal-box-desc').value.trim();
      const destination = document.getElementById('modal-box-dest').value.trim();
      const status = document.getElementById('modal-box-status').value.trim();
      const errEl = document.getElementById('modal-box-err');

      if (!boxId) {
        errEl.textContent = 'Box ID is required.';
        return;
      }

      const saveBtn = document.getElementById('btn-save-new-box');
      saveBtn.disabled = true;

      const ok = await executeWriteOperation(`Create Box ${boxId}`, async () => {
        // Re-read live boxes to guarantee uniqueness against external Sheets edits
        const live = await readAllSheets(state.driveIds.spreadsheetId);
        if (live.boxes.some((b) => b.boxId.toLowerCase() === boxId.toLowerCase())) {
          throw new Error(`Box ID "${boxId}" already exists.`);
        }
        const newBox = {
          boxId,
          description,
          destination,
          status,
          updatedAt: new Date().toISOString()
        };
        const nextBoxes = [...live.boxes, newBox];
        await writeBoxesSheet(state.driveIds.spreadsheetId, nextBoxes);
        state.boxes = nextBoxes;
        state.items = live.items;
        state.photos = live.photos;
      });

      if (ok) {
        closeModal();
        state.selectedBoxId = boxId;
        notify();
      } else {
        saveBtn.disabled = false;
      }
    });
  },

  onShowEditBox(boxSnapshot) {
    const originalSnapshot = { ...boxSnapshot };
    showModal(`
      <h3 style="margin-top:0;">Edit Box ${esc(originalSnapshot.boxId)}</h3>
      <div class="form-group">
        <label for="edit-box-id">Box ID *</label>
        <input type="text" id="edit-box-id" value="${esc(originalSnapshot.boxId)}" />
      </div>
      <div class="form-group">
        <label for="edit-box-desc">Description (optional)</label>
        <input type="text" id="edit-box-desc" value="${esc(originalSnapshot.description)}" />
      </div>
      <div class="form-group">
        <label for="edit-box-dest">Destination (optional)</label>
        <input type="text" id="edit-box-dest" value="${esc(originalSnapshot.destination)}" />
      </div>
      <div class="form-group">
        <label for="edit-box-status">Status (optional)</label>
        <input type="text" id="edit-box-status" value="${esc(originalSnapshot.status)}" />
      </div>
      <div id="edit-box-err" class="muted" style="color:var(--danger);margin-bottom:8px;"></div>
      <div class="btn-row">
        <button type="button" id="btn-save-edit-box" class="btn btn-primary" style="flex:1;">Save Changes</button>
        <button type="button" id="btn-cancel-modal" class="btn btn-secondary" style="flex:1;">Cancel</button>
      </div>
    `);

    document.getElementById('btn-cancel-modal').addEventListener('click', closeModal);
    document.getElementById('btn-save-edit-box').addEventListener('click', async () => {
      const newBoxId = document.getElementById('edit-box-id').value.trim();
      const description = document.getElementById('edit-box-desc').value.trim();
      const destination = document.getElementById('edit-box-dest').value.trim();
      const status = document.getElementById('edit-box-status').value.trim();
      const errEl = document.getElementById('edit-box-err');

      if (!newBoxId) {
        errEl.textContent = 'Box ID cannot be empty.';
        return;
      }

      const saveBtn = document.getElementById('btn-save-edit-box');
      saveBtn.disabled = true;

      const ok = await executeWriteOperation(`Edit Box ${originalSnapshot.boxId}`, async () => {
        const live = await readAllSheets(state.driveIds.spreadsheetId);
        const liveBox = live.boxes.find((b) => b.boxId === originalSnapshot.boxId);

        if (!liveBox) {
          throw new Error(`Box "${originalSnapshot.boxId}" was deleted or renamed in Google Sheets.`);
        }

        // Check if external edit occurred in Sheets while user had edit dialog open
        const changedExternally =
          liveBox.description !== originalSnapshot.description ||
          liveBox.destination !== originalSnapshot.destination ||
          liveBox.status !== originalSnapshot.status ||
          (liveBox.updatedAt && originalSnapshot.updatedAt && liveBox.updatedAt !== originalSnapshot.updatedAt);

        if (changedExternally) {
          const choice = await promptConflictResolution({
            title: `Box ${originalSnapshot.boxId}`,
            localSummary: `ID: ${esc(newBoxId)} | Desc: ${esc(description)} | Dest: ${esc(destination)} | Status: ${esc(status)}`,
            sheetSummary: `ID: ${esc(liveBox.boxId)} | Desc: ${esc(liveBox.description)} | Dest: ${esc(liveBox.destination)} | Status: ${esc(liveBox.status)}`
          });
          if (choice === 'sheet') {
            state.boxes = live.boxes;
            state.items = live.items;
            state.photos = live.photos;
            return;
          }
        }

        const idChanged = newBoxId !== originalSnapshot.boxId;
        if (idChanged && live.boxes.some((b) => b.boxId.toLowerCase() === newBoxId.toLowerCase())) {
          throw new Error(`Cannot rename: Box ID "${newBoxId}" already exists.`);
        }

        const now = new Date().toISOString();
        const nextBoxes = live.boxes.map((b) =>
          b.boxId === originalSnapshot.boxId
            ? { boxId: newBoxId, description, destination, status, updatedAt: now }
            : b
        );

        let nextItems = live.items;
        let nextPhotos = live.photos;

        if (idChanged) {
          nextItems = live.items.map((it) =>
            it.boxId === originalSnapshot.boxId ? { ...it, boxId: newBoxId, updatedAt: now } : it
          );
          nextPhotos = live.photos.map((p) =>
            p.boxId === originalSnapshot.boxId ? { ...p, boxId: newBoxId } : p
          );

          // Also rename Drive subfolder Photographs/<OldBoxID> -> Photographs/<NewBoxID> if it exists
          const sub = await getOrCreateSubfolder(originalSnapshot.boxId, state.driveIds.photosFolderId);
          if (sub?.id) {
            await renameFileOrFolder(sub.id, newBoxId);
          }

          await writeAllSheets(state.driveIds.spreadsheetId, {
            boxes: nextBoxes,
            items: nextItems,
            photos: nextPhotos
          });
        } else {
          await writeBoxesSheet(state.driveIds.spreadsheetId, nextBoxes);
        }

        state.boxes = nextBoxes;
        state.items = nextItems;
        state.photos = nextPhotos;
        if (state.selectedBoxId === originalSnapshot.boxId) {
          state.selectedBoxId = newBoxId;
        }
      });

      if (ok) {
        closeModal();
        notify();
      } else {
        saveBtn.disabled = false;
      }
    });
  },

  async onDeleteBox(box) {
    const itemsInBox = state.items.filter((it) => it.boxId === box.boxId);
    if (itemsInBox.length > 0) {
      showModal(`
        <h3 style="margin-top:0;">Cannot Delete Box ${esc(box.boxId)}</h3>
        <p>This box currently contains <strong>${itemsInBox.length}</strong> item record(s). Remove or move all items out of the box before deleting it.</p>
        <button type="button" id="btn-close-warn" class="btn btn-primary btn-block">OK</button>
      `);
      document.getElementById('btn-close-warn').addEventListener('click', closeModal);
      return;
    }

    const photosInBox = state.photos.filter((p) => p.boxId === box.boxId);
    showModal(`
      <h3 style="margin-top:0;">Delete Box ${esc(box.boxId)}?</h3>
      <p>Are you sure you want to permanently delete empty box <strong>${esc(box.boxId)}</strong>${
        photosInBox.length > 0 ? ` and its <strong>${photosInBox.length}</strong> attached photograph(s)` : ''
      }?</p>
      <div class="btn-row">
        <button type="button" id="btn-confirm-del-box" class="btn btn-danger" style="flex:1;">Delete Box</button>
        <button type="button" id="btn-cancel-modal" class="btn btn-secondary" style="flex:1;">Cancel</button>
      </div>
    `);

    document.getElementById('btn-cancel-modal').addEventListener('click', closeModal);
    document.getElementById('btn-confirm-del-box').addEventListener('click', async () => {
      const btn = document.getElementById('btn-confirm-del-box');
      btn.disabled = true;

      const ok = await executeWriteOperation(`Delete Box ${box.boxId}`, async () => {
        const live = await readAllSheets(state.driveIds.spreadsheetId);
        const liveItems = live.items.filter((it) => it.boxId === box.boxId);
        if (liveItems.length > 0) {
          throw new Error(`Box ${box.boxId} now contains ${liveItems.length} item(s) in Google Sheets and cannot be deleted.`);
        }

        const livePhotos = live.photos.filter((p) => p.boxId === box.boxId);
        for (const p of livePhotos) {
          await deleteDriveFile(p.driveFileId);
          evictCachedPhotoUrl(p.driveFileId);
        }

        const nextBoxes = live.boxes.filter((b) => b.boxId !== box.boxId);
        const nextPhotos = live.photos.filter((p) => p.boxId !== box.boxId);
        await writeBoxesSheet(state.driveIds.spreadsheetId, nextBoxes);
        if (livePhotos.length > 0) {
          await writePhotosSheet(state.driveIds.spreadsheetId, nextPhotos);
        }

        state.boxes = nextBoxes;
        state.items = live.items;
        state.photos = nextPhotos;
        state.selectedBoxId = null;
      });

      if (ok) {
        closeModal();
        notify();
      } else {
        btn.disabled = false;
      }
    });
  },

  onJumpToAddItems(boxId) {
    state.selectedBoxId = null;
    state.activeTab = 'add-items';
    state.addItemsSelectedBoxId = boxId;
    notify();
  },

  onSwitchAddMode(mode) {
    state.addItemsMode = mode;
    notify();
  },

  onCancelNormalAdd() {
    state.activeTab = 'boxes';
    notify();
  },

  async onSaveNewItem({ boxId, description, quantity, notes }, { rapid }) {
    const cleanDesc = (description || '').trim();
    const numQty = Number(quantity);
    const cleanNotes = (notes || '').trim();

    if (!boxId) {
      setBanner({ type: 'error', message: 'Please select an existing box.' });
      return false;
    }
    if (!cleanDesc) {
      setBanner({ type: 'error', message: 'Item description is required.' });
      return false;
    }
    if (!Number.isFinite(numQty) || numQty <= 0) {
      setBanner({ type: 'error', message: 'Quantity must be a positive number.' });
      return false;
    }

    const ok = await executeWriteOperation(`Add "${cleanDesc}"`, async () => {
      const live = await readAllSheets(state.driveIds.spreadsheetId);
      if (!live.boxes.some((b) => b.boxId === boxId)) {
        throw new Error(`Box "${boxId}" no longer exists in Google Sheets.`);
      }
      const newItem = {
        itemId: generateId('itm'),
        boxId,
        description: cleanDesc,
        quantity: numQty,
        notes: cleanNotes,
        updatedAt: new Date().toISOString()
      };
      const nextItems = [...live.items, newItem];
      await writeItemsSheet(state.driveIds.spreadsheetId, nextItems);
      state.boxes = live.boxes;
      state.items = nextItems;
      state.photos = live.photos;
    });

    if (ok && !rapid) {
      state.selectedBoxId = boxId;
      notify();
    }
    return ok;
  },

  onShowEditItem(itemId) {
    const item = state.items.find((it) => it.itemId === itemId);
    if (!item) return;
    const originalSnapshot = { ...item };

    const sortedBoxes = [...state.boxes].sort((a, b) =>
      a.boxId.localeCompare(b.boxId, undefined, { numeric: true, sensitivity: 'base' })
    );

    showModal(`
      <h3 style="margin-top:0;">Edit Item</h3>
      <div class="form-group">
        <label for="edit-item-box">Box *</label>
        <select id="edit-item-box">
          ${sortedBoxes
            .map(
              (b) =>
                `<option value="${esc(b.boxId)}" ${b.boxId === originalSnapshot.boxId ? 'selected' : ''}>Box ${esc(b.boxId)}</option>`
            )
            .join('')}
        </select>
      </div>
      <div class="form-group">
        <label for="edit-item-desc">Description *</label>
        <input type="text" id="edit-item-desc" value="${esc(originalSnapshot.description)}" />
      </div>
      <div class="form-group">
        <label for="edit-item-qty">Quantity *</label>
        <input type="number" id="edit-item-qty" step="any" min="0.000001" value="${esc(originalSnapshot.quantity)}" inputmode="decimal" />
      </div>
      <div class="form-group">
        <label for="edit-item-notes">Notes (optional)</label>
        <input type="text" id="edit-item-notes" value="${esc(originalSnapshot.notes)}" />
      </div>
      <div id="edit-item-err" class="muted" style="color:var(--danger);margin-bottom:8px;"></div>
      <div class="btn-row">
        <button type="button" id="btn-save-edit-item" class="btn btn-primary" style="flex:1;">Save</button>
        <button type="button" id="btn-cancel-modal" class="btn btn-secondary" style="flex:1;">Cancel</button>
      </div>
    `);

    document.getElementById('btn-cancel-modal').addEventListener('click', closeModal);
    document.getElementById('btn-save-edit-item').addEventListener('click', async () => {
      const boxId = document.getElementById('edit-item-box').value;
      const description = document.getElementById('edit-item-desc').value.trim();
      const quantity = Number(document.getElementById('edit-item-qty').value);
      const notes = document.getElementById('edit-item-notes').value.trim();
      const errEl = document.getElementById('edit-item-err');

      if (!description) {
        errEl.textContent = 'Description is required.';
        return;
      }
      if (!Number.isFinite(quantity) || quantity <= 0) {
        errEl.textContent = 'Quantity must be a positive number.';
        return;
      }

      const btn = document.getElementById('btn-save-edit-item');
      btn.disabled = true;

      const ok = await executeWriteOperation(`Edit "${description}"`, async () => {
        const live = await readAllSheets(state.driveIds.spreadsheetId);
        const liveItem = live.items.find((it) => it.itemId === originalSnapshot.itemId);
        if (!liveItem) {
          throw new Error('This item was deleted in Google Sheets.');
        }

        const changedExternally =
          liveItem.boxId !== originalSnapshot.boxId ||
          liveItem.description !== originalSnapshot.description ||
          liveItem.quantity !== originalSnapshot.quantity ||
          (liveItem.notes || '') !== (originalSnapshot.notes || '') ||
          (liveItem.updatedAt && originalSnapshot.updatedAt && liveItem.updatedAt !== originalSnapshot.updatedAt);

        if (changedExternally) {
          const choice = await promptConflictResolution({
            title: originalSnapshot.description,
            localSummary: `Box ${esc(boxId)} | ${esc(description)} (Qty: ${esc(quantity)}) | Notes: ${esc(notes)}`,
            sheetSummary: `Box ${esc(liveItem.boxId)} | ${esc(liveItem.description)} (Qty: ${esc(liveItem.quantity)}) | Notes: ${esc(liveItem.notes)}`
          });
          if (choice === 'sheet') {
            state.boxes = live.boxes;
            state.items = live.items;
            state.photos = live.photos;
            return;
          }
        }

        if (!live.boxes.some((b) => b.boxId === boxId)) {
          throw new Error(`Target box "${boxId}" no longer exists.`);
        }

        const nextItems = live.items.map((it) =>
          it.itemId === originalSnapshot.itemId
            ? {
                ...it,
                boxId,
                description,
                quantity,
                notes,
                updatedAt: new Date().toISOString()
              }
            : it
        );

        await writeItemsSheet(state.driveIds.spreadsheetId, nextItems);
        state.boxes = live.boxes;
        state.items = nextItems;
        state.photos = live.photos;
      });

      if (ok) {
        closeModal();
        notify();
      } else {
        btn.disabled = false;
      }
    });
  },

  onDeleteItem(itemId) {
    const item = state.items.find((it) => it.itemId === itemId);
    if (!item) return;

    showModal(`
      <h3 style="margin-top:0;">Delete Item?</h3>
      <p>Delete <strong>${esc(item.description)}</strong> (Qty: ${esc(item.quantity)}) from Box <strong>${esc(item.boxId)}</strong>?</p>
      <div class="btn-row">
        <button type="button" id="btn-confirm-del-item" class="btn btn-danger" style="flex:1;">Delete</button>
        <button type="button" id="btn-cancel-modal" class="btn btn-secondary" style="flex:1;">Cancel</button>
      </div>
    `);

    document.getElementById('btn-cancel-modal').addEventListener('click', closeModal);
    document.getElementById('btn-confirm-del-item').addEventListener('click', async () => {
      const btn = document.getElementById('btn-confirm-del-item');
      btn.disabled = true;

      const ok = await executeWriteOperation(`Delete "${item.description}"`, async () => {
        const live = await readAllSheets(state.driveIds.spreadsheetId);
        const nextItems = live.items.filter((it) => it.itemId !== itemId);
        await writeItemsSheet(state.driveIds.spreadsheetId, nextItems);
        state.boxes = live.boxes;
        state.items = nextItems;
        state.photos = live.photos;
      });

      if (ok) {
        closeModal();
        notify();
      } else {
        btn.disabled = false;
      }
    });
  },

  onShowMoveItem(itemId) {
    const item = state.items.find((it) => it.itemId === itemId);
    if (!item) return;

    const otherBoxes = state.boxes
      .filter((b) => b.boxId !== item.boxId)
      .sort((a, b) => a.boxId.localeCompare(b.boxId, undefined, { numeric: true, sensitivity: 'base' }));

    if (otherBoxes.length === 0) {
      showModal(`
        <h3 style="margin-top:0;">No Destination Box</h3>
        <p>Create another box before moving items out of Box ${esc(item.boxId)}.</p>
        <button type="button" id="btn-cancel-modal" class="btn btn-primary btn-block">OK</button>
      `);
      document.getElementById('btn-cancel-modal').addEventListener('click', closeModal);
      return;
    }

    showModal(`
      <h3 style="margin-top:0;">Move Item</h3>
      <p>Moving <strong>${esc(item.description)}</strong> from Box <strong>${esc(item.boxId)}</strong> (Available: ${esc(item.quantity)})</p>
      <div class="form-group">
        <label for="move-dest-box">Destination Box *</label>
        <select id="move-dest-box">
          ${otherBoxes
            .map(
              (b) =>
                `<option value="${esc(b.boxId)}">Box ${esc(b.boxId)}${b.description ? ' — ' + esc(b.description) : ''}</option>`
            )
            .join('')}
        </select>
      </div>
      <div class="form-group">
        <label for="move-qty">Quantity to Move *</label>
        <input type="number" id="move-qty" step="any" min="0.000001" max="${esc(item.quantity)}" value="${esc(item.quantity)}" inputmode="decimal" />
      </div>
      <div id="move-item-err" class="muted" style="color:var(--danger);margin-bottom:8px;"></div>
      <div class="btn-row">
        <button type="button" id="btn-confirm-move" class="btn btn-primary" style="flex:1;">Move Item</button>
        <button type="button" id="btn-cancel-modal" class="btn btn-secondary" style="flex:1;">Cancel</button>
      </div>
    `);

    document.getElementById('btn-cancel-modal').addEventListener('click', closeModal);
    document.getElementById('btn-confirm-move').addEventListener('click', async () => {
      const destBoxId = document.getElementById('move-dest-box').value;
      const moveQty = Number(document.getElementById('move-qty').value);
      const errEl = document.getElementById('move-item-err');

      if (!Number.isFinite(moveQty) || moveQty <= 0) {
        errEl.textContent = 'Quantity to move must be a positive number.';
        return;
      }

      const btn = document.getElementById('btn-confirm-move');
      btn.disabled = true;

      // Atomic move: re-read live state, validate, compute complete nextItems array, write in one API call
      const ok = await executeWriteOperation(`Move "${item.description}"`, async () => {
        const live = await readAllSheets(state.driveIds.spreadsheetId);
        const liveSource = live.items.find((it) => it.itemId === item.itemId);
        if (!liveSource) {
          throw new Error('Source item no longer exists in Google Sheets.');
        }
        if (!live.boxes.some((b) => b.boxId === destBoxId)) {
          throw new Error(`Destination box "${destBoxId}" no longer exists.`);
        }
        if (moveQty > liveSource.quantity) {
          throw new Error(`Insufficient quantity: only ${liveSource.quantity} available in Box ${liveSource.boxId}.`);
        }

        const now = new Date().toISOString();
        const remaining = Number((liveSource.quantity - moveQty).toPrecision(12));
        const nextItems = [];

        for (const it of live.items) {
          if (it.itemId === liveSource.itemId) {
            if (remaining > 0) {
              nextItems.push({ ...it, quantity: remaining, updatedAt: now });
            }
            // If remaining === 0, omit source record (full-quantity move removes source record)
          } else {
            nextItems.push(it);
          }
        }

        // Create separate entry in destination box (per user requirement #2)
        nextItems.push({
          itemId: generateId('itm'),
          boxId: destBoxId,
          description: liveSource.description,
          quantity: moveQty,
          notes: liveSource.notes || '',
          updatedAt: now
        });

        await writeItemsSheet(state.driveIds.spreadsheetId, nextItems);
        state.boxes = live.boxes;
        state.items = nextItems;
        state.photos = live.photos;
      });

      if (ok) {
        closeModal();
        notify();
      } else {
        btn.disabled = false;
      }
    });
  },

  async onUploadPhotos(boxId, fileList) {
    setSyncStatus('busy', 'Uploading photo...');
    try {
      const boxFolder = await getOrCreateSubfolder(boxId, state.driveIds.photosFolderId);
      const live = await readAllSheets(state.driveIds.spreadsheetId);
      if (!live.boxes.some((b) => b.boxId === boxId)) {
        throw new Error(`Box "${boxId}" no longer exists.`);
      }

      const addedPhotos = [];
      for (const file of fileList) {
        const jpegBlob = await compressImageToJpeg(file);
        const photoId = generateId('pho');
        const fileName = `${photoId}.jpg`;
        const uploaded = await uploadJpegToFolder(jpegBlob, fileName, boxFolder.id);
        addedPhotos.push({
          photoId,
          boxId,
          driveFileId: uploaded.id,
          fileName,
          createdAt: new Date().toISOString()
        });
      }

      const nextPhotos = [...live.photos, ...addedPhotos];
      await writePhotosSheet(state.driveIds.spreadsheetId, nextPhotos);

      state.boxes = live.boxes;
      state.items = live.items;
      state.photos = nextPhotos;
      const meta = await getFileMetadata(state.driveIds.spreadsheetId);
      state.lastKnownModifiedTime = meta.modifiedTime;
      clearBanner();
      setSyncStatus('ok', 'Synced');
      notify();
    } catch (err) {
      setSyncStatus('error', 'Upload failed');
      setBanner({
        type: 'error',
        message: `Photo upload failed: ${err.message}`
      });
    }
  },

  onInspectPhoto(url) {
    showModal(`
      <img src="${url}" class="fullscreen-photo" alt="Box photograph" />
      <div class="btn-row">
        <button type="button" id="btn-cancel-modal" class="btn btn-primary btn-block">Close</button>
      </div>
    `);
    document.getElementById('btn-cancel-modal').addEventListener('click', closeModal);
  },

  onDeletePhoto(photoId) {
    const photo = state.photos.find((p) => p.photoId === photoId);
    if (!photo) return;

    showModal(`
      <h3 style="margin-top:0;">Delete Photograph?</h3>
      <p>Permanently delete this photograph from Box <strong>${esc(photo.boxId)}</strong> and Google Drive?</p>
      <div class="btn-row">
        <button type="button" id="btn-confirm-del-photo" class="btn btn-danger" style="flex:1;">Delete Photo</button>
        <button type="button" id="btn-cancel-modal" class="btn btn-secondary" style="flex:1;">Cancel</button>
      </div>
    `);

    document.getElementById('btn-cancel-modal').addEventListener('click', closeModal);
    document.getElementById('btn-confirm-del-photo').addEventListener('click', async () => {
      const btn = document.getElementById('btn-confirm-del-photo');
      btn.disabled = true;

      const ok = await executeWriteOperation('Delete Photo', async () => {
        await deleteDriveFile(photo.driveFileId);
        evictCachedPhotoUrl(photo.driveFileId);
        const live = await readAllSheets(state.driveIds.spreadsheetId);
        const nextPhotos = live.photos.filter((p) => p.photoId !== photoId);
        await writePhotosSheet(state.driveIds.spreadsheetId, nextPhotos);
        state.boxes = live.boxes;
        state.items = live.items;
        state.photos = nextPhotos;
      });

      if (ok) {
        closeModal();
        notify();
      } else {
        btn.disabled = false;
      }
    });
  },

  async onManualSync() {
    await syncFromSheets({ forceFullRead: true });
  },

  async onBackupNow() {
    const btn = document.getElementById('btn-backup-now');
    const prog = document.getElementById('backup-progress');
    btn.disabled = true;

    try {
      setSyncStatus('busy', 'Backing up...');
      prog.style.color = 'var(--text-muted)';
      prog.textContent = 'Reading latest inventory...';

      const live = await readAllSheets(state.driveIds.spreadsheetId);
      const now = new Date();
      const pad = (n) => String(n).padStart(2, '0');
      const stamp = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}_${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
      const backupFolderName = `Backup_${stamp}`;

      prog.textContent = `Creating folder ${backupFolderName}...`;
      const backupFolder = await createFolder(backupFolderName, state.driveIds.backupsFolderId);

      prog.textContent = 'Copying Inventory spreadsheet...';
      await copyDriveFile(state.driveIds.spreadsheetId, DRIVE_NAMES.SPREADSHEET, backupFolder.id);

      const backupPhotosRoot = await createFolder(DRIVE_NAMES.PHOTOS_FOLDER, backupFolder.id);
      const boxFolderCache = new Map();

      for (let i = 0; i < live.photos.length; i++) {
        const p = live.photos[i];
        prog.textContent = `Copying photo ${i + 1} of ${live.photos.length}...`;
        let targetSubfolderId = boxFolderCache.get(p.boxId);
        if (!targetSubfolderId) {
          const sub = await createFolder(p.boxId, backupPhotosRoot.id);
          targetSubfolderId = sub.id;
          boxFolderCache.set(p.boxId, targetSubfolderId);
        }
        await copyDriveFile(p.driveFileId, p.fileName || `${p.photoId}.jpg`, targetSubfolderId);
      }

      prog.style.color = 'var(--success)';
      prog.textContent = `Backup complete: MovingInventory/Backups/${backupFolderName} (${live.photos.length} photo(s) copied).`;
      setSyncStatus('ok', 'Synced');
    } catch (err) {
      prog.style.color = 'var(--danger)';
      prog.textContent = `Backup failed: ${err.message}`;
      setSyncStatus('error', 'Backup failed');
    } finally {
      btn.disabled = false;
    }
  },

  async onShowBackups() {
    const container = document.getElementById('backup-list-container');
    container.innerHTML = `<p class="muted">Loading backups from Drive...</p>`;
    try {
      const backups = await listBackupFolders(state.driveIds.backupsFolderId);
      if (backups.length === 0) {
        container.innerHTML = `<p class="muted">No backups found yet.</p>`;
        return;
      }
      container.innerHTML = backups
        .map(
          (b) => `
          <div class="card" style="padding:10px;margin-bottom:8px;">
            <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;">
              <div>
                <strong>${esc(b.name)}</strong>
                <div class="muted" style="font-size:0.8rem;">${new Date(b.createdTime).toLocaleString()}</div>
              </div>
              <button type="button" class="btn btn-secondary btn-sm" data-restore-id="${esc(b.id)}" data-restore-name="${esc(b.name)}">Restore</button>
            </div>
          </div>
        `
        )
        .join('');

      container.querySelectorAll('[data-restore-id]').forEach((btn) => {
        btn.addEventListener('click', () =>
          handlers.onConfirmRestore(btn.dataset.restoreId, btn.dataset.restoreName)
        );
      });
    } catch (err) {
      container.innerHTML = `<p class="muted" style="color:var(--danger);">${esc(err.message)}</p>`;
    }
  },

  onConfirmRestore(backupFolderId, backupName) {
    showModal(`
      <h3 style="margin-top:0;">Restore from ${esc(backupName)}?</h3>
      <p>This will overwrite the live <code>Inventory</code> spreadsheet and restore the backed-up photographs into <code>MovingInventory/Photographs/</code>. Make a backup of your current state first if needed.</p>
      <div class="btn-row">
        <button type="button" id="btn-do-restore" class="btn btn-danger" style="flex:1;">Restore Now</button>
        <button type="button" id="btn-cancel-modal" class="btn btn-secondary" style="flex:1;">Cancel</button>
      </div>
    `);
    document.getElementById('btn-cancel-modal').addEventListener('click', closeModal);
    document.getElementById('btn-do-restore').addEventListener('click', async () => {
      const btn = document.getElementById('btn-do-restore');
      btn.disabled = true;

      try {
        setSyncStatus('busy', 'Restoring...');
        const children = await listChildren(backupFolderId);
        const backupSheet = children.find(
          (c) => c.name === DRIVE_NAMES.SPREADSHEET && c.mimeType === 'application/vnd.google-apps.spreadsheet'
        );
        if (!backupSheet) {
          throw new Error('Backup spreadsheet not found inside selected backup folder.');
        }

        const backupData = await readAllSheets(backupSheet.id);
        const backupPhotosFolder = children.find(
          (c) => c.name === DRIVE_NAMES.PHOTOS_FOLDER && c.mimeType === 'application/vnd.google-apps.folder'
        );

        const restoredPhotos = [];
        if (backupPhotosFolder) {
          const boxFolders = await listChildren(backupPhotosFolder.id);
          for (const bf of boxFolders) {
            if (bf.mimeType !== 'application/vnd.google-apps.folder') continue;
            const liveBoxFolder = await getOrCreateSubfolder(bf.name, state.driveIds.photosFolderId);
            const photoFiles = await listChildren(bf.id);
            for (const pf of photoFiles) {
              const copied = await copyDriveFile(pf.id, pf.name, liveBoxFolder.id);
              const origMeta = backupData.photos.find((p) => p.fileName === pf.name && p.boxId === bf.name);
              restoredPhotos.push({
                photoId: origMeta?.photoId || generateId('pho'),
                boxId: bf.name,
                driveFileId: copied.id,
                fileName: pf.name,
                createdAt: origMeta?.createdAt || new Date().toISOString()
              });
            }
          }
        }

        await writeAllSheets(state.driveIds.spreadsheetId, {
          boxes: backupData.boxes,
          items: backupData.items,
          photos: restoredPhotos
        });

        await syncFromSheets({ forceFullRead: true });
        closeModal();
        setBanner({ type: 'success', message: `Restored inventory from ${backupName}.` });
      } catch (err) {
        setSyncStatus('error', 'Restore failed');
        setBanner({ type: 'error', message: `Restore failed: ${err.message}` });
        btn.disabled = false;
      }
    });
  },

  async onReauth() {
    try {
      await requestAccessToken({ prompt: 'consent' });
      await syncFromSheets({ forceFullRead: true });
    } catch (err) {
      setBanner({ type: 'error', message: err.message });
    }
  },

  onDisconnect() {
    stopPolling();
    revokeToken();
    clearSavedDriveIds();
    state.connected = false;
    state.driveIds = null;
    state.boxes = [];
    state.items = [];
    state.photos = [];
    state.selectedBoxId = null;
    setSyncStatus('idle', 'Not connected');
    renderSetupScreen(handlers);
  }
};

// Bottom nav tab switching
document.querySelectorAll('.nav-btn').forEach((btn) => {
  btn.addEventListener('click', () => {
    state.selectedBoxId = null;
    state.activeTab = btn.dataset.tab;
    notify();
  });
});

// Register Service Worker
if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('./sw.js').catch(() => {});
  });
}

// Initial boot
(async function boot() {
  const clientId = getClientId();
  const savedIds = getSavedDriveIds();

  if (clientId && savedIds?.spreadsheetId) {
    try {
      setSyncStatus('busy', 'Connecting...');
      await initAuth();
      await getValidAccessToken();
      await finishConnection(savedIds);
      return;
    } catch {
      setSyncStatus('idle', 'Sign-in required');
    }
  }

  renderSetupScreen(handlers);
})();
