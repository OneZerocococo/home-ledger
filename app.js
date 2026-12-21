/* 家用帳本 LIFF 前端 */
(function () {
  'use strict';

  const CFG = window.LEDGER_CONFIG || {};
  const $ = (sel) => document.querySelector(sel);

  const state = {
    user: null,
    users: [],
    categories: [],
    month: '',
    type: '支出',
    editingId: null,
    listCache: {},
    tab: 'list',
    pending: [],
    picked: new Set(),
  };

  /* ---------- API ---------- */

  async function api(action, payload) {
    const body = Object.assign({ action, idToken: liff.getIDToken() }, payload || {});
    let res;
    try {
      // 不設 Content-Type,避免 Apps Script 無法處理的 CORS preflight
      res = await fetch(CFG.API_URL, { method: 'POST', body: JSON.stringify(body) });
    } catch (e) {
      throw { code: 'NETWORK', message: '無法連線到伺服器,請檢查網路' };
    }
    let data;
    try { data = await res.json(); } catch (e) { throw { code: 'BAD_RESPONSE', message: '伺服器回應格式錯誤' }; }
    if (!data.ok) throw data;
    return data.data;
  }

  /* ---------- 工具 ---------- */

  function money(n) {
    return Number(n).toLocaleString('zh-TW', { maximumFractionDigits: 2 });
  }

  function esc(s) {
    return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }

  function currentMonth() {
    const d = new Date();
    return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0');
  }

  function todayStr() {
    const d = new Date();
    return currentMonth() + '-' + String(d.getDate()).padStart(2, '0');
  }

  const WEEKDAYS = ['日', '一', '二', '三', '四', '五', '六'];

  function monthLabel(ym) { return ym.replace('-', ' / '); }

  // 月份下拉:從 (目前或選取月份) 往前 36 個月到往後 12 個月,新的在上面
  function renderMonth(ym) {
    const now = currentMonth();
    const top = shiftMonth(ym > now ? ym : now, 12);
    const bottom = shiftMonth(ym < now ? ym : now, -36);
    const sel = $('#m-select');
    let html = '';
    for (let m = top; m >= bottom; m = shiftMonth(m, -1)) {
      html += '<option value="' + m + '">' + monthLabel(m) + '</option>';
    }
    sel.innerHTML = html;
    sel.value = ym;
  }

  function dayLabel(date) {
    const [y, m, d] = date.split('-').map(Number);
    const wd = new Date(y, m - 1, d).getDay();
    return String(m).padStart(2, '0') + '/' + String(d).padStart(2, '0') + '（' + WEEKDAYS[wd] + '）';
  }

  /* ---------- 類別圖示 ---------- */

  const ICONS = {
    food: 'M4 11h16a8 8 0 0 1-16 0zM8.5 4.5c-.8 1 .8 2-.1 3.2M12 4.5c-.8 1 .8 2-.1 3.2M15.5 4.5c-.8 1 .8 2-.1 3.2',
    bus: 'M7.5 4h9a2.5 2.5 0 0 1 2.5 2.5V17H5V6.5A2.5 2.5 0 0 1 7.5 4zM5 11h14M8 17v2.5M16 17v2.5M8.5 14h.01M15.5 14h.01',
    basket: 'M4 10h16l-1.6 8.6a2 2 0 0 1-2 1.6H7.6a2 2 0 0 1-2-1.6L4 10zM8.5 10L12 4.5l3.5 5.5M10 13.5v3M14 13.5v3',
    bolt: 'M13 3L5.5 13.5H11L10 21l7.5-10.5H12L13 3z',
    med: 'M12 3.5a8.5 8.5 0 1 0 0 17 8.5 8.5 0 0 0 0-17zM12 8v8M8 12h8',
    fun: 'M4 7h16v3a2 2 0 0 0 0 4v3H4v-3a2 2 0 0 0 0-4V7zM14.5 7v10',
    book: 'M4 5.5c2.6-1 5.4-1 8 .5 2.6-1.5 5.4-1.5 8-.5V19c-2.6-1-5.4-1-8 .5-2.6-1.5-5.4-1.5-8-.5V5.5zM12 6v13.5',
    home: 'M4 11l8-6.5 8 6.5M6 9.5V19.5h12V9.5M10 19.5v-5h4v5',
    other: 'M5 5h5.5v5.5H5zM13.5 5H19v5.5h-5.5zM5 13.5h5.5V19H5zM13.5 13.5H19V19h-5.5z',
    coin: 'M12 3.5a8.5 8.5 0 1 0 0 17 8.5 8.5 0 0 0 0-17zM8.8 7.5L12 11.5l3.2-4M12 11.5V17M9 12.5h6M9 15h6',
    tag: 'M3.5 4.5v7l9 9 7-7-9-9h-7zM8 8h.01',
  };
  const ICON_RULES = [
    [/餐|食|飲|吃|菜|飯|咖啡/, 'food'], [/交通|車|油|停車|捷運|高鐵/, 'bus'], [/生活|日用|用品/, 'basket'],
    [/水電|電|瓦斯|網路|電信/, 'bolt'], [/醫|藥|診|健康/, 'med'], [/娛樂|玩|遊|電影|旅/, 'fun'],
    [/教育|學|書|補習/, 'book'], [/房|租|家/, 'home'], [/其他/, 'other'],
  ];
  function iconKey(category, type) {
    if (type === '收入') return 'coin';
    const hit = ICON_RULES.find((rule) => rule[0].test(category));
    return hit ? hit[1] : 'tag';
  }
  function iconSvg(category, type) {
    return '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="' + ICONS[iconKey(category, type)] +
      '" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/></svg>';
  }

  function shiftMonth(ym, delta) {
    const [y, m] = ym.split('-').map(Number);
    const d = new Date(y, m - 1 + delta, 1);
    return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0');
  }

  let toastTimer;
  function toast(msg, isErr) {
    const el = $('#toast');
    el.textContent = msg;
    el.classList.toggle('err', !!isErr);
    el.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { el.hidden = true; }, 2600);
  }

  function confirmBox(text) {
    return new Promise((resolve) => {
      const box = $('#confirm');
      $('#confirm-text').textContent = text;
      box.hidden = false;
      const done = (v) => { box.hidden = true; yes.onclick = no.onclick = null; resolve(v); };
      const yes = $('#confirm-yes'), no = $('#confirm-no');
      yes.onclick = () => done(true);
      no.onclick = () => done(false);
    });
  }

  function isEditor() { return !!state.user && state.user.role === 'editor'; }
  // editor / contributor 可新增
  function canAdd() { return !!state.user && (state.user.role === 'editor' || state.user.role === 'contributor'); }
  // 後端依角色與建立者算好 canEdit(contributor 只能改自己新增的)
  // editor 一律可改(也相容尚未更新的舊版後端,舊版不會回傳 canEdit)
  function canEditRecord(r) { return isEditor() || (canAdd() && !!r.canEdit); }

  // 登入 token 被後端拒絕時只重試一次,避免無限循環
  function relogin() {
    let tried = false;
    try { tried = sessionStorage.getItem('ledger_relogin') === '1'; } catch (e) { /* ignore */ }
    if (tried) {
      showError('LINE 登入憑證被後端拒絕。請檢查 Apps Script 指令碼屬性 LOGIN_CHANNEL_ID 是否為 LINE Login channel 的 Channel ID(即 LIFF ID 橫線前的數字)。');
      try { sessionStorage.removeItem('ledger_relogin'); } catch (e) { /* ignore */ }
      return;
    }
    try { sessionStorage.setItem('ledger_relogin', '1'); } catch (e) { /* ignore */ }
    liff.logout();
    setTimeout(() => liff.login(), 300);
  }

  function handleApiError(err) {
    if (err && err.code === 'BAD_TOKEN') {
      toast('登入已過期,重新登入中…', true);
      relogin();
      return;
    }
    toast((err && err.message) || '發生錯誤', true);
  }

  /* ---------- 畫面切換 ---------- */

  const TITLES = { add: '記一筆', list: '家用帳本', pending: '請款', stats: '支出分類' };

  function showTab(name) {
    if (name === 'add' && !canAdd()) name = 'list';
    state.tab = name;
    document.body.dataset.tab = name;
    $('#hero-title').textContent = TITLES[name];
    document.querySelectorAll('.tab').forEach((s) => { s.hidden = s.id !== 'tab-' + name; });
    document.querySelectorAll('#tabs button').forEach((b) => b.classList.toggle('on', b.dataset.tab === name));
    if (name !== 'pending') setSettleBar(false);
    if (name === 'list' || name === 'stats') loadMonth();
    if (name === 'pending') loadPending();
    window.scrollTo(0, 0);
  }

  function renderHeader() {
    const name = String(state.user.name);
    const role = isEditor() ? 'editor' : canAdd() ? 'contributor' : 'viewer';
    const stamp = { editor: '編輯', contributor: '記帳', viewer: '唯讀' }[role];
    $('#who').innerHTML = '<span class="name">' + esc(/^\d+$/.test(name) ? 'No.' + name : name) + '</span>' +
      '<span class="pill role-' + role + '" title="' + { editor: '可編輯', contributor: '可新增', viewer: '唯讀' }[role] + '">' + stamp + '</span>';
    if (!canAdd()) $('#tabs button[data-tab=add]').hidden = true;
  }

  /* ---------- 表單 ---------- */

  function fillCategories() {
    const sel = $('#f-category');
    const prev = sel.value;
    sel.innerHTML = '';
    state.categories
      .filter((c) => c.type === state.type)
      .forEach((c) => {
        const o = document.createElement('option');
        o.value = o.textContent = c.name;
        sel.appendChild(o);
      });
    if (prev && [...sel.options].some((o) => o.value === prev)) sel.value = prev;
    $('#f-reimburse-box').hidden = state.type !== '支出';
  }

  function fillPayers() {
    const sel = $('#f-payer');
    sel.innerHTML = '';
    state.users.forEach((u) => {
      const o = document.createElement('option');
      o.value = o.textContent = u.name;
      sel.appendChild(o);
    });
    sel.value = state.user.name;
  }

  function setType(t) {
    state.type = t;
    document.querySelectorAll('#f-type button').forEach((b) => b.classList.toggle('on', b.dataset.type === t));
    fillCategories();
  }

  function resetForm() {
    state.editingId = null;
    $('#form-title').textContent = '記一筆';
    $('#form-title').hidden = true; // 頁首已寫「記一筆」,只有編輯時才顯示
    $('#f-submit').textContent = '送出';
    $('#f-cancel').hidden = true;
    $('#f-id').value = '';
    $('#f-amount').value = '';
    $('#f-note').value = '';
    $('#f-date').value = todayStr();
    $('#f-reimburse').checked = false;
    $('#f-payer-row').hidden = true;
    $('#f-payer').value = state.user.name;
    setType('支出');
  }

  function startEdit(r) {
    state.editingId = r.id;
    $('#form-title').textContent = '編輯 #' + r.id;
    $('#form-title').hidden = false;
    $('#f-submit').textContent = '儲存修改';
    $('#f-cancel').hidden = false;
    setType(r.type);
    $('#f-amount').value = r.amount;
    $('#f-category').value = r.category;
    $('#f-note').value = r.note;
    $('#f-date').value = r.date;
    $('#f-reimburse').checked = r.reimburse;
    $('#f-payer-row').hidden = !r.reimburse;
    if (r.reimburse) $('#f-payer').value = r.payer;
    showTab('add');
  }

  function initForm() {
    $('#f-type').addEventListener('click', (e) => {
      const b = e.target.closest('button[data-type]');
      if (b) setType(b.dataset.type);
    });
    $('#f-reimburse').addEventListener('change', (e) => {
      $('#f-payer-row').hidden = !e.target.checked;
    });
    $('#f-cancel').addEventListener('click', resetForm);

    $('#form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const record = {
        type: state.type,
        amount: $('#f-amount').value,
        category: $('#f-category').value,
        note: $('#f-note').value,
        date: $('#f-date').value,
        reimburse: state.type === '支出' && $('#f-reimburse').checked,
        payer: $('#f-payer').value,
      };
      if (!(Number(record.amount) > 0)) { toast('請輸入金額', true); return; }

      const btn = $('#f-submit');
      btn.disabled = true;
      try {
        let res;
        if (state.editingId) {
          res = await api('update', { id: state.editingId, record });
          toast('已更新 #' + res.record.id);
        } else {
          res = await api('add', { record });
          toast('已記錄 #' + res.record.id + ' ' + res.record.category + ' ' + money(res.record.amount));
        }
        state.listCache = {};
        const wasEditing = !!state.editingId;
        resetForm();
        if (wasEditing) showTab('list');
      } catch (err) {
        handleApiError(err);
      } finally {
        btn.disabled = false;
      }
    });

    fillPayers();
    resetForm();
  }

  /* ---------- 清單 / 統計共用的月份資料 ---------- */

  async function loadMonth(force) {
    const month = state.month;
    const tab = state.tab;
    renderMonth(month);
    const box = tab === 'stats' ? $('#stats') : $('#list');
    let res = !force && state.listCache[month];
    if (!res) {
      box.innerHTML = '<p class="empty">載入中…</p>';
      try {
        res = await api('list', { month });
        state.listCache[month] = res;
      } catch (err) {
        handleApiError(err);
        if (state.month === month && state.tab === tab) box.innerHTML = '<p class="empty">載入失敗</p>';
        return;
      }
    }
    if (state.month !== month || state.tab !== tab) return;
    if (tab === 'stats') renderStats(res); else renderList(res);
  }

  function setMonth(ym) {
    state.month = ym;
    loadMonth();
  }

  function initList() {
    state.month = currentMonth();
    $('#m-select').addEventListener('change', (e) => { if (e.target.value) setMonth(e.target.value); });
    $('#m-prev').addEventListener('click', () => setMonth(shiftMonth(state.month, -1)));
    $('#m-next').addEventListener('click', () => setMonth(shiftMonth(state.month, 1)));
  }

  /* ---------- 清單 ---------- */

  function renderList(res) {
    const records = res.records;
    let income = 0, expense = 0;
    records.forEach((r) => { if (r.type === '收入') income += r.amount; else expense += r.amount; });
    $('#t-income').textContent = money(income);
    $('#t-expense').textContent = money(expense);
    $('#t-balance').textContent = money(income - expense);
    const cum = Number(res.balanceToMonth || 0);
    $('#t-cum').textContent = money(cum);
    $('#t-cum').classList.toggle('neg', cum < 0);

    const box = $('#list');
    if (!records.length) { box.innerHTML = '<p class="empty">這個月還沒有記錄</p>'; return; }

    const days = [];
    records.forEach((r) => {
      const last = days[days.length - 1];
      if (last && last.date === r.date) last.items.push(r);
      else days.push({ date: r.date, items: [r] });
    });
    box.innerHTML = days.map((d) =>
      '<div class="day-head"><b>' + dayLabel(d.date) + '</b><span>共 ' + d.items.length + ' 筆</span></div>' +
      '<div class="card items">' + d.items.map((r) => itemHtml(r, 'list')).join('') + '</div>'
    ).join('');
    bindListOps(box, records);
  }

  function badgeHtml(r) {
    if (!r.reimburse) return '';
    return r.status === '已撥款'
      ? '<span class="badge done">已撥款</span>'
      : '<span class="badge pending">待撥款</span>';
  }

  function itemHtml(r, mode) {
    const isIn = r.type === '收入';
    const io = isIn ? 'in' : 'out';
    const amt = '<div class="amt ' + io + '">' + (isIn ? '+' : '−') + money(r.amount) + '</div>';
    const ic = '<div class="ic ' + io + '">' + iconSvg(r.category, r.type) + '</div>';

    if (mode === 'pending') {
      const sub = ['#' + r.id, r.date.slice(5).replace('-', '/'), r.note].filter(Boolean).join(' ・ ');
      const txt = '<div class="txt"><div class="t">' + esc(r.category) + '</div><div class="s">' + esc(sub) + '</div></div>';
      if (!isEditor()) return '<div class="item"><div class="item-main">' + ic + txt + amt + '</div></div>';
      const on = state.picked.has(r.id);
      return '<div class="item' + (on ? ' picked' : '') + '"><label class="item-main pick">' +
        '<input type="checkbox" class="pick-one" data-id="' + r.id + '"' + (on ? ' checked' : '') + ' aria-label="選取 #' + r.id + '">' +
        ic + txt + amt + '</label></div>';
    }

    const sub = '#' + r.id + ' ・ ' + (r.note || '記錄 ' + r.recorder);
    let ops = '';
    if (canEditRecord(r)) ops += '<button type="button" data-op="edit" data-id="' + r.id + '">編輯</button>';
    if (isEditor()) {
      if (r.reimburse && r.status === '已撥款') ops += '<button type="button" data-op="unsettle" data-id="' + r.id + '">退回待撥款</button>';
      ops += '<button type="button" data-op="del" data-id="' + r.id + '">刪除</button>';
    }
    const rows = [['日期', r.date], ['記錄', r.recorder]];
    if (r.reimburse) rows.push(['墊付', r.payer]);
    if (r.reimburse && r.settledDate) rows.push(['撥款日', r.settledDate]);
    return '<div class="item" data-id="' + r.id + '">' +
      '<div class="item-main" data-op="toggle">' + ic +
      '<div class="txt"><div class="t">' + esc(r.category) + badgeHtml(r) + '</div><div class="s">' + esc(sub) + '</div></div>' +
      amt + '</div>' +
      '<div class="detail"><dl>' + rows.map((x) => '<dt>' + x[0] + '</dt><dd>' + esc(x[1]) + '</dd>').join('') + '</dl>' +
      (ops ? '<div class="ops">' + ops + '</div>' : '') + '</div>' +
      '</div>';
  }

  function bindListOps(box, records) {
    box.onclick = async (e) => {
      const b = e.target.closest('[data-op]');
      if (!b) return;
      if (b.dataset.op === 'toggle') { b.parentElement.classList.toggle('open'); return; }

      const id = Number(b.dataset.id);
      const r = records.find((x) => x.id === id);
      if (!r) return;

      if (b.dataset.op === 'edit') { startEdit(r); return; }

      if (b.dataset.op === 'del') {
        if (!(await confirmBox('確定刪除 #' + id + ' ' + r.category + ' ' + money(r.amount) + '？'))) return;
        b.disabled = true;
        try {
          await api('delete', { id });
          toast('已刪除 #' + id);
          state.listCache = {};
          loadMonth(true);
        } catch (err) { handleApiError(err); b.disabled = false; }
        return;
      }

      if (b.dataset.op === 'unsettle') {
        if (!(await confirmBox('把 #' + id + ' 退回待撥款？'))) return;
        b.disabled = true;
        try {
          await api('unsettle', { id });
          toast('#' + id + ' 已退回待撥款');
          state.listCache = {};
          loadMonth(true);
        } catch (err) { handleApiError(err); b.disabled = false; }
      }
    };
  }

  /* ---------- 統計 ---------- */

  // 依支出由大到小配色,第一名用主色
  const PALETTE = ['#A95A43', '#D49A5B', '#6E8B6B', '#5B7A99', '#B9857A', '#8C7A5B', '#7A6A8C', '#C2B59B'];

  function renderStats(res) {
    const box = $('#stats');
    const out = res.records.filter((r) => r.type !== '收入');
    if (!out.length) { box.innerHTML = '<p class="empty">這個月還沒有支出</p>'; return; }

    const byCat = {};
    let total = 0;
    out.forEach((r) => {
      const c = byCat[r.category] || (byCat[r.category] = { name: r.category, sum: 0, count: 0 });
      c.sum += r.amount;
      c.count += 1;
      total += r.amount;
    });
    const cats = Object.values(byCat).sort((a, b) => b.sum - a.sum);
    cats.forEach((c, i) => {
      c.color = PALETTE[i % PALETTE.length];
      c.pct = total > 0 ? c.sum / total * 100 : 0;
    });
    const pctText = (p) => (p >= 10 || p === 0 ? Math.round(p) : Math.round(p * 10) / 10) + '%';

    // 甜甜圈:每段用 stroke-dasharray 畫,段與段之間留一點縫
    const R = 80, C = 2 * Math.PI * R, GAP = cats.length > 1 ? 2 : 0;
    let offset = 0, segs = '';
    cats.forEach((c) => {
      const len = C * c.sum / total;
      const draw = Math.max(len - GAP, 0.5);
      segs += '<circle cx="100" cy="100" r="' + R + '" fill="none" stroke="' + c.color + '" stroke-width="30"' +
        ' stroke-dasharray="' + draw.toFixed(2) + ' ' + (C - draw).toFixed(2) + '" stroke-dashoffset="' + (-offset).toFixed(2) + '"/>';
      offset += len;
    });

    const top = cats[0];
    box.innerHTML =
      '<div class="sec-head"><b>本月支出</b><span>共 ' + out.length + ' 筆 ・ ' + cats.length + ' 個分類</span></div>' +
      '<div class="card chart-card">' +
        '<div class="donut"><svg viewBox="0 0 200 200" role="img" aria-label="支出分類圓餅圖">' + segs + '</svg>' +
        '<div class="donut-center"><small>總支出</small><b>' + money(total) + '</b><span>TWD</span></div></div>' +
        '<p class="insight">本月支出主要在 <b style="color:' + top.color + '">' + esc(top.name) + '</b>，佔 ' + pctText(top.pct) + '</p>' +
      '</div>' +
      '<div class="card cat-list">' + cats.map((c) =>
        '<div class="cat-row">' +
          '<div class="ic" style="background:' + c.color + '22;color:' + c.color + '">' + iconSvg(c.name, '支出') + '</div>' +
          '<div><div class="top"><b>' + esc(c.name) + '</b><span>' + c.count + ' 筆 ・ ' + pctText(c.pct) + '</span></div>' +
          '<div class="bar"><i style="width:' + c.pct.toFixed(1) + '%;background:' + c.color + '"></i></div></div>' +
          '<div class="amt" style="color:' + c.color + '">' + money(c.sum) + '</div>' +
        '</div>'
      ).join('') + '</div>';
  }

  /* ---------- 請款 ---------- */

  async function loadPending() {
    const box = $('#pending');
    box.innerHTML = '<p class="empty">載入中…</p>';
    $('#p-tools').hidden = true;
    setSettleBar(false);
    try {
      const res = await api('pending');
      if (state.tab === 'pending') renderPending(res.records);
    } catch (err) {
      handleApiError(err);
      box.innerHTML = '<p class="empty">載入失敗</p>';
    }
  }

  function renderPending(records) {
    state.pending = records;
    // 只保留仍在清單中的勾選
    const ids = new Set(records.map((r) => r.id));
    state.picked = new Set([...state.picked].filter((id) => ids.has(id)));

    const box = $('#pending');
    const total = records.reduce((s, r) => s + r.amount, 0);
    $('#p-total').textContent = money(total);

    if (!records.length) {
      $('#p-summary').textContent = '';
      box.innerHTML = '<p class="empty">目前沒有待撥款的項目 🎉</p>';
      return;
    }
    const groups = {};
    records.forEach((r) => { (groups[r.payer] = groups[r.payer] || []).push(r); });
    const payers = Object.keys(groups);
    $('#p-summary').textContent = '共 ' + records.length + ' 筆 ・ ' + payers.length + ' 位墊付人';

    const editor = isEditor();
    box.innerHTML = payers.map((p) => {
      const sum = groups[p].reduce((s, r) => s + r.amount, 0);
      const name = '撥款給 ' + esc(p);
      const head = editor
        ? '<label><input type="checkbox" class="pick-grp" data-payer="' + esc(p) + '"><b>' + name + '</b></label>'
        : '<b>' + name + '</b>';
      return '<div class="day-head grp-head">' + head + '<span class="sum">' + money(sum) + '</span></div>' +
        '<div class="card items">' + groups[p].map((r) => itemHtml(r, 'pending')).join('') + '</div>';
    }).join('');

    $('#p-tools').hidden = !editor;
    setSettleBar(editor);
    updatePicks();
  }

  function setSettleBar(show) {
    $('#settle-bar').hidden = !show;
    document.body.classList.toggle('has-bar', show);
  }

  // 依 state.picked 更新所有勾選框、全選/群組的半選狀態與底部動作列
  function updatePicks() {
    const recs = state.pending;
    const picked = state.picked;
    document.querySelectorAll('#pending .pick-one').forEach((cb) => {
      const on = picked.has(Number(cb.dataset.id));
      cb.checked = on;
      cb.closest('.item').classList.toggle('picked', on);
    });
    const mark = (cb, list) => {
      const n = list.filter((r) => picked.has(r.id)).length;
      cb.checked = n > 0 && n === list.length;
      cb.indeterminate = n > 0 && n < list.length;
    };
    document.querySelectorAll('#pending .pick-grp').forEach((cb) => {
      mark(cb, recs.filter((r) => r.payer === cb.dataset.payer));
    });
    mark($('#p-all'), recs);

    const sel = recs.filter((r) => picked.has(r.id));
    const sum = sel.reduce((s, r) => s + r.amount, 0);
    $('#sb-count').textContent = sel.length;
    $('#sb-total').textContent = money(sum);
    $('#sb-go').disabled = !sel.length;
    $('#p-picked-hint').textContent = sel.length ? '已選 ' + sel.length + ' / ' + recs.length : '共 ' + recs.length + ' 筆';
  }

  async function settlePicked() {
    const sel = state.pending.filter((r) => state.picked.has(r.id));
    if (!sel.length) return;
    const byPayer = {};
    sel.forEach((r) => { byPayer[r.payer] = (byPayer[r.payer] || 0) + r.amount; });
    const total = sel.reduce((s, r) => s + r.amount, 0);
    const lines = Object.keys(byPayer).map((p) => p + '：' + money(byPayer[p]));
    const ok = await confirmBox('確認以下 ' + sel.length + ' 筆已撥款？\n' + lines.join('\n') + '\n合計 ' + money(total));
    if (!ok) return;

    const btn = $('#sb-go');
    btn.disabled = true;
    const ids = sel.map((r) => r.id);
    let done = 0;
    try {
      try {
        done = (await api('settleMany', { ids })).records.length;
      } catch (err) {
        // 後端還沒更新到有 settleMany 的版本時,改成一筆一筆核銷
        if (!err || err.code !== 'BAD_ACTION') throw err;
        for (const id of ids) {
          try { await api('settle', { id }); done++; } catch (e) { if (!e || e.code !== 'ALREADY') throw e; }
        }
      }
      toast('已標記 ' + done + ' 筆為已撥款');
    } catch (err) {
      handleApiError(err);
    }
    state.picked.clear();
    state.listCache = {};
    loadPending();
  }

  function initPending() {
    $('#pending').addEventListener('change', (e) => {
      const cb = e.target;
      if (cb.classList.contains('pick-one')) {
        const id = Number(cb.dataset.id);
        if (cb.checked) state.picked.add(id); else state.picked.delete(id);
      } else if (cb.classList.contains('pick-grp')) {
        state.pending.filter((r) => r.payer === cb.dataset.payer)
          .forEach((r) => { if (cb.checked) state.picked.add(r.id); else state.picked.delete(r.id); });
      } else return;
      updatePicks();
    });
    $('#p-all').addEventListener('change', (e) => {
      state.picked = e.target.checked ? new Set(state.pending.map((r) => r.id)) : new Set();
      updatePicks();
    });
    $('#sb-go').addEventListener('click', settlePicked);
  }

  /* ---------- 啟動 ---------- */

  function showScreen(id) {
    ['screen-loading', 'screen-blocked', 'screen-error'].forEach((s) => { $('#' + s).hidden = s !== id; });
  }

  function showError(msg) {
    $('#error-text').textContent = msg;
    showScreen('screen-error');
  }

  async function main() {
    if (!CFG.LIFF_ID || !CFG.API_URL) {
      showError('尚未設定 config.js 的 LIFF_ID 與 API_URL');
      return;
    }
    try {
      await liff.init({ liffId: CFG.LIFF_ID });
    } catch (e) {
      showError('LIFF 初始化失敗:' + (e.message || e));
      return;
    }
    if (!liff.isLoggedIn()) {
      liff.login();
      return;
    }

    let me;
    try {
      me = await api('me');
    } catch (err) {
      if (err.code === 'NOT_ALLOWED') {
        $('#blocked-userid').textContent = err.userId || '';
        showScreen('screen-blocked');
      } else if (err.code === 'BAD_TOKEN') {
        relogin();
      } else {
        showError(err.message || '載入失敗');
      }
      return;
    }

    try { sessionStorage.removeItem('ledger_relogin'); } catch (e) { /* ignore */ }
    state.user = me.user;
    state.users = me.users;
    state.categories = me.categories;

    renderHeader();
    initForm();
    initList();
    initPending();
    document.querySelectorAll('#tabs button').forEach((b) => b.addEventListener('click', () => showTab(b.dataset.tab)));

    $('#screen-loading').hidden = true;
    $('#hero').hidden = false;
    $('#app').hidden = false;
    $('#tabs').hidden = false;

    const page = new URLSearchParams(location.search).get('page') || 'add';
    showTab(['add', 'list', 'pending', 'stats'].includes(page) ? page : 'add');
  }

  main();
})();
