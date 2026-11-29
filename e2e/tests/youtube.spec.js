const { mkdtemp, rm } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { expect, test: base } = require('@playwright/test');
const { getExtensionWorker, launchExtension, popupUrl } = require('../extension');

const watchUrl = 'https://www.youtube.com/watch?v=abcdefghijk';

const test = base.extend({
  extension: async ({}, use, testInfo) => {
    const profile = await mkdtemp(path.join(tmpdir(), 'youtube-mod-e2e-'));
    const errors = [];
    let context;
    try {
      context = await launchExtension(profile, true, ['--host-resolver-rules=MAP * ~NOTFOUND']);
      context.on('weberror', error => errors.push(error.error().stack));
      await context.route(/^https?:\/\//, route => {
        if (route.request().url() !== watchUrl) return route.abort();
        return route.fulfill({
          path: path.join(__dirname, 'fixtures', 'watch.html'),
          contentType: 'text/html; charset=utf-8',
        });
      });
      const worker = await getExtensionWorker(context);
      await use({ context, worker });
    } finally {
      try {
        try {
          if (errors.length) {
            await testInfo.attach('browser-errors', { body: errors.join('\n'), contentType: 'text/plain' });
          }
        } finally {
          await context?.close();
        }
      } finally {
        await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
      }
    }
  },
});

test('実際の設定画面がストレージへ保存し、動画ページにも変更を反映する', async ({ extension: { context, worker } }) => {
  expect(await worker.evaluate(() => chrome.runtime.getManifest().name)).toBe('Youtube_mod');
  const page = await context.newPage();
  await page.goto(watchUrl);
  const thanks = page.getByRole('button', { name: 'Thanks', includeHidden: true });
  await expect(thanks).toHaveCount(1);
  await expect(thanks).toBeHidden();

  const popup = await context.newPage();
  await popup.goto(popupUrl(worker));
  const setting = popup.locator('[name="hiddenThanks"]');
  await expect(setting).toBeEnabled();
  await expect(setting).toBeChecked();
  await setting.uncheck();
  await expect(thanks).toBeVisible();
  await popup.reload();
  await expect(setting).toBeEnabled();
  await expect(setting).not.toBeChecked();
});

test('新形式チャットの自動展開時に実拡張の MAIN world がスクロール要求を抑える', async ({ extension: { context } }) => {
  const page = await context.newPage();
  await page.goto(watchUrl);
  await expect(page.locator('#chat')).toBeVisible();
  await expect(page.locator('body')).toHaveAttribute('data-scroll-after-opening', '0');
  // ガードが解除された後はページ側のスクロールが再び動作する。
  await expect.poll(() => page.evaluate(() => {
    window.scrollTo(0, 400);
    return window.scrollY;
  })).toBe(400);
});

const windowToggle = page => page.getByRole('button', { name: 'ウィンドウ内フルスクリーン', exact: true });
const watchPlayer = page => page.locator('#movie_player');

async function changeWindowFullscreen(extension, enabled) {
  const popup = await extension.context.newPage();
  await popup.goto(popupUrl(extension.worker));
  const setting = popup.getByRole('checkbox', { name: 'ウィンドウ内フルスクリーン' });
  await expect(setting).toBeEnabled();
  await setting.setChecked(enabled);
  await expect(popup.locator('#status')).toHaveText('保存しました');
  return popup;
}

async function expectViewportPlayer(page) {
  await expect(watchPlayer(page)).toHaveJSProperty('id', 'movie_player');
  await expect(page.locator('#movie_player:popover-open')).toHaveCount(1);
  await expect.poll(() => watchPlayer(page).evaluate(node => {
    const { x, y, width, height } = node.getBoundingClientRect();
    return [x, y, width - innerWidth, height - innerHeight];
  })).toEqual([0, 0, 0, 0]);
  await expect(watchPlayer(page).locator('video')).toHaveCSS('object-fit', 'contain');
  expect(await page.evaluate(() => Boolean(document.fullscreenElement))).toBe(false);
}

test('通常モードで同じプレイヤーを最大化し、ボタンと Escape で復元する', async ({ extension }) => {
  const popup = await changeWindowFullscreen(extension, true);
  await popup.close();
  const page = await extension.context.newPage();
  await page.goto(watchUrl);
  const player = watchPlayer(page);
  const toggle = windowToggle(page);
  await expect(toggle).toHaveAttribute('aria-pressed', 'false');
  await expect(page.locator('#chat')).toBeVisible();
  const original = await player.boundingBox();
  const originalVideo = await player.locator('video').elementHandle();

  await toggle.click();
  await expectViewportPlayer(page);
  await expect(toggle).toHaveAttribute('aria-pressed', 'true');
  expect(await originalVideo.evaluate(node => node === document.querySelector('#movie_player video'))).toBe(true);
  await player.getByRole('button', { name: '再生' }).click();
  await expect(player).toHaveAttribute('data-play-clicks', '1');
  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-pressed', 'false');
  await expect(player).not.toHaveAttribute('popover');
  await expect.poll(() => player.boundingBox()).toEqual(original);

  await toggle.click();
  await expectViewportPlayer(page);
  await page.keyboard.press('Escape');
  await expect(toggle).toBeFocused();
  await expect(player).not.toHaveAttribute('popover');
  await expect.poll(() => player.boundingBox()).toEqual(original);
});

test('シアターモードからの最大化と復元、標準シアター切替との共存', async ({ extension }) => {
  await (await changeWindowFullscreen(extension, true)).close();
  const page = await extension.context.newPage();
  await page.goto(watchUrl);
  const root = page.locator('ytd-watch-flexy');
  const theater = page.getByRole('button', { name: 'シアター切替' });
  const toggle = windowToggle(page);
  await expect(toggle).toBeVisible();
  await theater.click();
  await expect(root).toHaveAttribute('theater', '');
  const width = (await watchPlayer(page).boundingBox()).width;

  await toggle.click();
  await expectViewportPlayer(page);
  await toggle.click();
  await expect(root).toHaveAttribute('theater', '');
  await expect.poll(async () => (await watchPlayer(page).boundingBox()).width).toBe(width);

  await toggle.click();
  await theater.click();
  await expect(root).not.toHaveAttribute('theater');
  await expect(watchPlayer(page)).not.toHaveAttribute('popover');
});

test('標準フルスクリーンへ切り替え、終了後はウィンドウ内ボタンが戻る', async ({ extension }) => {
  await (await changeWindowFullscreen(extension, true)).close();
  const page = await extension.context.newPage();
  await page.goto(watchUrl);
  const toggle = windowToggle(page);
  await toggle.click();
  await expectViewportPlayer(page);
  await page.getByRole('button', { name: '標準フルスクリーン' }).click();
  await expect(page.locator('#movie_player:fullscreen')).toHaveCount(1);
  await expect(watchPlayer(page)).not.toHaveAttribute('popover');
  await expect(toggle).toBeHidden();
  await page.evaluate(() => document.exitFullscreen());
  await expect(toggle).toHaveAttribute('aria-pressed', 'false');
});

test('SPA遷移と操作欄再生成後に最大化状態を残さず、ボタンを一つだけ表示する', async ({ extension }) => {
  await (await changeWindowFullscreen(extension, true)).close();
  const page = await extension.context.newPage();
  await page.goto(watchUrl);
  const toggle = windowToggle(page);
  await toggle.click();
  await expectViewportPlayer(page);

  await page.evaluate(() => document.dispatchEvent(new Event('yt-navigate-start')));
  await expect(toggle).toHaveCount(0);
  await expect(watchPlayer(page)).not.toHaveAttribute('popover');
  await page.evaluate(() => {
    history.pushState(null, '', '/watch?v=lmnopqrstuv');
    document.querySelector('ytd-watch-flexy').setAttribute('video-id', 'lmnopqrstuv');
    document.dispatchEvent(new Event('yt-navigate-finish'));
  });
  await expect(toggle).toHaveCount(1);
  await expect(toggle).toHaveAttribute('aria-pressed', 'false');

  await page.evaluate(() => {
    const controls = document.querySelector('.ytp-right-controls');
    const next = controls.cloneNode(true);
    controls.replaceWith(next);
  });
  await expect(toggle).toHaveCount(1);
  await toggle.click();
  await expectViewportPlayer(page);
  await page.evaluate(() => {
    history.pushState(null, '', '/');
    document.dispatchEvent(new Event('yt-navigate-finish'));
  });
  await expect(toggle).toHaveCount(0);
  await expect(watchPlayer(page)).not.toHaveAttribute('popover');
});

test('既定では無効で、設定の保存・反映と最大化中の無効化ができる', async ({ extension }) => {
  const page = await extension.context.newPage();
  await page.goto(watchUrl);
  await expect(page.locator('#chat')).toBeVisible();
  await expect(windowToggle(page)).toHaveCount(0);

  const popup = await changeWindowFullscreen(extension, true);
  await page.reload();
  await expect(windowToggle(page)).toHaveCount(1);
  await windowToggle(page).click();
  await expectViewportPlayer(page);

  await popup.reload();
  const setting = popup.getByRole('checkbox', { name: 'ウィンドウ内フルスクリーン' });
  await expect(setting).toBeEnabled();
  await expect(setting).toBeChecked();
  await setting.uncheck();
  await expect(popup.locator('#status')).toHaveText('保存しました');
  await expect(windowToggle(page)).toHaveCount(0);
  await expect(watchPlayer(page)).not.toHaveAttribute('popover');
  await expect(page.locator('#chat')).toBeVisible();
});
