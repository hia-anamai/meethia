(function () {
  'use strict';

  const MONTHS = ['มกราคม', 'กุมภาพันธ์', 'มีนาคม', 'เมษายน', 'พฤษภาคม', 'มิถุนายน',
    'กรกฎาคม', 'สิงหาคม', 'กันยายน', 'ตุลาคม', 'พฤศจิกายน', 'ธันวาคม'];
  const MONTHS_SHORT = ['ม.ค.', 'ก.พ.', 'มี.ค.', 'เม.ย.', 'พ.ค.', 'มิ.ย.', 'ก.ค.', 'ส.ค.', 'ก.ย.', 'ต.ค.', 'พ.ย.', 'ธ.ค.'];
  // ค่าที่ผู้ตอบพิมพ์เพื่อบอกว่า "ไม่มี" (เช่น ช่องอาหารที่แพ้) ไม่ต้องแสดง
  const EMPTY_WORDS = ['-', '–', '—', '.', 'ไม่มี', 'ไม่แพ้', 'ไม่มีค่ะ', 'ไม่มีครับ', 'no', 'none', 'n/a', 'na', 'nil'];
  const hasValue = (v) => { const s = String(v == null ? '' : v).trim().toLowerCase(); return !!s && !EMPTY_WORDS.includes(s); };
  const MODE_LABEL = { hybrid: 'On-site และ Online', onsite: 'On-site อย่างเดียว', online: 'Online อย่างเดียว' };
  const params = new URLSearchParams(location.search);
  const apiUrl = (window.APP_CONFIG && window.APP_CONFIG.API_URL) || '';
  // โหมดจำลองใช้ได้เฉพาะตอนทดสอบในเครื่อง บนเว็บจริงจะใช้ Apps Script เสมอ
  const isLocal = ['localhost', '127.0.0.1', '[::1]'].includes(location.hostname);
  const useMock = isLocal && (params.get('mock') === '1' || !apiUrl);

  const $ = (sel, root) => (root || document).querySelector(sel);
  const $$ = (sel, root) => Array.from((root || document).querySelectorAll(sel));

  let idToken = ''; // Google ID token จากปุ่ม Sign in with Google (หมดอายุใน ~1 ชั่วโมง)
  let data = null;
  let editingId = null;
  let currentResponses = null;
  const READ_OPS = ['login', 'overview', 'responses'];

  /* ---------------------------------------------------------------- API */

  async function call(op, extra) {
    const body = Object.assign({ action: 'admin', id_token: idToken, op }, extra || {});
    let res;
    if (useMock) {
      res = await window.MOCK_API.admin(body);
    } else {
      // คำสั่งอ่านอย่างเดียว ลองใหม่ให้เองหนึ่งครั้งถ้าการเชื่อมต่อหลุด
      const tries = READ_OPS.includes(op) ? 2 : 1;
      for (let i = 1; ; i++) {
        try {
          const r = await fetch(apiUrl, {
            method: 'POST',
            headers: { 'Content-Type': 'text/plain;charset=utf-8' },
            body: JSON.stringify(body),
          });
          res = await r.json();
          break;
        } catch (ex) {
          if (i < tries) continue;
          const err = new Error('เชื่อมต่อระบบไม่สำเร็จ อาจเป็นเพราะเครือข่ายหรือระบบตอบช้า กรุณาลองอีกครั้ง');
          err.network = true;
          throw err;
        }
      }
    }
    if (res.auth === false && op !== 'login') {
      logout(res.error);
      throw new Error(res.error);
    }
    if (!res.ok) throw new Error(res.error || 'ทำรายการไม่สำเร็จ');
    return res;
  }

  /* ------------------------------------------------------------ helpers */

  function storage(fn) {
    try { return fn(window.sessionStorage); } catch (e) { return null; }
  }

  function toast(msg, isError) {
    const t = $('#toast');
    t.textContent = msg;
    t.className = 'toast' + (isError ? ' err' : '');
    t.hidden = false;
    clearTimeout(toast.timer);
    toast.timer = setTimeout(() => { t.hidden = true; }, isError ? 5000 : 2500);
  }

  function thaiDate(iso) {
    if (!iso) return '';
    const [y, m, d] = iso.split('-').map(Number);
    return d + ' ' + MONTHS[m - 1] + ' ' + (y + 543);
  }

  function shortDate(iso) {
    // ชีตเก็บวันเข้าพัก/วันออกเป็นเซลล์วันที่ ระบบส่งมาเป็น "2026-12-14 00:00" จึงใช้เฉพาะ 10 ตัวแรก
    const s = String(iso || '').slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return String(iso || '');
    const [y, m, d] = s.split('-').map(Number);
    return d + ' ' + MONTHS_SHORT[m - 1] + ' ' + String(y + 543).slice(2);
  }

  /** "2026-11-20 10:12" → "20 พ.ย. 69 เวลา 10:12 น." */
  function thaiStamp(v) {
    const m = String(v || '').match(/^(\d{4}-\d{2}-\d{2})[ T](\d{2}):(\d{2})/);
    if (!m) return String(v || '');
    return shortDate(m[1]) + ' เวลา ' + m[2] + ':' + m[3] + ' น.';
  }

  // คอลัมน์ที่เป็นวันที่อย่างเดียว (ไม่มีเวลา): ตัดเวลา 00:00 ที่ติดมาจากเซลล์วันที่ในชีตออก
  const DATE_ONLY = ['check_in', 'check_out'];

  function thaiRange(s, e) {
    if (!s) return '';
    if (!e || e === s) return thaiDate(s);
    const a = s.split('-'), b = e.split('-');
    if (a[0] === b[0] && a[1] === b[1]) return Number(a[2]) + '–' + thaiDate(e);
    return thaiDate(s) + ' – ' + thaiDate(e);
  }

  function formLink(id) {
    const u = new URL('/m/' + encodeURIComponent(id), location.origin);
    if (useMock) u.search = '?mock=1';
    return u.href;
  }

  function inviteText(m, link) {
    let s = 'ขอความอนุเคราะห์ตอบรับการเข้าร่วม' + m.name;
    if (m.date_text) s += ' ในวันที่ ' + m.date_text;
    s += ' ผ่านแบบตอบรับออนไลน์';
    if (m.close_date) s += ' ภายในวันที่ ' + thaiDate(m.close_date);
    s += ' ที่ ' + link;
    const phone = m.organizer_phone || (data.config && data.config.contact_phone) || '';
    if (phone) s += ' สอบถามเพิ่มเติม' + (m.organizer_group ? ' ' + m.organizer_group : '') + ' โทร ' + phone;
    return s;
  }

  async function copyText(text, okMsg) {
    try {
      await navigator.clipboard.writeText(text);
      toast(okMsg);
    } catch (e) {
      window.prompt('คัดลอกข้อความนี้', text);
    }
  }

  function openLinkPanel(m) {
    const link = formLink(m.id);
    $('#linkMeetingName').textContent = m.name + ' (' + m.id + ')';
    $('#linkInput').value = link;
    $('#openLinkBtn').href = link;
    $('#inviteText').value = inviteText(m, link);
    renderQr(link, m.id);
    $('#linkPanel').hidden = false;
    showMeetingView('list');
    $('#linkInput').select();
  }

  /**
   * QR code ของลิงก์แบบตอบรับ สร้างในเบราว์เซอร์ (ไม่ส่งลิงก์ไปบริการภายนอก)
   * ไฟล์ดาวน์โหลดเป็น PNG ความละเอียดสูง มีรหัสประชุมใต้ภาพ ใช้ใส่หนังสือเชิญหรือสไลด์ได้
   */
  function renderQr(link, id) {
    const box = $('.qr-box');
    if (typeof window.qrcode !== 'function') { box.hidden = true; return; }
    box.hidden = false;
    const qr = window.qrcode(0, 'M');
    qr.addData(link);
    qr.make();
    const n = qr.getModuleCount();
    const quiet = 4; // ขอบขาวตามมาตรฐาน QR
    const cell = Math.max(8, Math.floor(1000 / (n + quiet * 2)));
    const size = (n + quiet * 2) * cell;
    const label = id ? Math.round(cell * 5) : 0;
    const c = document.createElement('canvas');
    c.width = size;
    c.height = size + label;
    const g = c.getContext('2d');
    g.fillStyle = '#fff';
    g.fillRect(0, 0, c.width, c.height);
    g.fillStyle = '#111';
    for (let r = 0; r < n; r++) {
      for (let k = 0; k < n; k++) {
        if (qr.isDark(r, k)) g.fillRect((k + quiet) * cell, (r + quiet) * cell, cell, cell);
      }
    }
    if (label) {
      g.font = '700 ' + Math.round(cell * 2.6) + 'px "LINE Seed Sans TH", "Google Sans", sans-serif';
      g.textAlign = 'center';
      g.textBaseline = 'middle';
      g.fillText(id, size / 2, size + label / 2 - cell * 1.2);
    }
    const url = c.toDataURL('image/png');
    $('#qrImg').src = url;
    $('#qrDownload').href = url;
    $('#qrDownload').download = 'QR-' + (id || 'rsvp') + '.png';
  }

  function el(tag, attrs, children) {
    const n = document.createElement(tag);
    Object.entries(attrs || {}).forEach(([k, v]) => {
      if (k === 'text') n.textContent = v;
      else if (k === 'class') n.className = v;
      else if (k.startsWith('on')) n.addEventListener(k.slice(2), v);
      else n.setAttribute(k, v);
    });
    (children || []).forEach((c) => n.append(c));
    return n;
  }

  /**
   * ระหว่างบันทึก/ลบ/ส่งอีเมล ห้ามเริ่มคำสั่งอื่นซ้อน (กันกดซ้ำ กด Enter ซ้ำ หรือกดปุ่มอื่นระหว่างรอ)
   * คืนค่า false ถ้ามีงานค้างอยู่
   */
  let busy = false;
  function isBusy() {
    if (busy) toast('กำลังทำรายการก่อนหน้า กรุณารอสักครู่');
    return busy;
  }

  async function withBusy(btn, fn, busyText) {
    if (isBusy()) return false;
    busy = true;
    document.body.classList.add('admin-busy');
    const label = btn.textContent;
    btn.disabled = true;
    btn.textContent = '';
    const dark = btn.classList.contains('primary');
    btn.classList.add('is-busy');
    btn.append(spinnerEl(dark), busyText || 'กำลังบันทึก…');
    try { await fn(); } finally {
      busy = false;
      document.body.classList.remove('admin-busy');
      btn.disabled = false; btn.classList.remove('is-busy'); btn.textContent = label;
    }
    return true;
  }

  function spinnerEl(onDark) {
    return el('span', { class: 'spinner small' + (onDark ? ' on-dark' : ''), 'aria-hidden': 'true' });
  }

  /** แถวโครงตารางระหว่างรอข้อมูล */
  function skeletonRows(tbody, cols, rows) {
    tbody.innerHTML = '';
    for (let i = 0; i < (rows || 3); i++) {
      const tr = el('tr', { 'aria-hidden': 'true' });
      for (let c = 0; c < cols; c++) {
        tr.append(el('td', {}, [el('span', { class: 'sk sk-line' + (c === 0 ? ' w80' : ' w60') })]));
      }
      tbody.append(tr);
    }
  }

  function setLoginStatus(on) {
    $('#loginStatus').hidden = !on;
    $('#gsiButton').style.display = on ? 'none' : '';
  }

  /* --------------------------------------------------------------- login */

  function showLoginError(msg) {
    const err = $('#loginError');
    err.textContent = msg || '';
    err.hidden = !msg;
  }

  async function login(token) {
    idToken = token;
    showLoginError('');
    setLoginStatus(true);
    let res;
    try {
      res = await call('login');
    } finally {
      setLoginStatus(false);
    }
    storage((s) => s.setItem('rsvp_admin_token', token));
    $('#whoEmail').textContent = res.email || '';
    $('#loginView').hidden = true;
    $('#appView').hidden = false;
    // แสดงโครงตารางระหว่างโหลดรายการประชุม
    $('#meetingCount').textContent = '';
    $('#meetingCount').append(spinnerEl(false), ' กำลังโหลดรายการประชุม…');
    skeletonRows($('#meetingTable tbody'), 7, 3);
    await reload();
  }

  async function onGoogleCredential(resp) {
    try {
      await login(resp.credential);
    } catch (ex) {
      logout(ex.message === 'Failed to fetch' ? 'เชื่อมต่อระบบไม่ได้' : ex.message);
    }
  }

  function logout(message) {
    idToken = '';
    storage((s) => s.removeItem('rsvp_admin_token'));
    if (window.google && google.accounts && google.accounts.id) google.accounts.id.disableAutoSelect();
    $('#appView').hidden = true;
    $('#loginView').hidden = false;
    showLoginError(typeof message === 'string' ? message : '');
  }

  function loadScript(src, errorText) {
    return new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = src;
      s.async = true;
      s.onload = resolve;
      s.onerror = () => reject(new Error(errorText || 'โหลดปุ่ม Google ไม่สำเร็จ'));
      document.head.append(s);
    });
  }

  async function setupGoogleSignIn() {
    if (useMock) {
      // โหมดทดสอบ: ปุ่มจำลอง ไม่ติดต่อ Google
      $('#mockLoginBtn').hidden = false;
      $('#mockLoginBtn').addEventListener('click', () => onGoogleCredential({ credential: 'mock-token' }));
      return;
    }
    let clientId = '';
    try {
      const r = await fetch(apiUrl + '?action=adminInit').then((x) => x.json());
      clientId = r.clientId || '';
    } catch (e) {
      showLoginError('เชื่อมต่อระบบไม่ได้');
      return;
    }
    if (!clientId) {
      showLoginError('ยังไม่ได้ตั้งค่า google_client_id ในแท็บ config ของ Google Sheet');
      return;
    }
    try {
      await loadScript('https://accounts.google.com/gsi/client');
    } catch (e) {
      showLoginError(e.message);
      return;
    }
    google.accounts.id.initialize({
      client_id: clientId,
      callback: onGoogleCredential,
      auto_select: true,
      ux_mode: 'popup',
    });
    google.accounts.id.renderButton($('#gsiButton'), {
      theme: 'outline', size: 'large', shape: 'pill', text: 'signin_with', locale: 'th', width: 300,
    });
  }

  async function reload() {
    data = await call('overview');
    renderMeetings();
    renderLists();
    renderUnits();
    renderConfig();
  }

  /** ปุ่มรีเฟรช: โหลดยอด/รายชื่อล่าสุดจากชีต ไม่ทับค่าที่กำลังแก้ในแท็บอื่น และคงตัวกรอง/คำค้นไว้ */
  async function refreshMeetings(e) {
    await withBusy(e.currentTarget, async () => {
      try {
        data = await call('overview');
        renderMeetings();
        toast('อัปเดตข้อมูลล่าสุดแล้ว ' + nowTime());
      } catch (ex) { toast(ex.message, true); }
    }, 'กำลังโหลด…');
  }

  async function refreshResponses(e) {
    if (!currentResponses) return;
    const id = currentResponses.meeting.id;
    await withBusy(e.currentTarget, async () => {
      try {
        data = await call('overview');
        renderMeetings();
        const fresh = data.meetings.find((x) => x.id === id);
        if (!fresh) { toast('ไม่พบการประชุมนี้แล้ว (อาจถูกลบ)', true); showMeetingView('list'); return; }
        await openResponses(fresh);
        toast('อัปเดตรายชื่อล่าสุดแล้ว ' + nowTime());
      } catch (ex) { toast(ex.message, true); }
    }, 'กำลังโหลด…');
  }

  const nowTime = () => {
    const d = new Date();
    return '(' + String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0') + ' น.)';
  };

  /* ------------------------------------------------------------ tabs */

  function showTab(name) {
    $$('.tabs button').forEach((b) => b.classList.toggle('active', b.dataset.tab === name));
    $$('.tab-panel').forEach((p) => { p.hidden = p.dataset.panel !== name; });
  }

  function showMeetingView(view) {
    $('#meetingList').hidden = view !== 'list';
    $('#meetingForm').hidden = view !== 'form';
    $('#responseView').hidden = view !== 'responses';
    window.scrollTo({ top: 0 });
  }

  /* -------------------------------------------------------- meetings */

  function renderMeetings() {
    const tbody = $('#meetingTable tbody');
    tbody.innerHTML = '';
    const list = data.meetings;
    $('#meetingCount').textContent = 'ทั้งหมด ' + list.length + ' การประชุม';
    if (!list.length) {
      tbody.append(el('tr', {}, [el('td', { class: 'empty', colspan: '7', text: 'ยังไม่มีการประชุม กด "เพิ่มการประชุม" เพื่อเริ่ม' })]));
      return;
    }
    list.forEach((m) => {
      const c = m.counts;
      const mode = m.attend_mode || (m.type === 'workshop' ? 'onsite' : 'hybrid');
      let status;
      if (!m.open) status = el('span', { class: 'pill closed', text: m.status === 'ปิด' ? 'ปิดรับ' : 'หมดเวลารับ' });
      else if (m.full) status = el('span', { class: 'pill full', text: mode === 'hybrid' ? 'On-site เต็ม' : 'เต็ม' });
      else status = el('span', { class: 'pill open', text: 'เปิดรับ' });
      const onsiteText = mode === 'online' ? '–' : (m.capacity ? c.onsite + '/' + m.capacity : String(c.onsite));
      tbody.append(el('tr', {}, [
        el('td', { class: 'mcell' }, [
          el('div', { class: 'mname', text: m.name }),
          el('div', { class: 'mid' }, [
            m.id + ' · ',
            el('span', { class: 'pill type', text: m.type === 'workshop' ? 'เชิงปฏิบัติการ' : 'ประชุม' }),
            ' ',
            el('span', { class: 'pill mode', text: MODE_LABEL[mode] }),
          ].concat(m.open && mode !== 'onsite' && !m.online_link
            ? [' ', el('span', { class: 'pill full', text: 'ยังไม่มีลิงก์ออนไลน์' })]
            : [])),
          el('div', { class: 'mlink' }, [
            el('a', { href: formLink(m.id), target: '_blank', rel: 'noopener', text: formLink(m.id) }),
          ]),
          el('div', { class: 'actions' }, [
            el('button', { class: 'btn primary small', type: 'button', text: 'ออกลิงก์', onclick: () => openLinkPanel(m) }),
            el('button', { class: 'btn ghost small', type: 'button', text: 'แก้ไข', onclick: () => openEditor(m) }),
            el('button', { class: 'btn ghost small', type: 'button', text: 'รายชื่อ (' + c.total + ')', onclick: () => openResponses(m) }),
          ]),
        ]),
        // data-label ใช้แสดงชื่อคอลัมน์เมื่อจอแคบ (ตารางกลายเป็นการ์ด)
        el('td', { class: 'mdate', 'data-label': 'วันที่', text: m.date_text || thaiRange(m.date_start, m.date_end) }),
        el('td', { class: 'mstatus', 'data-label': 'สถานะ' }, [status]),
        el('td', { class: 'num', 'data-label': 'On-site', text: onsiteText }),
        el('td', { class: 'num', 'data-label': 'Online', text: mode === 'onsite' ? '–' : String(c.online) }),
        el('td', { class: 'num', 'data-label': 'ไม่มา', text: String(c.absent) }),
        el('td', { class: 'num', 'data-label': 'ที่พัก', text: m.type === 'workshop' ? String(c.lodging) : '–' }),
      ]));
    });
  }

  function syncModeFields() {
    const f = $('#meetingForm');
    const online = f.elements.attend_mode.value === 'online';
    $('#capacityField').hidden = online;
    if (online) f.elements.capacity.value = '';
    $('#onlineSection').hidden = f.elements.attend_mode.value === 'onsite';
  }

  function updateLinkPreview() {
    const id = $('#meetingForm').elements.id.value.trim();
    $('#linkPreview').textContent = id ? 'ลิงก์: ' + formLink(id) : '';
  }

  function fillPaySelects() {
    $$('.js-pay').forEach((sel) => {
      sel.innerHTML = '';
      data.payOptions.forEach((o) => sel.append(new Option(o, o)));
    });
  }

  function openEditor(m) {
    const f = $('#meetingForm');
    fillPaySelects();
    f.reset();
    editingId = m ? m.id : null;
    $('#meetingFormTitle').textContent = m ? 'แก้ไขการประชุม' : 'เพิ่มการประชุม';
    $('#meetingError').hidden = true;
    const v = m || { type: 'meeting', attend_mode: 'hybrid', status: 'เปิด', pay_food: 'เบิกจากผู้จัด', pay_lodging: 'ไม่มี', pay_travel: 'เบิกจากต้นสังกัด' };
    if (!v.attend_mode) v.attend_mode = v.type === 'workshop' ? 'onsite' : 'hybrid';
    if (!m) {
      v.id = data.nextId || '';
      v.organizer_division = (data.config && data.config.default_division) || 'กองประเมินผลกระทบต่อสุขภาพ';
    }
    $('#idHint').textContent = m ? 'เปลี่ยนไม่ได้' : 'ระบบออกให้อัตโนมัติ (ยืนยันตอนบันทึก)';
    ['id', 'name', 'type', 'attend_mode', 'date_start', 'date_end', 'date_text', 'venue', 'close_date', 'capacity', 'status',
      'pay_food', 'pay_lodging', 'pay_travel', 'pay_note',
      'online_platform', 'online_link', 'online_user', 'online_password',
      'organizer_division', 'organizer_group', 'organizer_phone', 'meeting_note'].forEach((k) => {
      if (v[k] != null) f.elements[k].value = v[k];
    });
    f.elements.date_text.dataset.auto = (!m || m.date_text === thaiRange(m.date_start, m.date_end)) ? '1' : '';
    renderQuestionEditor((m && m.questions) || []);
    const del = $('#deleteMeetingBtn');
    del.hidden = !m;
    del.disabled = !!(m && m.counts.total);
    del.title = m && m.counts.total ? 'มีผู้ตอบรับแล้ว ให้เปลี่ยนสถานะเป็นปิดรับแทน' : '';
    $('#linkPanel').hidden = true;
    updateLinkPreview();
    syncModeFields();
    showMeetingView('form');
    f.elements.name.focus();
  }

  /* ---------------------------------------------- คำถามเพิ่มเติม (ต่อประชุม) */

  const MAX_QUESTIONS = 5;

  function questionRow(q) {
    const text = el('input', { class: 'q-text', maxlength: '200', placeholder: 'พิมพ์คำถาม เช่น หัวข้อที่ต้องการเสนอในที่ประชุม', 'aria-label': 'คำถาม' });
    text.value = (q && q.q) || '';
    const req = el('input', { type: 'checkbox', class: 'q-required' });
    req.checked = !!(q && q.required);
    const long = el('input', { type: 'checkbox', class: 'q-long' });
    long.checked = !!(q && q.long);
    const row = el('div', { class: 'q-row' }, [
      el('span', { class: 'q-num' }),
      text,
      el('div', { class: 'q-actions' }, [
        el('label', { class: 'q-opt' }, [req, ' ต้องตอบ']),
        el('label', { class: 'q-opt' }, [long, ' ตอบยาว']),
        el('button', { class: 'btn ghost small q-del', type: 'button', text: 'ลบ', 'aria-label': 'ลบคำถาม', onclick: () => { row.remove(); syncQuestionEditor(); } }),
      ]),
    ]);
    return row;
  }

  function renderQuestionEditor(list) {
    const box = $('#questionList');
    box.innerHTML = '';
    list.slice(0, MAX_QUESTIONS).forEach((q) => box.append(questionRow(q)));
    syncQuestionEditor();
  }

  function syncQuestionEditor() {
    const rows = $$('#questionList .q-row');
    rows.forEach((r, i) => { $('.q-num', r).textContent = (i + 1) + '.'; });
    $('#addQuestionBtn').hidden = rows.length >= MAX_QUESTIONS;
  }

  function collectQuestions() {
    return $$('#questionList .q-row').map((r) => ({
      q: $('.q-text', r).value.replace(/\s+/g, ' ').trim(),
      required: $('.q-required', r).checked,
      long: $('.q-long', r).checked,
    })).filter((q) => q.q);
  }

  function syncDateText() {
    const f = $('#meetingForm');
    if (f.elements.date_text.dataset.auto !== '1') return;
    f.elements.date_text.value = thaiRange(f.elements.date_start.value, f.elements.date_end.value || f.elements.date_start.value);
  }

  async function saveMeeting(e) {
    e.preventDefault();
    const f = $('#meetingForm');
    const meeting = {};
    Array.from(f.elements).forEach((x) => { if (x.name) meeting[x.name] = x.value.trim(); });
    meeting.custom_questions = collectQuestions();
    const err = $('#meetingError');
    err.hidden = true;
    const btn = f.querySelector('button[type=submit]');
    await withBusy(btn, async () => {
      try {
        const expectId = editingId || (data && data.nextId) || '';
        let res;
        try {
          res = await call('saveMeeting', { meeting, originalId: editingId || '' });
        } catch (ex) {
          // การเชื่อมต่อหลุดระหว่างบันทึก: ข้อมูลอาจบันทึกไปแล้ว ตรวจจากรายการล่าสุดก่อนแจ้งผิดพลาด
          if (!ex.network) throw ex;
          await reload();
          const m = data.meetings.find((x) => x.id === expectId);
          const same = m && ['name', 'organizer_group', 'organizer_phone', 'meeting_note', 'pay_note']
            .every((k) => String(m[k] || '').trim() === String(meeting[k] || '').trim().replace(/\r/g, ''));
          if (!same) throw ex;
          res = { id: expectId };
        }
        await reload();
        const saved = data.meetings.find((x) => x.id === (res.id || meeting.id));
        toast(editingId ? 'บันทึกการประชุมแล้ว' : 'สร้างการประชุมและออกลิงก์แล้ว');
        if (saved) openLinkPanel(saved);
        else showMeetingView('list');
      } catch (ex) {
        err.textContent = ex.message;
        err.hidden = false;
      }
    });
  }

  async function deleteMeeting(e) {
    if (isBusy() || !editingId || !window.confirm('ลบการประชุม ' + editingId + ' ?')) return;
    const id = editingId;
    await withBusy(e.currentTarget, async () => {
      try {
        await call('deleteMeeting', { id });
        toast('ลบการประชุมแล้ว');
        await reload();
        showMeetingView('list');
      } catch (ex) {
        toast(ex.message, true);
      }
    }, 'กำลังลบ…');
  }

  /* ------------------------------------------------------- responses */

  async function openResponses(m) {
    $('#responseTitle').textContent = m.name;
    $('#responseCount').textContent = '';
    $('#responseCount').append(spinnerEl(false), ' กำลังโหลดรายชื่อ…');
    $('#responseTable thead').innerHTML = '';
    skeletonRows($('#responseTable tbody'), 6, 4);
    const sendBtn = $('#sendOnlineBtn');
    const mode = m.attend_mode || (m.type === 'workshop' ? 'onsite' : 'hybrid');
    sendBtn.hidden = mode === 'onsite' || !m.counts.online;
    sendBtn.textContent = 'ส่งข้อมูลประชุมออนไลน์ทางอีเมล (' + m.counts.online + ' คน)';
    showMeetingView('responses');
    try {
      const res = await call('responses', { id: m.id });
      res.rows = res.rows.map((arr) => arr.map((v, i) =>
        DATE_ONLY.includes(res.headers[i]) && /^\d{4}-\d{2}-\d{2}\b/.test(String(v || '')) ? String(v).slice(0, 10) : v));
      const rows = res.rows.map((arr) => Object.fromEntries(res.headers.map((h, i) => [h, arr[i]])));
      rows.forEach((r, i) => { r._no = i + 1; }); // ลำดับตามเวลาที่ตอบ คงเดิมแม้กรองอยู่
      currentResponses = { meeting: m, headers: res.headers, rows: res.rows, objects: rows };
      const keepFilter = respView.meetingId === m.id;
      respView = keepFilter ? respView : { meetingId: m.id, filter: 'all', group: 'all', query: '' };
      $('#respSearch').value = respView.query;
      $('#responseCount').textContent = rows.length ? '' : 'ยังไม่มีผู้ตอบรับ';
      $('#respTools').hidden = !rows.length;
      $('#respTip').hidden = !rows.length;
      renderRespFilters();
      renderRespRows();
    } catch (ex) {
      $('#responseCount').textContent = ex.message;
    }
  }

  /* ------------------------------------- รายชื่อแบบย่อ + ค้นหา/กรอง */

  let respView = { meetingId: null, filter: 'all', group: 'all', query: '' };

  /* กลุ่มหน่วยงาน: ส่วนกลาง (หน่วยงานส่วนกลางกรมอนามัย) / ศูนย์อนามัย / สสจ. / อื่น ๆ */
  const normUnit = (s) => String(s || '').replace(/\s+/g, '').replace(/^กรมอนามัย/, '');
  function unitGroup(unit) {
    const u = String(unit || '').trim();
    if (/ศูนย์อนามัย|สถาบันพัฒนาสุขภาวะเขตเมือง|^ศอ\.?\s*\d/.test(u)) return 'hpc';
    if (/สาธารณสุขจังหวัด|^สสจ\.?/.test(u)) return 'pho';
    const n = normUnit(u);
    const central = (data && data.dohCentral) || [];
    if (n && central.some((c) => n.startsWith(normUnit(c)))) return 'central';
    return 'other';
  }
  const UNIT_GROUPS = [
    ['all', 'ทุกหน่วยงาน'],
    ['central', 'ส่วนกลาง'],
    ['hpc', 'ศูนย์อนามัย'],
    ['pho', 'สสจ.'],
    ['other', 'อื่น ๆ'],
  ];

  const RESP_FILTERS = [
    ['all', 'ทั้งหมด', () => true],
    ['onsite', 'On-site', (r) => r.attendance === 'On-site'],
    ['online', 'Online', (r) => r.attendance === 'Online'],
    ['absent', 'ไม่เข้าร่วม', (r) => r.attendance === 'ไม่เข้าร่วม'],
    ['lodging', 'ขอที่พัก', (r) => r.need_lodging === 'ต้องการ'],
  ];

  function renderRespFilters() {
    const { meeting: m, objects } = currentResponses;
    const mode = m.attend_mode || (m.type === 'workshop' ? 'onsite' : 'hybrid');
    const box = $('#respFilters');
    box.innerHTML = '';
    RESP_FILTERS.forEach(([key, label, fn]) => {
      const n = objects.filter(fn).length;
      // ซ่อนตัวกรองที่ไม่เกี่ยวกับประชุมนี้ (เช่น Online ในประชุม On-site อย่างเดียว)
      if (key === 'online' && mode === 'onsite' && !n) return;
      if (key === 'onsite' && mode === 'online' && !n) return;
      if (key === 'lodging' && m.type !== 'workshop' && !n) return;
      const b = el('button', { type: 'button', class: 'chip' + (respView.filter === key ? ' active' : ''), 'aria-pressed': String(respView.filter === key) }, [
        label, el('span', { class: 'chip-n', text: String(n) }),
      ]);
      b.addEventListener('click', () => { respView.filter = key; renderRespFilters(); renderRespRows(); });
      box.append(b);
    });

    // แถวที่สอง: กลุ่มหน่วยงาน (นับตามตัวกรองการเข้าร่วมที่เลือกอยู่)
    const groupBox = $('#respGroups');
    groupBox.innerHTML = '';
    const att = (RESP_FILTERS.find(([k]) => k === respView.filter) || RESP_FILTERS[0])[2];
    const base = objects.filter(att);
    UNIT_GROUPS.forEach(([key, label]) => {
      const n = key === 'all' ? base.length : base.filter((r) => unitGroup(r.unit) === key).length;
      const b = el('button', { type: 'button', class: 'chip chip-sub' + (respView.group === key ? ' active' : '') + (n ? '' : ' empty'), 'aria-pressed': String(respView.group === key) }, [
        label, el('span', { class: 'chip-n', text: String(n) }),
      ]);
      b.addEventListener('click', () => { respView.group = key; renderRespFilters(); renderRespRows(); });
      groupBox.append(b);
    });
  }

  function respMatches(r) {
    const f = RESP_FILTERS.find(([k]) => k === respView.filter) || RESP_FILTERS[0];
    if (!f[2](r)) return false;
    if (respView.group !== 'all' && unitGroup(r.unit) !== respView.group) return false;
    const q = respView.query.trim().toLowerCase();
    if (!q) return true;
    return [r.prefix, r.first_name, r.last_name, r.unit, r.province, r.position, r.email, r.phone]
      .join(' ').toLowerCase().includes(q);
  }

  const ATT_CLASS = { 'On-site': 'att-onsite', Online: 'att-online', 'ไม่เข้าร่วม': 'att-absent' };

  /** สรุปสั้น ๆ ต่อคน: อาหาร/แพ้ หรือ ที่พัก+วัน หรือเหตุผลที่ไม่มา */
  function respBrief(r) {
    if (r.attendance === 'ไม่เข้าร่วม') return r.absence_note || '';
    const parts = [];
    if (r.food) parts.push(r.food);
    if (hasValue(r.allergy)) parts.push('แพ้ ' + r.allergy);
    if (r.need_lodging === 'ต้องการ') {
      parts.push('พัก' + (r.room_type ? r.room_type.replace('พัก', '') : '') + (r.check_in ? ' ' + shortDate(r.check_in) + '–' + shortDate(r.check_out) : ''));
    } else if (r.need_lodging) {
      parts.push(r.need_lodging === 'ไม่พักค้าง' ? 'ไม่พักค้าง' : 'ไม่ขอที่พัก');
    }
    return parts.join(' · ');
  }

  function renderRespRows() {
    const { meeting: m, objects } = currentResponses;
    const thead = $('#responseTable thead');
    thead.innerHTML = '';
    thead.append(el('tr', {}, [
      el('th', { class: 'num', text: '#' }),
      el('th', { text: 'ชื่อ-นามสกุล / ตำแหน่ง' }),
      el('th', { class: 'col-unit', text: 'หน่วยงาน' }),
      el('th', { text: 'การเข้าร่วม' }),
      el('th', { class: 'col-brief', text: m.type === 'workshop' ? 'อาหาร / ที่พัก' : 'อาหาร / หมายเหตุ' }),
      el('th', { class: 'col-go', 'aria-label': 'ดูรายละเอียด' }),
    ]));
    const tbody = $('#responseTable tbody');
    tbody.innerHTML = '';
    const list = objects.filter(respMatches);
    if (!list.length) {
      tbody.append(el('tr', {}, [el('td', { class: 'empty', colspan: '6', text: objects.length ? 'ไม่พบรายชื่อที่ตรงกับการค้นหา/ตัวกรอง' : 'ยังไม่มีผู้ตอบรับ' })]));
      return;
    }
    list.forEach((r) => {
      const name = (r.prefix || '') + r.first_name + ' ' + r.last_name;
      const tr = el('tr', { class: 'resp-row', tabindex: '0', role: 'button', 'aria-label': 'ดูข้อมูล ' + name }, [
        el('td', { class: 'num', text: String(r._no) }),
        el('td', { class: 'col-name' }, [
          el('span', { class: 'rname', text: name }),
          el('span', { class: 'rsub', text: r.position || '' }),
          el('span', { class: 'rsub only-narrow', text: [r.unit, r.province].filter(Boolean).join(' · ') }),
        ]),
        el('td', { class: 'col-unit' }, [
          el('span', { text: r.unit || '' }),
          el('span', { class: 'rsub', text: r.province || '' }),
        ]),
        el('td', { class: 'col-att' }, [el('span', { class: 'pill ' + (ATT_CLASS[r.attendance] || ''), text: r.attendance || '-' })]),
        el('td', { class: 'col-brief rsub', text: respBrief(r) }),
        el('td', { class: 'col-go', 'aria-hidden': 'true', text: '›' }),
      ]);
      tr.addEventListener('click', () => openRespDrawer(r));
      tr.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openRespDrawer(r); } });
      tbody.append(tr);
    });
  }

  /* --------------------------------------------- แผงรายละเอียดผู้ตอบ */

  let drawerResp = null;

  function openRespDrawer(r) {
    if (isBusy()) return;
    const m = currentResponses.meeting;
    drawerResp = r;
    const name = (r.prefix || '') + r.first_name + ' ' + r.last_name;
    $('#respDrawerNo').textContent = 'ลำดับที่ ' + r._no + ' · ' + (r.attendance || '');
    $('#respDrawerName').textContent = name;
    $('#respDrawerSub').textContent = [r.position, r.unit].filter(Boolean).join(' · ');

    const body = $('#respDrawerBody');
    body.innerHTML = '';
    // stacked: ป้ายอยู่บรรทัดบนเต็มความกว้าง ค่าอยู่ข้างล่าง (ใช้กับคำถามที่ยาว)
    const section = (title, items, stacked) => {
      const rows = items.filter(([, v]) => hasValue(v) || v === 0);
      if (!rows.length) return;
      body.append(el('h3', { text: title }), el('dl', { class: 'kv' + (stacked ? ' stacked' : '') }, rows.flatMap(([k, v, cls]) => [
        el('dt', { text: k }), el('dd', { class: cls || '', text: String(v) }),
      ])));
    };
    const tel = (r.phone || '').replace(/^'/, '');
    section('ข้อมูลผู้เข้าร่วม', [
      ['ตำแหน่ง', r.position], ['หน่วยงาน', r.unit], ['จังหวัด', r.province],
    ]);
    // ติดต่อ: กดโทร/ส่งอีเมลได้
    const contact = el('dl', { class: 'kv' });
    if (tel) contact.append(el('dt', { text: 'โทรศัพท์' }), el('dd', {}, [el('a', { href: 'tel:' + tel, text: tel })]));
    if (r.email) contact.append(el('dt', { text: 'อีเมล' }), el('dd', {}, [el('a', { href: 'mailto:' + r.email, text: r.email })]));
    if (contact.children.length) body.append(el('h3', { text: 'ติดต่อ' }), contact);
    section('การเข้าร่วม', [
      ['รูปแบบ', r.attendance], ['ประเภทอาหาร', r.food], ['อาหารที่แพ้', r.allergy], ['หมายเหตุ', r.absence_note, 'pre'],
    ]);
    if (m.type === 'workshop' || r.need_lodging) {
      section('ที่พักและการเดินทาง', [
        ['ที่พัก', r.need_lodging],
        ['เข้าพัก – ออก', r.check_in ? shortDate(r.check_in) + ' – ' + shortDate(r.check_out) : ''],
        ['ประเภทห้อง', r.room_type], ['ผู้พักร่วม', r.roommate], ['การเดินทาง', r.travel], ['หมายเหตุที่พัก', r.lodging_note, 'pre'],
      ]);
    }
    const answers = questionTitles(m, [r]).map((q) => [q, answerOf(r, q) || '(ไม่ได้ตอบ)', 'pre']);
    if (answers.length && r.attendance !== 'ไม่เข้าร่วม') section('คำถามเพิ่มเติม', answers, true);
    section('บันทึก', [
      ['ตอบครั้งแรก', thaiStamp(r.submitted_at)],
      ['แก้ไขล่าสุด', r.updated_at && r.updated_at !== r.submitted_at ? thaiStamp(r.updated_at) : ''],
    ]);

    const foot = $('#respDrawerFoot');
    foot.innerHTML = '';
    foot.append(
      el('button', { class: 'btn primary', type: 'button', text: 'แก้ไขข้อมูล', onclick: () => { closeRespDrawer(); openRespEditor(m, r); } }),
      r.attendance === 'ไม่เข้าร่วม' ? el('span', { class: 'drawer-spacer' })
        : el('button', { class: 'btn ghost', type: 'button', text: 'เปลี่ยนเป็นไม่เข้าร่วม', onclick: (e) => manageResponse(e, 'setAbsent', m, r) }),
      el('button', { class: 'btn danger small drawer-del', type: 'button', text: 'ลบ', title: 'ลบรายชื่อนี้ถาวร', 'aria-label': 'ลบรายชื่อนี้ถาวร', onclick: (e) => manageResponse(e, 'deleteResponse', m, r) }),
    );
    const d = $('#respDrawer');
    if (!d.open) d.showModal();
    body.scrollTop = 0;
  }

  function closeRespDrawer() {
    const d = $('#respDrawer');
    if (d.open) d.close();
    drawerResp = null;
  }

  /** คำตอบคำถามเพิ่มเติมที่เก็บเป็น JSON [{ q, a }] */
  function parseAnswers(v) {
    if (!v) return [];
    try {
      const list = JSON.parse(String(v).replace(/^'/, ''));
      return Array.isArray(list) ? list.filter((x) => x && x.q) : [];
    } catch (e) {
      return [];
    }
  }

  /** หัวข้อคำถาม: คำถามปัจจุบันของประชุม + คำถามเดิมที่มีคนตอบไว้ (กรณีผู้ดูแลแก้คำถามภายหลัง) */
  function questionTitles(m, objects) {
    const titles = ((m && m.questions) || []).map((q) => q.q);
    objects.forEach((r) => parseAnswers(r.custom_answers).forEach((x) => { if (!titles.includes(x.q)) titles.push(x.q); }));
    return titles;
  }

  function answerOf(r, q) {
    const hit = parseAnswers(r.custom_answers).find((x) => x.q === q);
    return hit ? hit.a : '';
  }

  /* ------------------------------------------------ แก้ไขข้อมูลผู้ตอบ */

  let editingResp = null; // { meeting, row }

  const EDIT_FIELDS = ['prefix', 'first_name', 'last_name', 'position', 'unit', 'province', 'phone', 'attendance',
    'food', 'allergy', 'need_lodging', 'room_type', 'check_in', 'check_out', 'roommate', 'travel', 'lodging_note', 'absence_note'];

  function fillOptions(sel, values, current, placeholder) {
    sel.innerHTML = '';
    if (placeholder != null) sel.append(el('option', { value: '', text: placeholder }));
    const list = values.slice();
    if (current && !list.includes(current)) list.unshift(current);
    list.forEach((v) => sel.append(el('option', { value: v, text: v })));
    sel.value = current || '';
  }

  function openRespEditor(m, r) {
    if (isBusy()) return;
    editingResp = { meeting: m, row: r };
    const f = $('#editRespForm');
    f.reset();
    $('#editRespTitle').textContent = (r.prefix || '') + r.first_name + ' ' + r.last_name;
    $('#editRespEmail').textContent = 'อีเมล ' + r.email + ' (แก้ไม่ได้ ใช้ระบุผู้ตอบ) · ' + m.name;
    $('#editRespError').hidden = true;

    const mode = m.attend_mode || (m.type === 'workshop' ? 'onsite' : 'hybrid');
    const att = [];
    if (mode !== 'online') att.push('On-site');
    if (mode !== 'onsite') att.push('Online');
    att.push('ไม่เข้าร่วม');
    fillOptions(f.elements.attendance, att, r.attendance);
    fillOptions(f.elements.province, window.PROVINCES || [], r.province, '— ไม่ระบุ —');
    $('#editFoodList').innerHTML = '';
    ((data && data.lists && data.lists.food) || []).forEach((v) => $('#editFoodList').append(el('option', { value: v })));

    EDIT_FIELDS.forEach((k) => {
      if (k === 'attendance' || k === 'province') return;
      const x = f.elements[k];
      if (x) x.value = r[k] || '';
    });
    // หมายเหตุ: ไม่เอาบันทึกอัตโนมัติ "ผู้ดูแลเปลี่ยน…" มาแก้ซ้ำ ให้คงไว้ตามเดิม
    f.elements.absence_note.value = r.absence_note || '';

    // คำถามเพิ่มเติม
    const qBox = $('#editQuestions');
    qBox.innerHTML = '';
    const qs = (m.questions || []);
    if (qs.length) {
      qBox.append(el('h3', { text: 'คำถามเพิ่มเติม' }));
      qs.forEach((q, i) => {
        const input = el(q.long ? 'textarea' : 'input', { 'data-q': String(i) });
        if (q.long) input.rows = 2;
        input.value = answerOf(r, q.q);
        qBox.append(el('label', { class: 'field wide' }, [q.q, input]));
      });
    }
    syncRespEditor();
    $('#editRespDialog').showModal();
    f.elements.first_name.focus();
  }

  function syncRespEditor() {
    if (!editingResp) return;
    const f = $('#editRespForm');
    const att = f.elements.attendance.value;
    const m = editingResp.meeting;
    $('#editOnsite').hidden = att !== 'On-site';
    $('#editLodging').hidden = !(att === 'On-site' && m.type === 'workshop');
    $('#editQuestions').hidden = att === 'ไม่เข้าร่วม';
    const need = f.elements.need_lodging.value === 'ต้องการ';
    ['room_type', 'check_in', 'check_out', 'roommate'].forEach((k) => { f.elements[k].closest('label').hidden = !need; });
    f.elements.roommate.closest('label').hidden = !need || f.elements.room_type.value !== 'พักคู่';
  }

  function closeRespEditor() {
    $('#editRespDialog').close();
    editingResp = null;
  }

  async function saveRespEditor(e) {
    e.preventDefault();
    if (!editingResp) return;
    const f = $('#editRespForm');
    const values = {};
    EDIT_FIELDS.forEach((k) => { values[k] = String(f.elements[k].value || '').trim(); });
    values.custom_answers = $$('#editQuestions [data-q]').map((x) => x.value.trim());
    const { meeting: m, row: r } = editingResp;
    const err = $('#editRespError');
    err.hidden = true;
    await withBusy($('#editRespSave'), async () => {
      try {
        await call('updateResponse', { id: m.id, email: r.email, values });
        closeRespEditor();
        toast('บันทึกการแก้ไขแล้ว');
        data = await call('overview');
        renderMeetings();
        const fresh = data.meetings.find((x) => x.id === m.id);
        if (fresh) await openResponses(fresh);
      } catch (ex) {
        err.textContent = ex.message;
        err.hidden = false;
      }
    });
  }

  /** เปลี่ยนเป็นไม่เข้าร่วม หรือ ลบรายชื่อ แล้วโหลดยอดและรายชื่อใหม่ */
  async function manageResponse(e, op, m, r) {
    const name = r.prefix + r.first_name + ' ' + r.last_name;
    const msg = op === 'setAbsent'
      ? 'เปลี่ยน ' + name + ' เป็น "ไม่เข้าร่วม"?\n\nยังเก็บประวัติไว้ ที่นั่ง On-site และยอดที่พักจะคืนทันที'
      : 'ลบรายชื่อ ' + name + ' (' + r.email + ') ออกจากประชุมนี้?\n\nลบแล้วกู้คืนไม่ได้ ถ้าผู้เข้าร่วมแค่ไม่สะดวกมา แนะนำให้ใช้ "ไม่เข้าร่วม" แทน';
    const btn = e.currentTarget;
    if (isBusy() || !window.confirm(msg)) return;
    await withBusy(btn, async () => {
      try {
        await call(op, { id: m.id, email: r.email });
        closeRespDrawer();
        toast(op === 'setAbsent' ? 'เปลี่ยนเป็นไม่เข้าร่วมแล้ว' : 'ลบรายชื่อแล้ว');
        data = await call('overview');
        renderMeetings();
        const fresh = data.meetings.find((x) => x.id === m.id);
        if (fresh) await openResponses(fresh);
      } catch (ex) {
        toast(ex.message, true);
      }
    }, op === 'setAbsent' ? 'กำลังเปลี่ยน…' : 'กำลังลบ…');
  }

  async function sendOnlineInfo(e) {
    if (!currentResponses) return;
    const m = currentResponses.meeting;
    if (!m.online_link) {
      toast('ยังไม่ได้กรอกลิงก์ประชุมออนไลน์ กด "แก้ไข" ที่ประชุมนี้เพื่อกรอกก่อน', true);
      return;
    }
    const msg = 'ส่งอีเมลข้อมูลเข้าประชุมออนไลน์ให้ผู้ลงทะเบียนแบบ Online ' + m.counts.online + ' คน?\n\n' +
      (m.online_platform ? 'ระบบ: ' + m.online_platform + '\n' : '') + 'ลิงก์: ' + m.online_link;
    const btn = e.currentTarget;
    if (isBusy() || !window.confirm(msg)) return;
    await withBusy(btn, async () => {
      try {
        const res = await call('sendOnlineInfo', { id: m.id });
        const fail = res.failed && res.failed.length ? ' (ส่งไม่สำเร็จ ' + res.failed.length + ': ' + res.failed.join(', ') + ')' : '';
        toast('ส่งอีเมลแล้ว ' + res.sent + ' ฉบับ' + fail, !!fail);
      } catch (ex) {
        toast(ex.message, true);
      }
    }, 'กำลังส่งอีเมล…');
  }

  function downloadCsv() {
    if (!currentResponses) return;
    const esc = (v) => {
      const s = String(v == null ? '' : v);
      const safe = /^[=+\-@]/.test(s) ? "'" + s : s;
      return /[",\n]/.test(safe) ? '"' + safe.replace(/"/g, '""') + '"' : safe;
    };
    // เฉพาะผู้ที่ตอบเข้าร่วม (On-site / Online) ไม่รวมผู้ที่ตอบ "ไม่เข้าร่วม"
    const iAtt = currentResponses.headers.indexOf('attendance');
    const attending = currentResponses.rows.filter((r) => r[iAtt] !== 'ไม่เข้าร่วม');
    if (!attending.length) {
      toast('ยังไม่มีผู้ตอบเข้าร่วม จึงไม่มีรายชื่อให้ดาวน์โหลด', true);
      return;
    }
    // คำตอบคำถามเพิ่มเติม: แยกเป็นคอลัมน์ละคำถาม (หัวคอลัมน์ = ตัวคำถาม) แทนข้อความ JSON
    const headers = currentResponses.headers;
    const iAns = headers.indexOf('custom_answers');
    const toObj = (r) => Object.fromEntries(headers.map((h, i) => [h, r[i]]));
    const titles = iAns >= 0 ? questionTitles(currentResponses.meeting, attending.map(toObj)) : [];
    const keep = (r) => r.filter((_, i) => i !== iAns);
    const lines = [keep(headers).concat(titles).map(esc).join(',')]
      .concat(attending.map((r) => keep(r).concat(titles.map((q) => answerOf(toObj(r), q))).map(esc).join(',')));
    const blob = new Blob(['﻿' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8' });
    const a = el('a', { href: URL.createObjectURL(blob), download: currentResponses.meeting.id + '.csv' });
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }

  /* ------------------------------------------- ทะเบียนลงนาม (Excel) */

  /**
   * ทะเบียนรายชื่อผู้เข้าร่วมสำหรับลงลายมือชื่อ ตามแบบที่กองใช้อยู่
   * A4 แนวนอน · TH Sarabun New 16 · ลำดับ / ชื่อ - สกุล / ตำแหน่ง / หน่วยงาน / ลายมือชื่อ เช้า-บ่าย
   * จัดกลุ่มตามหน่วยงาน (หน่วยงานผู้จัดขึ้นก่อน) · ประชุมหลายวันแยกแผ่นงานละวัน · มีแถวว่างท้ายตารางสำหรับผู้มาเพิ่ม
   * ผู้เข้าร่วม Online แยกไว้อีกแผ่นงาน (ไม่มีช่องลงนาม)
   * ก่อนสร้างไฟล์ เปิดหน้าต่างให้ติ๊กเลือกเจ้าหน้าที่ (รายคน/ทั้งกลุ่ม) จากรายชื่อเจ้าหน้าที่ในตั้งค่าทั่วไป
   */
  const STAFF_PICK_KEY = 'rsvp_register_staff';

  function loadStaffPicks() {
    try { return JSON.parse(window.localStorage.getItem(STAFF_PICK_KEY) || '{}') || {}; } catch (e) { return {}; }
  }

  /** จำว่าเลือกใครไว้ ต่อประชุม และครั้งล่าสุด (ใช้เป็นค่าตั้งต้นของประชุมถัดไป) */
  function saveStaffPicks(meetingId, keys) {
    try {
      const all = loadStaffPicks();
      all[meetingId] = keys;
      all._last = keys;
      window.localStorage.setItem(STAFF_PICK_KEY, JSON.stringify(all));
    } catch (e) { /* โหมดส่วนตัว: ไม่จำก็ได้ */ }
  }

  const staffKey = (f) => f.group + '|' + nameKey(f.first + f.last_name);
  const respondedAs = (f, p) => {
    const k = nameKey(String(p.first_name || '') + String(p.last_name || ''));
    return !!k && nameKey(f.first + f.last_name).endsWith(k);
  };

  function openRegisterDialog() {
    if (!currentResponses) return;
    const m = currentResponses.meeting;
    const people = currentResponses.objects.filter((r) => r.attendance && r.attendance !== 'ไม่เข้าร่วม');
    const onsite = people.filter((r) => r.attendance !== 'Online');
    const staff = parseFixedPeople(((data && data.config) || {}).register_fixed_people);
    const picks = loadStaffPicks();
    const chosen = new Set(picks[m.id] || picks._last || []);

    $('#registerSummary').textContent = 'ผู้ตอบรับเข้าร่วม On-site ' + onsite.length + ' คน' +
      (people.length > onsite.length ? ' · Online ' + (people.length - onsite.length) + ' คน (แยกแผ่นงาน)' : '') +
      (staff.length ? ' · ติ๊กเจ้าหน้าที่ที่จะใส่เพิ่มในทะเบียนลงนาม รายคนหรือทั้งกลุ่ม' : '');
    const box = $('#staffGroups');
    box.textContent = '';
    $('#staffEmpty').hidden = staff.length > 0;
    $('#staffTools').hidden = !staff.length;
    $('#staffSearch').value = '';
    $('#staffOnlyPicked').checked = false;

    const groups = new Map();
    staff.forEach((f) => {
      if (!groups.has(f.group)) groups.set(f.group, []);
      groups.get(f.group).push(f);
    });
    // รายชื่อยาว: ทุกกลุ่มหุบไว้ก่อน (ยกเว้นมีกลุ่มเดียว) หัวกลุ่มบอกจำนวนที่เลือกและชื่อคนที่เลือก
    const single = groups.size === 1;
    groups.forEach((list, gname) => {
      const gBox = el('input', { type: 'checkbox', class: 'staff-group-box', 'aria-label': 'เลือกทั้งกลุ่ม ' + gname });
      const items = list.map((f) => {
        const cb = el('input', { type: 'checkbox', value: staffKey(f) });
        cb.checked = chosen.has(cb.value);
        cb._staff = f;
        const already = onsite.some((p) => respondedAs(f, p));
        const name = (f.first + ' ' + f.last_name).trim();
        const pos = f.position.replace(/\n/g, ' ');
        const parts = [el('span', { class: 'staff-name', text: name })];
        if (already) parts.push(el('span', { class: 'pill att-onsite', text: 'ตอบรับแล้ว' }));
        if (pos) parts.push(el('span', { class: 'staff-pos', text: pos, title: pos }));
        const item = el('label', { class: 'staff-item' }, [cb, el('span', { class: 'staff-text' }, parts)]);
        item._search = (name + ' ' + pos).replace(/\s+/g, '').toLowerCase();
        return item;
      });
      const toggle = el('button', { type: 'button', class: 'staff-toggle', 'aria-expanded': String(single) }, [
        el('span', { class: 'staff-gname', text: gname }),
        el('span', { class: 'staff-picked' }),
      ]);
      const fs = el('section', { class: 'staff-group' + (single ? ' open' : '') }, [
        el('div', { class: 'staff-group-head' }, [
          gBox, toggle,
          el('span', { class: 'chip-n staff-n' }),
          el('span', { class: 'staff-chev', 'aria-hidden': 'true', text: '›' }),
        ]),
        el('div', { class: 'staff-list' }, items),
      ]);
      fs._name = gname;
      toggle.addEventListener('click', () => setGroupOpen(fs, !fs.classList.contains('open')));
      $('.staff-chev', fs).addEventListener('click', () => setGroupOpen(fs, !fs.classList.contains('open')));
      // ติ๊กหัวกลุ่ม: เลือก/เอาออกทั้งกลุ่ม (ถ้ากำลังค้นหา มีผลเฉพาะคนที่แสดงอยู่)
      gBox.addEventListener('change', () => {
        $$('.staff-item', fs).filter((it) => !it.hidden).forEach((it) => { $('input', it).checked = gBox.checked; });
        syncStaffDialog();
      });
      box.append(fs);
    });
    filterStaff();
    $('#registerDialog').showModal();
  }

  function setGroupOpen(fs, open) {
    fs.classList.toggle('open', open);
    $('.staff-toggle', fs).setAttribute('aria-expanded', String(open));
  }

  /** ค้นหาชื่อ/ตำแหน่ง และ "แสดงเฉพาะที่เลือก": กลุ่มที่มีคนตรงเงื่อนไขกางออกให้อัตโนมัติ */
  function filterStaff() {
    const q = $('#staffSearch').value.replace(/\s+/g, '').toLowerCase();
    const onlyPicked = $('#staffOnlyPicked').checked;
    const filtering = !!q || onlyPicked;
    let shown = 0;
    $$('#staffGroups .staff-group').forEach((fs) => {
      const gHit = !!q && fs._name.replace(/\s+/g, '').toLowerCase().includes(q);
      let n = 0;
      $$('.staff-item', fs).forEach((it) => {
        const ok = (!q || gHit || it._search.includes(q)) && (!onlyPicked || $('input', it).checked);
        it.hidden = !ok;
        if (ok) n++;
      });
      fs.hidden = filtering && !n;
      if (filtering && n) setGroupOpen(fs, true);
      shown += n;
    });
    $('#staffNoMatch').hidden = !filtering || shown > 0;
    syncStaffDialog();
  }

  /** หัวกลุ่ม: ครบ = ติ๊ก, บางคน = ขีด (indeterminate) จำนวนที่เลือก/ทั้งหมด และชื่อคนที่เลือก (ตอนหุบ) */
  function syncStaffDialog() {
    let total = 0;
    $$('#staffGroups .staff-group').forEach((fs) => {
      const boxes = $$('.staff-list input', fs);
      const picked = boxes.filter((c) => c.checked);
      const on = picked.length;
      const g = $('.staff-group-box', fs);
      g.checked = on === boxes.length && on > 0;
      g.indeterminate = on > 0 && on < boxes.length;
      const n = $('.staff-n', fs);
      n.textContent = on ? on + '/' + boxes.length : String(boxes.length);
      n.classList.toggle('on', on > 0);
      const names = picked.map((c) => c._staff.first.replace(/^(นางสาว|นาง|นาย|น\.ส\.)\s*/, '') + ' ' + c._staff.last_name.slice(0, 1) + '.');
      $('.staff-picked', fs).textContent = !on ? '' : on === boxes.length ? 'เลือกทั้งกลุ่ม'
        : names.slice(0, 3).join(', ') + (on > 3 ? ' และอีก ' + (on - 3) + ' คน' : '');
      total += on;
    });
    $('#staffCount').textContent = $$('#staffGroups .staff-group').length ? 'เลือกเจ้าหน้าที่ ' + total + ' คน' : '';
  }

  /** เลือกทั้งหมด / ไม่เลือก: ถ้ากำลังค้นหา มีผลเฉพาะรายชื่อที่แสดงอยู่ */
  function setAllStaff(on) {
    $$('#staffGroups .staff-item').filter((it) => !it.hidden && !it.parentNode.parentNode.hidden)
      .forEach((it) => { $('input', it).checked = on; });
    if ($('#staffOnlyPicked').checked) filterStaff(); else syncStaffDialog();
  }

  function setAllGroupsOpen(open) {
    $$('#staffGroups .staff-group').forEach((fs) => setGroupOpen(fs, open));
  }

  async function downloadRegister(e) {
    e.preventDefault();
    if (!currentResponses) return;
    const m = currentResponses.meeting;
    const people = currentResponses.objects.filter((r) => r.attendance && r.attendance !== 'ไม่เข้าร่วม');
    const picked = $$('#staffGroups .staff-list input').filter((c) => c.checked);
    const staff = picked.map((c) => c._staff);
    if (!people.length && !staff.length) {
      toast('ยังไม่มีผู้ตอบเข้าร่วม และยังไม่ได้เลือกเจ้าหน้าที่ จึงยังไม่มีรายชื่อสำหรับทะเบียน', true);
      return;
    }
    saveStaffPicks(m.id, picked.map((c) => c.value));
    await withBusy($('#registerGo'), async () => {
      try {
        if (!window.ExcelJS) await loadScript('/vendor/exceljs.min.js', 'โหลดตัวสร้างไฟล์ Excel ไม่สำเร็จ กรุณาลองใหม่');
        const cfg = (data && data.config) || {};
        const wb = buildRegisterWorkbook(m, people, staff, cfg.default_division);
        const buf = await wb.xlsx.writeBuffer();
        const blob = new Blob([buf], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
        const a = el('a', { href: URL.createObjectURL(blob), download: 'ทะเบียนลงนาม-' + m.id + '.xlsx' });
        document.body.append(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(a.href), 1000);
        $('#registerDialog').close();
      } catch (ex) {
        toast(ex.message || 'สร้างไฟล์ไม่สำเร็จ', true);
      }
    }, 'กำลังสร้างไฟล์…');
  }

  function meetingDays(m) {
    const s = m.date_start, e = m.date_end || m.date_start;
    if (!s) return [];
    const out = [];
    const d = new Date(s + 'T00:00:00Z');
    const end = new Date(e + 'T00:00:00Z');
    while (d <= end && out.length < 31) {
      out.push(d.toISOString().slice(0, 10));
      d.setUTCDate(d.getUTCDate() + 1);
    }
    return out;
  }

  /** เรียงเป็นกลุ่มตามหน่วยงาน: หน่วยงานผู้จัดก่อน ที่เหลือเรียงตามตัวอักษร ในกลุ่มคงลำดับการตอบรับ */
  function groupByUnit(rows, firstUnit) {
    const groups = new Map();
    rows.forEach((r) => {
      const u = String(r.unit || '').trim() || 'ไม่ระบุหน่วยงาน';
      if (!groups.has(u)) groups.set(u, []);
      groups.get(u).push(r);
    });
    return Array.from(groups.entries()).sort(([a], [b]) => {
      if (a === firstUnit) return -1;
      if (b === firstUnit) return 1;
      return a.localeCompare(b, 'th');
    });
  }

  /**
   * "รายชื่อเจ้าหน้าที่" จากตั้งค่าทั่วไป: บรรทัด [ชื่อกลุ่ม] เริ่มกลุ่มใหม่ · คนละย่อหน้า
   * บรรทัดแรก = คำนำหน้า+ชื่อ นามสกุล (คำสุดท้ายคือนามสกุล) · บรรทัดถัดไป = ตำแหน่ง
   * รายชื่อก่อนบรรทัดกลุ่มแรก (รูปแบบเดิม) อยู่กลุ่ม "ไม่ระบุกลุ่ม"
   */
  const NO_GROUP = 'ไม่ระบุกลุ่ม';
  function parseFixedPeople(text) {
    const out = [];
    let group = NO_GROUP;
    let block = [];
    const flush = () => {
      const lines = block;
      block = [];
      if (!lines.length) return;
      const parts = lines[0].split(/\s+/);
      const last = parts.length > 1 ? parts.pop() : '';
      out.push({ first: parts.join(' '), last_name: last, position: lines.slice(1).join('\n'), group, fixed: true });
    };
    String(text || '').replace(/\r/g, '').split('\n').forEach((raw) => {
      const line = raw.trim();
      const head = line.match(/^\[(.+)\]$/);
      if (head) { flush(); group = head[1].trim() || NO_GROUP; }
      else if (!line) flush();
      else block.push(line);
    });
    flush();
    return out;
  }

  const nameKey = (s) => String(s || '').replace(/\s+/g, '');

  function buildRegisterWorkbook(m, people, fixed, defaultDivision) {
    const wb = new window.ExcelJS.Workbook();
    m = Object.assign({}, m, { _fixed: fixed || [], _fixedUnit: String(m.organizer_division || defaultDivision || '').trim() });
    wb.creator = (m.organizer_division || 'กรมอนามัย');
    wb.created = new Date();
    const onsite = people.filter((r) => r.attendance !== 'Online');
    const online = people.filter((r) => r.attendance === 'Online');
    const days = meetingDays(m);
    const venue = String(m.venue || '').trim();

    if (onsite.length || !online.length) {
      if (days.length > 1) {
        days.forEach((day, i) => {
          const [, mo, d] = day.split('-').map(Number);
          registerSheet(wb, 'วันที่ ' + (i + 1) + ' (' + d + ' ' + MONTHS_SHORT[mo - 1] + ')', m, onsite, thaiDate(day), venue, true);
        });
      } else {
        registerSheet(wb, 'ทะเบียนลงนาม', m, onsite, m.date_text || thaiDate(m.date_start), venue, true);
      }
    }
    if (online.length) {
      const when = days.length > 1 ? thaiRange(m.date_start, m.date_end) : (m.date_text || thaiDate(m.date_start));
      registerSheet(wb, 'ผู้เข้าร่วม Online', m, online, when, 'ผ่านระบบออนไลน์' + (m.online_platform ? ' (' + m.online_platform + ')' : ''), false);
    }
    return wb;
  }

  function registerSheet(wb, name, m, rows, dateText, venue, withSign) {
    const FONT = 'TH Sarabun New';
    const lastCol = withSign ? 'G' : 'E';
    const ws = wb.addWorksheet(name.replace(/[\\/?*[\]:]/g, ' ').slice(0, 31), {
      pageSetup: {
        paperSize: 9, orientation: 'landscape', fitToPage: true, fitToWidth: 1, fitToHeight: 0,
        horizontalCentered: true, printTitlesRow: '1:5',
        margins: { left: 0.2, right: 0.2, top: 0.45, bottom: 0.3, header: 0.2, footer: 0.2 },
      },
      headerFooter: { differentFirst: true, firstHeader: '', oddHeader: '&C&"TH Sarabun New"&14- &P -' },
      views: [{ state: 'frozen', ySplit: 5 }],
    });
    const widths = withSign ? [6.6, 18.4, 23.1, 46.9, 43.2, 23.3, 23.3] : [6.6, 18.4, 23.1, 50, 50];
    ws.columns = widths.map((w) => ({ width: w }));

    // ชื่อประชุมมักขึ้นต้นด้วย "ประชุม…" / "อบรม…" จึงต่อท้าย "รายชื่อผู้เข้าร่วม" ได้ตรงตามแบบเดิม
    const title = 'รายชื่อผู้เข้าร่วม' + String(m.name || '').trim().replace(/^การ(?=ประชุม|อบรม)/, '');
    const when = /^วันที่/.test(dateText) ? dateText : 'วันที่ ' + dateText;
    const where = !venue ? '' : (/^ณ\s/.test(venue) || /^ผ่าน/.test(venue) ? venue : 'ณ ' + venue);
    [title, when, where].forEach((text, i) => {
      const row = ws.getRow(i + 1);
      ws.mergeCells('A' + (i + 1) + ':' + lastCol + (i + 1));
      const c = row.getCell(1);
      c.value = text;
      c.font = { name: FONT, size: 16, bold: true };
      c.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
      row.height = 24 * Math.max(1, Math.ceil(text.length / (withSign ? 120 : 95)));
    });

    // หัวตาราง 2 แถว
    const head = withSign
      ? [['A4:A5', 'ลำดับที่'], ['B4:C5', 'ชื่อ - สกุล'], ['D4:D5', 'ตำแหน่ง'], ['E4:E5', 'หน่วยงาน'], ['F4:G4', 'ลายมือชื่อ'], ['F5', 'เช้า'], ['G5', 'บ่าย']]
      : [['A4:A5', 'ลำดับที่'], ['B4:C5', 'ชื่อ - สกุล'], ['D4:D5', 'ตำแหน่ง'], ['E4:E5', 'หน่วยงาน']];
    head.forEach(([ref, text]) => {
      if (ref.includes(':')) ws.mergeCells(ref);
      const c = ws.getCell(ref.split(':')[0]);
      c.value = text;
    });
    ws.getRow(4).height = 22;
    ws.getRow(5).height = 22;

    const DITTO = '"' + '-'.repeat(46) + '"';
    let r = 6;
    let n = 0;
    const division = String(m.organizer_division || '').trim();
    // เจ้าหน้าที่ที่ติ๊กเลือกตอนพิมพ์ ขึ้นต้นกลุ่มกองผู้จัด เฉพาะแผ่นงานลงนาม (เรียงตามลำดับในตั้งค่า)
    // ถ้าคนนั้นกรอกแบบตอบรับเองด้วย ใช้ชื่อ/ตำแหน่งจากการตั้งค่า (ทางการกว่า) และไม่ขึ้นซ้ำ
    const fixedUnit = m._fixedUnit;
    const useFixed = withSign && m._fixed.length && fixedUnit;
    const body = useFixed ? rows.filter((p) => !m._fixed.some((f) => respondedAs(f, p))) : rows;
    const groups = groupByUnit(body, useFixed ? fixedUnit : division);
    if (useFixed) {
      let g = groups.find(([u]) => u === fixedUnit);
      if (!g) { g = [fixedUnit, []]; groups.unshift(g); }
      g[1] = m._fixed.map((f) => ({ prefix: '', first_name: f.first, last_name: f.last_name, position: f.position, unit: fixedUnit }))
        .concat(g[1]);
    }
    groups.forEach(([unit, list]) => {
      const g = ws.getRow(r);
      ws.mergeCells('B' + r + ':C' + r);
      g.getCell(2).value = unit;
      g.getCell(2).font = { name: FONT, size: 16, bold: true };
      g.height = 24;
      r++;
      list.forEach((p, i) => {
        const row = ws.getRow(r);
        n++;
        row.getCell(1).value = n;
        row.getCell(2).value = (String(p.prefix || '') + String(p.first_name || '')).trim();
        row.getCell(3).value = String(p.last_name || '').trim();
        row.getCell(4).value = String(p.position || '').trim();
        row.getCell(5).value = i === 0 ? unit : DITTO;
        // ตำแหน่งยาวหรือหลายบรรทัด: เพิ่มความสูงแถวให้พอ (คอลัมน์ตำแหน่งกว้างราว 48 ตัวอักษร)
        const lines = String(p.position || '').split('\n').reduce((n, s) => n + Math.max(1, Math.ceil(s.length / 48)), 0);
        row.height = Math.max(45, lines * 21 + 6);
        r++;
      });
    });
    const blanks = withSign ? 8 : 0; // แถวว่างสำหรับผู้มาเพิ่มหน้างาน
    for (let i = 0; i < blanks; i++) { ws.getRow(r).height = 45; r++; }
    const last = r - 1;

    // รูปแบบตาราง: เส้นขอบ ฟอนต์ การจัดวาง
    const cols = withSign ? 7 : 5;
    const thin = { style: 'thin', color: { argb: 'FF000000' } };
    for (let y = 4; y <= last; y++) {
      for (let x = 1; x <= cols; x++) {
        const c = ws.getRow(y).getCell(x);
        const isHead = y <= 5;
        if (!c.font || !c.font.bold) c.font = { name: FONT, size: 16, bold: isHead };
        c.border = { top: thin, left: thin, bottom: thin, right: thin };
        c.alignment = isHead
          ? { horizontal: 'center', vertical: 'middle', wrapText: true }
          : { horizontal: x === 1 ? 'center' : 'left', vertical: 'top', wrapText: true };
      }
    }
    // ชื่อกับนามสกุลอยู่คนละช่องแต่เป็นคอลัมน์เดียวกัน: ไม่ขีดเส้นคั่นกลาง
    for (let y = 6; y <= last; y++) {
      const b = ws.getRow(y).getCell(2), c = ws.getRow(y).getCell(3);
      b.border = Object.assign({}, b.border, { right: undefined });
      c.border = Object.assign({}, c.border, { left: undefined });
    }
    return ws;
  }

  /* ------------------------------------------------ lists / units / config */

  function linesOf(name, root) {
    return $('[name="' + name + '"]', root).value.split('\n').map((s) => s.trim()).filter(Boolean);
  }

  function renderLists() {
    const p = $('[data-panel="lists"]');
    ['prefix', 'position', 'food', 'travel'].forEach((k) => {
      $('[name="' + k + '"]', p).value = (data.lists[k] || []).join('\n');
    });
  }

  function renderUnits() {
    const p = $('[data-panel="units"]');
    $('[name="units"]', p).value = data.units.join('\n');
    $('#unitCount').textContent = data.units.length + ' หน่วยงาน';
  }

  function renderConfig() {
    const p = $('[data-panel="config"]');
    Object.entries(data.config).forEach(([k, v]) => {
      const input = $('[name="' + k + '"]', p);
      if (!input) return;
      input.value = k === 'admin_emails' ? String(v || '').split(/[\s,;]+/).filter(Boolean).join('\n') : v;
    });
  }

  async function saveLists(e) {
    const p = $('[data-panel="lists"]');
    const lists = {};
    ['prefix', 'position', 'food', 'travel'].forEach((k) => { lists[k] = linesOf(k, p); });
    await withBusy(e.currentTarget, async () => {
      try { await call('saveLists', { lists }); data.lists = lists; toast('บันทึกตัวเลือกแล้ว'); }
      catch (ex) { toast(ex.message, true); }
    });
  }

  async function saveUnits(e) {
    const units = linesOf('units', $('[data-panel="units"]'));
    await withBusy(e.currentTarget, async () => {
      try {
        const res = await call('saveUnits', { units });
        data.units = units;
        $('#unitCount').textContent = (res.count != null ? res.count : units.length) + ' หน่วยงาน';
        toast('บันทึกหน่วยงานแล้ว');
      } catch (ex) { toast(ex.message, true); }
    });
  }

  async function saveConfig(e) {
    const p = $('[data-panel="config"]');
    const values = {};
    $$('input[name], textarea[name]', p).forEach((i) => { values[i.name] = i.value.trim(); });
    if ('admin_emails' in values) values.admin_emails = values.admin_emails.split(/[\s,;]+/).filter(Boolean).join(', ');
    await withBusy(e.currentTarget, async () => {
      try { await call('saveConfig', { values }); data.config = values; toast('บันทึกการตั้งค่าแล้ว'); }
      catch (ex) { toast(ex.message, true); }
    });
  }

  /* -------------------------------------------------------------- init */

  function init() {
    if (useMock) $('#foot').textContent = 'โหมดทดสอบ: ข้อมูลจำลอง ปุ่มเข้าสู่ระบบเป็นแบบจำลอง';

    $('#logoutBtn').addEventListener('click', () => logout());
    $$('.tabs button').forEach((b) => b.addEventListener('click', () => showTab(b.dataset.tab)));

    $('#newMeetingBtn').addEventListener('click', () => openEditor(null));
    $('#cancelMeetingBtn').addEventListener('click', () => showMeetingView('list'));
    $('#deleteMeetingBtn').addEventListener('click', deleteMeeting);
    $('#meetingForm').addEventListener('submit', saveMeeting);
    $('#meetingForm').elements.date_start.addEventListener('change', syncDateText);
    $('#meetingForm').elements.date_end.addEventListener('change', syncDateText);
    $('#meetingForm').elements.date_text.addEventListener('input', (e) => { e.target.dataset.auto = ''; });
    $('#meetingForm').elements.type.addEventListener('change', (e) => {
      // ค่าเริ่มต้นตามประเภท ผู้ดูแลเปลี่ยนต่อได้
      $('#meetingForm').elements.attend_mode.value = e.target.value === 'workshop' ? 'onsite' : 'hybrid';
      syncModeFields();
    });
    $('#meetingForm').elements.attend_mode.addEventListener('change', syncModeFields);
    $('#closeLinkPanel').addEventListener('click', () => { $('#linkPanel').hidden = true; });
    $('#copyLinkBtn').addEventListener('click', () => copyText($('#linkInput').value, 'คัดลอกลิงก์แล้ว'));
    $('#copyInviteBtn').addEventListener('click', () => copyText($('#inviteText').value, 'คัดลอกข้อความแล้ว'));
    $('#backToListBtn').addEventListener('click', () => showMeetingView('list'));
    $('#csvBtn').addEventListener('click', downloadCsv);
    $('#registerBtn').addEventListener('click', openRegisterDialog);
    $('#registerForm').addEventListener('submit', downloadRegister);
    $('#registerForm').addEventListener('change', syncStaffDialog);
    $('#registerClose').addEventListener('click', () => $('#registerDialog').close());
    $('#registerCancel').addEventListener('click', () => $('#registerDialog').close());
    $('#staffAllBtn').addEventListener('click', () => setAllStaff(true));
    $('#staffNoneBtn').addEventListener('click', () => setAllStaff(false));
    $('#staffExpandBtn').addEventListener('click', () => setAllGroupsOpen(true));
    $('#staffCollapseBtn').addEventListener('click', () => setAllGroupsOpen(false));
    $('#staffSearch').addEventListener('input', filterStaff);
    // Enter ในช่องค้นหาไม่ส่งฟอร์ม (ไม่สร้างไฟล์โดยไม่ตั้งใจ)
    $('#staffSearch').addEventListener('keydown', (e) => { if (e.key === 'Enter') e.preventDefault(); });
    $('#staffOnlyPicked').addEventListener('change', (e) => { e.stopPropagation(); filterStaff(); });
    $('#refreshMeetingsBtn').addEventListener('click', refreshMeetings);
    $('#refreshRespBtn').addEventListener('click', refreshResponses);
    $('#respSearch').addEventListener('input', (e) => { respView.query = e.target.value; renderRespRows(); });
    $('#respDrawerClose').addEventListener('click', closeRespDrawer);
    $('#respDrawer').addEventListener('cancel', () => { drawerResp = null; });
    // กดพื้นหลังนอกแผงเพื่อปิด
    $('#respDrawer').addEventListener('click', (e) => { if (e.target === e.currentTarget) closeRespDrawer(); });
    $('#editRespForm').addEventListener('submit', saveRespEditor);
    $('#editRespForm').addEventListener('change', syncRespEditor);
    $('#editRespClose').addEventListener('click', closeRespEditor);
    $('#editRespCancel').addEventListener('click', closeRespEditor);
    $('#editRespDialog').addEventListener('cancel', () => { editingResp = null; });
    $('#addQuestionBtn').addEventListener('click', () => {
      if ($$('#questionList .q-row').length >= MAX_QUESTIONS) return;
      const row = questionRow(null);
      $('#questionList').append(row);
      syncQuestionEditor();
      $('.q-text', row).focus();
    });
    $('#sendOnlineBtn').addEventListener('click', sendOnlineInfo);
    $('#saveListsBtn').addEventListener('click', saveLists);
    $('#saveUnitsBtn').addEventListener('click', saveUnits);
    $('#saveConfigBtn').addEventListener('click', saveConfig);

    setupGoogleSignIn();
    // ใช้ token เดิมในแท็บนี้ต่อ ถ้ายังไม่หมดอายุ (หมดแล้วจะกลับไปหน้าเข้าสู่ระบบ)
    const saved = storage((s) => s.getItem('rsvp_admin_token'));
    if (saved) login(saved).catch(() => logout());
  }

  init();
})();
