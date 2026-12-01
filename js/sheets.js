import { DRIVE_NAMES, SHEET_HEADERS, SHEET_NAMES } from './config.js';
import { getValidAccessToken } from './auth.js';

const SHEETS_API = 'https://sheets.googleapis.com/v4/spreadsheets';

async function sheetsFetch(url, options = {}) {
  const token = await getValidAccessToken();
  const headers = new Headers(options.headers || {});
  headers.set('Authorization', `Bearer ${token}`);
  if (options.body && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }
  const response = await fetch(url, { ...options, headers });
  if (!response.ok) {
    let detail = `${response.status} ${response.statusText}`;
    try {
      const errJson = await response.json();
      if (errJson?.error?.message) detail = errJson.error.message;
    } catch {}
    const err = new Error(`Google Sheets API error: ${detail}`);
    err.status = response.status;
    throw err;
  }
  return response;
}

export async function createInventorySpreadsheet(parentFolderId) {
  const body = {
    properties: { title: DRIVE_NAMES.SPREADSHEET },
    sheets: [
      { properties: { title: SHEET_NAMES.BOXES } },
      { properties: { title: SHEET_NAMES.ITEMS } },
      { properties: { title: SHEET_NAMES.PHOTOS } }
    ]
  };
  const res = await sheetsFetch(SHEETS_API, {
    method: 'POST',
    body: JSON.stringify(body)
  });
  const sheet = await res.json();
  const spreadsheetId = sheet.spreadsheetId;

  // Move spreadsheet into MovingInventory folder
  const token = await getValidAccessToken();
  const metaRes = await fetch(
    `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(spreadsheetId)}?fields=parents`,
    { headers: { Authorization: `Bearer ${token}` } }
  );
  const meta = await metaRes.json();
  const prevParents = (meta.parents || []).join(',');
  await fetch(
    `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(spreadsheetId)}?addParents=${encodeURIComponent(parentFolderId)}&removeParents=${encodeURIComponent(prevParents)}`,
    {
      method: 'PATCH',
      headers: { Authorization: `Bearer ${token}` }
    }
  );

  // Initialize headers
  await writeAllSheets(spreadsheetId, {
    boxes: [],
    items: [],
    photos: []
  });

  return spreadsheetId;
}

export async function ensureRequiredWorksheets(spreadsheetId) {
  const res = await sheetsFetch(`${SHEETS_API}/${encodeURIComponent(spreadsheetId)}?fields=sheets.properties.title`);
  const data = await res.json();
  const existingTitles = new Set((data.sheets || []).map((s) => s.properties.title));
  const requests = [];
  for (const requiredTitle of Object.values(SHEET_NAMES)) {
    if (!existingTitles.has(requiredTitle)) {
      requests.push({ addSheet: { properties: { title: requiredTitle } } });
    }
  }
  if (requests.length > 0) {
    await sheetsFetch(`${SHEETS_API}/${encodeURIComponent(spreadsheetId)}:batchUpdate`, {
      method: 'POST',
      body: JSON.stringify({ requests })
    });
  }
}

export function generateId(prefix) {
  const rand = crypto.getRandomValues(new Uint32Array(2));
  return `${prefix}_${rand[0].toString(16)}${rand[1].toString(16)}`;
}

export async function readAllSheets(spreadsheetId) {
  const ranges = [
    `${SHEET_NAMES.BOXES}!A1:E`,
    `${SHEET_NAMES.ITEMS}!A1:F`,
    `${SHEET_NAMES.PHOTOS}!A1:E`
  ];
  const params = new URLSearchParams();
  for (const r of ranges) params.append('ranges', r);
  params.set('valueRenderOption', 'UNFORMATTED_VALUE');

  const res = await sheetsFetch(
    `${SHEETS_API}/${encodeURIComponent(spreadsheetId)}/values:batchGet?${params.toString()}`
  );
  const data = await res.json();
  const valueRanges = data.valueRanges || [];

  const boxRows = valueRanges[0]?.values || [];
  const itemRows = valueRanges[1]?.values || [];
  const photoRows = valueRanges[2]?.values || [];

  const boxes = [];
  const boxIdSet = new Set();
  const manualWarnings = [];
  let needsHeaderFix = false;

  if (boxRows.length === 0) {
    needsHeaderFix = true;
  }

  for (let i = 1; i < boxRows.length; i++) {
    const r = boxRows[i] || [];
    const boxId = String(r[0] ?? '').trim();
    const description = String(r[1] ?? '');
    const destination = String(r[2] ?? '');
    const status = String(r[3] ?? '');
    const updatedAt = String(r[4] ?? '').trim();
    if (!boxId && !description && !destination && !status) continue;
    if (!boxId) {
      manualWarnings.push(`Boxes row ${i + 1} is missing a Box ID and was skipped.`);
      continue;
    }
    if (boxIdSet.has(boxId)) {
      manualWarnings.push(`Duplicate Box ID "${boxId}" on Boxes row ${i + 1} was skipped.`);
      continue;
    }
    boxIdSet.add(boxId);
    boxes.push({
      boxId,
      description,
      destination,
      status,
      updatedAt
    });
  }

  const items = [];
  let backfilledItemIds = false;
  const seenItemIds = new Set();

  for (let i = 1; i < itemRows.length; i++) {
    const r = itemRows[i] || [];
    let itemId = String(r[0] ?? '').trim();
    const boxId = String(r[1] ?? '').trim();
    const description = String(r[2] ?? '').trim();
    const rawQty = r[3];
    const quantity = Number(rawQty);
    const notes = String(r[4] ?? '');
    let updatedAt = String(r[5] ?? '').trim();

    if (!itemId && !boxId && !description && (rawQty === undefined || rawQty === '') && !notes) {
      continue;
    }

    // Validate manual rows added directly in Sheets
    if (!boxId || !boxIdSet.has(boxId)) {
      manualWarnings.push(`Items row ${i + 1} ("${description || 'untitled'}") refers to unknown Box ID "${boxId}".`);
      continue;
    }
    if (!description) {
      manualWarnings.push(`Items row ${i + 1} in box "${boxId}" has an empty Description.`);
      continue;
    }
    if (!Number.isFinite(quantity) || quantity <= 0) {
      manualWarnings.push(`Items row ${i + 1} ("${description}") has an invalid Quantity.`);
      continue;
    }

    if (!itemId || seenItemIds.has(itemId)) {
      itemId = generateId('itm');
      backfilledItemIds = true;
    }
    if (!updatedAt) {
      updatedAt = new Date().toISOString();
      backfilledItemIds = true;
    }
    seenItemIds.add(itemId);

    items.push({
      itemId,
      boxId,
      description,
      quantity,
      notes,
      updatedAt
    });
  }

  const photos = [];
  for (let i = 1; i < photoRows.length; i++) {
    const r = photoRows[i] || [];
    const photoId = String(r[0] ?? '').trim();
    const boxId = String(r[1] ?? '').trim();
    const driveFileId = String(r[2] ?? '').trim();
    const fileName = String(r[3] ?? '').trim();
    const createdAt = String(r[4] ?? '').trim();
    if (!photoId && !driveFileId) continue;
    if (!boxId || !driveFileId) continue;
    photos.push({
      photoId: photoId || generateId('pho'),
      boxId,
      driveFileId,
      fileName,
      createdAt
    });
  }

  // Only backfill Item_IDs if there are no invalid manual rows that might be shifted if rewritten
  if ((backfilledItemIds || needsHeaderFix) && manualWarnings.length === 0) {
    await writeAllSheets(spreadsheetId, { boxes, items, photos });
  }

  return { boxes, items, photos, manualWarnings };
}

function serializeBoxes(boxes) {
  return [
    SHEET_HEADERS[SHEET_NAMES.BOXES],
    ...boxes.map((b) => [
      b.boxId,
      b.description || '',
      b.destination || '',
      b.status || '',
      b.updatedAt || new Date().toISOString()
    ])
  ];
}

function serializeItems(items) {
  return [
    SHEET_HEADERS[SHEET_NAMES.ITEMS],
    ...items.map((it) => [
      it.itemId,
      it.boxId,
      it.description,
      it.quantity,
      it.notes || '',
      it.updatedAt || new Date().toISOString()
    ])
  ];
}

function serializePhotos(photos) {
  return [
    SHEET_HEADERS[SHEET_NAMES.PHOTOS],
    ...photos.map((p) => [
      p.photoId,
      p.boxId,
      p.driveFileId,
      p.fileName || '',
      p.createdAt || new Date().toISOString()
    ])
  ];
}

export async function writeBoxesSheet(spreadsheetId, boxes) {
  await sheetsFetch(
    `${SHEETS_API}/${encodeURIComponent(spreadsheetId)}/values/${encodeURIComponent(SHEET_NAMES.BOXES + '!A1:E')}:clear`,
    { method: 'POST' }
  );
  await sheetsFetch(
    `${SHEETS_API}/${encodeURIComponent(spreadsheetId)}/values/${encodeURIComponent(SHEET_NAMES.BOXES + '!A1')}?valueInputOption=RAW`,
    {
      method: 'PUT',
      body: JSON.stringify({ values: serializeBoxes(boxes) })
    }
  );
}

export async function writeItemsSheet(spreadsheetId, items) {
  await sheetsFetch(
    `${SHEETS_API}/${encodeURIComponent(spreadsheetId)}/values/${encodeURIComponent(SHEET_NAMES.ITEMS + '!A1:F')}:clear`,
    { method: 'POST' }
  );
  await sheetsFetch(
    `${SHEETS_API}/${encodeURIComponent(spreadsheetId)}/values/${encodeURIComponent(SHEET_NAMES.ITEMS + '!A1')}?valueInputOption=RAW`,
    {
      method: 'PUT',
      body: JSON.stringify({ values: serializeItems(items) })
    }
  );
}

export async function writePhotosSheet(spreadsheetId, photos) {
  await sheetsFetch(
    `${SHEETS_API}/${encodeURIComponent(spreadsheetId)}/values/${encodeURIComponent(SHEET_NAMES.PHOTOS + '!A1:E')}:clear`,
    { method: 'POST' }
  );
  await sheetsFetch(
    `${SHEETS_API}/${encodeURIComponent(spreadsheetId)}/values/${encodeURIComponent(SHEET_NAMES.PHOTOS + '!A1')}?valueInputOption=RAW`,
    {
      method: 'PUT',
      body: JSON.stringify({ values: serializePhotos(photos) })
    }
  );
}

export async function writeAllSheets(spreadsheetId, { boxes, items, photos }) {
  await writeBoxesSheet(spreadsheetId, boxes);
  await writeItemsSheet(spreadsheetId, items);
  await writePhotosSheet(spreadsheetId, photos);
}
