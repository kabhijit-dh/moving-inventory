// Configuration & persistent local storage keys (non-authoritative; Drive is authoritative)

export const DEFAULT_GOOGLE_CLIENT_ID = '';

export const GOOGLE_SCOPES = 'https://www.googleapis.com/auth/drive.file';

export const DRIVE_NAMES = {
  ROOT_FOLDER: 'MovingInventory',
  SPREADSHEET: 'Inventory',
  PHOTOS_FOLDER: 'Photographs',
  BACKUPS_FOLDER: 'Backups'
};

export const SHEET_NAMES = {
  BOXES: 'Boxes',
  ITEMS: 'Items',
  PHOTOS: 'Photos'
};

export const SHEET_HEADERS = {
  [SHEET_NAMES.BOXES]: ['Box_ID', 'Description', 'Destination', 'Status', 'Updated_At'],
  [SHEET_NAMES.ITEMS]: ['Item_ID', 'Box_ID', 'Description', 'Quantity', 'Notes', 'Updated_At'],
  [SHEET_NAMES.PHOTOS]: ['Photo_ID', 'Box_ID', 'Drive_File_ID', 'File_Name', 'Created_At']
};

export const POLL_INTERVAL_MS = 30000;

export const PHOTO_MAX_DIMENSION = 1600;
export const PHOTO_JPEG_QUALITY = 0.85;

const STORAGE_KEYS = {
  CLIENT_ID: 'mi_google_client_id',
  DRIVE_IDS: 'mi_drive_resource_ids'
};

export function getClientId() {
  return (localStorage.getItem(STORAGE_KEYS.CLIENT_ID) || DEFAULT_GOOGLE_CLIENT_ID || '').trim();
}

export function setClientId(clientId) {
  localStorage.setItem(STORAGE_KEYS.CLIENT_ID, (clientId || '').trim());
}

export function getSavedDriveIds() {
  try {
    const raw = localStorage.getItem(STORAGE_KEYS.DRIVE_IDS);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

export function saveDriveIds(ids) {
  localStorage.setItem(STORAGE_KEYS.DRIVE_IDS, JSON.stringify(ids));
}

export function clearSavedDriveIds() {
  localStorage.removeItem(STORAGE_KEYS.DRIVE_IDS);
}
