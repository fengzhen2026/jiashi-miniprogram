'use strict';

const { spawnSync } = require('child_process');
const path = require('path');

const files = ['basic.js', 'query.js', 'write.js', 'proactive.js', 'http.js'];
let failed = 0;
files.forEach(function (f) {
  const r = spawnSync(process.execPath, [path.join(__dirname, f)], { encoding: 'utf8' });
  const out = (r.stdout || '').trim().split('\n').filter(function (l) { return /RESULT|FAIL/.test(l); }).join('\n');
  console.log(f + ' → ' + out);
  if (r.status !== 0) failed++;
});
console.log('P2 SERVER ALL: ' + (failed ? failed + ' suite(s) FAILED' : 'ALL ' + files.length + ' SUITES PASSED'));
if (failed) process.exit(1);
