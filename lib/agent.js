'use strict';
// The agent reads the open studies with tools and decides the order inside each group. Late STAT studies always stay ahead of late urgent
// ones, and late studies ahead of studies still inside their target. Waiting times, targets and radiologists come from the export;
// the server only assigns radiologists whose names appear in the file.
const { makeClient } = require('./llm'); const D = require('./domain');
const PLAN_SIZE = 15;
const TOOLS = [
  { name: 'get_summary', description: 'Open and read counts, how many open studies are past target, the clock used, and targets in minutes.', input_schema: { type: 'object', properties: {} } },
  { name: 'list_open', description: 'Open studies in rule order: id, modality, exam, priority, location, minutes waiting, target, minutes past target, radiologist. Optionally filter by priority: stat, urgent, routine.', input_schema: { type: 'object', properties: { priority: { type: 'string', enum: ['stat', 'urgent', 'routine'] }, limit: { type: 'integer' } } } },
  { name: 'get_study', description: 'One open study by id.', input_schema: { type: 'object', properties: { study: { type: 'string' } }, required: ['study'] } },
  { name: 'turnaround', description: 'Median and 90th percentile minutes from order to final read for studies already read, by priority, and the share that met target.', input_schema: { type: 'object', properties: {} } },
  { name: 'workload', description: 'Per radiologist: studies read, studies open, share of all reads against an even share. Also how often each location marks studies STAT.', input_schema: { type: 'object', properties: {} } },
  { name: 'submit_plan', description: 'Submit once. "order" is a list of {study, reason}: study is an id from list_open, reason is one plain sentence. "summary" is one plain sentence. If a question was asked, put the answer in "answer".', input_schema: { type: 'object', properties: { order: { type: 'array', items: { type: 'object', properties: { study: { type: 'string' }, reason: { type: 'string' } }, required: ['study'] } }, summary: { type: 'string' }, answer: { type: 'string' } }, required: ['order'] } },
];
const SYSTEM = `You help a radiology lead decide which open studies need a reader first. The clock is the latest time in the export and the targets are editable assumptions, not clinical standards.

Rules:
- Read the summary and the open list with the tools before you decide. Use turnaround and workload when you explain why a group is slow.
- Only name studies that list_open returned.
- Studies already past target stay ahead of studies still inside target. Among late studies, STAT stays ahead of urgent, and urgent ahead of routine.
- Waiting times and targets come from the export. Never estimate a number yourself.
- Plain language, no exclamation marks, no clinical advice. Finish by calling submit_plan once.`;
function runTool(name, input, ctx) {
  input = input || {}; const A = ctx.rules;
  if (name === 'get_summary') return { as_of: A.asOfStr, studies: A.total, read: A.read, open: A.open, open_past_target: A.late, stat_open_past_target: A.lateStat, targets_minutes: A.sla, open_without_radiologist: A.unassigned };
  if (name === 'list_open') { const lim = Math.max(1, Math.min(+input.limit || 25, 40)); return { studies: A.queue.filter(q => !input.priority || q.pri === input.priority).slice(0, lim).map(q => ({ study: q.id, modality: q.mod, exam: q.exam, priority: q.priLabel, location: q.loc, minutes_waiting: q.waiting, target_minutes: q.target, minutes_past_target: q.over, radiologist: q.rad || 'unassigned' })), total_open: A.open }; }
  if (name === 'get_study') { const q = A.queue.find(x => x.id === String(input.study)); return q ? { study: q.id, modality: q.mod, exam: q.exam, priority: q.priLabel, location: q.loc, minutes_waiting: q.waiting, target_minutes: q.target, minutes_past_target: q.over, radiologist: q.rad || 'unassigned' } : { error: 'No open study with that id.' }; }
  if (name === 'turnaround') return { by_priority: Object.keys(A.byPri).map(k => { const b = A.byPri[k]; return { priority: b.label, target_minutes: b.target, read: b.read, median_minutes: b.p50 == null ? null : Math.round(b.p50), p90_minutes: b.p90 == null ? null : Math.round(b.p90), percent_within_target: b.within }; }) };
  if (name === 'workload') return { radiologists: A.rads.map(r => ({ name: r.name, read: r.read, open: r.open, share_of_reads_percent: r.share, even_share_percent: r.even })), stat_share_by_location: A.where.map(w => ({ location: w.loc, studies: w.n, stat_percent: w.share })) };
  return { error: 'Unknown tool.' };
}
const describe = (n, i, o) => n === 'get_summary' ? 'Read ' + o.studies + ' studies' : n === 'list_open' ? 'Read ' + (o.studies || []).length + ' of ' + (o.total_open || 0) + ' open studies' : n === 'get_study' ? 'Looked at ' + (i.study || '?') : n === 'turnaround' ? 'Read turnaround by priority' : n === 'workload' ? 'Read radiologist workload' : n;
const grp = q => (q.late ? 0 : 3) + D.PRIORITIES[q.pri].rank;
function assemble(ctx, ids, reasons, source, summary, answer) {
  const A = ctx.rules, by = {}; A.queue.forEach(q => { by[q.id] = q; }); const first = ids.slice(0, PLAN_SIZE).map(id => by[id]), asg = D.assign(first, A.rads, PLAN_SIZE);
  const items = first.map(q => ({ study: q.id, mod: q.mod, exam: q.exam, priority: q.priLabel, pri: q.pri, loc: q.loc, waiting: q.waiting, target: q.target, over: q.over, late: q.late, assignee: asg[q.id] || q.rad || '', why: D.why(q), reason: reasons[q.id] || '' }));
  return { source, items, lateCovered: items.filter(i => i.late).length, summary, answer };
}
function order(ctx, rank) { return ctx.rules.queue.slice().sort((a, b) => grp(a) - grp(b) || ((rank[a.id] == null ? 9999 : rank[a.id]) - (rank[b.id] == null ? 9999 : rank[b.id])) || b.over - a.over || b.waiting - a.waiting).map(q => q.id); }
function build(ctx, sub, source) {
  sub = sub || {}; const known = new Set(ctx.rules.queue.map(q => q.id)), rank = {}, reasons = {};
  (Array.isArray(sub.order) ? sub.order : []).forEach((x, i) => { const id = String(x && x.study); if (known.has(id) && rank[id] == null) { rank[id] = i; reasons[id] = String(x.reason || '').slice(0, 200); } });
  return assemble(ctx, order(ctx, rank), reasons, source, String(sub.summary || '').slice(0, 300), String(sub.answer || '').slice(0, 500));
}
function basePlan(ctx) { return assemble(ctx, order(ctx, {}), {}, 'rules', '', ''); }
async function runAgent(o) {
  const ctx = o.ctx, client = o.client || makeClient(o.llm, { fetchImpl: o.fetchImpl, sleep: o.sleep }), maxTurns = o.maxTurns || 9, A = ctx.rules;
  client.start(SYSTEM, TOOLS, A.total + ' studies as of ' + A.asOfStr + '; ' + A.open + ' open, ' + A.late + ' past target.\n\n' + (o.question ? 'Question from the radiology lead: ' + String(o.question).slice(0, 400) + '\n\n' : '') + 'Read the open studies with the tools, then submit your plan.');
  const trace = [], usage = { input: 0, output: 0 }; let sub = null;
  for (let t = 0; t < maxTurns && !sub; t++) {
    const x = await client.step(); usage.input += x.usage.input; usage.output += x.usage.output;
    if (!x.calls.length) { client.nudge('Call submit_plan now.'); continue; }
    const results = [];
    for (const c of x.calls) {
      if (c.name === 'submit_plan') { sub = c.input || {}; trace.push({ tool: 'submit_plan', note: 'Plan submitted' }); results.push({ id: c.id, content: 'Received.' }); continue; }
      const out = runTool(c.name, c.input || {}, ctx); trace.push({ tool: c.name, input: c.input || {}, note: describe(c.name, c.input || {}, out) }); results.push({ id: c.id, content: JSON.stringify(out).slice(0, 5000) });
    }
    client.addResults(results);
  }
  if (!sub) { const b = basePlan(ctx); b.note = 'The agent did not finish, so this is the rule-based plan.'; return { plan: b, trace, usage }; }
  return { plan: build(ctx, sub, 'agent'), trace, usage, model: client.label };
}
module.exports = { TOOLS, SYSTEM, PLAN_SIZE, runTool, basePlan, build, runAgent };
