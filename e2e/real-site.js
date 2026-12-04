const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');

const extensionPath = fs.realpathSync(path.resolve(__dirname, '..'));
const workDirectory = path.join(extensionPath, 'e2e', '.real-site');
const restrictionSelector = [
  '#captcha-form',
  'iframe[src*="recaptcha"]',
  'ytd-consent-bump-v2-lightbox',
  'ytd-enforcement-message-view-model',
].join(', ');

function localDirectory(directory) {
  fs.mkdirSync(directory, { recursive: true });
  if (path.relative(directory, fs.realpathSync(directory))) {
    throw new Error('実サイト用ディレクトリにリンクやジャンクションは使用できません。');
  }
  return directory;
}

function chromePath() {
  const installationRoots = [
    process.env.ProgramW6432,
    process.env.ProgramFiles,
    process.env['ProgramFiles(x86)'],
    process.env.LOCALAPPDATA,
  ];
  for (const root of installationRoots.filter(Boolean)) {
    const executable = path.join(root, 'Google', 'Chrome', 'Application', 'chrome.exe');
    if (fs.existsSync(executable)) return executable;
  }
  throw new Error('通常の Google Chrome を Windows の標準インストール先にインストールしてください。');
}

function liveProfile() {
  localDirectory(workDirectory);
  return localDirectory(path.join(workDirectory, 'profile'));
}

function openChrome() {
  const chrome = spawn(chromePath(), [
    `--user-data-dir=${liveProfile()}`,
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-background-mode',
    'chrome://extensions/',
  ], { stdio: 'ignore' });
  return new Promise((resolve, reject) => {
    chrome.once('error', () => reject(new Error('実サイト用 Chrome を起動できませんでした。')));
    chrome.once('spawn', () => console.log('専用プロファイルで Chrome を起動しました。終了時はこのプロファイルのウィンドウをすべて閉じてください。'));
    chrome.once('exit', code => {
      if (code === 0) resolve();
      else reject(new Error('実サイト用 Chrome が異常終了しました。'));
    });
  });
}

function watchUrl(input) {
  const match = /^https:\/\/www\.youtube\.com\/watch\?v=([A-Za-z0-9_-]{11})$/.exec(input ?? '');
  if (!match || match[0] !== input) {
    throw new Error('https://www.youtube.com/watch?v=動画ID の形式で動画を1件指定してください。');
  }
  return match[0];
}

async function inspect(url) {
  const { chromium } = require('@playwright/test');
  const profile = liveProfile();
  const context = await chromium.launchPersistentContext(profile, {
    executablePath: chromePath(),
    headless: false,
    viewport: null,
    ignoreDefaultArgs: ['--disable-extensions'],
  }).catch(() => {
    throw new Error('実サイト用 Chrome を操作できませんでした。専用プロファイルのウィンドウを閉じてから確認してください。');
  });
  try {
    const page = context.pages()[0] ?? await context.newPage();
    let result;
    try {
      await page.goto(url, { waitUntil: 'commit', timeout: 15_000 });
      if (page.url() !== url) {
        throw new Error('動画ページから転送されました。');
      }
      await page.locator(`#movie_player, ${restrictionSelector}`).first().waitFor({
        state: 'attached', timeout: 10_000,
      });
      result = await page.evaluate(({ target, restrictions }) => {
        if (location.href !== target || document.querySelector(restrictions)) return null;
        return {
          player: Boolean(document.querySelector('#movie_player')),
          theater: Boolean(document.querySelector('ytd-watch-flexy[theater]')),
          chatFrame: Boolean(document.querySelector('ytd-live-chat-frame')),
        };
      }, { target: url, restrictions: restrictionSelector });
    } catch {
      throw new Error('動画ページの確認を中断しました。転送、追加認証、警告画面がある場合は手動で状態を確認してください。');
    }
    if (!result) {
      throw new Error('転送または制限画面を検出したため確認を中断しました。');
    }
    console.log(JSON.stringify(result));
  } finally {
    await context.close();
  }
}

async function main([command, authorization, url, ...extra]) {
  if (command === 'open' && authorization === undefined) {
    await openChrome();
    return;
  }
  if (command === 'inspect' && authorization === '--authorized-by-youtube' && extra.length === 0) {
    await inspect(watchUrl(url));
    return;
  }
  throw new Error('実サイトの自動調査には YouTube の事前の書面による許可が必要です。手順は e2e/REAL_SITE.md を参照してください。');
}

if (require.main === module) {
  main(process.argv.slice(2)).catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  });
}

module.exports = { chromePath, extensionPath, localDirectory, workDirectory };
