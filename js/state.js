// Authoritative in-memory mirror of Google Sheets + failed operation retry tracking

export const state = {
  connected: false,
  driveIds: null, // { rootFolderId, spreadsheetId, photosFolderId, backupsFolderId }
  lastKnownModifiedTime: null,

  boxes: [],
  items: [],
  photos: [],
  manualWarnings: [],

  // Navigation & UI state
  activeTab: 'search', // 'search' | 'boxes' | 'add-items' | 'settings'
  selectedBoxId: null, // When inspecting a single box
  searchQuery: '',
  addItemsMode: 'rapid', // 'rapid' | 'normal'
  addItemsSelectedBoxId: '',

  // Sync & failure state
  syncStatus: 'idle', // 'idle' | 'syncing' | 'ok' | 'error' | 'warn'
  syncLabel: 'Not connected',
  banner: null, // { type: 'error'|'warn'|'success'|'info', message: string, retryFn?: Function }
  failedOperation: null // { label: string, retry: Function }
};

const listeners = new Set();

export function subscribe(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function notify() {
  for (const fn of listeners) {
    fn(state);
  }
}

export function setSyncStatus(status, label) {
  state.syncStatus = status;
  state.syncLabel = label;
  notify();
}

export function setBanner(banner) {
  state.banner = banner;
  notify();
}

export function clearBanner() {
  state.banner = null;
  notify();
}
