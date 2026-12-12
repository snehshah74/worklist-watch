'use strict';
// Radiology worklist watch. A reading room has studies waiting. This shows which open studies are past their target, who is
// carrying the load, and where "STAT" has stopped meaning anything. The clock is the latest time in the file. Targets are
// editable assumptions, not a standard. Every number comes from the export.
const PRIORITIES = { stat: { rank: 0, label: 'STAT', sla: 60 }, urgent: { rank: 1, label: 'Urgent', sla: 240 }, routine: { rank: 2, label: 'Routine', sla: 1440 } };
const DEFAULT_SLA = { stat: 60, urgent: 240, routine: 1440 };
const NIGHT_FROM = 20, NIGHT_TO = 7;
const MIN = 60000;
const mdur = m => m == null ? 'n/a' : m < 60 ? Math.round(m) + ' min' : m < 2880 ? (Math.round(m / 6) / 10) + ' h' : (Math.round(m / 144) / 10) + ' days';
function priOf(t) { t = String(t || '').toLowerCase(); return /stat|emerg|crit|asap|^1$/.test(t) ? 'stat' : /urg|high|expedit|^2$/.test(t) ? 'urgent' : 'routine'; }
function locOf(t) { t = String(t || '').toLowerCase().trim(); return /^ed|emerg|er\b/.test(t) ? 'ED' : /inpat|\bip\b|ward|icu|floor|obs/.test(t) ? 'Inpatient' : /outpat|\bop\b|clinic|amb/.test(t) ? 'Outpatient' : (t ? t.replace(/\b\w/g, c => c.toUpperCase()).slice(0, 24) : 'Unknown'); }
function splitCSV(text) {
  text = String(text || '').replace(/^﻿/, ''); const first = text.split(/\r?\n/)[0] || '';
  const cnt = c => (first.match(new RegExp(c === '\t' ? '\t' : '\\' + c, 'g')) || []).length; const d = [',', '\t', ';', '|'].sort((a, b) => cnt(b) - cnt(a))[0];
  const rows = []; let row = [], cur = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) { if (c === '"') { if (text[i + 1] === '"') { cur += '"'; i++; } else q = false; } else cur += c; }
    else if (c === '"') q = true; else if (c === d) { row.push(cur); cur = ''; }
    else if (c === '\n' || c === '\r') { if (c === '\r' && text[i + 1] === '\n') i++; row.push(cur); cur = ''; if (row.some(x => x.trim() !== '')) rows.push(row); row = []; if (rows.length > 60001) break; }
    else cur += c;
  }
  row.push(cur); if (row.some(x => x.trim() !== '')) rows.push(row); return rows;
}
// Returns minutes since 1970 treating the time as written (no time zone), or null.
function parseTime(v) {
  v = String(v == null ? '' : v).trim(); if (!v) return null; let y, mo, d, h = 0, mi = 0, a, pm = null;
  if ((a = v.match(/^(\d{4})-(\d{1,2})-(\d{1,2})(?:[T\s]+(\d{1,2}):(\d{2}))?/))) { y = +a[1]; mo = +a[2]; d = +a[3]; h = +(a[4] || 0); mi = +(a[5] || 0); }
  else if ((a = v.match(/^(\d{1,2})[\/\-.](\d{1,2})[\/\-.](\d{4}|\d{2})(?:[T,\s]+(\d{1,2}):(\d{2}))?/))) { mo = +a[1]; d = +a[2]; y = +a[3]; if (y < 100) y += 2000; h = +(a[4] || 0); mi = +(a[5] || 0); }
  else return null;
  if (/pm\b/i.test(v)) pm = true; else if (/am\b/i.test(v)) pm = false; if (pm === true && h < 12) h += 12; if (pm === false && h === 12) h = 0;
  const t = Date.UTC(y, mo - 1, d, h, mi), x = new Date(t); if (x.getUTCFullYear() !== y || x.getUTCMonth() !== mo - 1 || x.getUTCDate() !== d || h > 23 || mi > 59) return null; return t / MIN;
}
const tstr = m => { const x = new Date(m * MIN); return x.toISOString().slice(0, 16).replace('T', ' '); };
const SYN = { id: ['accession', 'accessionnumber', 'accessionno', 'studyid', 'study', 'examid', 'orderid', 'id', 'accessionnum'], mod: ['modality', 'mod', 'examtype', 'type'], pri: ['priority', 'urgency', 'prio', 'orderpriority', 'readpriority'], exam: ['exam', 'examname', 'procedure', 'description', 'studydescription', 'bodypart', 'examdescription'], ordered: ['ordered', 'ordertime', 'orderedat', 'received', 'receivedtime', 'receivedat', 'completed', 'examcompleted', 'examcompletetime', 'scantime', 'studytime', 'arrived', 'created'], read: ['read', 'readtime', 'finalized', 'finalizedtime', 'finaltime', 'reported', 'reporttime', 'signed', 'signedtime', 'finaldate', 'readat', 'finalizedat', 'signedat'], rad: ['radiologist', 'reader', 'readingradiologist', 'assignedto', 'assigned', 'physician', 'rad', 'readby', 'owner'], loc: ['location', 'patientclass', 'patienttype', 'setting', 'department', 'source', 'class'] };
const LOOSE = { id: ['accession'], mod: ['modality'], pri: ['priority', 'urgen'], exam: ['exam', 'procedure'], ordered: ['order', 'received', 'complete'], read: ['final', 'signed', 'read'], rad: ['radiolog', 'reader'], loc: ['location', 'patientclass'] };
function mapColumns(header) {
  const keys = header.map(h => String(h).toLowerCase().replace(/[^a-z0-9]/g, '')), used = new Set(), c = {};
  Object.keys(SYN).forEach(f => { const i = keys.findIndex((k, j) => !used.has(j) && SYN[f].includes(k)); if (i >= 0) { c[f] = i; used.add(i); } });
  Object.keys(LOOSE).forEach(f => { if (c[f] != null) return; const i = keys.findIndex((k, j) => !used.has(j) && k && LOOSE[f].some(w => k.includes(w))); if (i >= 0) { c[f] = i; used.add(i); } });
  return c;
}
function parseStudies(csv) {
  const rows = splitCSV(csv); if (rows.length < 2) return { error: 'The file needs a header row and at least one study.' };
  const header = rows[0].map(h => h.trim()), c = mapColumns(header), miss = [['id', 'an accession or study ID column'], ['ordered', 'an ordered or received time column']].filter(x => c[x[0]] == null).map(x => x[1]);
  if (miss.length) return { error: 'Missing ' + miss.join(' and ') + '. Found: ' + header.filter(Boolean).slice(0, 14).join(', ') + '.' };
  const out = [], seen = new Set(); let skipped = 0, badTime = 0;
  rows.slice(1, 50001).forEach(r => {
    const g = f => c[f] == null ? '' : String(r[c[f]] == null ? '' : r[c[f]]).trim(), id = g('id'), o = parseTime(g('ordered'));
    if (!id) { skipped++; return; } if (o == null) { badTime++; skipped++; return; } if (seen.has(id)) { skipped++; return; } seen.add(id);
    let rd = parseTime(g('read')); if (rd != null && rd < o) rd = null;
    out.push({ id, mod: g('mod').toUpperCase().slice(0, 12) || '?', pri: priOf(g('pri')), exam: g('exam').slice(0, 60), ordered: o, read: rd, rad: g('rad').slice(0, 40), loc: locOf(g('loc')) });
  });
  if (!out.length) return { error: 'No studies could be read. Times should look like 2026-12-11 14:05 or 12/11/2026 2:05 PM.' };
  const mapping = {}; Object.keys(c).forEach(f => { mapping[f] = header[c[f]]; });
  return { studies: out, skipped, badTime, mapping, labels: { id: 'study ID', mod: 'modality', pri: 'priority', exam: 'exam', ordered: 'ordered time', read: 'read time', rad: 'radiologist', loc: 'location' } };
}
function pct(a, p) { if (!a.length) return null; const s = a.slice().sort((x, y) => x - y), i = (s.length - 1) * p, lo = Math.floor(i), hi = Math.ceil(i); return s[lo] + (s[hi] - s[lo]) * (i - lo); }
const isNight = m => { const h = new Date(m * MIN).getUTCHours(); return h >= NIGHT_FROM || h < NIGHT_TO; };
function analyze(studies, sla) {
  sla = Object.assign({}, DEFAULT_SLA, sla || {}); let asOf = 0; studies.forEach(s => { asOf = Math.max(asOf, s.ordered, s.read || 0); });
  const open = [], done = [];
  studies.forEach(s => (s.read != null ? done : open).push(s));
  const queue = open.map(s => { const w = asOf - s.ordered, t = sla[s.pri], over = Math.max(0, w - t); return { id: s.id, mod: s.mod, pri: s.pri, priLabel: PRIORITIES[s.pri].label, exam: s.exam, loc: s.loc, rad: s.rad, ordered: s.ordered, waiting: Math.round(w), target: t, over: Math.round(over), late: w > t, ratio: Math.round(w / t * 100) / 100 }; })
    .sort((a, b) => (b.late - a.late) || PRIORITIES[a.pri].rank - PRIORITIES[b.pri].rank || b.over - a.over || b.waiting - a.waiting || a.id.localeCompare(b.id));
  const byPri = {}; Object.keys(PRIORITIES).forEach(k => {
    const t = done.filter(s => s.pri === k).map(s => s.read - s.ordered), op = queue.filter(q => q.pri === k);
    byPri[k] = { label: PRIORITIES[k].label, target: sla[k], read: t.length, p50: pct(t, .5), p90: pct(t, .9), within: t.length ? Math.round(t.filter(x => x <= sla[k]).length / t.length * 100) : null, open: op.length, late: op.filter(q => q.late).length };
  });
  const locs = {}; studies.forEach(s => { const l = (locs[s.loc] = locs[s.loc] || { n: 0, stat: 0 }); l.n++; if (s.pri === 'stat') l.stat++; });
  const where = Object.keys(locs).map(k => ({ loc: k, n: locs[k].n, stat: locs[k].stat, share: Math.round(locs[k].stat / locs[k].n * 100) })).sort((a, b) => b.n - a.n);
  const rads = {}; studies.forEach(s => { if (!s.rad) return; const r = (rads[s.rad] = rads[s.rad] || { name: s.rad, read: 0, open: 0 }); if (s.read != null) r.read++; else r.open++; });
  const radList = Object.keys(rads).map(k => rads[k]).sort((a, b) => b.read - a.read || a.name.localeCompare(b.name)), tr = radList.reduce((s, r) => s + r.read, 0);
  radList.forEach(r => { r.share = tr ? Math.round(r.read / tr * 100) : 0; r.even = radList.length ? Math.round(100 / radList.length) : 0; });
  const nightT = done.filter(s => isNight(s.ordered)).map(s => (s.read - s.ordered) / (sla[s.pri] || 1)), dayT = done.filter(s => !isNight(s.ordered)).map(s => (s.read - s.ordered) / (sla[s.pri] || 1));
  const unassigned = queue.filter(q => !q.rad).length, late = queue.filter(q => q.late);
  return { asOf, asOfStr: tstr(asOf), sla, total: studies.length, read: done.length, open: queue.length, late: late.length, lateStat: late.filter(q => q.pri === 'stat').length, queue, byPri, where, rads: radList, unassigned,
    night: { n: nightT.length, ratio: nightT.length ? Math.round(pct(nightT, .5) * 100) / 100 : null }, day: { n: dayT.length, ratio: dayT.length ? Math.round(pct(dayT, .5) * 100) / 100 : null } };
}
// Gives open studies with no radiologist to whoever has the fewest open, only among names in the file.
function assign(queue, rads, limit) {
  const names = rads.map(r => r.name); if (names.length < 2) return {}; const load = {}; rads.forEach(r => { load[r.name] = r.open; }); const out = {};
  queue.slice(0, limit).forEach(q => { if (q.rad) { out[q.id] = q.rad; return; } const n = names.slice().sort((a, b) => load[a] - load[b] || a.localeCompare(b))[0]; out[q.id] = n; load[n]++; });
  return out;
}
const why = q => q.priLabel + ' ' + (q.exam || q.mod) + ' from ' + q.loc + ' waiting ' + mdur(q.waiting) + (q.late ? ', ' + mdur(q.over) + ' past its ' + mdur(q.target) + ' target' : ', within its ' + mdur(q.target) + ' target');
function makeSample() {
  const END = parseTime('2026-12-11 07:40'); let s = 20261211; const R = () => { s = (s * 1103515245 + 12345) & 0x7fffffff; return s / 0x7fffffff; }, pick = a => a[Math.floor(R() * a.length)];
  const rads = ['Dr. Alvarez', 'Dr. Brooks', 'Dr. Chen', 'Dr. Dube'], exams = { CT: ['CT head w/o contrast', 'CT abdomen pelvis', 'CT chest PE'], XR: ['XR chest 1 view', 'XR ankle', 'XR abdomen'], MR: ['MRI brain', 'MRI lumbar spine'], US: ['US abdomen', 'US renal'] };
  const rows = [['Accession', 'Modality', 'Priority', 'Exam', 'Ordered', 'Finalized', 'Radiologist', 'Patient class']];
  for (let i = 0; i < 140; i++) {
    const ord = END - Math.floor(R() * 36 * 60), loc = R() < .35 ? 'ED' : R() < .55 ? 'Inpatient' : 'Outpatient', mod = pick(['CT', 'CT', 'XR', 'XR', 'MR', 'US']);
    const pri = loc === 'ED' ? (R() < .6 ? 'STAT' : R() < .5 ? 'Urgent' : 'Routine') : loc === 'Inpatient' ? (R() < .3 ? 'STAT' : R() < .4 ? 'Urgent' : 'Routine') : (R() < .04 ? 'STAT' : R() < .1 ? 'Urgent' : 'Routine');
    const night = isNight(ord), base = pri === 'STAT' ? 35 : pri === 'Urgent' ? 150 : 700, tat = Math.round(base * (0.4 + R() * 1.2) * (night ? 1.6 : 1) * (loc === 'ED' && pri === 'STAT' && R() < .12 ? 3 : 1));
    const stuck = pri !== 'Routine' && ord < END - 70 && ord > END - 600 && R() < .3, rd = ord + tat, rad = R() < .5 ? 'Dr. Brooks' : pick(rads), done = rd <= END - 5 && !stuck;
    rows.push(['ACC' + (880100 + i), mod, pri, pick(exams[mod]), tstr(ord), done ? tstr(rd) : '', done || R() < .6 ? rad : '', loc]);
  }
  return rows.map(r => r.map(x => /[",\n]/.test(String(x)) ? '"' + String(x).replace(/"/g, '""') + '"' : x).join(',')).join('\n') + '\n';
}
function prepare(body) {
  body = body || {}; let st = body.studies, sla = body.sla || {};
  if (!Array.isArray(st) || !st.length) st = parseStudies(makeSample()).studies;
  if (st.length > 50000) return { error: 'More than 50,000 studies.' };
  st = st.map(s => ({ id: String(s.id || '').slice(0, 40), mod: String(s.mod || '?').slice(0, 12), pri: PRIORITIES[s.pri] ? s.pri : priOf(s.pri), exam: String(s.exam || '').slice(0, 60), ordered: Number.isFinite(+s.ordered) && s.ordered !== null ? +s.ordered : null, read: s.read == null || !Number.isFinite(+s.read) ? null : +s.read, rad: String(s.rad || '').slice(0, 40), loc: String(s.loc || 'Unknown').slice(0, 24) })).filter(s => s.id && s.ordered != null);
  if (!st.length) return { error: 'No valid studies in that request.' };
  const cl = {}; Object.keys(DEFAULT_SLA).forEach(k => { const v = +sla[k]; cl[k] = v >= 5 && v <= 20160 ? Math.round(v) : DEFAULT_SLA[k]; });
  return { ctx: { studies: st, sla: cl, rules: analyze(st, cl) } };
}
module.exports = { PRIORITIES, DEFAULT_SLA, NIGHT_FROM, NIGHT_TO, mdur, tstr, parseTime, splitCSV, mapColumns, parseStudies, analyze, assign, why, makeSample, prepare, priOf, locOf, isNight };
