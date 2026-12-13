'use strict';
const assert = require('assert'); const D = require('../lib/domain'); const S = require('../lib/sample');
let n = 0; const t = (name, f) => { f(); n++; console.log('ok  ' + name); };
const ctxOf = (roster, notes) => { const p = D.prepare({ roster, notes }); if (p.error) throw new Error(p.error); return p.ctx; };
const R = (rows, notes) => ctxOf('Radiologist,Sites,Modalities,Shift start,Shift end,Days\n' + rows.join('\n') + '\n', notes || 'line one\nline two\nline three\n');
const CTX = D.prepare({}).ctx, OUT = D.base(CTX);

t('the sample roster reads cleanly: 12 radiologists, 3 sites, nothing skipped', () => { assert.equal(CTX.summary.radiologists.length, 12); assert.equal(CTX.summary.sites.length, 3); assert.equal(CTX.problems.length, 0); assert(CTX.isSample); });
t('the sample with no model uses the stored reading and nothing in it is rejected', () => { assert.equal(OUT.source, 'sample'); assert.deepEqual(OUT.rejected, []); assert.equal(OUT.needs.length, 11); });
t('the sample shows the planted gaps: Northside MR overnight and on weekends, both hospitals 20:00-22:00 on weekends, Valley at opening', () => {
  const g = D.group(OUT.gaps, 'no reader').map(x => x.where + ' ' + x.days + ' ' + D.span(x.from, x.to));
  assert(g.includes('MR at Northside Medical weekend 00:00–24:00')); assert(g.includes('MR at Northside Medical weekday 20:00–07:00'));
  assert(g.includes('CT, XR, US at Harbor General and CT, XR at Northside Medical weekend 20:00–22:00')); assert(g.includes('MR, XR at Valley Imaging weekday 07:00–08:00')); assert.equal(g.length, 5); });
t('uncovered hours a week count weekday hours five times and weekend hours twice', () => { const want = OUT.gaps.filter(x => x.kind === 'no reader').reduce((s, x) => s + x.hours * (x.days === 'weekday' ? 5 : 2), 0); assert.equal(OUT.counts.gapHours, want); assert.equal(want, 138); });
t('shifts wrap past midnight', () => { assert.deepEqual(D.hoursIn(22, 8), [22, 23, 0, 1, 2, 3, 4, 5, 6, 7]); assert.equal(D.hoursIn(0, 24).length, 24); assert.deepEqual(D.hoursIn(7, 9), [7, 8]); });
t('hours read in many forms', () => { assert.equal(D.hourOf('7pm'), 19); assert.equal(D.hourOf('12 AM'), 0); assert.equal(D.hourOf('07:00'), 7); assert.equal(D.hourOf('24:00'), 24); assert.equal(D.hourOf('noon'), 12); assert.equal(D.hourOf('17:30'), 18); assert.equal(D.hourOf('late'), null); });
t('modality and day words are normalised', () => { assert.equal(D.modOf('MRI'), 'MR'); assert.equal(D.modOf('Mammo'), 'MG'); assert.equal(D.modOf('X-ray'), 'XR'); assert.equal(D.modOf('Ultrasound'), 'US'); assert.equal(D.modOf('banana'), ''); assert.equal(D.daysOf('Mon-Fri'), 'weekday'); assert.equal(D.daysOf('Sat-Sun'), 'weekend'); assert.equal(D.daysOf('All'), 'all'); });
t('a reader counts only when credentialed for the site and modality, on shift, and on that kind of day', () => {
  const c = R(['Dr A,North,CT,07:00,19:00,Mon-Fri', 'Dr B,South,CT,07:00,19:00,Mon-Fri', 'Dr C,North,MR,07:00,19:00,Mon-Fri']);
  assert.deepEqual(D.readers(c, [], 'North', 'CT', 'weekday', 10), ['Dr A']); assert.deepEqual(D.readers(c, [], 'North', 'CT', 'weekday', 20), []); assert.deepEqual(D.readers(c, [], 'North', 'CT', 'weekend', 10), []); });
t('a need with no reader becomes a gap, a need with one reader a single-reader stretch', () => {
  const c = R(['Dr A,North,CT,07:00,19:00,All', 'Dr B,North,CT,07:00,12:00,All']), o = D.build(c, { needs: [{ site: 'North', modalities: ['CT'], from: 0, to: 24, days: 'weekday', line: 1 }] }, 'agent');
  const g = o.gaps.filter(x => x.kind === 'no reader'); assert.equal(g.length, 1); assert.equal(D.span(g[0].from, g[0].to), '19:00–07:00'); assert.equal(g[0].hours, 12);
  const one = o.gaps.filter(x => x.kind === 'one reader'); assert.equal(one.length, 1); assert.equal(one[0].reader, 'Dr A'); assert.equal(D.span(one[0].from, one[0].to), '12:00–19:00'); });
t('limits: "only" keeps a reader to some modalities in a window, "not" removes a modality', () => {
  const c = R(['Dr A,North,CT; MG,07:00,19:00,All']);
  const only = [{ radiologist: 'Dr A', type: 'only', modalities: ['MG'], sites: [], from: 7, to: 12, days: 'all', line: 1 }], not = [{ radiologist: 'Dr A', type: 'not', modalities: ['*'], sites: [], from: 0, to: 9, days: 'all', line: 1 }];
  assert.deepEqual(D.readers(c, only, 'North', 'CT', 'weekday', 10), []); assert.deepEqual(D.readers(c, only, 'North', 'CT', 'weekday', 13), ['Dr A']); assert.deepEqual(D.readers(c, only, 'North', 'MG', 'weekday', 10), ['Dr A']);
  assert.deepEqual(D.readers(c, not, 'North', 'MG', 'weekday', 8), []); assert.deepEqual(D.readers(c, not, 'North', 'MG', 'weekday', 9), ['Dr A']); });
t('validation drops invented sites, people, modalities and note lines, and says why', () => {
  const c = R(['Dr. Ann Lee,North Hospital,CT,07:00,19:00,All']);
  const v = D.validate({ needs: [{ site: 'Lakeside', modalities: ['CT'], line: 1 }, { site: 'north', modalities: ['banana'], line: 1 }, { site: 'North Hospital', modalities: ['CT'], line: 99 }, { site: 'North', modalities: ['CT'], from: 8, to: 20, line: 2 }],
    limits: [{ radiologist: 'Dr. Who', type: 'not', modalities: ['CT'], line: 1 }, { radiologist: 'Lee', type: 'only', modalities: ['CT'], line: 3 }], priorities: [{ site: 'North', priority: 'whenever', line: 1 }] }, c);
  assert.equal(v.needs.length, 1); assert.equal(v.needs[0].site, 'North Hospital'); assert.equal(v.limits.length, 1); assert.equal(v.limits[0].radiologist, 'Dr. Ann Lee'); assert.equal(v.priorities.length, 0); assert.equal(v.rejected.length, 5); });
t('every note line that did not become structure turns into a question', () => { const c = R(['Dr A,North,CT,07:00,19:00,All']), o = D.build(c, { needs: [{ site: 'North', modalities: ['CT'], line: 1 }] }, 'agent'); assert.deepEqual(o.questions.filter(q => q.from === 'unused').map(q => q.line), [2, 3]); });
t('roster-only results ask nothing about the notes', () => { const c = R(['Dr A,North,CT,07:00,19:00,All']), o = D.base(c); assert.equal(o.source, 'roster'); assert.equal(o.questions.length, 0); assert.equal(o.gaps.length, 0); assert(o.rules.length > 0); });
t('a roster with one shift column, odd headers and a bad row still reads, and the bad row is asked about', () => {
  const c = ctxOf('Reader,Hospitals,Reads,Shift,Schedule\nDr X,North,MRI/CT,7am-7pm,weekdays\nDr Y,North,CT,whenever,weekdays\n', '');
  assert.equal(c.shifts.length, 1); assert.deepEqual(c.shifts[0].mods, ['MR', 'CT']); assert.equal(c.shifts[0].from, 7); assert.equal(c.shifts[0].to, 19); assert.equal(c.problems.length, 1); assert(D.base(c).questions.some(q => q.from === 'roster')); });
t('a roster without the needed columns says what is missing and what it found', () => { const p = D.prepare({ roster: 'Name,Pager\nA,1\n', notes: '' }); assert(/credentialed sites/.test(p.error) && /Pager/.test(p.error)); });
t('the rules CSV has one row per rule and the sign-off sheet lists every gap', () => { assert.equal(OUT.csv.trim().split('\n').length, OUT.rules.length + 1); D.group(OUT.gaps, 'no reader').forEach(g => assert(OUT.signoff.includes(g.where))); assert(/Dr. Priya Patel reads only MG, US/.test(OUT.signoff)); });
t('the demo CSV in the repo is the sample roster', () => { assert.equal(require('fs').readFileSync(__dirname + '/../demo/roster.csv', 'utf8'), S.ROSTER); });
console.log(n + ' engine tests passed');
