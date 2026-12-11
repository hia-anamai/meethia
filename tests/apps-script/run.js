// ทดสอบ apps-script/Code.gs ในสภาพแวดล้อมจำลอง: node tests/apps-script/run.js
'use strict';
const fs = require('fs');
const path = require('path');
const { book, mails } = require('./fake.js');

const src = fs.readFileSync(path.join(__dirname, '../../apps-script/Code.gs'), 'utf8');
// const ระดับบนสุดของ Code.gs ไม่ขึ้นเป็น global เมื่อ eval จึงส่งออกที่ต้องใช้ในการทดสอบ
(0, eval)(src + '\n;globalThis.MEETING_HEADERS = MEETING_HEADERS; globalThis.RESPONSE_HEADERS = RESPONSE_HEADERS;');
console.log = () => {}; // เงียบ log ของ Code.gs

let fails = 0, passes = 0;
const ok = (label, cond, extra) => {
  if (cond) passes++; else fails++;
  process.stdout.write((cond ? 'PASS ' : 'FAIL ') + label + (!cond && extra ? ' — ' + extra : '') + '\n');
};
const post = (body) => JSON.parse(doPost({ postData: { contents: JSON.stringify(body) } }).body);
const get = (p) => JSON.parse(doGet({ parameter: p }).body);
const sheet = (n) => book.getSheetByName(n);
const admin = (op, extra) => post(Object.assign({ action: 'admin', id_token: 'tok-owner', op }, extra || {}));

// ---------- ตั้งค่า
setup();
ok('sheets created', ['config', 'meetings', 'responses', 'lists', 'units'].every((n) => sheet(n)));
const cfg = sheet('config');
const cidRow = cfg.rows().findIndex((r) => r[0] === 'google_client_id');
cfg.getRange(cidRow + 1, 2).setValue('CID.apps.googleusercontent.com');
ok('meetings headers', sheet('meetings').getLastColumn() === MEETING_HEADERS.length, String(sheet('meetings').getLastColumn()));

// ---------- ผู้ดูแล
ok('wrong token rejected', post({ action: 'admin', id_token: 'bad', op: 'login' }).auth === false);
ok('non-admin rejected', admin('login', { id_token: 'tok-stranger' }).auth === false);
let r = admin('overview');
ok('overview nextId HIA001', r.ok && r.nextId === 'HIA001', JSON.stringify(r).slice(0, 200));
ok('overview has default fixed people', /ผู้อำนวยการ/.test(r.config.register_fixed_people));
ok('overview dohCentral = 23 central units (no ศูนย์อนามัย)', r.dohCentral.length === 23 && r.dohCentral.includes('กองประเมินผลกระทบต่อสุขภาพ') && !r.dohCentral.some((u) => /ศูนย์อนามัย/.test(u)));

const ws = { type: 'workshop', attend_mode: 'onsite', name: 'อบรมทดสอบ', date_start: '2099-03-10', date_end: '2099-03-12', venue: 'โรงแรม', close_date: '', capacity: '1', status: 'เปิด', pay_food: 'เบิกจากผู้จัด', pay_lodging: 'เบิกจากผู้จัด', pay_travel: 'เบิกจากต้นสังกัด', pay_note: '', organizer_phone: '02 590 4321 ต่อ 1' };
r = admin('saveMeeting', { meeting: ws });
ok('create workshop HIA001', r.ok && r.id === 'HIA001', JSON.stringify(r));
r = admin('saveMeeting', { meeting: Object.assign({}, ws, { type: 'meeting', attend_mode: 'hybrid', name: 'ประชุมไฮบริด', capacity: '', online_platform: 'Zoom', online_link: 'https://zoom.us/j/1', online_user: '1', online_password: 'pw',
  custom_questions: [{ q: 'หัวข้อที่อยากเสนอ', required: true, long: true }, { q: 'ชื่อเล่น' }, { q: '  ' }] }) });
ok('create hybrid HIA002 with questions', r.ok && r.id === 'HIA002', JSON.stringify(r));
ok('pay label legacy accepted? (no)', !admin('saveMeeting', { meeting: Object.assign({}, ws, { pay_food: 'ผู้จัดรับผิดชอบ' }) }).ok);

let g = get({ action: 'init', m: 'HIA002' });
ok('public init hides online secrets', g.ok && !JSON.stringify(g).includes('zoom.us') && g.meeting.online_ready === true);
ok('public init has 2 questions', g.meeting.questions.length === 2 && g.meeting.questions[0].required && g.meeting.questions[0].long);

// ---------- ลงทะเบียน
const person = { consent: 'ยินยอม', prefix: 'นาง', first_name: 'สมศรี', last_name: 'ใจดี', position: 'นักวิชาการสาธารณสุข', unit: 'หน่วยทดสอบ', province: 'ขอนแก่น', phone: '0812345678', ack_expense: true, food: 'อาหารทั่วไป', need_lodging: 'ต้องการ', check_in: '2099-03-09', check_out: '2099-03-12', room_type: 'พักคู่', travel: 'รถไฟ' };
r = post(Object.assign({ meeting_id: 'HIA001', attendance: 'On-site', email: 'a@example.com' }, person));
ok('register on-site', r.ok && r.updated === false && r.emailSent === true, JSON.stringify(r));
r = post(Object.assign({ meeting_id: 'HIA001', attendance: 'On-site', email: 'b@example.com' }, person));
ok('capacity full rejected', !r.ok && /เต็ม/.test(r.error), JSON.stringify(r));
r = post(Object.assign({ meeting_id: 'HIA001', attendance: 'On-site', email: 'A@example.com' }, person, { first_name: 'สมศรีแก้' }));
ok('same email updates (no double count)', r.ok && r.updated === true, JSON.stringify(r));

const hp = Object.assign({}, person, { meeting_id: 'HIA002', attendance: 'Online', email: 'q@example.com' });
r = post(Object.assign({}, hp, { custom_answers: ['', 'เอ'] }));
ok('required question enforced', !r.ok && /หัวข้อที่อยากเสนอ/.test(r.error), JSON.stringify(r));
r = post(Object.assign({}, hp, { custom_answers: ['=SUM(1)\nบรรทัดสอง', 'เอ'] }));
ok('answers saved', r.ok, JSON.stringify(r));
ok('email has online link and question', /zoom\.us/.test(mails[mails.length - 1].htmlBody) && /หัวข้อที่อยากเสนอ/.test(mails[mails.length - 1].htmlBody));
r = post(Object.assign({}, hp, { attendance: 'ไม่เข้าร่วม', email: 'no@example.com', custom_answers: [] }));
ok('absent skips questions and expense ack', r.ok, JSON.stringify(r));

r = admin('responses', { id: 'HIA002' });
const H = r.headers;
const qRow = r.rows.find((x) => x[H.indexOf('email')] === 'q@example.com');
const stored = JSON.parse(String(qRow[H.indexOf('custom_answers')]).replace(/^'/, ''));
ok('answers JSON keeps newline and formula text', stored[0].a === '=SUM(1)\nบรรทัดสอง' && stored[1].q === 'ชื่อเล่น', String(qRow[H.indexOf('custom_answers')]));

// วันเข้าพักที่ชีตเก็บเป็นวันที่ ต้องส่งออกเป็นวันที่อย่างเดียว
const rs = sheet('responses');
const ciCol = RESPONSE_HEADERS.indexOf('check_in') + 1;
const aRow = rs.rows().findIndex((x) => x[RESPONSE_HEADERS.indexOf('email')] === 'a@example.com') + 1;
rs.getRange(aRow, ciCol).setValue(new Date('2099-03-08T17:00:00Z')); // = 9 มี.ค. 2099 เวลาไทย
r = admin('responses', { id: 'HIA001' });
ok('date cell exported as yyyy-MM-dd', r.rows[0][r.headers.indexOf('check_in')] === '2099-03-09', r.rows[0][r.headers.indexOf('check_in')]);

// ---------- ผู้ดูแลแก้ไขข้อมูลผู้ตอบ
const base = { prefix: 'นาย', first_name: 'แก้', last_name: 'ไขแล้ว', position: 'นักวิชาการ', unit: 'หน่วยใหม่', province: 'ขอนแก่น', phone: '0899999999' };
r = admin('saveMeeting', { meeting: Object.assign({}, ws, { attend_mode: 'hybrid', name: 'แก้ไขผู้ตอบ', capacity: '1', custom_questions: [{ q: 'คำถาม A', required: true }] }) });
const eid = r.id;
const pp = Object.assign({}, person, { meeting_id: eid, custom_answers: ['ตอบ'] });
ok('edit: reg on-site', post(Object.assign({}, pp, { email: 'e1@example.com', attendance: 'On-site' })).ok);
ok('edit: reg online', post(Object.assign({}, pp, { email: 'e2@example.com', attendance: 'Online' })).ok);
r = admin('updateResponse', { id: eid, email: 'e2@example.com', values: Object.assign({}, base, { attendance: 'On-site' }) });
ok('edit: seat cap enforced on switch to On-site', !r.ok && /เต็ม/.test(r.error), JSON.stringify(r));
r = admin('updateResponse', { id: eid, email: 'E1@example.com', values: Object.assign({}, base, { attendance: 'ไม่เข้าร่วม', absence_note: 'ติดราชการ' }) });
ok('edit: change to absent', r.ok, JSON.stringify(r));
let er = admin('responses', { id: eid });
const row1 = er.rows.find((x) => x[er.headers.indexOf('email')] === 'e1@example.com');
const col = (row, h) => row[er.headers.indexOf(h)];
ok('edit: fields updated, lodging cleared, email unchanged',
  col(row1, 'attendance') === 'ไม่เข้าร่วม' && col(row1, 'last_name') === 'ไขแล้ว' && col(row1, 'need_lodging') === '' &&
  col(row1, 'absence_note') === 'ติดราชการ' && col(row1, 'phone') === "'0899999999", JSON.stringify(row1));
r = admin('updateResponse', { id: eid, email: 'e2@example.com', values: Object.assign({}, base, { attendance: 'On-site', food: 'มังสวิรัติ', need_lodging: 'ต้องการ', check_in: '2099-03-09', check_out: '2099-03-12', room_type: 'พักเดี่ยว', custom_answers: ['ใหม่'] }) });
ok('edit: switch to On-site after seat freed', r.ok, JSON.stringify(r));
er = admin('responses', { id: eid });
const row2 = er.rows.find((x) => x[er.headers.indexOf('email')] === 'e2@example.com');
ok('edit: food, room, answers saved', col(row2, 'food') === 'มังสวิรัติ' && col(row2, 'room_type') === 'พักเดี่ยว' && /ใหม่/.test(col(row2, 'custom_answers')), JSON.stringify(row2));
ok('edit: bad phone rejected', !admin('updateResponse', { id: eid, email: 'e2@example.com', values: Object.assign({}, base, { attendance: 'Online', phone: '123' }) }).ok);
ok('edit: bad dates rejected', !admin('updateResponse', { id: eid, email: 'e2@example.com', values: Object.assign({}, base, { attendance: 'On-site', need_lodging: 'ต้องการ', check_in: '2099-03-12', check_out: '2099-03-10' }) }).ok);
ok('edit: missing response', !admin('updateResponse', { id: eid, email: 'zz@example.com', values: base }).ok);
ok('edit: needs admin', admin('updateResponse', { id_token: 'tok-stranger', id: eid, email: 'e2@example.com', values: base }).auth === false);
ok('edit: does not send email', mails.filter((m) => m.to === 'e2@example.com').length === 1);

// ---------- ไม่เข้าร่วม / ลบ
r = admin('setAbsent', { id: eid, email: 'e2@example.com' });
er = admin('responses', { id: eid });
ok('setAbsent works', r.ok && col(er.rows.find((x) => x[er.headers.indexOf('email')] === 'e2@example.com'), 'attendance') === 'ไม่เข้าร่วม');
r = admin('deleteResponse', { id: eid, email: 'e2@example.com' });
ok('deleteResponse works', r.ok && admin('responses', { id: eid }).rows.length === 1);

// ---------- ตั้งค่า
r = admin('saveConfig', { values: { pdpa_retention_years: '5', admin_emails: 'owner@ku.th, second@ku.th', register_fixed_people: 'นาย ก ข\nผู้อำนวยการ\n\nนาง ค ง\nหัวหน้า' } });
ok('saveConfig keeps multiline fixed people', r.ok && admin('overview').config.register_fixed_people.split('\n').length === 5, JSON.stringify(r));
ok('second admin can log in', admin('login', { id_token: 'tok-second' }).ok);
// รายชื่อเจ้าหน้าที่ยาวเกิน 1,500 ตัวอักษร (เคยถูกตัดท้ายทิ้งตอนบันทึก)
const longList = Array.from({ length: 60 }, (_, i) => (i % 10 === 0 ? '[กลุ่มที่ ' + i + ']\n' : '') +
  'นางสาวทดสอบ' + i + ' นามสกุลยาวพอสมควร' + i + '\nนักวิชาการสาธารณสุขชำนาญการพิเศษ (พนักงานราชการ)').join('\n\n');
r = admin('saveConfig', { values: { pdpa_retention_years: '5', admin_emails: 'owner@ku.th, second@ku.th', register_fixed_people: longList } });
ok('saveConfig keeps long staff list (> 1500 chars) whole', r.ok && longList.length > 3000 && admin('overview').config.register_fixed_people === longList, longList.length);
ok('saveConfig rejects staff list over limit', !admin('saveConfig', { values: { pdpa_retention_years: '5', register_fixed_people: 'x'.repeat(40001) } }).ok);
ok('cannot remove own email', !admin('saveConfig', { values: { pdpa_retention_years: '5', admin_emails: 'second@ku.th' } }).ok);

process.stdout.write('\n' + passes + ' passed, ' + fails + ' failed\n');
process.exit(fails ? 1 : 0);
