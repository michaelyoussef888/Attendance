'use strict';
// Data lives on the phone (localStorage) and is pushed to the Google Sheet whenever there is internet.
const STORE = 'attendance-v1';
const APP_VERSION = '19';
const AR = ['يناير','فبراير','مارس','أبريل','مايو','يونيو','يوليو','أغسطس','سبتمبر','أكتوبر','نوفمبر','ديسمبر'];
const $ = id => document.getElementById(id);

let S = load();
let cur = null;
let syncing = false;

function load() {
  const base = () => ({ key: '', sheet: '', names: [], dates: [], days: {}, birthdays: {}, hist: {}, seenBday: {}, newKids: [] });
  try { return Object.assign(base(), JSON.parse(localStorage.getItem(STORE) || '{}')); }
  catch (e) { return base(); }
}
// a random id for this phone: servant codes get tied to it
if (!S.dev) { S.dev = 'd' + Math.random().toString(36).slice(2, 10) + Date.now().toString(36); try { localStorage.setItem(STORE, JSON.stringify(S)); } catch (e) {} }
// drop records saved by the first version (dates without a year)
Object.keys(S.days).forEach(k => { if (!/^\d{4}-\d{2}-\d{2}$/.test(k)) delete S.days[k]; });
function save() { try { localStorage.setItem(STORE, JSON.stringify(S)); } catch (e) {} }
function day(d) { return S.days[d] || (S.days[d] = { present: [], unmarked: [], dirty: false, rev: 0 }); }

/* ---------- dates: sheet gives 'yyyy-MM-dd' ---------- */
function fullDate(iso) { const [y, m, d] = iso.split('-').map(Number); return new Date(y, m - 1, d); }
function label(iso) { const [y, m, d] = iso.split('-').map(Number); return 'الجمعة ' + d + ' ' + AR[m - 1] + ' ' + y; }

/* ---------- server ---------- */
function configured() { return typeof SCRIPT_URL === 'string' && /^https:\/\/script\.google\.com\//.test(SCRIPT_URL); }

async function fetchInfo(key) {
  const r = await fetch(SCRIPT_URL + '?action=info&key=' + encodeURIComponent(key) + '&dev=' + encodeURIComponent(S.dev), { cache: 'no-store' });
  const j = await r.json();
  if (!j.ok) throw new Error(j.error || 'error');
  return j;
}

async function sync() {
  if (syncing || !configured() || !S.key || isStaff()) return;
  const dirty = Object.keys(S.days).filter(d => S.days[d].dirty);
  const kids = S.newKids.filter(k => k.sheet === S.sheet);
  if (!dirty.length && !kids.length) { status(); return; }
  if (!navigator.onLine) { status(); return; }
  syncing = true; status('sending');
  const revs = {};
  const records = dirty.map(d => { revs[d] = S.days[d].rev; return { date: d, editedOn: S.days[d].editedOn || null, present: S.days[d].present, absent: S.days[d].unmarked }; });
  try {
    const r = await fetch(SCRIPT_URL, { method: 'POST', body: JSON.stringify({ key: S.key, dev: S.dev, kids, records }) });
    const j = await r.json();
    if (!j.ok) throw new Error(j.error || 'error');
    const missing = [], refused = [];
    const added = [], dup = [];
    (j.kids || []).forEach(res => {
      const k = S.newKids.find(x => x.id === res.id);
      if (!k) return;
      if (res.ok) { added.push(k.name); S.newKids.splice(S.newKids.indexOf(k), 1); }
      // already in the sheet under (almost) the same name: keep the sheet's spelling
      else if (res.error === 'name-exists' || res.error === 'bad-name') {
        dup.push(k.name); S.newKids.splice(S.newKids.indexOf(k), 1);
        if (res.name && res.name !== k.name) Object.values(S.days).forEach(dd => ['present', 'unmarked'].forEach(f => {
          const i = dd[f].indexOf(k.name); if (i >= 0) { dd[f][i] = res.name; dd.dirty = true; dd.rev++; }
        }));
      }
    });
    (j.results || []).forEach(res => {
      const dd = S.days[res.date];
      if (!dd) return;
      if (res.ok && dd.rev === revs[res.date]) { dd.dirty = false; dd.sentAt = Date.now(); }
      // the sheet refused a change to a Friday that's over: drop it so it doesn't wait forever
      if (res.error === 'locked') { dd.dirty = false; dd.present = []; dd.unmarked = []; refused.push(label(res.date)); }
      if (res.missing && res.missing.length) missing.push(...res.missing);
    });
    save();
    lastSyncDone = Date.now();
    status(refused.length ? 'refused:' + refused.join('، ') : dup.length ? 'dup:' + dup.join('، ')
      : missing.length ? 'missing:' + missing.join('، ') : added.length ? 'added:' + added.join('، ') : null);
    setTimeout(refreshInfo, 500);
  } catch (e) {
    status('fail');
  } finally {
    syncing = false;
  }
}

function status(kind) {
  const el = $('status'), t = $('statusText');
  const pending = Object.keys(S.days).filter(d => S.days[d].dirty).length + S.newKids.length;
  let cls = 'ok', msg;
  if (!configured()) { cls = 'err'; msg = 'لينك الشيت مش متظبط في config.js'; }
  else if (kind === 'fail-switch') { cls = 'err'; msg = 'فيه حضور أو طفل جديد لسه ماتبعتش. افتح النت وابعته الأول، وبعدين غيّر الفصل'; }
  else if (kind === 'fail-pull') { cls = 'err'; msg = 'ماقدرش يجيب آخر حضور من الشيت. اتأكد من النت'; }
  else if (kind === 'locked') { cls = 'lock'; msg = '🔒 الجمعة دي عدّى عليها أسبوع واتقفلت. التعديل من الشيت بس'; }
  else if (kind && kind.startsWith('refused:')) { cls = 'err'; msg = 'الشيت رفض التعديل لأن الجمعة اتقفلت: ' + kind.slice(8); }
  else if (kind === 'sending') { cls = 'wait'; msg = 'بيبعت للشيت…'; }
  else if (kind && kind.startsWith('dup:')) { cls = 'err'; msg = 'الاسم ده موجود في الشيت قبل كده، فماتضافش تاني: ' + kind.slice(4); }
  else if (kind && kind.startsWith('added:')) { msg = 'اتضاف في الشيت ✓: ' + kind.slice(6); }
  else if (kind && kind.startsWith('missing:')) { cls = 'err'; msg = 'أسماء مش موجودة في الشيت: ' + kind.slice(8); }
  else if (kind === 'fail' && pending) { cls = 'err'; msg = 'ماقدرش يبعت. الحضور محفوظ على الموبايل وهيتبعت تاني لوحده'; }
  else if (pending) { cls = 'wait'; msg = navigator.onLine ? 'محفوظ على الموبايل، هيتبعت حالاً' : 'محفوظ على الموبايل — هيتبعت للشيت أول ما يبقى فيه نت'; }
  else {
    const d = cur && S.days[cur];
    msg = d && d.sentAt ? 'اتبعت للشيت ✓' : 'جاهز';
    if (cur && isLocked(cur)) { cls = 'lock'; msg = '🔒 الجمعة دي اتقفلت · للعرض بس'; }
    else if (cur) {
      const t = new Date(); t.setHours(0, 0, 0, 0);
      if (fullDate(cur) < t) { const l = lockDay(cur); l.setDate(l.getDate() - 1); msg += ' · مفتوحة للتعديل لحد ' + dayName(l); }
    }
    if (S.lastPull) { const t = new Date(S.lastPull); msg += ' · آخر تحديث ' + t.getHours() + ':' + String(t.getMinutes()).padStart(2, '0'); }
  }
  el.className = 'status ' + cls; t.textContent = msg;
  $('syncBtn').hidden = !pending;
  $('bar').hidden = $('main').hidden;
  editUI();
}

/* ---------- UI ---------- */
let rows = [];
function render() {
  $('setup').hidden = true; $('staff').hidden = true; $('main').hidden = false;
  $('title').textContent = 'حضور ' + (S.sheet || 'الفصل').replace(/^غ\s+/, '');
  document.title = $('title').textContent;
  const sel = $('date'); sel.innerHTML = '';
  S.dates.forEach(md => { const o = document.createElement('option'); o.value = md; o.textContent = label(md); sel.appendChild(o); });
  if (!cur || S.dates.indexOf(cur) < 0) {
    const today = new Date(); today.setHours(0, 0, 0, 0);
    cur = S.dates.find(md => fullDate(md) >= today) || S.dates[S.dates.length - 1];
  }
  sel.value = cur;
  const list = $('list'); list.innerHTML = ''; rows = [];
  if (!S.names.length) { list.innerHTML = '<li class="empty">مافيش أسماء في الشيت</li>'; }
  S.names.forEach((n, i) => {
    const li = document.createElement('li'); li.className = 'row'; li.tabIndex = 0; li.setAttribute('role', 'button');
    li.innerHTML = '<span class="n">' + (i + 1) + '</span><span class="nmw"><span class="nm"></span><span class="tags"></span></span><span class="st">غائب</span>';
    li.querySelector('.nm').textContent = n;
    li.addEventListener('click', () => toggle(n));
    li.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggle(n); } });
    list.appendChild(li); rows.push(li);
  });
  $('tot').textContent = S.names.length;
  paint(); status(); maybeBirthdayPopup();
}

function paint() {
  const f = followUp();
  const bd = new Set(weekBirthdays(cur).map(b => b.name));
  let count = 0;
  rows.forEach((r, i) => {
    const n = S.names[i], on = cur ? isPresent(cur, n) : false;
    if (on) count++;
    r.classList.toggle('on', on);
    r.querySelector('.st').textContent = on ? 'حاضر' : 'غائب';
    r.setAttribute('aria-pressed', on);
    r.classList.toggle('locked', isLocked(cur));
    r.classList.toggle('ro', !isLocked(cur) && !canEdit());
    r.setAttribute('aria-disabled', isLocked(cur) || !canEdit());
    const tags = r.querySelector('.tags'); tags.innerHTML = '';
    if (S.newKids.some(k => k.name === n)) tags.insertAdjacentHTML('beforeend', '<span class="tag new">جديد · لسه ماوصلش للشيت</span>');
    if (bd.has(n)) tags.insertAdjacentHTML('beforeend', '<span class="tag bday">🎂 عيد ميلاد الأسبوع ده</span>');
    const s = f.streak[n] || 0;
    if (s >= ABSENT_ALERT) tags.insertAdjacentHTML('beforeend', '<span class="tag miss">غاب ' + s + ' مرات ورا بعض</span>');
  });
  $('cnt').textContent = count;
  const alerts = f.list.length + weekBirthdays(cur).length;
  $('followBtn').textContent = alerts ? 'متابعة (' + alerts + ')' : 'متابعة';
}

let syncTimer = null;
function isoDay(t) { return t.getFullYear() + '-' + String(t.getMonth() + 1).padStart(2, '0') + '-' + String(t.getDate()).padStart(2, '0'); }
const LOCK_AFTER_DAYS = 7;   // a Friday can be edited for a week, then it's locked (same rule in Code.gs)
function lockDay(date) { const d = fullDate(date); d.setDate(d.getDate() + LOCK_AFTER_DAYS); return d; }
function isLocked(date) { const t = new Date(); t.setHours(0, 0, 0, 0); return !!date && t >= lockDay(date); }
/* ---------- edit button: names are locked until you tap it, and lock again by themselves ---------- */
const EDIT_IDLE_SEC = 120;   // lock again after 2 minutes with no tap on a name
let editUntil = 0;
function canEdit() { return Date.now() < editUntil; }
function lockEdit() { if (editUntil) { editUntil = 0; editUI(); paint(); } }
function editUI() {
  const b = $('editBtn');
  if (!cur || isLocked(cur)) { b.hidden = true; return; }
  b.hidden = false;
  const open = canEdit();
  b.classList.toggle('open', open);
  b.setAttribute('aria-pressed', open);
  if (open) {
    const s = Math.ceil((editUntil - Date.now()) / 1000);
    b.textContent = '🔓 التعديل مفتوح · بيقفل بعد ' + Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0') + ' · دوس تقفله';
  } else b.textContent = '🔒 دوس هنا عشان تعدّل';
}
$('editBtn').addEventListener('click', () => {
  editUntil = canEdit() ? 0 : Date.now() + EDIT_IDLE_SEC * 1000;
  editUI(); paint();
});
setInterval(() => { if (editUntil && !canEdit()) { editUntil = 0; paint(); } editUI(); }, 1000);
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') lockEdit(); });

function toggle(name) {
  if (isLocked(cur)) { status('locked'); return; }
  if (!canEdit()) {                       // a tap by mistake: do nothing, point at the button
    const b = $('editBtn'); b.classList.remove('hint'); void b.offsetWidth; b.classList.add('hint');
    return;
  }
  editUntil = Date.now() + EDIT_IDLE_SEC * 1000;   // every tap gives you 2 more minutes
  const d = day(cur);
  const was = isPresent(cur, name);
  const i = d.present.indexOf(name), j = d.unmarked.indexOf(name);
  if (was) { if (i >= 0) d.present.splice(i, 1); if (j < 0) d.unmarked.push(name); }
  else { if (i < 0) d.present.push(name); if (j >= 0) d.unmarked.splice(j, 1); }
  d.dirty = true; d.rev++; d.editedOn = isoDay(new Date());
  save(); paint(); status();
  clearTimeout(syncTimer); syncTimer = setTimeout(sync, 2500);
}

function norm(t) { return t.replace(/[أإآ]/g, 'ا').replace(/ى/g, 'ي').replace(/ة/g, 'ه').replace(/ڤ/g, 'ف').replace(/چ/g, 'ج'); }
$('q').addEventListener('input', () => {
  const q = norm($('q').value.trim());
  rows.forEach((r, i) => { r.hidden = !!q && !norm(S.names[i]).includes(q); });
});
$('date').addEventListener('change', () => { cur = $('date').value; editUntil = 0; paint(); status(); maybeBirthdayPopup(); });
$('syncBtn').addEventListener('click', sync);

/* ---------- setup ---------- */
async function setup(key) {
  $('setupErr').textContent = '';
  if (!configured()) { $('setupErr').textContent = 'لينك الشيت مش متظبط في config.js'; return; }
  if (!key) { $('setupErr').textContent = 'اكتب كود الخدمة الأول'; return; }
  $('setupBtn').disabled = true; $('setupBtn').textContent = 'بيحمّل الأسماء…';
  try {
    const info = await fetchInfo(key);
    if (info.role === 'servant' || info.role === 'admin') {          // servants' follow-up
      S.key = key; S.role = info.role; S.staff = { data: null, q: {} }; save();
      Staff.start(info); return;
    }
    if (info.sheet !== S.sheet) { S.days = {}; S.newKids = []; cur = null; } // new class on this phone: start clean
    S.key = key; S.role = 'class'; keepInfo(info); save();
    render();
  } catch (e) {
    $('setupErr').textContent = e.message === 'bad-key'
      ? 'الكود غلط. الموبايل بعت: ' + (key || '(فاضي)') + ' — قارنه بالكود'
      : ['other-device', 'too-many', 'servant-not-found'].indexOf(e.message) >= 0 ? Staff.errText(e.message)
      : 'محتاج نت أول مرة. اتأكد إن فيه نت وجرّب تاني (' + e.message + ')';
  } finally {
    $('setupBtn').disabled = false; $('setupBtn').textContent = 'ابدأ';
  }
}
$('switchBtn').addEventListener('click', () => {
  const pending = Object.keys(S.days).filter(d => S.days[d].dirty).length + S.newKids.length;
  if (pending) { status('fail-switch'); return; }
  S.key = ''; save();
  $('keyIn').value = ''; $('main').hidden = true; $('bar').hidden = true; $('setup').hidden = false; $('keyIn').focus();
});
// Same code however the phone typed it: no case, no spaces, Arabic/Persian digits → 0-9, any dash → -
function cleanKey(k) {
  return String(k || '').toLowerCase()
    .replace(/[\u0660-\u0669]/g, c => String(c.charCodeAt(0) - 0x0660))
    .replace(/[\u06F0-\u06F9]/g, c => String(c.charCodeAt(0) - 0x06F0))
    .replace(/[\u2010-\u2015\u2212\u0640]/g, '-')
    .replace(/[\s\u200e\u200f\u061c]/g, '');
}
$('setupBtn').addEventListener('click', () => setup(cleanKey($('keyIn').value)));
$('keyIn').addEventListener('input', () => { $('setupErr').textContent = ''; });
$('keyIn').addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); setup(cleanKey($('keyIn').value)); } });
$('ver').textContent = 'إصدار ' + APP_VERSION;

let pulling = false, lastSyncDone = 0;
function isStaff() { return S.role === 'servant' || S.role === 'admin'; }
async function refreshInfo(manual) {
  if (isStaff()) return;
  if (pulling || syncing || !navigator.onLine || !configured() || !S.key) { if (manual) status(); return; }
  pulling = true;
  const started = Date.now();
  if (manual) { $('refreshBtn').textContent = 'بيحدّث…'; }
  try {
    const info = await fetchInfo(S.key);
    // a send finished while this was loading: this copy may miss it, so ask again
    if (lastSyncDone > started) { pulling = false; return refreshInfo(manual); }
    S.lastPull = Date.now();
    const changed = JSON.stringify(info.names) !== JSON.stringify(S.names) || JSON.stringify(info.dates) !== JSON.stringify(S.dates);
    keepInfo(info);
    // days already in the sheet: the sheet is now the truth, drop local copies
    Object.keys(S.days).forEach(d => { const dd = S.days[d]; if (!dd.dirty) { dd.present = []; dd.unmarked = []; } });
    save();
    if (changed) render(); else { paint(); status(); maybeBirthdayPopup(); }
  } catch (e) {
    if (manual) status('fail-pull');
  } finally {
    pulling = false;
    $('refreshBtn').textContent = 'تحديث';
  }
}
$('refreshBtn').addEventListener('click', () => { sync(); refreshInfo(true); });

function keepInfo(info) {
  S.sheet = info.sheet; S.names = info.names; S.dates = info.dates;
  S.birthdays = info.birthdays || {}; S.hist = info.hist || {};
  // children added on this phone that haven't reached the sheet yet stay at the end of the list
  S.newKids.forEach(k => {
    if (k.sheet !== S.sheet || S.names.some(n => norm(n) === norm(k.name))) return;
    S.names.push(k.name);
    if (k.birthday && !S.birthdays[k.name]) S.birthdays[k.name] = k.birthday;
  });
}

/* ---------- a new child: a form, then the name joins the list at once (offline too) ---------- */
function digits(t) {
  return String(t || '').replace(/[\u0660-\u0669]/g, c => String(c.charCodeAt(0) - 0x0660))
    .replace(/[\u06F0-\u06F9]/g, c => String(c.charCodeAt(0) - 0x06F0)).replace(/[^\d+]/g, '');
}
function openAddKid() {
  $('kidForm').reset(); $('kidErr').textContent = '';
  $('kidForm').querySelectorAll('.bad').forEach(x => x.classList.remove('bad'));
  $('kidTitle').textContent = 'طفل جديد · ' + (S.sheet || '').replace(/^غ\s+/, '');
  $('kBday').max = isoDay(new Date());
  $('kidPop').hidden = false; $('kName').focus();
}
function saveKid(e) {
  e.preventDefault();
  const f = id => $(id).value.trim();
  const bad = [], msgs = [];
  const name = f('kName').replace(/\s+/g, ' ');
  if (name.split(' ').length < 2) { bad.push('kName'); msgs.push('اكتب الاسم ثلاثي (اسمين على الأقل)'); }
  else if (S.names.some(n => norm(n) === norm(name))) { bad.push('kName'); msgs.push('الاسم ده موجود في الفصل بالفعل'); }
  const bday = f('kBday');
  const age = bday ? (Date.now() - fullDate(bday)) / 31557600000 : -1;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(bday)) { bad.push('kBday'); msgs.push('اختار تاريخ الميلاد'); }
  else if (age < 2 || age > 14) { bad.push('kBday'); msgs.push('راجع سنة الميلاد (عمر الطفل ' + Math.floor(age) + ' سنين)'); }
  const p1 = digits(f('kPh1')), p2 = digits(f('kPh2'));
  const okPhone = p => /^(01\d{9}|\+?\d{8,15})$/.test(p);
  if (!p1 && !p2) { bad.push('kPh1'); msgs.push('اكتب رقم تليفون واحد على الأقل'); }
  if (p1 && !okPhone(p1)) { bad.push('kPh1'); msgs.push('رقم التليفون الأول مش مظبوط (11 رقم يبدأ بـ 01)'); }
  if (p2 && !okPhone(p2)) { bad.push('kPh2'); msgs.push('رقم التليفون التاني مش مظبوط'); }
  if (f('kAddr').length < 5) { bad.push('kAddr'); msgs.push('اكتب العنوان'); }
  $('kidForm').querySelectorAll('.bad').forEach(x => x.classList.remove('bad'));
  bad.forEach(id => $(id).classList.add('bad'));
  if (msgs.length) { $('kidErr').textContent = msgs.join(' · '); $(bad[0]).focus(); return; }
  const phones = [];
  if (p1) phones.push({ num: p1, rel: $('kRel1').value });
  if (p2) phones.push({ num: p2, rel: $('kRel2').value });
  const kid = { id: 'k' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6), sheet: S.sheet, name, birthday: bday,
    phones, address: f('kAddr'), visitor: f('kVisit'), notes: f('kNotes') };
  S.newKids.push(kid);
  S.names.push(name); S.birthdays[name] = bday;
  save(); $('kidPop').hidden = true;
  render(); status();
  const li = rows[rows.length - 1]; if (li) li.scrollIntoView({ block: 'center' });
  clearTimeout(syncTimer); syncTimer = setTimeout(sync, 500);
}
$('addKidBtn').addEventListener('click', openAddKid);
$('kidClose').addEventListener('click', () => { $('kidPop').hidden = true; });
$('kidForm').addEventListener('submit', saveKid);

/* ---------- attendance as the app sees it: sheet history + this phone's changes ---------- */
const ABSENT_ALERT = 3;          // alert after this many Fridays absent in a row
function isPresent(date, name) {
  const d = S.days[date];
  if (d && d.present.indexOf(name) >= 0) return true;
  if (d && d.unmarked.indexOf(name) >= 0) return false;
  const h = S.hist[name], k = S.dates.indexOf(date);
  return !!(h && k >= 0 && h[k] === 'p');
}
function heldService(date) { return S.names.some(n => isPresent(date, n)); }   // nobody present = no service (holiday)

// Counts Fridays missed IN A ROW since the child last came. Coming once resets it to 0.
function followUp() {
  const today = new Date(); today.setHours(0, 0, 0, 0);
  const past = S.dates.filter(d => fullDate(d) < today && heldService(d));   // finished Fridays with a service
  const todayIso = S.dates.find(d => fullDate(d).getTime() === today.getTime());
  const streak = {}, lastSeen = {};
  S.names.forEach(n => {
    // came today → reset straight away (not coming yet today doesn't count: the service may still be on)
    if (todayIso && isPresent(todayIso, n)) { streak[n] = 0; lastSeen[n] = todayIso; return; }
    let s = 0, seen = null;
    for (let k = past.length - 1; k >= 0; k--) {
      if (isPresent(past[k], n)) { seen = past[k]; break; }
      s++;
    }
    streak[n] = s; lastSeen[n] = seen;
  });
  const list = S.names.filter(n => streak[n] >= ABSENT_ALERT).sort((a, b) => streak[b] - streak[a]);
  return { streak, lastSeen, list };
}

/* ---------- birthdays ---------- */
function bdayIn(name, from, to) {         // birthday occurrence between two dates, or null
  const b = S.birthdays[name]; if (!b) return null;
  const [by, bm, bd] = b.split('-').map(Number);
  for (let y = from.getFullYear(); y <= to.getFullYear(); y++) {
    let d = new Date(y, bm - 1, bd);
    if (d.getMonth() !== bm - 1) d = new Date(y, bm - 1, 28);       // 29 Feb in a normal year
    if (d >= from && d <= to) return { name, date: d, age: y - by };
  }
  return null;
}
function weekBirthdays(date) {            // the 7 days ending on that Friday: celebrate them at this service
  if (!date) return [];
  const fri = fullDate(date), sat = new Date(fri); sat.setDate(fri.getDate() - 6);
  return S.names.map(n => bdayIn(n, sat, fri)).filter(Boolean).sort((a, b) => a.date - b.date);
}
function upcomingBirthdays(days) {
  const from = new Date(); from.setHours(0, 0, 0, 0);
  const to = new Date(from); to.setDate(from.getDate() + days);
  return S.names.map(n => bdayIn(n, from, to)).filter(Boolean).sort((a, b) => a.date - b.date);
}
const WD = ['الأحد','الاتنين','التلات','الأربع','الخميس','الجمعة','السبت'];
function dayName(d) { return WD[d.getDay()] + ' ' + d.getDate() + ' ' + AR[d.getMonth()]; }
function bdayLine(b) { return '<li><b></b><span>' + dayName(b.date) + ' · يكمل ' + b.age + ' سنين</span></li>'; }
function fillNames(ul, items) { ul.querySelectorAll('li').forEach((li, i) => { li.querySelector('b').textContent = items[i].name; }); }

function maybeBirthdayPopup() {
  const list = weekBirthdays(cur);
  const key = S.sheet + '|' + cur;
  if (!list.length || S.seenBday[key]) return;
  S.seenBday[key] = true; save();
  const ul = $('bdayList'); ul.innerHTML = list.map(bdayLine).join(''); fillNames(ul, list);
  $('bdayTitle').textContent = list.length === 1 ? 'عيد ميلاد الأسبوع ده' : 'أعياد ميلاد الأسبوع ده (' + list.length + ')';
  $('bdayPop').hidden = false; $('bdayOk').focus();
}

function openFollow() {
  const f = followUp();
  const wk = weekBirthdays(cur), up = upcomingBirthdays(30).filter(b => !wk.some(w => w.name === b.name));
  const sec = [];
  sec.push('<h3>أعياد ميلاد أسبوع ' + label(cur).replace('الجمعة ', '') + '</h3>' +
    (wk.length ? '<ul class="plist" id="fW">' + wk.map(bdayLine).join('') + '</ul>' : '<p class="none">مافيش</p>'));
  sec.push('<h3>أعياد ميلاد الشهر الجاي</h3>' +
    (up.length ? '<ul class="plist" id="fU">' + up.map(bdayLine).join('') + '</ul>' :
      '<p class="none">' + (Object.keys(S.birthdays).length ? 'مافيش' : 'مافيش تواريخ ميلاد في الشيت لسه') + '</p>'));
  sec.push('<h3>محتاجين افتقاد · غابوا ' + ABSENT_ALERT + ' مرات ورا بعض أو أكتر</h3>' +
    (f.list.length ? '<ul class="plist" id="fA">' + f.list.map(n =>
      '<li><b></b><span>غاب ' + f.streak[n] + ' مرات ورا بعض' +
      (f.lastSeen[n] ? ' · آخر حضور ' + label(f.lastSeen[n]).replace('الجمعة ', '') : ' · ماحضرش لسه') + '</span></li>').join('') + '</ul>'
      : '<p class="none">كله تمام</p>'));
  $('followBody').innerHTML = sec.join('');
  if (wk.length) fillNames($('fW'), wk);
  if (up.length) fillNames($('fU'), up);
  if (f.list.length) fillNames($('fA'), f.list.map(n => ({ name: n })));
  $('followPop').hidden = false; $('followClose').focus();
}
$('followBtn').addEventListener('click', openFollow);
$('followClose').addEventListener('click', () => { $('followPop').hidden = true; });
$('bdayOk').addEventListener('click', () => { $('bdayPop').hidden = true; });
document.addEventListener('keydown', e => { if (e.key === 'Escape') { $('bdayPop').hidden = true; $('followPop').hidden = true; $('kidPop').hidden = true; } });

/* ---------- new version: tell the user and reload on one tap ---------- */
function watchForUpdates() {
  if (!('serviceWorker' in navigator)) return;
  let had = !!navigator.serviceWorker.controller;          // false on the very first install: nothing to announce
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (had) $('updBar').hidden = false;                   // a newer sw.js took over; this page still runs the old files
    had = true;
  });
  navigator.serviceWorker.register('sw.js').then(reg => {
    if (!reg) return;
    const check = () => { if (navigator.onLine) reg.update().catch(() => {}); };
    setInterval(check, 30 * 60 * 1000);                   // every 30 minutes while open
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') check(); });
    window.addEventListener('online', check);
  }).catch(() => {});
  $('updBtn').addEventListener('click', () => location.reload());   // saved codes and unsent marks stay on the phone
}

/* ---------- start ---------- */
(function start() {
  const m = location.hash.match(/key=([^&]+)/);
  if (m) { history.replaceState(null, '', location.pathname); if (!S.key) { $('keyIn').value = cleanKey(decodeURIComponent(m[1])); } }
  if (S.key && isStaff() && Staff.start(null)) { /* servants' screen */ }
  else if (S.key && S.names.length) { render(); refreshInfo().then(sync); }
  else { $('setup').hidden = false; if ($('keyIn').value) setup(cleanKey($('keyIn').value)); }
  if (!S.key) { $('main').hidden = true; $('setup').hidden = false; }
  window.addEventListener('online', () => { status(); refreshInfo().then(sync); });
  window.addEventListener('offline', () => status());
  // keep every phone in step with the sheet: on return to the app and every 20 seconds while it's on screen
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') { sync(); refreshInfo(); } });
  window.addEventListener('pageshow', () => refreshInfo());
  setInterval(sync, 30000);
  setInterval(() => { if (document.visibilityState === 'visible') refreshInfo(); }, 20000);
  watchForUpdates();
})();
