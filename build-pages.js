'use strict';
// Builds docs/ for GitHub Pages, the Cloudflare Worker's assets or any static host. The roster math runs in the browser;
// the agent runs on a backend when one is set.
const fs = require('fs'), path = require('path');
const rd = f => fs.readFileSync(path.join(__dirname, f), 'utf8');
const wrap = (name, src, req) => 'const ' + name + '=(function(){const module={exports:{}};const exports=module.exports;' + (req || '') + src + '\n;return module.exports})();\n';
const bundle = wrap('SAMPLE', rd('lib/sample.js')) + wrap('DOMAIN', rd('lib/domain.js'), 'const require=function(){return SAMPLE};');
let html = rd('public/index.html'); if (!html.includes('/*BUNDLE*/')) throw new Error('marker missing');
html = html.replace('/*BUNDLE*/', () => bundle);
fs.mkdirSync(path.join(__dirname, 'docs'), { recursive: true });
fs.writeFileSync(path.join(__dirname, 'docs/index.html'), html); fs.writeFileSync(path.join(__dirname, 'docs/.nojekyll'), '');
const cf = path.join(__dirname, 'docs/config.js');
if (!fs.existsSync(cf)) fs.writeFileSync(cf, '// Set apiBase to your deployed backend so this page can run the agent. Leave it empty when the Worker serves this page.\nwindow.APP_CONFIG = { apiBase: "" };\n');
console.log('built docs/ (' + Math.round(html.length / 1024) + ' KB)');
