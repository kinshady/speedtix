// Runs every test file in this folder:  npm test
const { spawnSync } = require('child_process');
const path = require('path');
const files = ['logic.test.js', 'password-reset.test.js', 'lifecycle.test.js'];
let failed = 0;
for (const f of files) {
  console.log(`\n=== ${f} ===`);
  const r = spawnSync(process.execPath, ['--no-warnings', path.join(__dirname, f)], { stdio: 'inherit' });
  if (r.status !== 0) { failed++; console.log(`!! ${f} FAILED`); }
}
console.log(failed ? `\n${failed} test file(s) failed` : '\nAll test files passed');
process.exit(failed ? 1 : 0);
