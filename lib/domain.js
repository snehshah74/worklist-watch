'use strict';
// Routing rules intake. A new radiology practice sends a roster (who reads what, where and when) and free-text coverage notes.
// This file does every piece of math: it reads the roster, checks a structured reading of the notes against it, builds the
// draft routing rules, finds the hours where a stated coverage need has no credentialed reader, and writes the sign-off sheet.
// The model only reads the notes; nothing it says reaches the output without passing validate().

const S = require('./sample');
const MODS = ['CT', 'MR', 'XR', 'US', 'MG', 'NM', 'PET', 'FL'];
const MOD_WORDS = [[/^(ct|cat|computed)/, 'CT'], [/^(mr|mri|magnetic)/, 'MR'], [/^(xr|x-?ray|cr|dx|rad|plain)/, 'XR'], [/^(us|ultra|sono)/, 'US'],
  [/^(mg|mammo|breast imaging|tomo)/, 'MG'], [/^(nm|nuc)/, 'NM'], [/^pet/, 'PET'], [/^(fl|fluoro|rf)/, 'FL']];
const DAY_TYPES = ['weekday', 'weekend'];
const DAY_LABEL = { weekday: 'weekdays', weekend: 'weekends' };
const PRI = { stat: 'STAT', urgent: 'Urgent', routine: 'Routine' };

const clean = (s, n) => String(s == null ? '' : s).replace(/\s+/g, ' ').trim().slice(0, n || 80);
const key = s => clean(s).toLowerCase().replace(/[^a-z0-9]/g, '');
const hh = h => String(h % 24).padStart(2, '0') + ':00';
const span = (a, b) => hh(a) + '–' + (b === 24 ? '24:00' : hh(b));

function modOf(t) {
  t = clean(t).toLowerCase(); if (!t) return '';
  if (t === '*' || t === 'all' || t === 'any') return '*';
  for (const [re, m] of MOD_WORDS) if (re.test(t)) return m;
  const u = t.toUpperCase(); return MODS.includes(u) ? u : '';
}
function daysOf(t) {
  t = clean(t).toLowerCase(); if (!t) return 'all';
  if (/all|daily|every|7 ?days|mon\s*-\s*sun|24\/7/.test(t)) return 'all';
  if (/weekend|sat|sun/.test(t) && !/mon|tue|wed|thu|fri|weekday/.test(t)) return 'weekend';
  if (/weekday|mon|tue|wed|thu|fri|m-f/.test(t) && !/sat|sun|weekend/.test(t)) return 'weekday';
  return 'all';
}
const dayTypes = d => d === 'all' ? DAY_TYPES.slice() : DAY_TYPES.includes(d) ? [d] : [];

// "07:00", "7", "7pm", "19", "24:00", "midnight", "noon" -> hour 0..24, or null.
function hourOf(v) {
  v = clean(v).toLowerCase(); if (v === '') return null;
  if (v === 'midnight') return 0; if (v === 'noon') return 12;
  const a = v.match(/^(\d{1,2})(?::(\d{2}))?\s*(am|pm|a|p)?$/); if (!a) return null;
  let h = +a[1]; const m = +(a[2] || 0); if (a[3]) { const pm = a[3][0] === 'p'; if (h === 12) h = pm ? 12 : 0; else if (pm) h += 12; }
  if (m >= 30) h += 1; // shifts are modelled by the hour; 17:30 counts the 17:00 hour as covered
  return h >= 0 && h <= 24 ? h : null;
}
// Hours covered by [from, to), wrapping past midnight. from === to means all day.
function hoursIn(from, to) {
  from = ((from % 24) + 24) % 24; to = to === 24 ? 24 : ((to % 24) + 24) % 24;
  const out = []; if (from === to % 24) { for (let h = 0; h < 24; h++) out.push(h); return out; }
  for (let h = from; h !== to % 24; h = (h + 1) % 24) out.push(h); return out;
}

function splitCSV(text) {
  text = String(text || '').replace(/^﻿/, ''); const first = text.split(/\r?\n/)[0] || '';
  const cnt = c => first.split(c).length - 1; const d = [',', '\t', '|'].sort((a, b) => cnt(b) - cnt(a))[0];
  const rows = []; let row = [], cur = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) { if (c === '"') { if (text[i + 1] === '"') { cur += '"'; i++; } else q = false; } else cur += c; }
    else if (c === '"') q = true; else if (c === d) { row.push(cur); cur = ''; }
    else if (c === '\n' || c === '\r') { if (c === '\r' && text[i + 1] === '\n') i++; row.push(cur); cur = ''; if (row.some(x => x.trim())) rows.push(row); row = []; if (rows.length > 2001) break; }
    else cur += c;
  }
  row.push(cur); if (row.some(x => x.trim())) rows.push(row); return rows;
}
const list = v => String(v || '').split(/[;\/+]|,(?=\s*\S)|\band\b/i).map(s => clean(s, 60)).filter(Boolean);

const SYN = {
  name: ['radiologist', 'name', 'reader', 'physician', 'doctor'],
  subs: ['subspecialty', 'subspecialties', 'specialty', 'section', 'division'],
  sites: ['sites', 'site', 'credentialedsites', 'hospitals', 'privileges', 'facilities', 'locations', 'credentials'],
  mods: ['modalities', 'modality', 'reads', 'exams'],
  start: ['shiftstart', 'start', 'from', 'starttime'],
  end: ['shiftend', 'end', 'to', 'endtime'],
  shift: ['shift', 'hours', 'shifthours', 'time'],
  days: ['days', 'schedule', 'daytype', 'workdays'],
};
function mapColumns(header) {
  const keys = header.map(key), used = new Set(), c = {};
  Object.keys(SYN).forEach(f => { const i = keys.findIndex((k, j) => !used.has(j) && SYN[f].includes(k)); if (i >= 0) { c[f] = i; used.add(i); } });
  return c;
}

// Roster: one row per radiologist per shift. Several rows for one name are fine (a weekday and a weekend shift).
function parseRoster(csv) {
  const rows = splitCSV(csv); if (rows.length < 2) return { error: 'The roster needs a header row and at least one radiologist.' };
  const header = rows[0].map(h => h.trim()), c = mapColumns(header);
  const miss = [['name', 'a radiologist name'], ['sites', 'credentialed sites'], ['mods', 'modalities']].filter(x => c[x[0]] == null).map(x => x[1]);
  if (c.shift == null && (c.start == null || c.end == null)) miss.push('shift start and end (or one shift column like 07:00-17:00)');
  if (miss.length) return { error: 'The roster is missing ' + miss.join(', ') + '. Found: ' + header.filter(Boolean).slice(0, 12).join(', ') + '.' };
  const shifts = [], problems = [];
  rows.slice(1, 2001).forEach((r, i) => {
    const g = f => c[f] == null ? '' : String(r[c[f]] == null ? '' : r[c[f]]).trim(), name = clean(g('name'), 40);
    if (!name) return;
    let from, to; if (c.shift != null && g('shift')) { const p = g('shift').split(/\s*(?:-|–|to)\s*/i); from = hourOf(p[0]); to = hourOf(p[1]); } else { from = hourOf(g('start')); to = hourOf(g('end')); }
    const mods = [...new Set(list(g('mods')).map(modOf).filter(m => m && m !== '*'))], sites = [...new Set(list(g('sites')))];
    if (from == null || to == null) { problems.push('Row ' + (i + 2) + ' (' + name + '): the shift times could not be read.'); return; }
    if (!mods.length || !sites.length) { problems.push('Row ' + (i + 2) + ' (' + name + '): no modalities or no sites.'); return; }
    shifts.push({ name, subs: list(g('subs')), sites, mods, from, to, days: daysOf(g('days')) });
  });
  if (!shifts.length) return { error: 'No radiologist rows could be read. ' + problems.slice(0, 3).join(' ') };
  const mapping = {}; Object.keys(c).forEach(f => { mapping[f] = header[c[f]]; });
  return { shifts, problems, mapping };
}

function summarize(shifts) {
  const people = {}, siteNames = {};
  shifts.forEach(s => {
    const p = (people[s.name] = people[s.name] || { name: s.name, subs: new Set(), sites: new Set(), mods: new Set(), shifts: [] });
    s.subs.forEach(x => p.subs.add(x)); s.sites.forEach(x => { p.sites.add(x); siteNames[key(x)] = siteNames[key(x)] || x; }); s.mods.forEach(x => p.mods.add(x));
    p.shifts.push({ days: s.days, from: s.from, to: s.to });
  });
  const radiologists = Object.values(people).map(p => ({ name: p.name, subspecialties: [...p.subs], sites: [...p.sites], modalities: [...p.mods], shifts: p.shifts.map(x => DAY_LABEL[x.days] ? DAY_LABEL[x.days] + ' ' + span(x.from, x.to) : 'every day ' + span(x.from, x.to)) }));
  return { radiologists, sites: Object.values(siteNames) };
}

// Finds the roster's own spelling for a site or a person, so a note that says "St Mary's" or "Patel" lands on one entry.
function matcher(names) {
  const ks = names.map(n => [n, key(n), key(n.replace(/^dr\.?\s+/i, ''))]);
  return v => {
    const k = key(v), k2 = key(String(v || '').replace(/^dr\.?\s+/i, '')); if (!k) return null;
    let hit = ks.filter(([, a, b]) => a === k || b === k2); if (hit.length === 1) return hit[0][0];
    hit = ks.filter(([n]) => { const words = n.toLowerCase().replace(/^dr\.?\s+/, '').split(/[^a-z0-9']+/).filter(w => w.length > 2); return words.some(w => key(w) === k2) || (k2.length > 3 && (key(n).includes(k2))); });
    return hit.length === 1 ? hit[0][0] : null;
  };
}

function noteLines(notes) {
  return String(notes || '').split(/\r?\n/).map(s => clean(s, 300)).map((text, i) => ({ line: i + 1, text })).filter(x => x.text && !/^#/.test(x.text)).slice(0, 200);
}

// Checks a structured reading of the notes against the roster and the note lines. Anything that names an unknown site or person,
// an unknown modality, a bad hour or a note line that does not exist is dropped and reported, never guessed.
function validate(ex, ctx) {
  ex = ex || {}; const siteOf = matcher(ctx.summary.sites), personOf = matcher(ctx.summary.radiologists.map(r => r.name));
  const lines = new Set(ctx.lines.map(l => l.line)), rejected = [];
  const lineOf = (x, what) => { const n = parseInt(x && x.line, 10); if (lines.has(n)) return n; rejected.push(what + ': it does not point to a note line.'); return null; };
  const hour = (v, d) => { if (v == null || v === '') return d; const h = typeof v === 'number' ? v : hourOf(v); return h == null || h < 0 || h > 24 ? null : Math.round(h); };
  const arr = v => Array.isArray(v) ? v : v == null || v === '' ? [] : [v];

  const needs = [];
  arr(ex.needs).slice(0, 60).forEach(n => {
    const what = 'Need "' + clean(n && n.site, 30) + ' ' + clean(n && n.modality, 10) + '"', site = siteOf(n && n.site), mods = arr(n && (n.modalities || n.modality)).map(modOf).filter(Boolean);
    const from = hour(n && n.from, 0), to = hour(n && n.to, 24), line = lineOf(n, what);
    if (line == null) return; if (!site) { rejected.push(what + ': the site is not on the roster.'); return; }
    if (!mods.length || mods.includes('*')) { rejected.push(what + ': name each modality.'); return; }
    if (from == null || to == null) { rejected.push(what + ': the hours could not be read.'); return; }
    mods.forEach(m => needs.push({ site, modality: m, from, to, days: daysOf(n.days), line }));
  });

  const limits = [];
  arr(ex.limits).slice(0, 40).forEach(x => {
    const who = personOf(x && x.radiologist), what = 'Limit for "' + clean(x && x.radiologist, 30) + '"', line = lineOf(x, what);
    if (line == null) return; if (!who) { rejected.push(what + ': that name is not on the roster.'); return; }
    const type = x.type === 'only' ? 'only' : x.type === 'not' ? 'not' : null; if (!type) { rejected.push(what + ': type must be "only" or "not".'); return; }
    const mods = arr(x.modalities || x.modality).map(modOf).filter(Boolean); if (!mods.length) { rejected.push(what + ': no modality.'); return; }
    const sites = arr(x.sites || x.site).map(siteOf); if (sites.some(s => !s)) { rejected.push(what + ': a site is not on the roster.'); return; }
    const from = hour(x.from, 0), to = hour(x.to, 24); if (from == null || to == null) { rejected.push(what + ': the hours could not be read.'); return; }
    limits.push({ radiologist: who, type, modalities: [...new Set(mods)], sites, from, to, days: daysOf(x.days), line });
  });

  const priorities = [];
  arr(ex.priorities).slice(0, 40).forEach(p => {
    const site = siteOf(p && p.site), what = 'Priority for "' + clean(p && p.site, 30) + '"', line = lineOf(p, what), pr = PRI[key(p && p.priority)];
    if (line == null) return; if (!site) { rejected.push(what + ': the site is not on the roster.'); return; } if (!pr) { rejected.push(what + ': priority must be STAT, urgent or routine.'); return; }
    priorities.push({ site, setting: clean(p.setting, 30) || 'All', modality: modOf(p.modality) || '*', priority: pr, detail: clean(p.detail, 80), line });
  });

  const questions = [];
  arr(ex.questions).slice(0, 25).forEach(q => { const text = clean(q && (q.question || q), 300); if (!text) return; const n = parseInt(q && q.line, 10); questions.push({ question: text, line: lines.has(n) ? n : null, from: 'notes' }); });
  return { needs, limits, priorities, questions, rejected, summary: clean(ex.summary, 400) };
}

// Who can read this modality at this site, in this hour, on this kind of day, after the note limits.
function readers(ctx, limits, site, mod, dt, h) {
  const out = new Set();
  ctx.shifts.forEach(s => {
    if (!s.mods.includes(mod) || !s.sites.some(x => key(x) === key(site))) return;
    if (!dayTypes(s.days).includes(dt) || !hoursIn(s.from, s.to).includes(h)) return;
    const blocked = limits.some(l => l.radiologist === s.name && dayTypes(l.days).includes(dt) && hoursIn(l.from, l.to).includes(h) && (!l.sites.length || l.sites.some(x => key(x) === key(site))) &&
      (l.type === 'only' ? !l.modalities.includes(mod) && !l.modalities.includes('*') : l.modalities.includes(mod) || l.modalities.includes('*')));
    if (!blocked) out.add(s.name);
  });
  return [...out].sort();
}

// Splits 24 hours into runs where the test gives the same answer. Runs that wrap past midnight are joined.
function runs(fn) {
  const v = []; for (let h = 0; h < 24; h++) v.push(fn(h));
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b), out = []; let start = 0;
  for (let h = 1; h <= 24; h++) if (h === 24 || !same(v[h], v[start])) { out.push({ from: start, to: h, value: v[start] }); start = h; }
  if (out.length > 1 && same(out[0].value, out[out.length - 1].value)) { const last = out.pop(); out[0] = { from: last.from, to: out[0].to, value: last.value }; }
  return out;
}

function priorityFor(ctx, priorities, site, mod) {
  return priorities.filter(p => key(p.site) === key(site) && (p.modality === '*' || p.modality === mod));
}

// Everything the practice signs off on, computed from the roster plus the validated reading of the notes.
function build(ctx, ex, source) {
  const v = validate(ex, ctx), combos = new Map();
  ctx.shifts.forEach(s => s.sites.forEach(site => s.mods.forEach(m => combos.set(key(site) + '|' + m, { site: ctx.summary.sites.find(x => key(x) === key(site)) || site, modality: m }))));
  v.needs.forEach(n => combos.set(key(n.site) + '|' + n.modality, { site: n.site, modality: n.modality }));
  const order = [...combos.values()].sort((a, b) => a.site.localeCompare(b.site) || MODS.indexOf(a.modality) - MODS.indexOf(b.modality));

  const rules = [], gaps = [];
  order.forEach(({ site, modality }) => DAY_TYPES.forEach(dt => {
    const needsHere = v.needs.filter(n => key(n.site) === key(site) && n.modality === modality && dayTypes(n.days).includes(dt));
    const needLine = h => { const n = needsHere.find(x => hoursIn(x.from, x.to).includes(h)); return n ? n.line : null; };
    runs(h => ({ who: readers(ctx, v.limits, site, modality, dt, h), need: needLine(h) })).forEach(r => {
      const pri = priorityFor(ctx, v.priorities, site, modality);
      if (r.value.who.length) rules.push({ site, modality, days: dt, from: r.from, to: r.to, readers: r.value.who, priority: pri.map(p => (p.setting !== 'All' ? p.setting + ' ' : '') + p.priority + (p.detail ? ' (' + p.detail + ')' : '')).join('; '), line: r.value.need });
      if (r.value.need != null && r.value.who.length <= 1) gaps.push({ site, modality, days: dt, from: r.from, to: r.to, hours: (r.to - r.from + 24) % 24 || 24, kind: r.value.who.length ? 'one reader' : 'no reader', reader: r.value.who[0] || '', line: r.value.need });
    });
  }));
  gaps.sort((a, b) => (a.kind === b.kind ? 0 : a.kind === 'no reader' ? -1 : 1) || b.hours - a.hours);

  const used = new Set([...v.needs, ...v.limits, ...v.priorities].map(x => x.line).concat(v.questions.map(q => q.line)));
  const questions = v.questions.slice();
  group(gaps, 'no reader').forEach(g => questions.push({ question: 'Who reads ' + g.where + ' on ' + DAY_LABEL[g.days] + ' ' + span(g.from, g.to) + '? Nobody on the roster is credentialed and on shift then.', line: g.lines[0], from: 'gap' }));
  if (source !== 'roster') ctx.lines.filter(l => !used.has(l.line)).forEach(l => questions.push({ question: 'Note line ' + l.line + ' did not become a rule: "' + l.text + '". What should it change, if anything?', line: l.line, from: 'unused' }));
  ctx.problems.forEach(p => questions.push({ question: p + ' Can you send this row again?', line: null, from: 'roster' }));

  const out = { source, summary: v.summary, rules, gaps, questions, needs: v.needs, limits: v.limits, priorities: v.priorities, rejected: v.rejected,
    counts: { radiologists: ctx.summary.radiologists.length, sites: ctx.summary.sites.length, rules: rules.length, needs: v.needs.length, gapHours: gaps.filter(g => g.kind === 'no reader').reduce((s, g) => s + g.hours * (g.days === 'weekday' ? 5 : 2), 0), gaps: gaps.filter(g => g.kind === 'no reader').length, thin: gaps.filter(g => g.kind === 'one reader').length, questions: questions.length } };
  out.signoff = signoff(ctx, out); out.csv = rulesCSV(out); return out;
}

// Joins gaps that share the same hours (and, for single-reader stretches, the same reader) into one line:
// "CT, XR at Harbor General and CT at Northside Medical, weekends 20:00–22:00".
function group(gaps, kind) {
  const m = new Map();
  gaps.filter(g => g.kind === kind).forEach(g => {
    const k = [g.days, g.from, g.to, g.reader].join('|'); if (!m.has(k)) m.set(k, { days: g.days, from: g.from, to: g.to, hours: g.hours, reader: g.reader, sites: new Map(), lines: [] });
    const x = m.get(k); if (!x.sites.has(g.site)) x.sites.set(g.site, []); x.sites.get(g.site).push(g.modality); if (!x.lines.includes(g.line)) x.lines.push(g.line);
  });
  return [...m.values()].map(x => Object.assign(x, { where: [...x.sites].map(([s, ms]) => ms.join(', ') + ' at ' + s).join(' and '), sites: [...x.sites].map(([site, mods]) => ({ site, mods })) }))
    .sort((a, b) => b.hours * b.sites.length - a.hours * a.sites.length);
}

function rulesCSV(o) {
  const q = x => /[",\n]/.test(String(x)) ? '"' + String(x).replace(/"/g, '""') + '"' : String(x);
  return [['Site', 'Modality', 'Days', 'From', 'To', 'Readers', 'Priority', 'Note line']].concat(o.rules.map(r => [r.site, r.modality, DAY_LABEL[r.days], hh(r.from), r.to === 24 ? '24:00' : hh(r.to), r.readers.join('; '), r.priority, r.line || ''])).map(r => r.map(q).join(',')).join('\n') + '\n';
}

function signoff(ctx, o) {
  const L = [], who = n => n.join(', ');
  L.push('Draft routing rules for sign-off'); L.push('Built from the roster (' + ctx.summary.radiologists.length + ' radiologists, ' + ctx.summary.sites.length + ' sites) and the coverage notes. Please confirm each line or mark what should change.'); L.push('');
  ctx.summary.sites.forEach(site => {
    const rs = o.rules.filter(r => key(r.site) === key(site)); if (!rs.length) return; L.push(site.toUpperCase());
    rs.forEach(r => L.push('- ' + r.modality + ', ' + DAY_LABEL[r.days] + ' ' + span(r.from, r.to) + ': ' + who(r.readers) + (r.priority ? '. Priority: ' + r.priority : '') + '.'));
    L.push('');
  });
  if (o.priorities.length) { L.push('PRIORITY'); o.priorities.forEach(p => L.push('- ' + p.site + (p.setting !== 'All' ? ' ' + p.setting : '') + (p.modality !== '*' ? ' ' + p.modality : '') + ' studies are ' + p.priority + (p.detail ? ' (' + p.detail + ')' : '') + '. From note line ' + p.line + '.')); L.push(''); }
  if (o.limits.length) { L.push('READER LIMITS'); o.limits.forEach(l => L.push('- ' + l.radiologist + (l.type === 'only' ? ' reads only ' : ' does not read ') + (l.modalities.includes('*') ? 'any studies' : l.modalities.join(', ')) + (l.sites.length ? ' at ' + l.sites.join(', ') : '') + (l.from === 0 && l.to === 24 ? '' : ' ' + span(l.from, l.to)) + (l.days !== 'all' ? ' on ' + DAY_LABEL[l.days] : '') + '. From note line ' + l.line + '.')); L.push(''); }
  L.push('COVERAGE GAPS'); if (!o.gaps.some(x => x.kind === 'no reader')) L.push('- None found against the coverage the notes ask for.');
  group(o.gaps, 'no reader').forEach(x => L.push('- No reader for ' + x.where + ', ' + DAY_LABEL[x.days] + ' ' + span(x.from, x.to) + '.'));
  group(o.gaps, 'one reader').filter(x => x.hours >= 4).forEach(x => L.push('- Only ' + x.reader + ' covers ' + x.where + ', ' + DAY_LABEL[x.days] + ' ' + span(x.from, x.to) + '. Who backs them up?'));
  L.push(''); L.push('Hours are on the hour, a shift that ends at 17:30 counts the 17:00 hour, and weekday and weekend are the only day types.');
  return L.join('\n') + '\n';
}

function prepare(body) {
  body = body || {};
  const roster = typeof body.roster === 'string' && body.roster.trim() ? body.roster : S.ROSTER, notes = typeof body.notes === 'string' ? body.notes : (body.roster ? '' : S.NOTES);
  const r = parseRoster(roster); if (r.error) return { error: r.error };
  const ctx = { shifts: r.shifts, problems: r.problems, mapping: r.mapping, summary: summarize(r.shifts), lines: noteLines(notes), notes, isSample: roster.trim() === S.ROSTER.trim() && String(notes).trim() === S.NOTES.trim() };
  return { ctx };
}
// The result without a model: the sample gets a stored reading of its notes, anything else gets roster-only rules.
function base(ctx) {
  return ctx.isSample ? build(ctx, S.READING, 'sample') : build(ctx, {}, 'roster');
}

module.exports = { SAMPLE: S, group, MODS, DAY_TYPES, DAY_LABEL, modOf, daysOf, hourOf, hoursIn, splitCSV, parseRoster, summarize, noteLines, validate, readers, runs, build, base, prepare, span, hh };
