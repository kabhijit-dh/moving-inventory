import { DRIVE_NAMES } from './config.js';
import { getValidAccessToken } from './auth.js';

const DRIVE_API = 'https://www.googleapis.com/drive/v3';
const UPLOAD_API = 'https://www.googleapis.com/upload/drive/v3';

async function authFetch(url, options = {}) {
  const token = await getValidAccessToken();
  const headers = new Headers(options.headers || {});
  headers.set('Authorization', `Bearer ${token}`);
  const response = await fetch(url, { ...options, headers });
  if (!response.ok) {
    let detail = `${response.status} ${response.statusText}`;
    try {
      const errJson = await response.json();
      if (errJson?.error?.message) detail = errJson.error.message;
    } catch {}
    const err = new Error(`Google Drive API error: ${detail}`);
    err.status = response.status;
    throw err;
  }
  return response;
}

export async function findFolderByName(name, parentId = null) {
  const escaped = name.replace(/'/g, "\\'");
  let q = `name = '${escaped}' and mimeType = 'application/vnd.google-apps.folder' and trashed = false`;
  if (parentId) {
    q += ` and '${parentId}' in parents`;
  }
  const params = new URLSearchParams({
    q,
    fields: 'files(id, name, createdTime, modifiedTime)',
    orderBy: 'createdTime asc',
    pageSize: '10'
  });
  const res = await authFetch(`${DRIVE_API}/files?${params.toString()}`);
  const data = await res.json();
  return data.files || [];
}

export async function findFileInFolder(name, parentId, mimeType = null) {
  const escaped = name.replace(/'/g, "\\'");
  let q = `name = '${escaped}' and '${parentId}' in parents and trashed = false`;
  if (mimeType) {
    q += ` and mimeType = '${mimeType}'`;
  }
  const params = new URLSearchParams({
    q,
    fields: 'files(id, name, modifiedTime)',
    pageSize: '10'
  });
  const res = await authFetch(`${DRIVE_API}/files?${params.toString()}`);
  const data = await res.json();
  return data.files || [];
}

export async function createFolder(name, parentId = null) {
  const metadata = {
    name,
    mimeType: 'application/vnd.google-apps.folder'
  };
  if (parentId) {
    metadata.parents = [parentId];
  }
  const res = await authFetch(`${DRIVE_API}/files?fields=id,name`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(metadata)
  });
  return await res.json();
}

export async function getOrCreateSubfolder(name, parentId) {
  const existing = await findFolderByName(name, parentId);
  if (existing.length > 0) return existing[0];
  return await createFolder(name, parentId);
}

export async function renameFileOrFolder(fileId, newName) {
  const res = await authFetch(`${DRIVE_API}/files/${encodeURIComponent(fileId)}?fields=id,name`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: newName })
  });
  return await res.json();
}

export async function getFileMetadata(fileId) {
  const params = new URLSearchParams({
    fields: 'id, name, trashed, modifiedTime'
  });
  const res = await authFetch(`${DRIVE_API}/files/${encodeURIComponent(fileId)}?${params.toString()}`);
  return await res.json();
}

export async function deleteDriveFile(fileId) {
  // Move to trash rather than hard-deleting bypassing recovery, or delete cleanly;
  // Drive files.delete permanently deletes, while trashed=true hides from queries.
  // Spec asks to delete photos when confirmed; files.delete removes it completely.
  await authFetch(`${DRIVE_API}/files/${encodeURIComponent(fileId)}`, {
    method: 'DELETE'
  });
}

export async function uploadJpegToFolder(blob, fileName, folderId) {
  const metadata = {
    name: fileName,
    parents: [folderId],
    mimeType: 'image/jpeg'
  };
  const boundary = '-------moving_inv_boundary_' + Date.now();
  const delimiter = `\r\n--${boundary}\r\n`;
  const closeDelimiter = `\r\n--${boundary}--`;

  const metaPart =
    delimiter +
    'Content-Type: application/json; charset=UTF-8

' +
    JSON.stringify(metadata);
  const mediaHeader =
    delimiter +
    'Content-Type: image/jpeg

';

  const bodyBlob = new Blob([metaPart, mediaHeader, blob, closeDelimiter], {
    type: `multipart/related; boundary=${boundary}`
  });

  const res = await authFetch(`${UPLOAD_API}/files?uploadType=multipart&fields=id,name,createdTime`, {
    method: 'POST',
    body: bodyBlob
  });
  return await res.json();
}

export async function copyDriveFile(fileId, newName, parentFolderId) {
  const res = await authFetch(`${DRIVE_API}/files/${encodeURIComponent(fileId)}/copy?fields=id,name`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      name: newName,
      parents: [parentFolderId]
    })
  });
  return await res.json();
}

export async function listBackupFolders(backupsFolderId) {
  const q = `'${backupsFolderId}' in parents and mimeType = 'application/vnd.google-apps.folder' and trashed = false`;
  const params = new URLSearchParams({
    q,
    fields: 'files(id, name, createdTime)',
    orderBy: 'createdTime desc',
    pageSize: '50'
  });
  const res = await authFetch(`${DRIVE_API}/files?${params.toString()}`);
  const data = await res.json();
  return data.files || [];
}

export async function listChildren(folderId) {
  const q = `'${folderId}' in parents and trashed = false`;
  const params = new URLSearchParams({
    q,
    fields: 'files(id, name, mimeType, createdTime)',
    pageSize: '1000'
  });
  const res = await authFetch(`${DRIVE_API}/files?${params.toString()}`);
  const data = await res.json();
  return data.files || [];
}

/**
 * Discovers any existing MovingInventory folder in the user's Google Drive.
 */
export async function discoverExistingInventory() {
  const rootFolders = await findFolderByName(DRIVE_NAMES.ROOT_FOLDER);
  const candidates = [];
  for (const folder of rootFolders) {
    const sheets = await findFileInFolder(
      DRIVE_NAMES.SPREADSHEET,
      folder.id,
      'application/vnd.google-apps.spreadsheet'
    );
    if (sheets.length > 0) {
      const photosFolder = await getOrCreateSubfolder(DRIVE_NAMES.PHOTOS_FOLDER, folder.id);
      const backupsFolder = await getOrCreateSubfolder(DRIVE_NAMES.BACKUPS_FOLDER, folder.id);
      candidates.push({
        rootFolderId: folder.id,
        rootFolderName: folder.name,
        createdTime: folder.createdTime,
        spreadsheetId: sheets[0].id,
        photosFolderId: photosFolder.id,
        backupsFolderId: backupsFolder.id
      });
    }
  }
  return candidates;
}
