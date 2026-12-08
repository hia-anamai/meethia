// สภาพแวดล้อม Apps Script จำลองสำหรับทดสอบ Code.gs ด้วย Node (ไม่ต่อ Google จริง)
// ใช้: node tests/apps-script/run.js
'use strict';
const crypto = require('crypto');

// เมธอดที่ไม่ได้จำลองไว้ คืนตัวเองเพื่อให้เรียกต่อกันได้ (setFontWeight, setNote, ...)
function chain(target) {
  return new Proxy(target, {
    get(t, k) {
      if (k in t) return t[k];
      if (typeof k === 'symbol') return undefined;
      return () => chain(t);
    },
  });
}

function colNum(letters) {
  let n = 0;
  for (const ch of letters) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n;
}

class Range {
  constructor(sheet, r, c, nr, nc) { Object.assign(this, { sheet, r, c, nr, nc }); return chain(this); }
  getValues() {
    const out = [];
    for (let i = 0; i < this.nr; i++) {
      const row = this.sheet.data[this.r - 1 + i] || [];
      const vals = [];
      for (let j = 0; j < this.nc; j++) { const v = row[this.c - 1 + j]; vals.push(v === undefined ? '' : v); }
      out.push(vals);
    }
    return out;
  }
  getValue() { return this.getValues()[0][0]; }
  setValues(vals) {
    vals.forEach((row, i) => row.forEach((v, j) => this.sheet.set(this.r + i, this.c + j, v)));
    return this;
  }
  setValue(v) {
    for (let i = 0; i < this.nr; i++) for (let j = 0; j < this.nc; j++) this.sheet.set(this.r + i, this.c + j, v);
    return this;
  }
  setFormula(f) { this.sheet.set(this.r, this.c, f); return this; }
  getCell(i, j) { return new Range(this.sheet, this.r + i - 1, this.c + j - 1, 1, 1); }
  getDataValidation() { return null; }
  getRow() { return this.r; }
}

class Sheet {
  constructor(name) { this.name = name; this.data = []; return chain(this); }
  getName() { return this.name; }
  set(r, c, v) {
    while (this.data.length < r) this.data.push([]);
    const row = this.data[r - 1];
    while (row.length < c) row.push('');
    row[c - 1] = v;
  }
  rows() { return this.data; }
  getLastRow() {
    for (let i = this.data.length - 1; i >= 0; i--) if (this.data[i].some((v) => v !== '' && v != null)) return i + 1;
    return 0;
  }
  getLastColumn() {
    let m = 0;
    this.data.forEach((row) => { for (let j = row.length - 1; j >= 0; j--) if (row[j] !== '' && row[j] != null) { m = Math.max(m, j + 1); break; } });
    return m;
  }
  getMaxColumns() { return Math.max(26, this.getLastColumn()); }
  getRange(a, b, c, d) {
    if (typeof a === 'string') {
      const [s, e] = a.split(':');
      const m1 = s.match(/^([A-Z]+)(\d*)$/);
      const r1 = m1[2] ? Number(m1[2]) : 1, c1 = colNum(m1[1]);
      if (!e) return new Range(this, r1, c1, 1, 1);
      const m2 = e.match(/^([A-Z]+)(\d*)$/);
      const c2 = colNum(m2[1]);
      const r2 = m2[2] ? Number(m2[2]) : Math.max(r1, this.getLastRow(), 1000);
      return new Range(this, r1, c1, r2 - r1 + 1, c2 - c1 + 1);
    }
    return new Range(this, a, b, c || 1, d || 1);
  }
  appendRow(vals) { this.data.splice(this.getLastRow(), 0, vals.slice()); return this; }
  deleteRow(r) { this.data.splice(r - 1, 1); return this; }
}

const book = {
  sheets: [new Sheet('Sheet1')],
  getSheetByName(n) { return this.sheets.find((s) => s.name === n) || null; },
  insertSheet(n) { const s = new Sheet(n); this.sheets.push(s); return s; },
  getSheets() { return this.sheets; },
  deleteSheet(s) { this.sheets = this.sheets.filter((x) => x !== s); },
  getSpreadsheetTimeZone() { return 'Asia/Bangkok'; },
};
const ss = chain(book);

const mails = [];
const cacheStore = new Map();
const props = {};

const dv = () => chain({ build() { return {}; } });

const pad = (n) => String(n).padStart(2, '0');
function formatDate(d, tz, f) {
  const t = new Date(d.getTime() + 7 * 3600e3); // Asia/Bangkok
  const map = { yyyy: t.getUTCFullYear(), MM: pad(t.getUTCMonth() + 1), dd: pad(t.getUTCDate()), HH: pad(t.getUTCHours()), mm: pad(t.getUTCMinutes()) };
  return f.replace(/yyyy|MM|dd|HH|mm/g, (k) => map[k]);
}

Object.assign(global, {
  SpreadsheetApp: { getActiveSpreadsheet: () => ss, newDataValidation: dv, flush() {} },
  CacheService: { getScriptCache: () => ({ get: (k) => cacheStore.get(k) || null, put: (k, v) => cacheStore.set(k, v), remove: (k) => cacheStore.delete(k), removeAll: (ks) => ks.forEach((k) => cacheStore.delete(k)) }) },
  LockService: { getScriptLock: () => ({ waitLock() {}, releaseLock() {} }) },
  MailApp: { sendEmail: (m) => mails.push(m), getRemainingDailyQuota: () => 100 },
  Session: { getEffectiveUser: () => ({ getEmail: () => 'owner@ku.th' }) },
  PropertiesService: { getScriptProperties: () => ({ getProperty: (k) => props[k] || null, setProperty: (k, v) => { props[k] = v; } }) },
  Utilities: {
    formatDate,
    getUuid: () => crypto.randomUUID(),
    DigestAlgorithm: { SHA_256: 'sha256' },
    computeDigest: (alg, s) => Array.from(crypto.createHash('sha256').update(String(s)).digest()),
    base64EncodeWebSafe: (bytes) => Buffer.from(bytes.map((b) => b & 255)).toString('base64url'),
  },
  // Google tokeninfo จำลอง: token "tok-<ชื่อ>" = อีเมล <ชื่อ>@ku.th ที่ยืนยันแล้ว
  UrlFetchApp: {
    fetch(url) {
      const tok = decodeURIComponent(String(url).split('id_token=')[1] || '');
      const m = tok.match(/^tok-([a-z0-9]+)$/);
      const cfg = book.getSheetByName('config');
      const cid = cfg ? (cfg.rows().find((r) => r[0] === 'google_client_id') || [])[1] : '';
      if (!m) return { getResponseCode: () => 400, getContentText: () => '{}' };
      const body = { iss: 'https://accounts.google.com', aud: cid, email: m[1] + '@ku.th', email_verified: 'true', exp: String(Math.floor(Date.now() / 1000) + 3600) };
      return { getResponseCode: () => 200, getContentText: () => JSON.stringify(body) };
    },
  },
  ContentService: { MimeType: { JSON: 'json' }, createTextOutput: (s) => ({ body: s, setMimeType() { return this; } }) },
  Logger: { log() {} },
});

module.exports = { book, mails };
