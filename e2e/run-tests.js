const { existsSync } = require('node:fs');
const { spawnSync } = require('node:child_process');
const path = require('node:path');

const python = process.env.YOUTUBE_MOD_PYTHON || (process.platform === 'win32'
  ? path.join(__dirname, '.venv', 'Scripts', 'python.exe')
  : path.join(__dirname, '.venv', 'bin', 'python'));

function run(label, command, args) {
  console.log('\n=== ' + label + ' ===');
  const result = spawnSync(command, args, { cwd: __dirname, stdio: 'inherit' });
  if (result.error) console.error(result.error.message);
  if (result.status !== 0) process.exitCode = 1;
}

function runLegacy() {
  if (!process.env.YOUTUBE_MOD_PYTHON && !existsSync(python)) {
    console.error('Python 仮想環境がありません。e2e/README.md のセットアップを実行してください。');
    process.exitCode = 1;
    return;
  }
  run('Python Playwright', python, ['-X', 'utf8', '-B', 'run-legacy.py']);
}

if (process.argv[2] === 'legacy') {
  runLegacy();
} else {
  run('Node.js', process.execPath, ['--test', '../tests/background.test.cjs']);
  runLegacy();
  run('Playwright E2E', process.execPath, [require.resolve('@playwright/test/cli'), 'test']);
}
