/**
 * 家用帳本 - Apps Script 後端入口
 *
 * doGet  : 健康檢查(瀏覽器打開 Web App 網址會看到 ok)
 * doPost : 兩種請求共用同一個網址
 *   1. LIFF 網頁的 API 請求:JSON { action, idToken, ...payload }
 *   2. LINE Messaging API 的 Webhook:JSON { destination, events: [...] }
 *
 * 需要在「專案設定 → 指令碼屬性」設定:
 *   CHANNEL_ACCESS_TOKEN  Messaging API channel 的長期存取權杖(回覆訊息用)
 *   LOGIN_CHANNEL_ID      LINE Login channel 的 Channel ID(驗證 LIFF ID Token 用)
 *   WEBHOOK_TOKEN         自己隨便取的一串亂碼,Webhook 網址要帶 ?token=這串
 */

const TZ = 'Asia/Taipei';

function doGet() {
  return ContentService.createTextOutput('home-ledger ok');
}

function doPost(e) {
  let data;
  try {
    data = JSON.parse(e.postData.contents);
  } catch (err) {
    return json_({ ok: false, code: 'BAD_JSON', message: '無法解析請求內容' });
  }
  if (Array.isArray(data.events)) {
    return handleWebhook_(e, data);
  }
  return handleApi_(data);
}

/** LIFF 網頁 API */
function handleApi_(data) {
  try {
    // perm: read = 所有人;add = editor / contributor;editor = 只有 editor
    // update 另外在 updateRecord_ 檢查 contributor 只能改自己新增的項目
    const actions = {
      me: { perm: 'read', fn: apiMe_ },
      list: { perm: 'read', fn: apiList_ },
      pending: { perm: 'read', fn: apiPending_ },
      add: { perm: 'add', fn: apiAdd_ },
      update: { perm: 'add', fn: apiUpdate_ },
      delete: { perm: 'editor', fn: apiDelete_ },
      settle: { perm: 'editor', fn: apiSettle_ },
      settleMany: { perm: 'editor', fn: apiSettleMany_ },
      unsettle: { perm: 'editor', fn: apiUnsettle_ },
    };

    const action = String(data.action || '');
    const handler = actions[action];
    if (!handler) {
      return json_({ ok: false, code: 'BAD_ACTION', message: '未知的動作:' + action });
    }

    const auth = authenticate_(data.idToken);
    if (!auth.user) {
      return json_({
        ok: false,
        code: 'NOT_ALLOWED',
        message: '你還不在使用者名單中,請把下方 userId 交給管理者加入「設定」工作表。',
        userId: auth.userId,
      });
    }
    if (handler.perm === 'add' && !canAdd_(auth.user)) {
      return json_({ ok: false, code: 'FORBIDDEN', message: '你只有讀取權限,無法修改資料。' });
    }
    if (handler.perm === 'editor' && auth.user.role !== 'editor') {
      return json_({ ok: false, code: 'FORBIDDEN', message: '你沒有刪除或核銷的權限。' });
    }

    const result = handler.fn(data, auth.user);
    return json_({ ok: true, data: result });
  } catch (err) {
    if (err && err.apiError) {
      return json_({ ok: false, code: err.code, message: err.message });
    }
    console.error(err);
    return json_({ ok: false, code: 'SERVER_ERROR', message: '伺服器錯誤:' + ((err && err.message) || err) });
  }
}

function apiMe_(data, user) {
  return {
    user: user,
    users: getUsers_().map(function (u) { return { name: u.name, role: u.role }; }),
    categories: getCategories_(),
    today: today_(),
  };
}

function apiList_(data, user) {
  const month = String(data.month || thisMonth_());
  const all = allRecords_();
  return {
    month: month,
    records: listMonth_(month, all).map(function (r) { return publicRecord_(r, user); }),
    balanceToMonth: balance_(all, month).balance, // 到該月底為止的累計結餘
    balanceAll: balance_(all).balance,            // 全部記錄的累計結餘
  };
}

function apiPending_(data, user) {
  return { records: pendingRecords_().map(function (r) { return publicRecord_(r, user); }) };
}

function apiAdd_(data, user) {
  const entry = normalizeEntry_(data.record || {}, user);
  const rec = addRecord_(entry, user);
  notifyReimburse_(rec, user);
  return { record: publicRecord_(rec, user) };
}

function apiUpdate_(data, user) {
  const id = Number(data.id);
  const entry = normalizeEntry_(data.record || {}, user);
  return { record: publicRecord_(updateRecord_(id, entry, user), user) };
}

function apiDelete_(data) {
  return { record: deleteRecord_(Number(data.id)) };
}

function apiSettle_(data) {
  return { record: settleRecord_(Number(data.id), true) };
}

/** 批次核銷:ids 為 id 陣列;已撥款或非請款的項目會略過 */
function apiSettleMany_(data, user) {
  const ids = (Array.isArray(data.ids) ? data.ids : [])
    .map(Number)
    .filter(function (n) { return n > 0; });
  if (!ids.length) throw apiError_('BAD_IDS', '請先勾選要核銷的項目');
  if (ids.length > 500) throw apiError_('BAD_IDS', '一次最多核銷 500 筆');
  return { records: settleRecords_(ids).map(function (r) { return publicRecord_(r, user); }) };
}

function apiUnsettle_(data) {
  return { record: settleRecord_(Number(data.id), false) };
}

/* ---------- 共用小工具 ---------- */

function json_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}

function apiError_(code, message) {
  return { apiError: true, code: code, message: message };
}

function props_() {
  return PropertiesService.getScriptProperties();
}

function today_() {
  return Utilities.formatDate(new Date(), TZ, 'yyyy-MM-dd');
}

function thisMonth_() {
  return Utilities.formatDate(new Date(), TZ, 'yyyy-MM');
}

function fmtDate_(v) {
  if (v instanceof Date) return Utilities.formatDate(v, TZ, 'yyyy-MM-dd');
  return v ? String(v) : '';
}

function fmtDateTime_(v) {
  if (v instanceof Date) return Utilities.formatDate(v, TZ, 'yyyy-MM-dd HH:mm:ss');
  return v ? String(v) : '';
}

/** 'yyyy-MM-dd' → Date(當地午夜);格式錯誤會丟出 apiError */
function parseDateInput_(s) {
  const m = String(s || '').match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
  if (!m) throw apiError_('BAD_DATE', '日期格式錯誤,需為 yyyy-MM-dd');
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  if (isNaN(d.getTime())) throw apiError_('BAD_DATE', '日期不正確');
  return d;
}

function fmtMoney_(n) {
  const s = String(Math.round(Number(n) * 100) / 100);
  const parts = s.split('.');
  parts[0] = parts[0].replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return parts.join('.');
}
