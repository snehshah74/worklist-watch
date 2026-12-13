'use strict';
// The agent reads the coverage notes and turns each line into structured needs, reader limits, priorities or questions.
// It checks its draft against the roster with check_draft (code does the gap math), fixes what was rejected, then submits.
// The server rebuilds everything from the submission through validate(), so an invented site, person or note line never
// reaches the rules table, the sign-off sheet or the gap report.
const { makeClient } = require('./llm'); const D = require('./domain');

const NEED = { type: 'object', properties: { site: { type: 'string' }, modalities: { type: 'array', items: { type: 'string' } }, from: { type: 'integer', description: 'Hour 0-24' }, to: { type: 'integer', description: 'Hour 0-24, may be less than from for overnight' }, days: { type: 'string', enum: ['all', 'weekday', 'weekend'] }, line: { type: 'integer' } }, required: ['site', 'modalities', 'line'] };
const LIMIT = { type: 'object', properties: { radiologist: { type: 'string' }, type: { type: 'string', enum: ['only', 'not'] }, modalities: { type: 'array', items: { type: 'string' }, description: 'Use "*" for all studies' }, sites: { type: 'array', items: { type: 'string' } }, from: { type: 'integer' }, to: { type: 'integer' }, days: { type: 'string', enum: ['all', 'weekday', 'weekend'] }, line: { type: 'integer' } }, required: ['radiologist', 'type', 'modalities', 'line'] };
const PRIORITY = { type: 'object', properties: { site: { type: 'string' }, setting: { type: 'string', description: 'ED, Inpatient, Outpatient or All' }, modality: { type: 'string', description: 'A modality or "*"' }, priority: { type: 'string', enum: ['STAT', 'urgent', 'routine'] }, detail: { type: 'string' }, line: { type: 'integer' } }, required: ['site', 'priority', 'line'] };
const QUESTION = { type: 'object', properties: { question: { type: 'string' }, line: { type: 'integer' } }, required: ['question'] };
const DRAFT = { needs: { type: 'array', items: NEED }, limits: { type: 'array', items: LIMIT }, priorities: { type: 'array', items: PRIORITY } };

const TOOLS = [
  { name: 'get_roster', description: 'The roster: each radiologist with subspecialties, credentialed sites, modalities and shifts, plus the site names to use.', input_schema: { type: 'object', properties: {} } },
  { name: 'get_notes', description: 'The coverage notes, one numbered line each. Every item you submit must cite one of these line numbers.', input_schema: { type: 'object', properties: {} } },
  { name: 'check_draft', description: 'Checks a draft against the roster. Returns what was rejected and why, the coverage gaps (hours with a stated need and no credentialed reader on shift), single-reader stretches, and note lines nothing uses yet.', input_schema: { type: 'object', properties: DRAFT } },
  { name: 'submit_draft', description: 'Submit once, at the end. Same fields as check_draft plus "questions" for the practice and a one-sentence "summary".', input_schema: { type: 'object', properties: Object.assign({}, DRAFT, { questions: { type: 'array', items: QUESTION }, summary: { type: 'string' } }) } },
];

const SYSTEM = `You help a deployment lead set up worklist routing for a new radiology practice before go-live. You get the practice's roster and its coverage notes.

Turn each note line into structure:
- needs: a site and modalities that must have a reader during given hours (from/to are hours 0-24, overnight like 22 to 7 is fine; days is all, weekday or weekend).
- limits: a radiologist who reads "only" some modalities, or does "not" read some, optionally at some sites or hours.
- priorities: studies at a site (optionally a setting like ED, or one modality) that get a priority.
- questions: anything ambiguous or missing, written for the practice's contact in one plain sentence.

Rules:
- Use the site names and radiologist names exactly as get_roster gives them. Never add a person, site or modality that is not on the roster.
- Every need, limit and priority cites the note line it came from.
- If a line could mean two things, pick the more cautious reading and also ask about it. If a line cannot become structure, ask about it.
- Call check_draft before you submit, fix anything it rejected, and use the gaps it finds to write questions. The code computes gaps; never compute or state coverage yourself.
- Plain language, no exclamation marks, no clinical advice. Finish by calling submit_draft once.`;

function runTool(name, input, ctx) {
  input = input || {};
  if (name === 'get_roster') return { sites: ctx.summary.sites, radiologists: ctx.summary.radiologists, modality_codes: D.MODS };
  if (name === 'get_notes') return { lines: ctx.lines };
  if (name === 'check_draft') {
    const o = D.build(ctx, input, 'check');
    return { rejected: o.rejected, gaps: D.group(o.gaps, 'no reader').map(g => ({ where: g.where, days: g.days, hours: D.span(g.from, g.to) })), single_reader: D.group(o.gaps, 'one reader').filter(g => g.hours >= 4).map(g => ({ reader: g.reader, where: g.where, days: g.days, hours: D.span(g.from, g.to) })), unused_note_lines: o.questions.filter(q => q.from === 'unused').map(q => q.line) };
  }
  return { error: 'Unknown tool.' };
}
const describe = (n, i, o) => n === 'get_roster' ? 'Read the roster: ' + o.radiologists.length + ' radiologists at ' + o.sites.length + ' sites'
  : n === 'get_notes' ? 'Read ' + o.lines.length + ' note lines'
  : n === 'check_draft' ? 'Checked a draft: ' + o.gaps.length + ' gaps, ' + o.rejected.length + ' rejected, ' + o.unused_note_lines.length + ' lines unused' : n;

async function runAgent(o) {
  const ctx = o.ctx, client = o.client || makeClient(o.llm, { fetchImpl: o.fetchImpl, sleep: o.sleep }), maxTurns = o.maxTurns || 10;
  client.start(SYSTEM, TOOLS, 'New practice: ' + ctx.summary.radiologists.length + ' radiologists, ' + ctx.summary.sites.length + ' sites, ' + ctx.lines.length + ' note lines.\n\nRead the roster and the notes with the tools, check your draft, then submit it.');
  const trace = [], usage = { input: 0, output: 0 }; let sub = null;
  for (let t = 0; t < maxTurns && !sub; t++) {
    if (t === maxTurns - 2) client.nudge('You are almost out of turns. Call submit_draft now with your best draft.');
    const x = await client.step(); usage.input += x.usage.input; usage.output += x.usage.output;
    if (!x.calls.length) { client.nudge('Call a tool. When you are done, call submit_draft.'); continue; }
    const results = [];
    for (const c of x.calls) {
      if (c.name === 'submit_draft') { sub = c.input || {}; trace.push({ tool: 'submit_draft', note: 'Draft submitted' }); results.push({ id: c.id, content: 'Received.' }); continue; }
      const out = runTool(c.name, c.input || {}, ctx); trace.push({ tool: c.name, note: describe(c.name, c.input || {}, out) }); results.push({ id: c.id, content: JSON.stringify(out).slice(0, 12000) });
    }
    client.addResults(results);
  }
  if (!sub) { const b = D.base(ctx); b.note = 'The agent did not finish, so this is the result without it.'; return { result: b, trace, usage }; }
  return { result: D.build(ctx, sub, 'agent'), trace, usage, model: client.label };
}

module.exports = { TOOLS, SYSTEM, runTool, runAgent };
