/**
 * 家用帳本 - 試算表資料層
 *
 * 工作表:
 *   記錄:id, 日期, 類型, 類別, 金額, 說明, 記錄者, 需請款, 墊付人, 請款狀態, 撥款日期, 建立時間, 記錄者ID
 *   類別:類型, 類別
 *   設定:userId, 名稱, 角色(editor / contributor / viewer), 請款通知(是 / 空白)
 */

const SHEETS = { records: '記錄', categories: '類別', users: '設定' };

const RECORD_HEADERS = ['id', '日期', '類型', '類別', '金額', '說明', '記錄者', '需請款', '墊付人', '請款狀態', '撥款日期', '建立時間', '記錄者ID'];

const DEFAULT_CATEGORIES = [
  ['支出', '餐飲'], ['支出', '交通'], ['支出', '生活用品'], ['支出', '水電'],
  ['支出', '醫療'], ['支出', '娛樂'], ['支出', '教育'], ['支出', '其他'],
  ['收入', '薪資'], ['收入', '獎金'], ['收入', '其他'],
];

/**
 * 第一次使用時在 Apps Script 編輯器手動執行一次:
 * 建立三個工作表、標題列、預設類別。已存在的工作表不會被清掉。
 */
function setup() {
  const ss = ss_();

  const rec = ensureSheet_(ss, SHEETS.records, RECORD_HEADERS);
  rec.getRange('B:B').setNumberFormat('yyyy-mm-dd');
  rec.getRange('K:K').setNumberFormat('yyyy-mm-dd');
  rec.getRange('L:L').setNumberFormat('yyyy-mm-dd hh:mm:ss');
  rec.getRange('E:E').setNumberFormat('#,##0.##');
  // 舊版試算表沒有「記錄者ID」欄,補上標題(舊資料留空,權限判斷會改用名稱比對)
  const lastHeader = rec.getRange(1, RECORD_HEADERS.length);
  if (!lastHeader.getValue()) lastHeader.setValue(RECORD_HEADERS[RECORD_HEADERS.length - 1]).setFontWeight('bold');

  const cat = ensureSheet_(ss, SHEETS.categories, ['類型', '類別']);
  if (cat.getLastRow() < 2) {
    cat.getRange(2, 1, DEFAULT_CATEGORIES.length, 2).setValues(DEFAULT_CATEGORIES);
  }

  const users = ensureSheet_(ss, SHEETS.users, ['userId', '名稱', '角色', '請款通知']);
  if (users.getLastRow() < 2) {
    users.getRange(2, 1, 3, 4).setValues([
      ['U貼上LINE的userId', '小明', 'editor', '是'],
      ['U貼上LINE的userId', '小美', 'contributor', ''],
      ['U貼上LINE的userId', '小華', 'viewer', ''],
    ]);
  }
  // 舊版「設定」沒有「請款通知」欄,補上標題
  if (!users.getRange(1, 4).getValue()) users.getRange(1, 4).setValue('請款通知').setFontWeight('bold');

  // 刪掉預設的空白「工作表1」
  const def = ss.getSheetByName('工作表1') || ss.getSheetByName('Sheet1');
  if (def && ss.getSheets().length > 3 && def.getLastRow() === 0) ss.deleteSheet(def);

  SpreadsheetApp.flush();
  console.log('setup 完成');
}

function ss_() {
  return SpreadsheetApp.getActiveSpreadsheet();
}

function ensureSheet_(ss, name, headers) {
  let sh = ss.getSheetByName(name);
  if (!sh) sh = ss.insertSheet(name);
  if (sh.getLastRow() === 0) {
    sh.getRange(1, 1, 1, headers.length).setValues([headers]).setFontWeight('bold');
    sh.setFrozenRows(1);
  }
  return sh;
}

function recordsSheet_() {
  const sh = ss_().getSheetByName(SHEETS.records);
  if (!sh) throw apiError_('NO_SHEET', '找不到「記錄」工作表,請先執行 setup()');
  return sh;
}

/* ---------- 使用者與類別 ---------- */

function getUsers_() {
  const sh = ss_().getSheetByName(SHEETS.users);
  if (!sh || sh.getLastRow() < 2) return [];
  return sh.getRange(2, 1, sh.getLastRow() - 1, 4).getValues()
    .map(function (r) {
      return {
        userId: String(r[0] || '').trim(),
        name: String(r[1] || '').trim(),
        role: parseRole_(r[2]),
        notifyReimburse: /^(是|y|yes|true|v|✓|✔)$/i.test(String(r[3] || '').trim()),
      };
    })
    .filter(function (u) { return /^U[0-9a-f]{32}$/.test(u.userId) && u.name; });
}

/**
 * editor      : 全部權限
 * contributor : 檢視、新增、編輯自己新增的項目;不能改別人的、不能刪除、不能核銷
 * viewer      : 只能看(其他無法辨識的值也一律當 viewer)
 */
function parseRole_(v) {
  const s = String(v || '').trim();
  // 與舊版相容:包含 editor / 編輯 就算 editor(例如「編輯者」)
  if (/editor|編輯/i.test(s)) return 'editor';
  // 包含 contribut(含常見拼法 contributer)/ 記帳 / 新增 就算 contributor
  if (/contribut|記帳|新增/i.test(s)) return 'contributor';
  return 'viewer';
}

/** 是否可新增記錄 */
function canAdd_(user) {
  return !!user && (user.role === 'editor' || user.role === 'contributor');
}

/** 是否為這筆記錄的建立者;舊資料沒有記錄者ID 時改比對名稱 */
function isOwner_(rec, user) {
  if (!rec || !user) return false;
  if (rec.recorderId) return rec.recorderId === user.userId;
  return !!rec.recorder && rec.recorder === user.name;
}

/** 是否可編輯這筆記錄 */
function canEditRecord_(rec, user) {
  if (!user) return false;
  if (user.role === 'editor') return true;
  return user.role === 'contributor' && isOwner_(rec, user);
}

/** 回傳給前端的記錄:拿掉內部欄位,加上目前使用者能否編輯 */
function publicRecord_(rec, user) {
  return {
    id: rec.id,
    date: rec.date,
    type: rec.type,
    category: rec.category,
    amount: rec.amount,
    note: rec.note,
    recorder: rec.recorder,
    reimburse: rec.reimburse,
    payer: rec.payer,
    status: rec.status,
    settledDate: rec.settledDate,
    createdAt: rec.createdAt,
    canEdit: canEditRecord_(rec, user),
  };
}

function getUser_(userId) {
  if (!userId) return null;
  const hit = getUsers_().filter(function (u) { return u.userId === userId; })[0];
  return hit || null;
}

function getCategories_() {
  const sh = ss_().getSheetByName(SHEETS.categories);
  if (!sh || sh.getLastRow() < 2) return [];
  return sh.getRange(2, 1, sh.getLastRow() - 1, 2).getValues()
    .map(function (r) { return { type: String(r[0]).trim(), name: String(r[1]).trim() }; })
    .filter(function (c) { return c.type && c.name; });
}

/* ---------- 記錄 CRUD ---------- */

function rowToRecord_(row, rowIndex) {
  return {
    row: rowIndex,
    id: Number(row[0]),
    date: fmtDate_(row[1]),
    type: String(row[2]),
    category: String(row[3]),
    amount: Number(row[4]),
    note: String(row[5] || ''),
    recorder: String(row[6] || ''),
    reimburse: row[7] === '是',
    payer: String(row[8] || ''),
    status: String(row[9] || ''),
    settledDate: fmtDate_(row[10]),
    createdAt: fmtDateTime_(row[11]),
    recorderId: String(row[12] || '').trim(),
  };
}

function buildRow_(r) {
  return [
    r.id,
    parseDateInput_(r.date),
    r.type,
    r.category,
    r.amount,
    r.note,
    r.recorder,
    r.reimburse ? '是' : '否',
    r.reimburse ? r.payer : '',
    r.reimburse ? (r.status || '待撥款') : '',
    r.reimburse && r.settledDate ? parseDateInput_(r.settledDate) : '',
    r.createdAt instanceof Date ? r.createdAt : new Date(),
    r.recorderId || '',
  ];
}

function allRecords_() {
  const sh = recordsSheet_();
  const last = sh.getLastRow();
  if (last < 2) return [];
  return sh.getRange(2, 1, last - 1, RECORD_HEADERS.length).getValues()
    .map(function (row, i) { return rowToRecord_(row, i + 2); })
    .filter(function (r) { return r.id > 0; });
}

function findRow_(sh, id) {
  const last = sh.getLastRow();
  if (last < 2) return -1;
  const ids = sh.getRange(2, 1, last - 1, 1).getValues();
  for (let i = 0; i < ids.length; i++) {
    if (Number(ids[i][0]) === id) return i + 2;
  }
  return -1;
}

function nextId_(sh) {
  const last = sh.getLastRow();
  if (last < 2) return 1;
  const ids = sh.getRange(2, 1, last - 1, 1).getValues();
  let max = 0;
  ids.forEach(function (r) { const n = Number(r[0]); if (n > max) max = n; });
  return max + 1;
}

/** 檢查並整理前端 / 聊天送來的欄位 */
function normalizeEntry_(input, user) {
  const type = input.type === '收入' ? '收入' : input.type === '支出' ? '支出' : null;
  if (!type) throw apiError_('BAD_TYPE', '類型必須是「收入」或「支出」');

  const amount = Number(String(input.amount).replace(/,/g, ''));
  if (!(amount > 0)) throw apiError_('BAD_AMOUNT', '金額必須大於 0');

  const category = String(input.category || '其他').trim() || '其他';
  const note = String(input.note || '').trim().slice(0, 200);
  const date = input.date ? String(input.date) : today_();
  parseDateInput_(date);

  const reimburse = type === '支出' && !!input.reimburse;
  const payer = reimburse ? (String(input.payer || '').trim() || user.name) : '';

  return { type: type, amount: amount, category: category, note: note, date: date, reimburse: reimburse, payer: payer };
}

function withLock_(fn) {
  const lock = LockService.getScriptLock();
  lock.waitLock(15000);
  try {
    return fn();
  } finally {
    lock.releaseLock();
  }
}

function addRecord_(entry, user) {
  return withLock_(function () {
    const sh = recordsSheet_();
    const rec = {
      id: nextId_(sh),
      date: entry.date,
      type: entry.type,
      category: entry.category,
      amount: entry.amount,
      note: entry.note,
      recorder: user.name,
      reimburse: entry.reimburse,
      payer: entry.payer,
      status: entry.reimburse ? '待撥款' : '',
      settledDate: '',
      createdAt: new Date(),
      recorderId: user.userId,
    };
    const row = buildRow_(rec);
    sh.appendRow(row);
    return rowToRecord_(row, sh.getLastRow());
  });
}

function updateRecord_(id, entry, user) {
  return withLock_(function () {
    const sh = recordsSheet_();
    const rowIdx = findRow_(sh, id);
    if (rowIdx < 0) throw apiError_('NOT_FOUND', '找不到 #' + id);
    const range = sh.getRange(rowIdx, 1, 1, RECORD_HEADERS.length);
    const old = rowToRecord_(range.getValues()[0], rowIdx);
    if (!canEditRecord_(old, user)) throw apiError_('FORBIDDEN', '只能編輯自己新增的項目');

    const keepReimburse = old.reimburse && entry.reimburse;
    const rec = {
      id: id,
      date: entry.date,
      type: entry.type,
      category: entry.category,
      amount: entry.amount,
      note: entry.note,
      recorder: old.recorder,
      reimburse: entry.reimburse,
      payer: entry.payer,
      status: keepReimburse ? old.status : (entry.reimburse ? '待撥款' : ''),
      settledDate: keepReimburse ? old.settledDate : '',
      createdAt: old.createdAt ? new Date(old.createdAt.replace(' ', 'T')) : new Date(),
      recorderId: old.recorderId,
    };
    const row = buildRow_(rec);
    range.setValues([row]);
    return rowToRecord_(row, rowIdx);
  });
}

function deleteRecord_(id) {
  return withLock_(function () {
    const sh = recordsSheet_();
    const rowIdx = findRow_(sh, id);
    if (rowIdx < 0) throw apiError_('NOT_FOUND', '找不到 #' + id);
    const rec = rowToRecord_(sh.getRange(rowIdx, 1, 1, RECORD_HEADERS.length).getValues()[0], rowIdx);
    sh.deleteRow(rowIdx);
    return rec;
  });
}

/** settled=true 標記已撥款;false 退回待撥款 */
function settleRecord_(id, settled) {
  return withLock_(function () {
    const sh = recordsSheet_();
    const rowIdx = findRow_(sh, id);
    if (rowIdx < 0) throw apiError_('NOT_FOUND', '找不到 #' + id);
    const range = sh.getRange(rowIdx, 1, 1, RECORD_HEADERS.length);
    const rec = rowToRecord_(range.getValues()[0], rowIdx);
    if (!rec.reimburse) throw apiError_('NOT_REIMBURSE', '#' + id + ' 不是請款項目');
    if (settled && rec.status === '已撥款') throw apiError_('ALREADY', '#' + id + ' 已經核銷過了(' + rec.settledDate + ')');

    sh.getRange(rowIdx, 10).setValue(settled ? '已撥款' : '待撥款');
    sh.getRange(rowIdx, 11).setValue(settled ? parseDateInput_(today_()) : '');
    return rowToRecord_(range.getValues()[0], rowIdx);
  });
}

/** 批次標記已撥款:一次讀整張表,只更新仍是「待撥款」的項目,回傳實際更新的記錄 */
function settleRecords_(ids) {
  return withLock_(function () {
    const sh = recordsSheet_();
    const last = sh.getLastRow();
    if (last < 2) return [];
    const rows = sh.getRange(2, 1, last - 1, RECORD_HEADERS.length).getValues();
    const want = {};
    ids.forEach(function (id) { want[id] = true; });
    const today = parseDateInput_(today_());
    const done = [];
    rows.forEach(function (row, i) {
      const rec = rowToRecord_(row, i + 2);
      if (!want[rec.id] || !rec.reimburse || rec.status !== '待撥款') return;
      sh.getRange(i + 2, 10, 1, 2).setValues([['已撥款', today]]);
      row[9] = '已撥款';
      row[10] = today;
      done.push(rowToRecord_(row, i + 2));
    });
    return done;
  });
}

/* ---------- 查詢 ---------- */

function listMonth_(month, records) {
  if (!/^\d{4}-\d{2}$/.test(month)) throw apiError_('BAD_MONTH', '月份格式需為 yyyy-MM');
  return (records || allRecords_())
    .filter(function (r) { return r.date.indexOf(month) === 0; })
    .sort(function (a, b) { return a.date === b.date ? b.id - a.id : (a.date < b.date ? 1 : -1); });
}

/** 累計結餘:全部記錄,或只算到某月底(含)為止 */
function balance_(records, uptoMonth) {
  let income = 0, expense = 0;
  records.forEach(function (r) {
    if (uptoMonth && r.date.slice(0, 7) > uptoMonth) return;
    if (r.type === '收入') income += r.amount; else expense += r.amount;
  });
  return { income: income, expense: expense, balance: income - expense };
}

function pendingRecords_() {
  return allRecords_()
    .filter(function (r) { return r.reimburse && r.status === '待撥款'; })
    .sort(function (a, b) { return a.date === b.date ? a.id - b.id : (a.date < b.date ? -1 : 1); });
}
