'use strict';
// Scripted stand-in for an OpenAI-compatible chat API, for tests. Not a real model.
// It reads the roster and notes, checks a draft with one invented site and one invented person, then submits a fixed draft.
const S = require('../lib/sample');
const call = (id, name, args) => ({ id, type: 'function', function: { name, arguments: JSON.stringify(args) } });
const draft = Object.assign({}, S.READING, { needs: S.READING.needs.concat([{ site: 'Lakeside Clinic', modalities: ['CT'], line: 1 }]), limits: S.READING.limits.concat([{ radiologist: 'Dr. Nobody', type: 'not', modalities: ['CT'], line: 7 }]) });
const steps = [[call('a1', 'get_roster', {}), call('a2', 'get_notes', {})], [call('a3', 'check_draft', { needs: draft.needs, limits: draft.limits })], [call('a4', 'submit_draft', draft)]];
function fetchImpl() {
  return async (url, o) => {
    const m = JSON.parse(o.body), nt = m.messages.filter(x => x.role === 'assistant').length;
    return { ok: true, json: async () => ({ choices: [{ message: { role: 'assistant', content: null, tool_calls: steps[Math.min(nt, 2)] } }], usage: { prompt_tokens: 50, completion_tokens: 20 } }) };
  };
}
module.exports = { fetchImpl, draft };
