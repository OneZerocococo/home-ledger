/**
 * 家用帳本 - LINE Webhook 與聊天指令
 *
 * 注意:Apps Script 的 doPost 拿不到 HTTP header,無法驗證 LINE 的 x-line-signature。
 * 因此 Webhook 網址要帶 ?token=WEBHOOK_TOKEN,沒有正確 token 的請求一律忽略。
 */

const HELP_TEXT = [
  '📒 記帳指令',
  '・餐飲 120 午餐 → 支出(類別 金額 說明)',
  '・收入 薪資 50000 → 收入',
  '・請款 水電 1200 10月電費 → 墊付支出,待撥款',
  '・120 咖啡 10/20 → 類別省略,也可補日期',
  '・本月 / 本月 2026-09 → 月份總覽',
  '・結餘 → 累計結餘',
  '・待撥款 → 待核銷清單',
  '・核銷 23 → 將 #23 標記為已撥款',
  '・刪除 23 → 刪除 #23',
  '・類別 → 顯示可用類別',
].join('\n');

function handleWebhook_(e, data) {
  const expected = props_().getProperty('WEBHOOK_TOKEN');
  const given = e.parameter && e.parameter.token;
  if (!expected || given !== expected) {
    console.warn('webhook token mismatch');
    return ContentService.createTextOutput('forbidden');
  }

  data.events.forEach(function (ev) {
    try {
      handleEvent_(ev);
    } catch (err) {
      console.error(err);
      if (ev.replyToken) {
        const msg = err && err.apiError ? ('⚠️ ' + err.message) : ('⚠️ 發生錯誤:' + ((err && err.message) || err));
        try { replyMessage_(ev.replyToken, msg); } catch (ignore) { /* reply token 可能已失效 */ }
      }
    }
  });
  return ContentService.createTextOutput('ok');
}

function handleEvent_(ev) {
  if (!ev.replyToken) return;
  const userId = ev.source && ev.source.userId;
  const user = getUser_(userId);

  if (!user) {
    replyMessage_(ev.replyToken,
      '你好!你的 LINE userId 是:\n' + (userId || '(無法取得)') +
      '\n\n請把這串交給帳本管理者,加入「設定」工作表後就能使用。');
    return;
  }

  if (ev.type === 'follow') {
    replyMessage_(ev.replyToken, '歡迎 ' + user.name + '!\n\n' + HELP_TEXT);
    return;
  }

  if (ev.type !== 'message' || !ev.message || ev.message.type !== 'text') return;
  replyMessage_(ev.replyToken, handleTextCommand_(ev.message.text, user));
}

/* ---------- 指令解析 ---------- */

function requireEditor_(user) {
  if (user.role !== 'editor') throw apiError_('FORBIDDEN', '你沒有刪除或核銷的權限');
}

function requireCanAdd_(user) {
  if (!canAdd_(user)) throw apiError_('FORBIDDEN', '你只有讀取權限,無法修改資料');
}

function handleTextCommand_(text, user) {
  const t = String(text || '').trim();
  let m;

  if (/^(幫助|說明|指令|help|\?|？)$/i.test(t)) return HELP_TEXT;

  if (/^(類別|分類)$/.test(t)) {
    const cats = getCategories_();
    const exp = cats.filter(function (c) { return c.type === '支出'; }).map(function (c) { return c.name; });
    const inc = cats.filter(function (c) { return c.type === '收入'; }).map(function (c) { return c.name; });
    return '支出類別:' + exp.join('、') + '\n收入類別:' + inc.join('、');
  }

  if ((m = t.match(/^(本月|清單|總覽)(?:\s*(\d{4})[-/.年](\d{1,2})月?)?$/))) {
    const month = m[2] ? m[2] + '-' + ('0' + m[3]).slice(-2) : thisMonth_();
    return summaryText_(month);
  }

  if (/^(待撥款|待核銷|請款清單)$/.test(t)) return pendingText_();

  if (/^(結餘|總結餘|餘額)$/.test(t)) {
    const b = balance_(allRecords_());
    return '💰 累計結餘 ' + fmtMoney_(b.balance) + '\n(累計收入 ' + fmtMoney_(b.income) + ',累計支出 ' + fmtMoney_(b.expense) + ')';
  }

  if ((m = t.match(/^核銷\s*#?(\d+)$/))) {
    requireEditor_(user);
    const r = settleRecord_(Number(m[1]), true);
    return '✅ #' + r.id + ' ' + r.category + ' ' + fmtMoney_(r.amount) + ' ' + r.note +
      '\n已核銷,撥款給 ' + r.payer + '(' + r.settledDate + ')';
  }

  if ((m = t.match(/^刪除\s*#?(\d+)$/))) {
    requireEditor_(user);
    const r = deleteRecord_(Number(m[1]));
    return '🗑 已刪除 ' + formatRecordLine_(r);
  }

  const entry = parseEntry_(t);
  if (!entry) return '看不懂這則訊息 🤔\n\n' + HELP_TEXT;

  requireCanAdd_(user);
  const rec = addRecord_(normalizeEntry_(entry, user), user);
  notifyReimburse_(rec, user);
  return '✅ 已記錄 ' + formatRecordLine_(rec) + (rec.reimburse ? '\n墊付人:' + rec.payer : '');
}

/**
 * 解析自由格式的記帳訊息,例如:
 *   餐飲 120 午餐
 *   收入 薪資 50000
 *   請款 水電 1200 10月電費
 *   120 咖啡 10/20
 */
function parseEntry_(t) {
  const tokens = t.split(/\s+/).filter(Boolean);
  let type = '支出';
  let reimburse = false;

  while (tokens.length && /^(收入|支出|請款|墊付)$/.test(tokens[0])) {
    const k = tokens.shift();
    if (k === '收入') type = '收入';
    if (k === '請款' || k === '墊付') reimburse = true;
  }

  const amtIdx = tokens.findIndex(function (x) { return /^[+\-]?\$?\d[\d,]*(\.\d+)?$/.test(x); });
  if (amtIdx < 0) return null;

  const amtTok = tokens[amtIdx];
  if (amtTok.charAt(0) === '+') type = '收入';
  const amount = Number(amtTok.replace(/[+\-$,]/g, ''));
  if (!(amount > 0)) return null;

  let date = today_();
  const rest = tokens.slice(amtIdx + 1).filter(function (x) {
    const d = parseLooseDate_(x);
    if (d) { date = d; return false; }
    return true;
  });

  const before = tokens.slice(0, amtIdx).join(' ');
  const after = rest.join(' ');
  const names = getCategories_().filter(function (c) { return c.type === type; }).map(function (c) { return c.name; });

  let category, note;
  if (!before) {
    // 金額在最前面:若下一個詞剛好是類別,就當類別用
    if (rest.length && names.indexOf(rest[0]) >= 0) {
      category = rest[0]; note = rest.slice(1).join(' ');
    } else {
      category = '其他'; note = after;
    }
  } else if (names.indexOf(before) >= 0) {
    category = before; note = after;
  } else {
    category = '其他'; note = [before, after].filter(Boolean).join(' ');
  }

  if (type === '收入') reimburse = false;
  return { type: type, amount: amount, category: category, note: note, reimburse: reimburse, date: date };
}

/** 接受 10/20、10-20、2026/10/20、2026-10-20,回傳 yyyy-MM-dd 或 null */
function parseLooseDate_(s) {
  let m = s.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})$/);
  if (m) return m[1] + '-' + ('0' + m[2]).slice(-2) + '-' + ('0' + m[3]).slice(-2);
  m = s.match(/^(\d{1,2})[-/](\d{1,2})$/);
  if (m) {
    const y = Utilities.formatDate(new Date(), TZ, 'yyyy');
    return y + '-' + ('0' + m[1]).slice(-2) + '-' + ('0' + m[2]).slice(-2);
  }
  return null;
}

/* ---------- 回覆文字 ---------- */

function formatRecordLine_(r) {
  let tag = '';
  if (r.reimburse) tag = r.status === '已撥款' ? ' ✔已撥款' : ' ⏳待撥款';
  return '#' + r.id + ' ' + r.date.slice(5) + ' ' + (r.type === '收入' ? '+' : '-') + fmtMoney_(r.amount) +
    ' ' + r.category + (r.note ? ' ' + r.note : '') + tag;
}

function summaryText_(month) {
  const all = allRecords_();
  const recs = listMonth_(month, all);
  const upto = balance_(all, month).balance;
  if (!recs.length) return month + ' 還沒有任何記錄\n累計結餘(至該月底)' + fmtMoney_(upto);

  let income = 0, expense = 0;
  const byCat = {};
  recs.forEach(function (r) {
    if (r.type === '收入') {
      income += r.amount;
    } else {
      expense += r.amount;
      byCat[r.category] = (byCat[r.category] || 0) + r.amount;
    }
  });

  const lines = [
    '📒 ' + month + ' 收支總覽',
    '收入 ' + fmtMoney_(income),
    '支出 ' + fmtMoney_(expense),
    '本月結餘 ' + fmtMoney_(income - expense),
    '累計結餘 ' + fmtMoney_(upto),
    '',
    '支出分類:',
  ];
  Object.keys(byCat)
    .sort(function (a, b) { return byCat[b] - byCat[a]; })
    .forEach(function (c) { lines.push('・' + c + ' ' + fmtMoney_(byCat[c])); });

  lines.push('', '最近 10 筆:');
  recs.slice(0, 10).forEach(function (r) { lines.push(formatRecordLine_(r)); });
  return lines.join('\n');
}

function pendingText_() {
  const recs = pendingRecords_();
  if (!recs.length) return '目前沒有待撥款的項目 🎉';

  const byPayer = {};
  recs.forEach(function (r) {
    if (!byPayer[r.payer]) byPayer[r.payer] = { total: 0, items: [] };
    byPayer[r.payer].total += r.amount;
    byPayer[r.payer].items.push(r);
  });

  const lines = ['⏳ 待撥款清單'];
  Object.keys(byPayer).forEach(function (p) {
    lines.push('', '【' + p + '】合計 ' + fmtMoney_(byPayer[p].total));
    byPayer[p].items.forEach(function (r) {
      lines.push('#' + r.id + ' ' + r.date.slice(5) + ' ' + fmtMoney_(r.amount) + ' ' + r.category + (r.note ? ' ' + r.note : ''));
    });
  });
  lines.push('', '輸入「核銷 編號」即可標記已撥款');
  return lines.join('\n');
}

/* ---------- 請款推播 ---------- */

/**
 * 新增一筆請款後,推播給「設定」工作表「請款通知」欄為「是」的人(記錄者本人除外)。
 * 使用 Push API,會計入官方帳號每月免費的推播額度;推播失敗只記 log,不影響記帳本身。
 */
function notifyReimburse_(rec, byUser) {
  if (!rec || !rec.reimburse) return;
  try {
    const to = getUsers_()
      .filter(function (u) { return u.notifyReimburse && u.userId !== byUser.userId; })
      .map(function (u) { return u.userId; });
    if (!to.length) return;

    const text = [
      '🔔 新的請款',
      '#' + rec.id + ' ' + rec.date + ' ' + rec.category + ' ' + fmtMoney_(rec.amount),
      rec.note ? '說明:' + rec.note : '',
      '墊付人:' + rec.payer,
      '記錄者:' + rec.recorder,
    ].filter(Boolean).join('\n');

    // 同一則訊息一次送給多人用 multicast(每位收件人各算 1 則額度)
    pushMessage_(to, text);
  } catch (err) {
    console.warn('notifyReimburse failed: ' + ((err && err.message) || err));
  }
}

function pushMessage_(userIds, text) {
  const token = props_().getProperty('CHANNEL_ACCESS_TOKEN');
  if (!token) throw new Error('尚未設定 CHANNEL_ACCESS_TOKEN 指令碼屬性');
  const multi = userIds.length > 1;
  const res = UrlFetchApp.fetch('https://api.line.me/v2/bot/message/' + (multi ? 'multicast' : 'push'), {
    method: 'post',
    contentType: 'application/json',
    headers: { Authorization: 'Bearer ' + token },
    payload: JSON.stringify({
      to: multi ? userIds : userIds[0],
      messages: [{ type: 'text', text: String(text).slice(0, 4900) }],
    }),
    muteHttpExceptions: true,
  });
  // 429 = 本月免費推播額度用完
  if (res.getResponseCode() !== 200) console.warn('push failed: ' + res.getResponseCode() + ' ' + res.getContentText());
}

/* ---------- 回覆 API ---------- */

function replyMessage_(replyToken, text) {
  const token = props_().getProperty('CHANNEL_ACCESS_TOKEN');
  if (!token) throw new Error('尚未設定 CHANNEL_ACCESS_TOKEN 指令碼屬性');
  const res = UrlFetchApp.fetch('https://api.line.me/v2/bot/message/reply', {
    method: 'post',
    contentType: 'application/json',
    headers: { Authorization: 'Bearer ' + token },
    payload: JSON.stringify({
      replyToken: replyToken,
      messages: [{ type: 'text', text: String(text).slice(0, 4900) }],
    }),
    muteHttpExceptions: true,
  });
  if (res.getResponseCode() !== 200) console.warn('reply failed: ' + res.getContentText());
}
