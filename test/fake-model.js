'use strict';
// Scripted stand-in for an OpenAI-compatible model API. For browser tests only. Not a real model.
const http = require('http');
const call = (id, name, args) => ({ id, type: 'function', function: { name, arguments: JSON.stringify(args) } });
http.createServer((req, res) => { let body = ''; req.on('data', c => body += c); req.on('end', () => {
  const m = JSON.parse(body), nt = m.messages.filter(x => x.role === 'assistant').length;
  const steps = [[call('t1', 'get_summary', {}), call('t1b', 'list_open', { limit: 30 })], [call('t2', 'get_study', { study: 'ACC880123' }), call('t2b', 'workload', {})],
    [call('t3', 'submit_plan', { order: [{ study: 'ACC880123', reason: 'Ultrasound from the ED, waiting over five hours.' }, { study: 'INVENTED-9', reason: 'x' }], summary: 'Clear the late ED STATs first.', answer: 'Start with the ED STAT ultrasound.' })]];
  res.setHeader('content-type', 'application/json'); res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: null, tool_calls: steps[Math.min(nt, 2)] } }], usage: { prompt_tokens: 50, completion_tokens: 20 } }));
}); }).listen(+process.env.FAKE_PORT || 5702);
