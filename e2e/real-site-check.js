const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium, expect } = require('@playwright/test');
const { getExtensionWorker, popupUrl } = require('./extension');
const { chromePath, extensionPath, localDirectory, workDirectory } = require('./real-site');

const watchUrl = 'https://www.youtube.com/watch?v=abcdefghijk';
const fixture = path.join(__dirname, 'tests', 'fixtures', 'watch.html');
const viewport = { width: 1000, height: 720 };
const fullscreenSetting = page => page.getByRole('checkbox', { name: 'ウィンドウ内フルスクリーン' });

async function launchOffline(profile, recordVideo) {
  const context = await chromium.launchPersistentContext(profile, {
    executablePath: chromePath(),
    headless: true,
    viewport,
    recordVideo,
    ignoreDefaultArgs: ['--disable-extensions'],
    args: [
      '--enable-unsafe-extension-debugging',
      '--host-resolver-rules=MAP * ~NOTFOUND',
      '--disable-background-networking',
      '--no-proxy-server',
    ],
  });
  await context.route(/^https?:\/\//, route => {
    if (route.request().url() === watchUrl) {
      return route.fulfill({ path: fixture, contentType: 'text/html; charset=utf-8' });
    }
    return route.abort();
  });
  return context;
}

async function openSettings(context) {
  const session = await context.browser().newBrowserCDPSession();
  try {
    await session.send('Extensions.loadUnpacked', { path: extensionPath });
  } finally {
    await session.detach();
  }
  const page = context.pages()[0];
  await page.goto(popupUrl(await getExtensionWorker(context)));
  await expect(fullscreenSetting(page)).toBeEnabled();
  return page;
}

async function check() {
  localDirectory(workDirectory);
  const runs = localDirectory(path.join(workDirectory, 'checks'));
  const run = fs.mkdtempSync(path.join(runs, 'run-'));
  const profile = path.join(run, 'profile');
  const artifacts = path.join(run, 'artifacts');
  const screenshot = path.join(artifacts, 'watch.png');
  const context = await launchOffline(profile, { dir: artifacts, size: viewport });
  try {
    const page = await openSettings(context);
    const manifest = require('../manifest.json');
    assert.equal(await page.evaluate(() => chrome.runtime.getManifest().version_name), manifest.version_name);

    await expect(fullscreenSetting(page)).toBeChecked();
    await fullscreenSetting(page).uncheck();
    await expect(page.locator('#status')).toHaveText('保存しました');

    await page.goto(watchUrl);
    await page.locator('#fixture-play').click();
    await expect(page.locator('#thanks')).toHaveCSS('display', 'none', { timeout: 5000 });
    const result = await page.evaluate(() => ({
      video: document.querySelector('video.html5-main-video')?.tagName,
      clicks: document.querySelector('#movie_player')?.dataset.playClicks,
      thanksHidden: getComputedStyle(document.querySelector('#thanks')).display === 'none',
    }));
    assert.deepEqual(result, { video: 'VIDEO', clicks: '1', thanksHidden: true });
    await page.evaluate(() => localStorage.setItem('youtube-mod-offline-check', 'persisted'));
    await page.screenshot({ path: screenshot });
  } finally {
    await context.close();
  }
  assert.ok(fs.statSync(screenshot).size > 0);
  const recordings = fs.readdirSync(artifacts).filter(file => file.endsWith('.webm'));
  assert.equal(recordings.length, 1);
  assert.ok(fs.statSync(path.join(artifacts, recordings[0])).size > 0);

  const restarted = await launchOffline(profile);
  try {
    const page = await openSettings(restarted);
    await expect(fullscreenSetting(page)).not.toBeChecked();
    await fullscreenSetting(page).check();
    await expect(page.locator('#status')).toHaveText('保存しました');
    await page.goto(watchUrl);
    assert.equal(await page.evaluate(() => localStorage.getItem('youtube-mod-offline-check')), 'persisted');
  } finally {
    await restarted.close();
  }
  const restartedAgain = await launchOffline(profile);
  try {
    const page = await openSettings(restartedAgain);
    await expect(fullscreenSetting(page)).toBeChecked();
  } finally {
    await restartedAgain.close();
  }

  console.log('通常の Chrome で、開発版の動作、クリック、DOM と JavaScript、画像・動画の保存、再起動後の模擬データとウィンドウ内フルスクリーン設定（OFF・ON）の保持を確認しました。');
  console.log(`画像・動画の保存先 ${path.relative(extensionPath, artifacts)}`);
}

check().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
