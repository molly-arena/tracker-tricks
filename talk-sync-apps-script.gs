// Gradebook Talk-list sync. Paste this into Apps Script (Extensions > Apps Script)
// from a Google Sheet that lives in your school Google account.

// 1. Replace this with your own secret code. Keep it private. You will type it on your phone and laptop.
const SYNC_CODE = 'PUT-YOUR-SECRET-CODE-HERE';

// The tab in the sheet where the "Talk to" list is stored.
const SHEET_NAME = 'Talk list';
// The tab in the sheet where the "Other teacher" list is stored.
const OTHER_SHEET_NAME = 'Other teacher list';

// Finds a tab in the sheet by name, or creates it the first time.
function getSheetNamed_(name) {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  let sheet = ss.getSheetByName(name);
  if (!sheet) sheet = ss.insertSheet(name);
  return sheet;
}

function getSheet_() {
  return getSheetNamed_(SHEET_NAME);
}

// Reads every non-empty entry in column A of a tab.
function readKeys_(sheet) {
  const last = sheet.getLastRow();
  if (last === 0) return [];
  return sheet.getRange(1, 1, last, 1).getValues()
    .map((row) => row[0])
    .filter((v) => v !== '')
    .map(String);
}

// Replaces everything in column A of a tab with the given entries.
function writeKeys_(sheet, keys) {
  sheet.clearContents();
  const rows = keys.map((k) => [String(k)]);
  if (rows.length > 0) sheet.getRange(1, 1, rows.length, 1).setValues(rows);
}

function jsonReply_(obj) {
  return ContentService
    .createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}

// The browser asks for the list: returns every saved entry.
function doGet(e) {
  if (!e || !e.parameter || e.parameter.token !== SYNC_CODE) {
    return jsonReply_({ error: 'wrong sync code' });
  }
  return jsonReply_({
    keys: readKeys_(getSheet_()),
    otherKeys: readKeys_(getSheetNamed_(OTHER_SHEET_NAME)),
  });
}

// The browser sends the whole lists: replaces what is in the sheet.
// An older browser script sends only "keys", so the other-teacher tab is left alone in that case.
function doPost(e) {
  const data = JSON.parse(e.postData.contents);
  if (data.token !== SYNC_CODE) {
    return jsonReply_({ error: 'wrong sync code' });
  }
  writeKeys_(getSheet_(), data.keys || []);
  if (Array.isArray(data.otherKeys)) {
    writeKeys_(getSheetNamed_(OTHER_SHEET_NAME), data.otherKeys);
  }
  return jsonReply_({ ok: true, count: (data.keys || []).length });
}
