const { mkdtemp, readFile, rm } = require('node:fs/promises');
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
  const manifest = await worker.evaluate(() => chrome.runtime.getManifest());
  expect(manifest.name).toBe('Youtube_mod');
  const page = await context.newPage();
  await page.goto(watchUrl);
  const thanks = page.getByRole('button', { name: 'Thanks', includeHidden: true });
  await expect(thanks).toHaveCount(1);
  await expect(thanks).toBeHidden();

  const popup = await context.newPage();
  await popup.goto(popupUrl(worker));
  await expect(popup.locator('#version')).toHaveText('v' + (manifest.version_name || manifest.version));
  const setting = popup.locator('[name="hiddenThanks"]');
  await expect(setting).toBeEnabled();
  await expect(setting).toBeChecked();
  await setting.uncheck();
  await expect(thanks).toBeVisible();
  await popup.reload();
  await expect(setting).toBeEnabled();
  await expect(setting).not.toBeChecked();
});

test('REQ-04 デバッグログは設定変更を反映し、DOM 待機と遷移を必要な回数だけ記録する', async ({ extension: { context, worker } }) => {
  const page = await context.newPage();
  const detailed = [];
  page.on('console', message => {
    if (message.type() === 'debug' && message.text().startsWith('[youtube_mod]')) detailed.push(message.text());
  });
  const fixture = await readFile(path.join(__dirname, 'fixtures', 'watch.html'), 'utf8');
  await page.route(watchUrl, route => route.fulfill({
    body: fixture.replace('video-id="abcdefghijk"', 'video-id="wrong-video"'),
    contentType: 'text/html; charset=utf-8',
  }));
  await worker.evaluate(() => chrome.storage.local.set({ youtubeModSettings: { debug: true } }));
  await page.goto(watchUrl);
  const count = event => detailed.filter(line => line.includes(event)).length;
  const root = page.locator('ytd-watch-flexy');
  await expect.poll(() => count('[navigation] watch-root:waiting')).toBe(1);
  expect(count('[settings] loaded')).toBe(1);
  expect(count('[init] start')).toBe(1);
  expect(count('[init] ready')).toBe(1);
  await expect(root.locator('.ytmod-window-fullscreen-button')).toHaveCount(0);

  // 再試行を挟んでも、同じ DOM 待機は一度だけ報告する。
  await page.evaluate(async () => {
    for (let i = 0; i < 3; i++) {
      document.dispatchEvent(new Event('yt-page-data-updated'));
      await new Promise(resolve => setTimeout(resolve, 175));
    }
  });
  expect(count('[navigation] watch-root:waiting')).toBe(1);
  await root.evaluate(element => element.setAttribute('video-id', 'abcdefghijk'));
  const button = page.locator('.ytmod-window-fullscreen-button');
  await expect(button).toBeVisible();
  await expect.poll(() => count('[navigation] watch-root:ready')).toBe(1);
  expect(detailed.find(line => line.includes('watch-root:ready'))).toMatch(/waitedMs=[1-9][0-9]*/);
  await expect.poll(() => count('[chat] replay:requested')).toBe(1);
  expect(count('BUG-11')).toBeGreaterThan(0);
  await button.click();
  await page.keyboard.press('Escape');
  await expect.poll(() => count('[window-fullscreen] enter')).toBe(1);
  await expect.poll(() => count('[window-fullscreen] exit')).toBe(1);

  await worker.evaluate(() => chrome.storage.local.set({ youtubeModSettings: { debug: true, flowChatFontSize: 75 } }));
  await expect.poll(() => count('[settings] change flowChatFontSize=75')).toBe(1);
  await page.evaluate(() => {
    history.pushState({}, '', '?v=abcdefghijk&token=private-test-value');
    document.dispatchEvent(new Event('yt-navigate-finish'));
  });
  await expect.poll(() => count('[navigation] changed')).toBe(2);
  expect(detailed.join('\n')).not.toMatch(/private-test-value|abcdefghijk/);

  await worker.evaluate(() => chrome.storage.local.set({ youtubeModSettings: { debug: false, hiddenThanks: false } }));
  await expect(page.getByRole('button', { name: 'Thanks' })).toBeVisible();
  await expect(page.locator('#movie_player')).not.toHaveClass(/ytmod-window-fullscreen/);
  const previousCount = detailed.length;
  await button.click();
  await expect(page.locator('#movie_player')).toHaveClass(/ytmod-window-fullscreen/);
  await page.keyboard.press('Escape');
  await expect(page.locator('#movie_player')).not.toHaveClass(/ytmod-window-fullscreen/);
  expect(detailed).toHaveLength(previousCount);

  const session = await context.newCDPSession(page);
  const worlds = [];
  session.on('Runtime.executionContextCreated', ({ context }) => worlds.push(context));
  await session.send('Runtime.enable');
  const world = worlds.find(entry => entry.name === 'Youtube_mod');
  expect(world).toBeDefined();
  const { exceptionDetails } = await session.send('Runtime.evaluate', {
    contextId: world.id,
    expression: "document.querySelector('#movie_player').showPopover = () => { throw new Error('popover fixture failure'); }",
  });
  expect(exceptionDetails).toBeUndefined();
  const warning = page.waitForEvent('console', message =>
    message.type() === 'warning' && message.text().includes('popover fixture failure'));
  await button.click();
  await warning;
  await expect(page.locator('#movie_player')).not.toHaveClass(/ytmod-window-fullscreen/);
  await session.detach();
  // 新しいドキュメントの初期化でも OFF を確認する。
  await page.goto(watchUrl);
  await root.evaluate(element => element.setAttribute('video-id', 'abcdefghijk'));
  await expect(button).toBeVisible();
  expect(detailed).toHaveLength(previousCount);
});

test('REQ-04 DOM 取得失敗の既存 WARN はデバッグ OFF でも出力する', async ({ extension: { context, worker } }) => {
  const page = await context.newPage();
  const playlistUrl = 'https://www.youtube.com/playlist?list=WL';
  await page.route(playlistUrl, route => route.fulfill({
    body: '<!doctype html><ytd-playlist-video-renderer></ytd-playlist-video-renderer>',
    contentType: 'text/html; charset=utf-8',
  }));
  await worker.evaluate(() => chrome.storage.local.set({ youtubeModSettings: { watchLaterRemoveButton: true } }));
  await page.goto(playlistUrl);
  const warning = page.waitForEvent('console', message =>
    message.type() === 'warning' && message.text().includes('[youtube_mod] 削除メニューが見つかりません。'));
  await page.locator('.ytmod-remove-button').click();
  await warning;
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

for (const theater of [false, true]) {
  test(`BUG-11 ${theater ? 'シアター' : '通常'}モードで遅れて展開したチャットがページをスクロールさせない`, async ({ extension: { context } }) => {
    const page = await context.newPage();
    await page.setViewportSize({ width: 1000, height: 720 });
    await page.addInitScript(() => {
      // 自動クリックとパネル描画の間にユーザーが読み進めるケースを作る。
      document.addEventListener('click', event => {
        if (event.isTrusted || event.target.id !== 'teaser') return;
        event.stopImmediatePropagation();
        const { dataset } = document.body;
        dataset.teaserRequested = Number(dataset.teaserRequested || 0) + 1;
      }, true);
    });
    await page.goto(watchUrl);
    await expect(page.locator('body')).toHaveAttribute('data-teaser-requested', '1');
    await page.evaluate(theater => {
      const root = document.querySelector('ytd-watch-flexy');
      root.toggleAttribute('theater', theater);
      const slot = document.querySelector('#fixture-player-slot');
      slot.id = 'full-bleed-container';
      const player = slot.querySelector('#movie_player');
      player.style.height = 'auto';
      player.style.aspectRatio = '16 / 9';
      const content = slot.nextElementSibling;
      content.style.paddingTop = '140px';
      content.innerHTML = '<p id="description-anchor">画面に表示中の説明文</p>';
      root.insertAdjacentHTML('beforeend', '<div id="panels-full-bleed-container"></div>');
      document.querySelector('#secondary-inner').style.minHeight = '1px';
    }, theater);
    await expect(page.locator('html')).not.toHaveClass(/ytmod-chat-scroll-guard/);
    await page.mouse.move(940, 620);
    await page.mouse.wheel(0, 460);
    await expect.poll(() => page.evaluate(() => scrollY)).toBe(460);

    const observation = await page.evaluate(async theater => {
      const player = document.querySelector('#movie_player');
      const secondary = document.querySelector('#secondary-inner');
      const panel = document.querySelector('#panels-full-bleed-container');
      const positions = [];
      const sample = phase => positions.push({
        phase, t: Math.round(performance.now()), y: scrollY, top: document.scrollingElement.scrollTop,
      });
      const onScroll = () => sample('scroll');
      let resizeCount = 0;
      const onResize = event => {
        if (!event.isTrusted) resizeCount++;
        sample('resize');
      };
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      const initialWidth = player.offsetWidth;
      sample('before');
      window.addEventListener('scroll', onScroll);
      window.addEventListener('resize', onResize);
      panel.innerHTML = '<ytd-live-chat-frame id="chat"><button id="close-replay">チャットを閉じる</button></ytd-live-chat-frame>';
      panel.querySelector('#close-replay').onclick = event => event.currentTarget.closest('#chat').remove();
      try {
        await new Promise((resolve, reject) => {
          const expires = performance.now() + 3000;
          let afterLayoutFrames = 0;
          function frame() {
            sample('frame');
            if (secondary.querySelector('#chat') && (!theater || resizeCount >= 3)) afterLayoutFrames++;
            if (afterLayoutFrames >= 4) resolve();
            else if (performance.now() >= expires) reject(new Error('チャットの移動または拡幅が実行されませんでした'));
            else requestAnimationFrame(frame);
          }
          requestAnimationFrame(frame);
        });
      } finally {
        window.removeEventListener('scroll', onScroll);
        window.removeEventListener('resize', onResize);
      }
      return { initialWidth, finalWidth: player.offsetWidth, positions };
    }, theater);
    expect([observation.initialWidth, observation.finalWidth]).toEqual(theater ? [740, 1000] : [560, 560]);
    await expect(page.locator('html')).not.toHaveClass(/ytmod-chat-layout-no-anchor/);
    expect(observation.positions.filter(({ y, top }) => y !== 460 || top !== 460)).toEqual([]);
    await expect(page.locator('#secondary-inner #chat')).toBeVisible();
    await page.mouse.wheel(0, 200);
    await expect.poll(() => page.evaluate(() => scrollY)).toBe(660);

    await page.getByRole('button', { name: 'チャットを閉じる' }).click();
    await expect(page.locator('#chat')).toHaveCount(0);
    await expect(page.locator('ytd-watch-flexy')).not.toHaveClass(/ytmod-theater-wide/);
    await expect(page.locator('body')).toHaveAttribute('data-teaser-requested', '1');
    await page.locator('#teaser').click();
    await expect(page.locator('#chat')).toBeVisible();

    await page.evaluate(() => {
      document.dispatchEvent(new Event('yt-navigate-start'));
      document.querySelector('#secondary-inner').replaceChildren();
      document.querySelector('ytd-watch-flexy').setAttribute('video-id', 'lmnopqrstuv');
      history.pushState({}, '', '/watch?v=lmnopqrstuv');
      document.dispatchEvent(new Event('yt-navigate-finish'));
    });
    await expect(page.locator('body')).toHaveAttribute('data-teaser-requested', '2');
  });
}

const windowToggle = page => page.getByRole('button', { name: 'ウィンドウ内フルスクリーン', exact: true });
const watchPlayer = page => page.locator('#movie_player');

const windowFullscreenSetting = popup => popup.getByRole('checkbox', { name: 'ウィンドウ内フルスクリーン' });

async function openSettings({ context, worker }) {
  const popup = await context.newPage();
  await popup.goto(popupUrl(worker));
  await expect(windowFullscreenSetting(popup)).toBeEnabled();
  return popup;
}

async function setWindowFullscreen(popup, enabled) {
  await windowFullscreenSetting(popup).setChecked(enabled);
  await expect(popup.locator('#status')).toHaveText('保存しました');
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

async function expectCenteredWindowIcon(toggle) {
  await expect.poll(() => toggle.evaluate(button => {
    const control = button.getBoundingClientRect();
    const icon = button.querySelector('svg').getBoundingClientRect();
    const dx = icon.x + icon.width / 2 - (control.x + control.width / 2);
    const dy = icon.y + icon.height / 2 - (control.y + control.height / 2);
    return Math.max(Math.abs(dx), Math.abs(dy));
  })).toBeLessThan(1);
}

// 模擬プレイヤーは viewport の resize で現在のプレイヤー枠を測り、映像のインライン寸法を更新する。
function setupWindowFullscreenResizeFixture() {
  const root = document.querySelector('ytd-watch-flexy');
  const player = root.querySelector('#movie_player');
  const slot = player.parentElement;
  const video = player.querySelector('video');
  const container = video.parentElement;
  slot.style.position = 'relative';
  slot.style.paddingTop = '40px';
  player.style.margin = '0 auto';
  const style = document.createElement('style');
  style.textContent = `
    #fixture-player-slot { height: auto; }
    #movie_player { width: 56vw; height: auto; aspect-ratio: 16 / 9; }
    ytd-watch-flexy[theater] #movie_player { width: 74vw; }
    #movie_player .html5-video-container, #movie_player video { position: absolute; }
  `;
  document.head.append(style);

  const events = [];
  let frame = 0;
  const bounds = node => {
    const rect = node.getBoundingClientRect();
    return [rect.x, rect.y, rect.width, rect.height].map(value => Math.round(value * 100) / 100);
  };
  function sample() {
    return {
      viewport: [innerWidth, innerHeight],
      scroll: [scrollX, scrollY],
      fullscreen: Boolean(document.fullscreenElement),
      active: player.matches(':popover-open'),
      slot: bounds(slot),
      player: bounds(player),
      container: bounds(container),
      video: bounds(video),
      inline: [container.style.width, container.style.height, video.style.width, video.style.height, video.style.left, video.style.top],
    };
  }
  function layout() {
    frame = 0;
    const { width, height } = player.getBoundingClientRect();
    const videoWidth = Math.min(width, height * 4 / 3);
    const videoHeight = videoWidth * 3 / 4;
    Object.assign(container.style, { width: width + 'px', height: height + 'px' });
    Object.assign(video.style, {
      width: videoWidth + 'px', height: videoHeight + 'px',
      left: (width - videoWidth) / 2 + 'px', top: (height - videoHeight) / 2 + 'px',
    });
    events.push({ type: 'layout', ...sample() });
  }
  window.addEventListener('resize', event => {
    events.push({ type: 'resize', trusted: event.isTrusted, ...sample() });
    if (!frame) frame = requestAnimationFrame(layout);
  });
  layout();
  window.windowFullscreenResizeFixture = { sample, events };
}

async function prepareWindowResizeWatch(extension, theater) {
  const popup = await openSettings(extension);
  await expect(windowFullscreenSetting(popup)).toBeChecked();
  // チャット移動の再計算を除き、ウィンドウ内全画面の解除の作用を測る。
  await popup.getByRole('checkbox', { name: 'チャット移動・シアター拡幅' }).uncheck();
  await expect(popup.locator('#status')).toHaveText('保存しました');
  await popup.close();
  const page = await extension.context.newPage();
  await page.setViewportSize({ width: 1000, height: 720 });
  await page.goto(watchUrl);
  const toggle = windowToggle(page);
  await expect(toggle).toBeVisible();
  await expect(page.locator('#chat')).toBeVisible();
  await expect(page.locator('html')).not.toHaveClass(/ytmod-chat-scroll-guard/);
  if (theater) {
    await page.getByRole('button', { name: 'シアター切替' }).click();
    await expect(page.locator('ytd-watch-flexy')).toHaveAttribute('theater', '');
  }
  await page.evaluate(setupWindowFullscreenResizeFixture);
  await page.evaluate(() => window.scrollTo(0, 24));
  await expect.poll(() => page.evaluate(() => scrollY)).toBe(24);
  return page;
}

function windowResizeGeometry(page) {
  return page.evaluate(() => window.windowFullscreenResizeFixture.sample());
}

async function expectWindowResizeLayout(page, width, height, active) {
  await expect.poll(() => page.evaluate(() => {
    const layouts = window.windowFullscreenResizeFixture.events.filter(event => event.type === 'layout');
    const last = layouts.at(-1);
    return [...last.viewport, last.active];
  })).toEqual([width, height, active]);
}

for (const theater of [false, true]) {
  test(`BUG-17 ${theater ? 'シアター' : '通常'}で viewport の往復を繰り返した後も Escape で映像の寸法・位置が復元される`, async ({ extension }, testInfo) => {
    const page = await prepareWindowResizeWatch(extension, theater);
    const initial = await windowResizeGeometry(page);
    try {
      await page.keyboard.press('Shift+F');
      await expectViewportPlayer(page);
      await page.keyboard.press('Escape');
      await expect.poll(() => windowResizeGeometry(page)).toEqual(initial);
      expect(await page.evaluate(() => window.windowFullscreenResizeFixture.events.filter(event => event.type === 'resize'))).toEqual([]);
      await page.keyboard.press('Shift+F');
      await expectViewportPlayer(page);
      // F11 のようなサイズの往復を模擬する。ブラウザの F11 キー操作は行わない。
      for (let i = 0; i < 2; i++) {
        await page.setViewportSize({ width: 1440, height: 900 });
        await expectViewportPlayer(page);
        await expectWindowResizeLayout(page, 1440, 900, true);
        await page.setViewportSize({ width: 1000, height: 720 });
        await expectViewportPlayer(page);
        await expectWindowResizeLayout(page, 1000, 720, true);
      }
      await page.keyboard.press('Escape');
      await expect(windowToggle(page)).toBeFocused();
      await expect(watchPlayer(page)).not.toHaveAttribute('popover');
      await expect.poll(() => windowResizeGeometry(page)).toEqual(initial);
      await expect(page.locator('#chat')).toBeVisible();
      const restoreEvents = await page.evaluate(() => window.windowFullscreenResizeFixture.events.filter(event =>
        event.type === 'resize' && !event.trusted && !event.active));
      expect(restoreEvents).toHaveLength(1);
    } finally {
      await testInfo.attach('window-resize-geometry', {
        contentType: 'application/json',
        body: JSON.stringify({ initial, final: await windowResizeGeometry(page),
          events: await page.evaluate(() => window.windowFullscreenResizeFixture.events) }, null, 2),
      });
    }
  });
}

test('BUG-17 リサイズ後の Shift+F 解除は現在の viewport で復元し、ホイール操作を維持する', async ({ extension }) => {
  const page = await prepareWindowResizeWatch(extension, false);
  await page.setViewportSize({ width: 880, height: 660 });
  await expectWindowResizeLayout(page, 880, 660, false);
  const natural = await windowResizeGeometry(page);
  await page.setViewportSize({ width: 1000, height: 720 });
  await expectWindowResizeLayout(page, 1000, 720, false);

  await page.keyboard.press('Shift+F');
  await expectViewportPlayer(page);
  await page.setViewportSize({ width: 880, height: 660 });
  await expectViewportPlayer(page);
  await expectWindowResizeLayout(page, 880, 660, true);
  await page.keyboard.press('Shift+F');
  await expect(watchPlayer(page)).not.toHaveAttribute('popover');
  await expect.poll(() => windowResizeGeometry(page)).toEqual(natural);

  await page.mouse.move(820, 540);
  await page.mouse.wheel(0, 200);
  await expect.poll(() => page.evaluate(() => scrollY)).toBe(natural.scroll[1] + 200);
});

test('BUG-18 縦長のウィンドウ内全画面でページ位置と操作欄を維持し、連続ホイールで音量を調節できる', async ({ extension }) => {
  const page = await prepareWindowResizeWatch(extension, false);
  await page.setViewportSize({ width: 540, height: 860 });
  const player = watchPlayer(page);
  await player.evaluate(node => {
    const controls = node.querySelector('.ytp-chrome-bottom');
    const progress = document.createElement('div');
    progress.className = 'ytp-progress-bar';
    progress.style.cssText = 'position:absolute; inset:auto 0 100%; height:5px; background:white';
    controls.prepend(progress);

    const video = node.querySelector('video');
    video.volume = 0.5;
    node.addEventListener('wheel', event => {
      video.volume += event.deltaY > 0 ? -0.05 : 0.05;
    }, { passive: true });
  });

  await page.keyboard.press('Shift+F');
  await expectViewportPlayer(page);
  const bottom = player.locator('.ytp-chrome-bottom');
  const controls = [bottom.locator('.ytp-progress-bar'), ...await bottom.locator('button').all()];
  const geometry = () => Promise.all(controls.map(control => control.boundingBox()));
  const initial = await geometry();
  for (const { x, y, width, height } of initial) {
    expect(x).toBeGreaterThanOrEqual(0);
    expect(y).toBeGreaterThanOrEqual(0);
    expect(x + width).toBeLessThanOrEqual(540);
    expect(y + height).toBeLessThanOrEqual(860);
  }

  await page.evaluate(() => {
    document.documentElement.dataset.scrollDuringFullscreen = '0';
    window.addEventListener('scroll', () => {
      document.documentElement.dataset.scrollDuringFullscreen = '1';
    }, { once: true });
  });
  await page.mouse.move(270, 430);
  for (const [delta, volume] of [[120, 0.35], [-120, 0.5]]) {
    for (let i = 0; i < 3; i++) await page.mouse.wheel(0, delta);
    await expect.poll(() => player.locator('video').evaluate(video => video.volume)).toBeCloseTo(volume);
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    expect(await page.evaluate(() => scrollY)).toBe(24);
    await expect(page.locator('html')).toHaveAttribute('data-scroll-during-fullscreen', '0');
    expect(await geometry()).toEqual(initial);
  }
  await expect(page.locator('html')).toHaveCSS('overflow-y', 'hidden');
  expect(await page.evaluate(() => document.documentElement.clientWidth)).toBe(540);

  await page.keyboard.press('Escape');
  await expect(player).not.toHaveAttribute('popover');
  expect(await page.evaluate(() => scrollY)).toBe(24);
  await page.mouse.wheel(0, 120);
  await expect.poll(() => page.evaluate(() => scrollY)).toBe(144);
});

test('通常モードで同じプレイヤーを最大化し、ボタンと Escape で復元する', async ({ extension }) => {
  const page = await extension.context.newPage();
  await page.goto(watchUrl);
  const player = watchPlayer(page);
  const toggle = windowToggle(page);
  await expect(toggle).toHaveAttribute('aria-pressed', 'false');
  await expect(page.locator('#chat')).toBeVisible();
  const original = await player.boundingBox();
  const originalVideo = await player.locator('video').elementHandle();
  await expectCenteredWindowIcon(toggle);

  await toggle.click();
  await expectViewportPlayer(page);
  await expect(toggle).toHaveAttribute('aria-pressed', 'true');
  await expectCenteredWindowIcon(toggle);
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

test('Flow Chat の本文とアイコンをウィンドウ内全画面中に拡縮する', async ({ extension }) => {
  const page = await extension.context.newPage();
  await page.goto(watchUrl);
  const toggle = windowToggle(page);
  await expect(toggle).toBeVisible();
  await page.evaluate(() => {
    // Flow Chat 0.1.3 が生成する1行、2行、ステッカーの構造を模擬する。
    const container = document.querySelector('#movie_player .html5-video-container');
    container.insertAdjacentHTML('beforeend', `
      <div class="ylcf-flow-message" id="flow-one-line" style="position:absolute;left:0;top:24px;width:200px;line-height:32px">
        <img id="flow-avatar" alt="投稿者アイコン" width="20" height="16" style="margin-right:4px"><span id="flow-author">投稿者</span><span>:</span><span data-flow-body style="display:inline-block">コメント 😀</span>
      </div>
      <div class="ylcf-flow-message" id="flow-super-chat">
        <img id="flow-paid-avatar" alt="投稿者アイコン"><div><span>投稿者と金額</span><span data-flow-body>スーパーチャット</span></div>
      </div>
      <div class="ylcf-flow-message" id="flow-sticker">
        <img id="flow-sticker-avatar" alt="投稿者アイコン"><div><span>投稿者</span><span id="flow-sticker-amount">金額</span></div><img id="flow-sticker-image" alt="ステッカー">
      </div>
      <span id="fixture-other-overlay">ほかの表示</span>
    `);
    document.querySelector('#flow-one-line').animate([
      { transform: 'translateX(600px)' }, { transform: 'translateX(-200px)' }
    ], { duration: 5000 }).pause();
  });

  const body = page.locator('#flow-one-line [data-flow-body]');
  const avatar = page.locator('#flow-avatar');
  const avatarBounds = () => avatar.evaluate(node => {
    const { right, width, height } = node.getBoundingClientRect();
    return { width, height, gap: node.nextElementSibling.getBoundingClientRect().left - right };
  });
  const paidBody = page.locator('#flow-super-chat [data-flow-body]');
  const layout = () => page.locator('#flow-one-line').evaluate(message => {
    const style = getComputedStyle(message);
    const { effect } = message.getAnimations()[0];
    return {
      width: message.offsetWidth, height: message.offsetHeight, top: style.top, lineHeight: style.lineHeight,
      duration: effect.getTiming().duration, positions: effect.getKeyframes().map(frame => frame.transform)
    };
  });

  await expect(body).toHaveCSS('scale', 'none');
  await expect(avatar).toHaveCSS('scale', 'none');
  await expect(paidBody).toHaveCSS('scale', 'none');
  const originalLayout = await layout();
  const originalAvatar = await avatarBounds();
  const originalTextWidth = await body.evaluate(node => node.getBoundingClientRect().width);
  await toggle.click();
  await expectViewportPlayer(page);
  await expect(body).toHaveCSS('scale', '0.7');
  await expect(paidBody).toHaveCSS('scale', '0.7');
  for (const selector of ['#flow-avatar', '#flow-paid-avatar', '#flow-sticker-avatar']) {
    await expect(page.locator(selector)).toHaveCSS('scale', '0.7');
  }
  for (const selector of ['#flow-author', '#flow-sticker-amount', '#flow-sticker-image', '#fixture-other-overlay']) {
    await expect(page.locator(selector)).toHaveCSS('scale', 'none');
  }
  expect(await layout()).toEqual(originalLayout);
  expect(await body.evaluate(node => node.getBoundingClientRect().width)).toBeCloseTo(originalTextWidth * 0.7, 2);
  await page.locator('#flow-one-line').evaluate(message => {
    const newMessage = message.cloneNode(true);
    newMessage.id = 'flow-new';
    newMessage.firstElementChild.removeAttribute('id');
    message.after(newMessage);
  });
  await expect(page.locator('#flow-new [data-flow-body]')).toHaveCSS('scale', '0.7');

  const popup = await openSettings(extension);
  const slider = popup.getByRole('slider', { name: 'Flow Chat 文字・アイコンサイズ' });
  await expect(slider).toBeEnabled();
  await slider.press('End');
  await expect(body).toHaveCSS('scale', '1.5');
  await expect(paidBody).toHaveCSS('scale', '1.5');
  await expect(avatar).toHaveCSS('scale', '1.5');
  const enlarged = await avatarBounds();
  expect(enlarged.width).toBeCloseTo(originalAvatar.width * 1.5);
  expect(enlarged.height).toBeCloseTo(originalAvatar.height * 1.5);
  expect(enlarged.gap).toBeCloseTo(originalAvatar.gap);
  expect(await layout()).toEqual(originalLayout);

  await page.bringToFront();
  await page.keyboard.press('Escape');
  await expect(body).toHaveCSS('scale', 'none');
  await expect(avatar).toHaveCSS('scale', 'none');
  await expect(paidBody).toHaveCSS('scale', 'none');
  await page.getByRole('button', { name: 'シアター切替' }).click();
  await expect(page.locator('ytd-watch-flexy')).toHaveAttribute('theater', '');
  await expect(body).toHaveCSS('scale', 'none');
  await expect(avatar).toHaveCSS('scale', 'none');

  await toggle.click();
  await expectViewportPlayer(page);
  await expect(body).toHaveCSS('scale', '1.5');
  await page.getByRole('button', { name: '標準フルスクリーン' }).click();
  await expect(page.locator('#movie_player:fullscreen')).toHaveCount(1);
  await expect(body).toHaveCSS('scale', 'none');
  await expect(avatar).toHaveCSS('scale', 'none');
  await expect(paidBody).toHaveCSS('scale', 'none');
});

test('REQ-09 Flow Chat の文字サイズをその場で反映し、保存とタブ間同期を行う', async ({ extension }) => {
  const popup = await openSettings(extension);
  const slider = popup.getByRole('slider', { name: 'Flow Chat 文字・アイコンサイズ' });
  const value = popup.locator('#flow-chat-font-size-value');
  await expect(slider).toBeEnabled();
  await expect(slider).toHaveValue('70');
  await expect(value).toHaveText('70%');

  const openFlowChatPage = async () => {
    const page = await extension.context.newPage();
    await page.goto(watchUrl);
    const toggle = windowToggle(page);
    await toggle.click();
    await expectViewportPlayer(page);
    await page.locator('#movie_player .html5-video-container').evaluate(container => {
      container.insertAdjacentHTML('beforeend',
        '<div class="ylcf-flow-message"><span>投稿者</span><span>コメント</span></div>');
    });
    return page;
  };
  const flowBody = page => page.locator('.ylcf-flow-message > span:last-child');
  const first = await openFlowChatPage();
  const second = await openFlowChatPage();
  const bodies = [flowBody(first), flowBody(second)];

  // input の時点で反映し、スライダーを離したときの change を待たない。
  await slider.evaluate(input => {
    input.value = '105';
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await expect(value).toHaveText('105%');
  for (const body of bodies) await expect(body).toHaveCSS('scale', '1.05');

  await slider.press('Home');
  await expect(value).toHaveText('30%');
  await expect(bodies[0]).toHaveCSS('scale', '0.3');
  await slider.press('ArrowRight');
  await expect(value).toHaveText('35%');
  await expect(bodies[0]).toHaveCSS('scale', '0.35');
  await slider.press('End');
  await expect(value).toHaveText('150%');
  for (const body of bodies) await expect(body).toHaveCSS('scale', '1.5');
  await expect(popup.locator('#status')).toHaveText('保存しました');

  await popup.reload();
  await expect(slider).toBeEnabled();
  await expect(slider).toHaveValue('150');
  await expect(value).toHaveText('150%');
  const reopened = await openFlowChatPage();
  await expect(flowBody(reopened)).toHaveCSS('scale', '1.5');

  const thanksSetting = popup.getByRole('checkbox', { name: 'Thanks非表示' });
  await thanksSetting.uncheck();
  await popup.getByRole('button', { name: 'Flow Chat 文字・アイコンサイズを初期値に戻す' }).click();
  await expect(value).toHaveText('70%');
  for (const body of [...bodies, flowBody(reopened)]) await expect(body).toHaveCSS('scale', '0.7');
  await popup.reload();
  await expect(slider).toBeEnabled();
  await expect(slider).toHaveValue('70');
  await expect(thanksSetting).not.toBeChecked();
});

test('REQ-09 旧設定でも初期値で起動し、Flow Chat がなくても全画面を開閉できる', async ({ extension }) => {
  await extension.worker.evaluate(() => chrome.storage.local.set({ youtubeModSettings: { hiddenThanks: false } }));
  const popup = await openSettings(extension);
  const slider = popup.getByRole('slider', { name: 'Flow Chat 文字・アイコンサイズ' });
  await expect(slider).toBeEnabled();
  await expect(slider).toHaveValue('70');

  const page = await extension.context.newPage();
  await page.goto(watchUrl);
  const toggle = windowToggle(page);
  await toggle.click();
  await expectViewportPlayer(page);
  await expect(page.locator('.ylcf-flow-message')).toHaveCount(0);
  await slider.press('End');
  await expect(page.locator('html')).toHaveCSS('--ytmod-flow-chat-scale', '1.5');
  await expectViewportPlayer(page);
  await page.bringToFront();
  await page.keyboard.press('Escape');
  await expect(toggle).toHaveAttribute('aria-pressed', 'false');
  await expect(watchPlayer(page)).not.toHaveAttribute('popover');

  // 以前の版で保存された 80% は、そのまま復元する。
  await extension.worker.evaluate(() => chrome.storage.local.set({ youtubeModSettings: { flowChatFontSize: 80 } }));
  await popup.reload();
  await expect(slider).toBeEnabled();
  await expect(slider).toHaveValue('80');
});

test('Shift+F で開閉し、長押しと標準の F キーを区別する', async ({ extension }) => {
  const page = await extension.context.newPage();
  await page.addInitScript(() => {
    // Shift の有無に関係なく F を受け取るプレイヤー側の処理を模擬する。
    document.addEventListener('keydown', event => {
      if (event.key.toLowerCase() !== 'f') return;
      if (document.fullscreenElement) void document.exitFullscreen();
      else void document.querySelector('#movie_player').requestFullscreen();
    }, true);
  });
  await page.goto(watchUrl);
  const player = watchPlayer(page);
  const toggle = windowToggle(page);
  await expect(toggle).toBeVisible();
  await page.keyboard.press('Shift+F');
  await expectViewportPlayer(page);
  await expect(toggle).toHaveAttribute('aria-keyshortcuts', 'Shift+F');
  await page.keyboard.press('Shift+F');
  await expect(player).not.toHaveAttribute('popover');

  await page.keyboard.down('Shift');
  await page.keyboard.down('KeyF');
  await expectViewportPlayer(page);
  await page.keyboard.down('KeyF'); // Playwright は同じキーの2回目以降を repeat として送る。
  await expectViewportPlayer(page);
  await page.keyboard.up('KeyF');
  await page.keyboard.up('Shift');
  await toggle.click();
  await expect(player).not.toHaveAttribute('popover');

  await page.keyboard.press('Shift+F');
  await expectViewportPlayer(page);
  await page.keyboard.press('Escape');
  await expect(player).not.toHaveAttribute('popover');
  await page.keyboard.press('f');
  await expect(page.locator('#movie_player:fullscreen')).toHaveCount(1);
  await expect(toggle).toBeHidden();
  await page.keyboard.press('Shift+F');
  await expect(page.locator('#movie_player:fullscreen')).toHaveCount(1);
  await expect(player).not.toHaveAttribute('popover');
  await page.keyboard.press('f');
  await expect(page.locator(':fullscreen')).toHaveCount(0);
});

test('Shift+F は文字入力、IME 変換、他の修飾キーの操作を妨げない', async ({ extension }) => {
  const page = await extension.context.newPage();
  await page.goto(watchUrl);
  await expect(windowToggle(page)).toBeVisible();
  await page.evaluate(() => {
    document.body.insertAdjacentHTML('afterbegin', `
      <input aria-label="動画検索" type="search">
      <textarea aria-label="コメント"></textarea>
      <div aria-label="チャット" role="textbox" contenteditable></div>
      <div id="search-host"></div>
    `);
    document.querySelector('#search-host').attachShadow({ mode: 'open' }).innerHTML =
      '<input aria-label="シャドウ内の検索">';
  });
  for (const label of ['動画検索', 'コメント', 'シャドウ内の検索']) {
    const input = page.getByLabel(label);
    await input.focus();
    await page.keyboard.press('Shift+F');
    await expect(input).toHaveValue('F');
  }
  const chat = page.getByRole('textbox', { name: 'チャット' });
  await chat.focus();
  await page.keyboard.press('Shift+F');
  await expect(chat).toHaveText('F');
  const forwarded = await page.evaluate(() => {
    document.activeElement.blur();
    return [{ isComposing: true }, { keyCode: 229 }, { ctrlKey: true }, { altKey: true }, { metaKey: true }]
      .map(options => document.body.dispatchEvent(new KeyboardEvent('keydown', {
        key: 'F', shiftKey: true, bubbles: true, cancelable: true, ...options
      })));
  });
  expect(forwarded).toEqual([true, true, true, true, true]);
  await expect(watchPlayer(page)).not.toHaveAttribute('popover');
});

test('Shift+F は SPA 遷移と設定変更後も有効な視聴ページでのみ動作する', async ({ extension }) => {
  const popup = await openSettings(extension);
  await setWindowFullscreen(popup, false);
  const page = await extension.context.newPage();
  await page.goto(watchUrl);
  const player = watchPlayer(page);
  const toggle = windowToggle(page);
  await expect(page.locator('#chat')).toBeVisible();
  await page.keyboard.press('Shift+F');
  await expect(player).not.toHaveAttribute('popover');

  await setWindowFullscreen(popup, true);
  await page.bringToFront();
  await expect(toggle).toBeVisible();
  for (const id of ['lmnopqrstuv', 'wxyz1234567']) {
    await page.keyboard.press('Shift+F');
    await expectViewportPlayer(page);
    await page.evaluate(() => {
      document.dispatchEvent(new Event('yt-navigate-start'));
      history.pushState(null, '', '/');
      document.dispatchEvent(new Event('yt-navigate-finish'));
    });
    await expect(toggle).toHaveCount(0);
    await page.keyboard.press('Shift+F');
    await expect(player).not.toHaveAttribute('popover');

    await page.evaluate(nextId => {
      history.pushState(null, '', '/watch?v=' + nextId);
      document.querySelector('ytd-watch-flexy').setAttribute('video-id', nextId);
      document.dispatchEvent(new Event('yt-navigate-finish'));
    }, id);
    await expect(toggle).toHaveCount(1);
    await page.keyboard.press('Shift+F');
    await expectViewportPlayer(page);
    await page.keyboard.press('Shift+F');
    await expect(player).not.toHaveAttribute('popover');
  }
  await setWindowFullscreen(popup, false);
  await popup.close();
  await expect(toggle).toHaveCount(0);
  await page.keyboard.press('Shift+F');
  await expect(player).not.toHaveAttribute('popover');
});

test('SPA遷移と操作欄再生成後に最大化状態を残さず、ボタンを一つだけ表示する', async ({ extension }) => {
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

test('PERF-YTM-02 操作欄だけの再生成と拡張ボタンの撤去に描画前に追従する', async ({ extension: { context } }) => {
  const page = await context.newPage();
  await page.goto(watchUrl);
  const toggle = windowToggle(page);
  await expect(toggle).toBeVisible();
  const results = await page.evaluate(async () => {
    const controls = document.querySelector('.ytp-right-controls');
    const copy = controls.cloneNode(true);
    const clonedButton = copy.querySelector('.ytmod-window-fullscreen-button');
    controls.replaceWith(copy);
    const decoration = document.body.appendChild(document.createElement('div'));
    for (let n = 0; n < 80; n++) {
      const span = decoration.appendChild(document.createElement('span'));
      span.toggleAttribute('hidden', true);
      span.remove();
    }
    await new Promise(requestAnimationFrame);
    const replacedButton = copy.querySelector('.ytmod-window-fullscreen-button');
    replacedButton?.remove();
    await new Promise(requestAnimationFrame);
    const restoredButton = copy.querySelector('.ytmod-window-fullscreen-button');
    return { removedCopy: !clonedButton.isConnected, restored: Boolean(restoredButton) };
  });
  expect(results).toEqual({ removedCopy: true, restored: true });
  await expect(toggle).toHaveCount(1);
  await toggle.click();
  await expectViewportPlayer(page);
  await page.keyboard.press('Escape');
  await expect(toggle).toHaveAttribute('aria-pressed', 'false');

  const root = page.locator('ytd-watch-flexy');
  await root.evaluate(node => { node.hidden = true; });
  await expect(page.locator('.ytmod-window-fullscreen-button')).toHaveCount(0);
  await root.evaluate(node => { node.hidden = false; });
  await expect(toggle).toBeVisible();
});

for (const { name, saved, enabled } of [
  { name: '新規インストール', saved: undefined, enabled: true },
  { name: '設定項目が未保存', saved: { hiddenThanks: false }, enabled: true },
  { name: 'ON が保存済み', saved: { windowFullscreen: true }, enabled: true },
  { name: 'OFF が保存済み', saved: { windowFullscreen: false }, enabled: false },
]) {
  test(`ウィンドウ内全画面の設定を読み込む（${name}）`, async ({ extension }) => {
    const { context, worker } = extension;
    if (saved !== undefined) {
      await worker.evaluate(value => chrome.storage.local.set({ youtubeModSettings: value }), saved);
    }

    const popup = await openSettings(extension);
    await expect(windowFullscreenSetting(popup)).toBeChecked({ checked: enabled });
    const page = await context.newPage();
    await page.goto(watchUrl);
    await expect(page.locator('#chat')).toBeVisible();
    if (enabled) {
      await expect(windowToggle(page)).toBeVisible();
      await expect(windowToggle(page)).toHaveAttribute('aria-pressed', 'false');
    } else {
      await expect(windowToggle(page)).toHaveCount(0);
    }
    await expect(watchPlayer(page)).not.toHaveAttribute('popover');
    await expect(page.locator(':fullscreen')).toHaveCount(0);
    expect(await worker.evaluate(async () => (
      await chrome.storage.local.get('youtubeModSettings')
    ).youtubeModSettings)).toEqual(saved);
  });
}

test('設定の ON/OFF が保存され、OFF にすると最大化中でも解除する', async ({ extension }) => {
  const page = await extension.context.newPage();
  await page.goto(watchUrl);
  const toggle = windowToggle(page);
  await expect(toggle).toBeVisible();

  const popup = await openSettings(extension);
  await setWindowFullscreen(popup, false);
  await expect(toggle).toHaveCount(0);
  await popup.reload();
  await expect(windowFullscreenSetting(popup)).toBeEnabled();
  await expect(windowFullscreenSetting(popup)).not.toBeChecked();

  await setWindowFullscreen(popup, true);
  await expect(toggle).toBeVisible();
  await expect(toggle).toHaveAttribute('aria-pressed', 'false');
  await page.bringToFront();
  await toggle.click();
  await expectViewportPlayer(page);

  await popup.reload();
  await expect(windowFullscreenSetting(popup)).toBeEnabled();
  await expect(windowFullscreenSetting(popup)).toBeChecked();
  await setWindowFullscreen(popup, false);
  await expect(toggle).toHaveCount(0);
  await expect(watchPlayer(page)).not.toHaveAttribute('popover');
  await expect(page.locator('#chat')).toBeVisible();
});

test('プレイヤー側がクリックを捕捉する場合も拡張ボタンで最大化・解除できる', async ({ extension }) => {
  const page = await extension.context.newPage();
  await page.goto(watchUrl);
  await expect(windowToggle(page)).toBeVisible();
  await page.evaluate(() => {
    document.querySelector('#movie_player').addEventListener('click', event => {
      if (event.target.closest('.ytmod-window-fullscreen-button')) event.stopPropagation();
    }, true);
  });
  await windowToggle(page).click();
  await expectViewportPlayer(page);
  await windowToggle(page).click();
  await expect(watchPlayer(page)).not.toHaveAttribute('popover');
});

test('標準全画面で非表示パネルのラッパーが予約するチャット幅を解除し、復元する', async ({ extension }) => {
  const page = await extension.context.newPage();
  await page.goto(watchUrl);
  await expect(page.locator('#chat')).toBeVisible();
  // 自動チャット展開のスクロール抑止が解除されてから、通常時の座標を測る。
  await expect(page.locator('html')).not.toHaveClass(/ytmod-chat-scroll-guard/);
  await page.evaluate(() => {
    document.body.dataset.nativeRoot = 'html';
    document.querySelector('ytd-watch-flexy').insertAdjacentHTML('afterbegin',
      '<div id="panels-full-bleed-container"><div id="panels">' +
      '<ytd-engagement-panel-section-list-renderer visibility="ENGAGEMENT_PANEL_VISIBILITY_HIDDEN">' +
      '<div>非表示パネルの内容</div></ytd-engagement-panel-section-list-renderer></div>' +
      '<div id="playlist" hidden></div></div>');
    document.querySelector('#panels-full-bleed-container').prepend(document.querySelector('#chat'));
  });
  await page.addStyleTag({ content: [
    'html:fullscreen #fixture-player-slot {width:calc(100vw - 320px)}',
    'html:fullscreen #movie_player {width:100%;height:100vh}',
    'html:fullscreen #panels-full-bleed-container {position:fixed;right:0;top:0;width:320px;height:100vh}',
  ].join('\n') });
  const original = await watchPlayer(page).boundingBox();
  await page.getByRole('button', { name: '標準フルスクリーン' }).click();
  await expect(page.locator('html:fullscreen')).toHaveCount(1);
  await expect(watchPlayer(page)).not.toHaveAttribute('popover');
  await expect(page.locator('#panels-full-bleed-container')).toBeHidden();
  await expect.poll(() => watchPlayer(page).evaluate(node => Math.round(node.getBoundingClientRect().right - innerWidth))).toBe(0);
  await expect(watchPlayer(page).locator('video')).toHaveCSS('object-fit', 'contain');

  const panel = page.locator('#panels ytd-engagement-panel-section-list-renderer');
  await panel.evaluate(node => node.setAttribute('visibility', 'ENGAGEMENT_PANEL_VISIBILITY_EXPANDED'));
  await expect(page.locator('#panels-full-bleed-container')).toBeVisible();
  await expect(panel).toBeVisible();
  await expect(page.locator('#chat')).toBeHidden();
  await panel.evaluate(node => node.setAttribute('visibility', 'ENGAGEMENT_PANEL_VISIBILITY_HIDDEN'));
  await expect(page.locator('#panels-full-bleed-container')).toBeHidden();

  await page.evaluate(() => document.exitFullscreen());
  await expect(page.locator('#chat')).toBeVisible();
  await expect.poll(() => watchPlayer(page).boundingBox()).toEqual(original);
});

test('ホバーで開いた操作パネルと保存パネルを往復し、シアターを維持する', async ({ extension }) => {
  const page = await extension.context.newPage();
  await page.goto(watchUrl);
  await expect(page.locator('#chat')).toBeVisible();
  await page.evaluate(() => {
    const root = document.querySelector('ytd-watch-flexy');
    root.setAttribute('theater', '');
    root.querySelector('ytd-watch-metadata').insertAdjacentHTML('afterbegin',
      '<div id="actions"><ytd-menu-renderer><button class="dropdown-trigger" aria-expanded="false" aria-label="その他の操作">操作</button></ytd-menu-renderer>' +
      '<button aria-label="再生リストに保存">保存</button></div>');
    document.body.insertAdjacentHTML('beforeend',
      '<ytd-popup-container><ytd-menu-popup-renderer hidden>操作項目</ytd-menu-popup-renderer>' +
      '<tp-yt-paper-dialog hidden><ytd-add-to-playlist-renderer><button aria-label="閉じる">閉じる</button></ytd-add-to-playlist-renderer></tp-yt-paper-dialog></ytd-popup-container>');
    const action = root.querySelector('.dropdown-trigger');
    const save = root.querySelector('#actions > button');
    const menu = document.querySelector('ytd-menu-popup-renderer');
    const dialog = document.querySelector('tp-yt-paper-dialog');
    action.onclick = () => {
      if (!dialog.hidden) return;
      menu.hidden = !menu.hidden;
      action.setAttribute('aria-expanded', String(!menu.hidden));
    };
    save.onclick = () => {
      if (!menu.hidden) return;
      setTimeout(() => { dialog.hidden = false; }, 100);
    };
    dialog.querySelector('button').onclick = () => setTimeout(() => { dialog.hidden = true; }, 100);
  });
  await page.addStyleTag({ content:
    'ytd-menu-popup-renderer, tp-yt-paper-dialog {position:fixed;top:20px;right:20px;display:block} [hidden] {display:none!important}' });
  const action = page.getByRole('button', { name: 'その他の操作' });
  const save = page.getByRole('button', { name: '再生リストに保存' });
  const menu = page.locator('ytd-menu-popup-renderer');
  const dialog = page.locator('tp-yt-paper-dialog');
  await action.hover();
  await expect(menu).toBeVisible();
  await save.hover();
  await expect(menu).toBeHidden();
  await expect(dialog).toBeVisible();
  await action.hover();
  await expect(dialog).toBeHidden();
  await expect(menu).toBeVisible();
  await expect(page.locator('ytd-watch-flexy')).toHaveAttribute('theater', '');
  await expect(page.locator(':fullscreen')).toHaveCount(0);
});

async function savePanelPage(context, options = {}) {
  const page = await context.newPage();
  await page.goto(watchUrl);
  await expect(page.locator('#thanks')).toBeHidden();
  await page.evaluate(({ theater = false, openDelay = 80, replaceOnClose = false } = {}) => {
    const root = document.querySelector('ytd-watch-flexy');
    root.toggleAttribute('theater', theater);
    root.querySelector('ytd-watch-metadata').insertAdjacentHTML('afterbegin', `
      <div id="actions">
        <ytd-menu-renderer><button class="dropdown-trigger" aria-expanded="false" aria-label="その他の操作">操作</button></ytd-menu-renderer>
        <button aria-label="再生リストに保存">保存</button>
      </div>`);
    document.body.insertAdjacentHTML('beforeend', `
      <style>
        #actions { position: fixed; top: 80px; left: 20px; display: flex; gap: 96px; }
        #actions button { width: 90px; height: 40px; }
        [hidden] { display: none !important; }
        ytd-menu-popup-renderer { position: fixed; top: 124px; left: 20px; display: block; background: white; }
        tp-yt-iron-overlay-backdrop { position: fixed; inset: 0; display: block; z-index: 10; background: #0003; }
        tp-yt-paper-dialog { position: fixed; top: 164px; left: 215px; display: block; z-index: 11; background: white; padding: 16px; }
      </style>
      <ytd-popup-container>
        <ytd-menu-popup-renderer hidden>操作項目</ytd-menu-popup-renderer>
        <tp-yt-iron-overlay-backdrop hidden></tp-yt-iron-overlay-backdrop>
      </ytd-popup-container>`);
    const actions = root.querySelector('#actions');
    const popups = document.querySelector('ytd-popup-container');
    const menu = popups.querySelector('ytd-menu-popup-renderer');
    const backdrop = popups.querySelector('tp-yt-iron-overlay-backdrop');
    const dialogTag = 'tp-yt-paper-dialog';
    const currentDialog = () => popups.querySelector(dialogTag);
    const events = window.panelEvents = [];
    let showTimer;
    let hideTimer;
    let backdropTimer;

    function showDialog() {
      popups.insertAdjacentHTML('beforeend', `
        <tp-yt-paper-dialog role="dialog" aria-modal="true">
          <ytd-add-to-playlist-renderer>
            <label><input type="checkbox">後で見る</label>
            <button aria-label="閉じる">×</button>
          </ytd-add-to-playlist-renderer>
        </tp-yt-paper-dialog>`);
      backdrop.hidden = false;
      backdrop.classList.add('opened');
      currentDialog().querySelector('input').focus();
    }
    actions.addEventListener('click', event => {
      const action = event.target.closest('.dropdown-trigger');
      if (action) {
        if (currentDialog() || !backdrop.hidden) { events.push('blocked'); return; }
        menu.hidden = !menu.hidden;
        action.setAttribute('aria-expanded', String(!menu.hidden));
        events.push(menu.hidden ? 'menu-close' : 'menu-open');
      } else if (event.target.closest('button[aria-label="再生リストに保存"]')) {
        if (!menu.hidden || currentDialog() || !backdrop.hidden) { events.push('blocked'); return; }
        events.push('save-open');
        showTimer = setTimeout(showDialog, openDelay);
      }
    });
    popups.addEventListener('click', event => {
      if (!event.target.closest('button[aria-label="閉じる"]')) return;
      events.push('save-close');
      const dialog = currentDialog();
      if (replaceOnClose && !dialog.hasAttribute('data-replaced')) {
        const list = dialog.querySelector('ytd-add-to-playlist-renderer');
        list.replaceWith(list.cloneNode(true));
        dialog.setAttribute('data-replaced', '');
        return;
      }
      const finishClose = () => {
        hideTimer = setTimeout(() => {
          currentDialog()?.remove();
          // ダイアログ本体より遅れて背面のヒットテストが戻る。
          backdrop.classList.remove('opened');
          backdropTimer = setTimeout(() => { backdrop.hidden = true; }, 140);
        }, 120);
      };
      if (replaceOnClose) window.finishSaveClose = finishClose;
      else finishClose();
    });
    window.changePanelVideo = () => {
      document.dispatchEvent(new Event('yt-navigate-start'));
      clearTimeout(showTimer);
      clearTimeout(hideTimer);
      clearTimeout(backdropTimer);
      menu.hidden = true;
      backdrop.hidden = true;
      currentDialog()?.remove();
      actions.replaceChildren(...[...actions.children].map(child => child.cloneNode(true)));
      const action = actions.querySelector('.dropdown-trigger');
      action.setAttribute('aria-expanded', 'false');
      history.pushState(null, '', '/watch?v=lmnopqrstuv');
      root.setAttribute('video-id', 'lmnopqrstuv');
      document.dispatchEvent(new Event('yt-navigate-finish'));
    };
  }, options);
  const action = page.getByRole('button', { name: 'その他の操作' });
  const save = page.getByRole('button', { name: '再生リストに保存' });
  const menu = page.locator('ytd-menu-popup-renderer');
  const dialog = page.locator('tp-yt-paper-dialog');
  // モーダル表示中は背面のボタン座標へ移動しても、イベントの対象は背面オーバーレイになる。
  const moveTo = async locator => {
    const box = await locator.boundingBox();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  };
  const events = () => page.evaluate(() => window.panelEvents);
  return { page, root: page.locator('ytd-watch-flexy'), action, save, menu, dialog, moveTo, events };
}

test('PERF-YTM-01 同一URLで切断された視聴ルートを解放し、再生成後に操作できる', async ({ extension: { context } }) => {
  const page = await context.newPage();
  await page.goto(watchUrl);
  await expect(page.locator('#chat')).toBeVisible();
  // 模擬ページが元のティーザーボタンを保持するため、同一動画の複製を撤去の対象にする。
  await page.evaluate(() => {
    const root = document.querySelector('ytd-watch-flexy');
    const clone = root.cloneNode(true);
    clone.setAttribute('theater', '');
    root.replaceWith(clone);
    clone.querySelector('ytd-watch-metadata').insertAdjacentHTML('afterbegin',
      '<div id="actions" style="position:fixed;top:50px;left:20px"><button aria-label="再生リストに保存">保存</button></div>');
    document.body.insertAdjacentHTML('beforeend', '<ytd-popup-container><tp-yt-paper-dialog hidden ' +
      'style="position:fixed;top:120px;left:160px;display:block"><ytd-add-to-playlist-renderer>保存先</ytd-add-to-playlist-renderer>' +
      '</tp-yt-paper-dialog></ytd-popup-container>');
    document.addEventListener('click', event => {
      if (event.target.matches('#actions button')) document.querySelector('tp-yt-paper-dialog').hidden = false;
    });
  });
  const save = page.getByRole('button', { name: '再生リストに保存' });
  const dialog = page.locator('tp-yt-paper-dialog');
  const initialUrl = page.url();
  await expect(page.locator('.ytmod-window-fullscreen-button')).toBeVisible();
  await expect(page.locator('#chat')).toBeVisible();
  await save.hover();
  await expect(dialog).toHaveJSProperty('hidden', false);
  const session = await context.newCDPSession(page);
  const worlds = [];
  session.on('Runtime.executionContextCreated', ({ context }) => worlds.push(context));
  await session.send('Runtime.enable');
  const extensionWorld = worlds.find(world => world.name === 'Youtube_mod');
  expect(extensionWorld).toBeDefined();
  const hasPlaybackReferences = async () => {
    const { result, exceptionDetails } = await session.send('Runtime.evaluate', {
      contextId: extensionWorld.id, returnByValue: true,
      expression: 'Boolean(autoSave || autoMenu || chatMove || stopChatTeaserScrollGuard || hoveredMenuElement && !hoveredMenuElement.isConnected)',
    });
    expect(exceptionDetails).toBeUndefined();
    return result.value;
  };
  await expect.poll(hasPlaybackReferences).toBe(true);
  const snapshot = await page.evaluate(() => {
    const root = document.querySelector('ytd-watch-flexy');
    const markup = root.cloneNode(true);
    markup.querySelector('.ytmod-window-fullscreen-button')?.remove();
    const html = markup.outerHTML;
    root.remove();
    return html;
  });
  await expect(page.locator('ytd-watch-flexy')).toHaveCount(0);
  expect(page.url()).toBe(initialUrl);
  await expect.poll(hasPlaybackReferences).toBe(false);
  await session.detach();

  await page.evaluate(html => {
    document.querySelector('tp-yt-paper-dialog').hidden = true;
    document.body.insertAdjacentHTML('beforeend', html);
  }, snapshot);
  const toggle = windowToggle(page);
  await expect(toggle).toHaveCount(1);
  await expect(page.locator('#chat')).toBeVisible();
  for (const [url, id] of [
    ['/live/lmnopqrstuv', 'lmnopqrstuv'],
    ['/live/wxyz1234567', 'wxyz1234567'],
    ['/watch?v=abcdefghijk', 'abcdefghijk'],
  ]) {
    await page.evaluate(({ url, id }) => {
      const old = document.querySelector('ytd-watch-flexy');
      const next = old.cloneNode(true);
      next.querySelector('.ytmod-window-fullscreen-button')?.remove();
      next.setAttribute('video-id', id);
      document.dispatchEvent(new Event('yt-navigate-start'));
      history.pushState(null, '', url);
      old.replaceWith(next);
      document.dispatchEvent(new Event('yt-navigate-finish'));
    }, { url, id });
    await expect(toggle).toHaveCount(1);
    await expect(toggle).toHaveAttribute('aria-pressed', 'false');
    await page.keyboard.press('Shift+F');
    await expectViewportPlayer(page);
    await page.keyboard.press('Escape');
    await expect(toggle).toHaveAttribute('aria-pressed', 'false');
    await expect(page.locator('#chat')).toBeVisible();
  }
  await page.mouse.move(50, 500);
  await save.hover();
  await expect(dialog).toHaveJSProperty('hidden', false);
});

test('保存パネルは移動と保存先の選択を許し、範囲外に出ると自動で閉じる', async ({ extension: { context, worker } }) => {
  const { page, save, dialog, events } = await savePanelPage(context);
  const messages = [];
  page.on('console', message => {
    if (message.type() === 'debug' && message.text().startsWith('[youtube_mod] [save-panel]')) messages.push(message.text());
  });
  const enabled = page.waitForEvent('console', message => message.text().includes('[settings] change debug=true'));
  await worker.evaluate(() => chrome.storage.local.set({ youtubeModSettings: { debug: true } }));
  await enabled;
  await save.hover();
  await expect(dialog).toBeVisible();
  await page.waitForTimeout(450);
  await expect(dialog).toBeVisible();
  await page.mouse.move(230, 143);
  await page.waitForTimeout(100);
  const choice = dialog.getByRole('checkbox', { name: '後で見る' });
  await choice.hover();
  await page.waitForTimeout(450);
  await expect(dialog).toBeVisible();
  await choice.check();
  await expect(choice).toBeChecked();
  // 背面クリックで YouTube 側が閉じない場合も、開いた保存パネルの追跡を続ける。
  await page.mouse.click(20, 270);
  await expect(dialog).toBeHidden();
  expect(await events()).toEqual(['save-open', 'save-close']);
  await expect.poll(() => messages).toEqual([
    '[youtube_mod] [save-panel] open:requested',
    expect.stringMatching(/^\[youtube_mod\] \[save-panel\] open:success elapsedMs=\d+$/),
    '[youtube_mod] [save-panel] close:requested',
    '[youtube_mod] [save-panel] close:success',
  ]);
});

test('実サイトと同じ新形式の保存シートは一覧とフッターを通り、外へ出ると繰り返し閉じる', async ({ extension: { context } }) => {
  const page = await context.newPage();
  await page.goto(watchUrl);
  await expect(page.locator('#thanks')).toBeHidden();
  await page.evaluate(() => {
    document.querySelector('ytd-watch-metadata').insertAdjacentHTML('afterbegin', `
      <div id="actions"><button aria-label="再生リストに保存">保存</button></div>`);
    document.body.insertAdjacentHTML('beforeend', `
      <style>
        #actions { position: fixed; top: 80px; left: 20px; }
        tp-yt-iron-dropdown { position: fixed; top: 150px; left: 180px; display: block; background: white; }
        yt-sheet-view-model, yt-contextual-sheet-layout, yt-list-view-model, yt-panel-footer-view-model { display: block; }
        yt-list-view-model, yt-panel-footer-view-model { padding: 12px; }
        [hidden] { display: none !important; }
      </style>
      <ytd-popup-container>
        <tp-yt-iron-dropdown hidden><div><yt-sheet-view-model>
          <yt-contextual-sheet-layout>
            <div><yt-list-view-model>
              <toggleable-list-item-view-model><yt-list-item-view-model>
                <label><input type="checkbox">後で見る</label>
              </yt-list-item-view-model></toggleable-list-item-view-model>
            </yt-list-view-model></div>
            <div><yt-panel-footer-view-model><button>新しい再生リスト</button></yt-panel-footer-view-model></div>
          </yt-contextual-sheet-layout>
        </yt-sheet-view-model></div></tp-yt-iron-dropdown>
      </ytd-popup-container>`);
    const trigger = document.querySelector('#actions button');
    const popup = document.querySelector('tp-yt-iron-dropdown');
    const events = window.saveSheetEvents = [];
    trigger.addEventListener('click', () => {
      events.push('open');
      setTimeout(() => { popup.hidden = false; }, 80);
    });
    popup.querySelector('button').addEventListener('click', () => events.push('footer'));
    document.addEventListener('click', event => {
      if (popup.hidden || trigger.contains(event.target) || popup.contains(event.target)) return;
      events.push(event.isTrusted ? 'manual-close' : 'auto-close');
      popup.hidden = true;
    });
  });

  const save = page.getByRole('button', { name: '再生リストに保存' });
  const sheet = page.locator('yt-sheet-view-model');
  const footer = sheet.getByRole('button', { name: '新しい再生リスト' });
  const choice = sheet.getByRole('checkbox', { name: '後で見る' });
  for (let index = 0; index < 2; index++) {
    await save.hover();
    await expect(sheet).toBeVisible();
    await page.mouse.move(195, 128);
    await footer.hover();
    await page.waitForTimeout(450);
    await expect(sheet).toBeVisible();
    await choice.setChecked(index === 0);
    await expect(choice).toBeChecked({ checked: index === 0 });
    await page.mouse.move(20, 270);
    await expect(sheet).toBeHidden();
  }
  expect(await page.evaluate(() => window.saveSheetEvents)).toEqual(['open', 'auto-close', 'open', 'auto-close']);
});

for (const theater of [false, true]) {
  test(`背面を覆う保存パネルと操作パネルを繰り返し切り替える（${theater ? 'シアター' : '通常'}）`, async ({ extension: { context } }) => {
    const { page, root, action, save, menu, dialog, moveTo, events } = await savePanelPage(context, { theater });
    await action.hover();
    await expect(menu).toBeVisible();
    for (let count = 0; count < 3; count++) {
      await moveTo(save);
      await expect(dialog).toBeVisible();
      await expect(menu).toBeHidden();
      await moveTo(action);
      await expect(menu).toBeVisible();
      await expect(dialog).toBeHidden();
    }
    expect(await events()).toEqual(['menu-open', ...Array(3).fill(['menu-close', 'save-open', 'save-close', 'menu-open']).flat()]);
    expect(await root.getAttribute('theater')).toBe(theater ? '' : null);
    await expect(page.locator(':fullscreen')).toHaveCount(0);
  });
}

test('遅延展開・閉鎖中のDOM再生成と素早い往復では最後のポインター位置を使う', async ({ extension: { context } }) => {
  const { page, action, save, menu, dialog, moveTo, events } = await savePanelPage(context, { openDelay: 500, replaceOnClose: true });
  await action.hover();
  await expect(menu).toBeVisible();
  await save.hover();
  await expect.poll(events).toContain('save-open');
  await moveTo(action);
  await expect(dialog).toHaveAttribute('data-replaced', '');
  await expect.poll(events).toEqual(['menu-open', 'menu-close', 'save-open', 'save-close', 'save-close']);
  await moveTo(save);
  await moveTo(action);
  await moveTo(save);
  await page.evaluate(() => window.finishSaveClose());
  await expect.poll(events).toEqual(['menu-open', 'menu-close', 'save-open', 'save-close', 'save-close', 'save-open']);
  await expect(dialog).toBeVisible();
  await expect(menu).toBeHidden();
  await moveTo(action);
  const closingEvents = ['menu-open', 'menu-close', 'save-open', 'save-close', 'save-close', 'save-open', 'save-close', 'save-close'];
  await expect.poll(events).toEqual(closingEvents);
  await page.evaluate(() => window.finishSaveClose());
  await expect(menu).toBeVisible();
  await expect(dialog).toBeHidden();
  expect(await events()).toEqual([...closingEvents, 'menu-open']);
});

test('手動クリックで開いた保存パネルはポインターを外しても維持する', async ({ extension: { context, worker } }) => {
  const setAutoSave = openSaveDialog => worker.evaluate(value => chrome.storage.local.set({
    youtubeModSettings: { openSaveDialog: value },
  }), openSaveDialog);
  await setAutoSave(false);
  const { page, save, action, dialog, menu, moveTo, events } = await savePanelPage(context);
  await save.click();
  await expect(dialog).toBeVisible();
  await setAutoSave(true);
  await moveTo(action);
  await page.waitForTimeout(450);
  await expect(dialog).toBeVisible();
  await expect(menu).toBeHidden();
  const choice = dialog.getByRole('checkbox');
  await choice.check();
  await expect(choice).toBeChecked();
  await dialog.getByRole('button', { name: '閉じる' }).click();
  await expect(dialog).toBeHidden();
  expect(await events()).toEqual(['save-open', 'save-close']);
});

test('SPA 遷移では処理中の保存パネルを引き継がず、再生成したボタンで切り替えられる', async ({ extension: { context } }) => {
  const { page, action, save, menu, dialog, moveTo, events } = await savePanelPage(context);
  await save.hover();
  await expect(dialog).toBeVisible();
  await moveTo(action);
  await page.evaluate(() => window.changePanelVideo());
  await page.mouse.move(20, 270);
  await page.waitForTimeout(450);
  expect(await events()).toEqual(['save-open']);
  await expect(dialog).toBeHidden();
  await expect(menu).toBeHidden();
  await save.hover();
  await expect(dialog).toBeVisible();
  await moveTo(action);
  await expect(menu).toBeVisible();
  await expect(dialog).toBeHidden();
  expect(await events()).toEqual(['save-open', 'save-open', 'save-close', 'menu-open']);
});

test('保存パネル診断が拡張コンテキストで閉鎖要求とタイムアウトを区別する', async ({ extension: { context, worker } }) => {
  const { page, action, save, menu, dialog } = await savePanelPage(context);
  await page.evaluate(() => { window.mainSetTimeout = window.setTimeout; });
  const session = await context.newCDPSession(page);
  const worlds = [];
  session.on('Runtime.executionContextCreated', ({ context }) => worlds.push(context));
  await session.send('Runtime.enable');
  const world = worlds.find(candidate => candidate.name === 'Youtube_mod');
  expect(world).toBeDefined();
  const evaluateExtension = async expression => {
    const { result, exceptionDetails } = await session.send('Runtime.evaluate', {
      contextId: world.id, expression, returnByValue: true, includeCommandLineAPI: true,
    });
    expect(exceptionDetails).toBeUndefined();
    return result.value;
  };
  await evaluateExtension('globalThis.originalSetTimeoutForTest = window.setTimeout;');
  await evaluateExtension(await readFile(path.join(__dirname, '..', 'save-panel-probe.js'), 'utf8'));
  expect(await evaluateExtension('typeof youtubeModSaveProbe.stop')).toBe('function');
  expect(await page.evaluate(() => window.setTimeout === window.mainSetTimeout)).toBe(true);

  await action.hover();
  await expect(menu).toBeVisible();
  await page.mouse.move(20, 270);
  await expect(menu).toBeHidden();

  await save.hover();
  await expect(dialog).toBeVisible();
  await dialog.evaluate(popup => {
    popup.setAttribute('data-private', 'private-fixture-value');
    popup.querySelector('label').append('private-fixture-value');
    popup.addEventListener('click', event => { if (!event.isTrusted) event.stopPropagation(); });
  });
  await page.mouse.move(230, 145);
  await dialog.getByRole('checkbox').hover();
  await page.mouse.move(20, 270);
  await expect.poll(() => evaluateExtension('autoSave === null')).toBe(true);
  await expect(dialog).toBeVisible();
  await dialog.getByRole('button', { name: '閉じる' }).click();
  await expect(dialog).toBeHidden();

  const log = await evaluateExtension('youtubeModSaveProbe.stop()');
  const { version, dropped, entries } = JSON.parse(log);
  expect(version).toBe(await worker.evaluate(() => chrome.runtime.getManifest().version_name));
  expect(dropped).toBe(0);
  expect(log).not.toContain('private-fixture-value');
  expect(await evaluateExtension('window.setTimeout === originalSetTimeoutForTest')).toBe(true);
  expect(entries).toEqual(expect.arrayContaining([
    expect.objectContaining({ type: 'extension.state', operation: expect.objectContaining({ popupVisible: true }) }),
    expect.objectContaining({ type: 'event', event: 'mouseout', trusted: true }),
    expect.objectContaining({ type: 'save.timer.schedule', delayMs: 350 }),
    expect.objectContaining({ type: 'dom.state', firstVisibleSaveList: expect.objectContaining({ tag: 'ytd-add-to-playlist-renderer' }) }),
  ]));
  const request = entries.find(entry => entry.type === 'save.close.request');
  const expired = entries.find(entry => entry.type === 'save.timer.fire' && entry.deadlineReached);
  expect(request).toBeDefined();
  expect(expired).toBeDefined();
  expect(entries).toEqual(expect.arrayContaining([
    expect.objectContaining({ type: 'event', event: 'click', trusted: false, duringSaveTimer: request.timer }),
    expect.objectContaining({
      type: 'save.timer.return', timer: expired.timer, trackingReleased: true, visibleDialog: expect.any(Object),
    }),
    expect.objectContaining({ type: 'event', event: 'click', trusted: true, duringSaveTimer: null }),
  ]));
});

const startupChatCases = [
  { name: '通常モードから手動でシアターへ切替', theater: false },
  { name: '初期シアターで自動展開', theater: true },
  { name: '初期シアターで概要欄の直後に自動展開', theater: true, summary: true },
  { name: '初期シアターで早期に手動展開', theater: true, manual: true, delayed: true },
  { name: '初期シアターでプレイヤーの初期化が遅れる', theater: true, delayed: true },
  { name: '初期シアターで初期化後に手動展開', theater: true, manual: true },
];

for (const scenario of startupChatCases) {
  test('BUG-11 初期配置 ' + scenario.name, async ({ extension }, testInfo) => {
    const { context, worker } = extension;
    await worker.evaluate(({ summary, manual }) => chrome.storage.local.set({
      youtubeModSettings: { summaryMode: summary ? 'always' : 'off', openChatReplays: !manual },
    }), scenario);
    const page = await context.newPage();
    await page.setViewportSize({ width: 1000, height: 720 });
    const template = await readFile(path.join(__dirname, 'fixtures', 'watch.html'), 'utf8');
    const fixture = template
      .replace('<ytd-watch-flexy video-id=', '<ytd-watch-flexy ' + (scenario.theater ? 'theater ' : '') + 'video-id=')
      .replace('id="fixture-player-slot"', 'id="full-bleed-container"')
      .replace('id="movie_player"', 'id="movie_player"' + (scenario.delayed ? ' style="width:0"' : ''))
      .replace('height: 900px', 'height: 40px')
      .replace('    <div id="teaser-carousel">', '    <div id="description"><button id="expand">もっと見る</button></div>\n    <div id="teaser-carousel">')
      .replace('<div id="secondary-inner"></div>', '<div id="secondary-inner"></div><div id="panels-full-bleed-container"></div>');
    await page.route(watchUrl, route => route.fulfill({ body: fixture, contentType: 'text/html; charset=utf-8' }));

    await page.addInitScript(() => {
      const trace = window.initialChatTrace = { clicks: [], scroll: [], resizeWidths: [] };
      document.addEventListener('ytmod-chat-scroll-start', () => trace.clicks.push('guard'));
      window.addEventListener('scroll', () => trace.scroll.push(scrollY), true);
      window.addEventListener('resize', event => {
        if (!event.isTrusted) trace.resizeWidths.push(document.querySelector('#movie_player').offsetWidth);
      });
      document.addEventListener('click', event => {
        if (event.target.id === 'expand') {
          trace.clicks.push('summary');
          event.target.parentElement.innerHTML = '<div>展開後の概要欄</div>';
        }
        if (event.target.id !== 'teaser') return;
        event.stopImmediatePropagation();
        trace.clicks.push(event.isTrusted ? 'manual' : 'auto');
        const panel = document.querySelector('#panels-full-bleed-container');
        panel.innerHTML = '<ytd-live-chat-frame id="chat"><button id="fixture-close">チャットを閉じる</button></ytd-live-chat-frame>';
        panel.querySelector('#fixture-close').onclick = event => event.currentTarget.closest('#chat').remove();
      }, true);
    });

    try {
      await page.goto(watchUrl);
      const root = page.locator('ytd-watch-flexy');
      const player = page.locator('#movie_player');
      if (scenario.manual) {
        if (!scenario.delayed) await expect.poll(() => player.evaluate(node => node.offsetWidth)).toBe(740);
        await page.locator('#teaser').click();
      }
      await expect(page.locator('#chat')).toBeVisible();
      let scrollBeforeLayout = 0;
      if (scenario.delayed) {
        const nativeChat = page.locator('#panels-full-bleed-container #chat');
        await expect(nativeChat).toBeVisible();
        await expect(root).not.toHaveClass(/ytmod-(?:chat-layout|theater-wide)/);
        if (scenario.manual) {
          await page.mouse.move(940, 620);
          await page.mouse.wheel(0, 100);
          await expect.poll(() => page.evaluate(() => scrollY)).toBe(100);
          scrollBeforeLayout = 100;
        }
        // style だけを変更し、既存の 3 秒までの初期化再試行後にも ResizeObserver で再開できることを確認する。
        if (!scenario.manual) {
          await expect.poll(() => page.evaluate(() => performance.now() - performance.getEntriesByType('navigation')[0].domContentLoadedEventEnd))
            .toBeGreaterThan(3200);
        }
        await expect(nativeChat).toBeVisible();
        expect((await page.evaluate(() => initialChatTrace)).resizeWidths).toEqual([]);
        if (scenario.manual) {
          await player.evaluate(node => { node.style.width = ''; });
        } else {
          const stillNative = await player.evaluate(async node => {
            node.style.width = '';
            const animation = node.animate([{ width: '480px' }, { width: '740px' }], { duration: 350 });
            await animation.finished;
            return Boolean(document.querySelector('#panels-full-bleed-container #chat'));
          });
          expect(stillNative).toBe(true);
        }
      }
      if (!scenario.theater) {
        await expect(page.locator('#secondary-inner #chat')).toBeVisible();
        await expect(root).not.toHaveClass(/ytmod-theater-wide/);
        await page.getByRole('button', { name: 'シアター切替' }).click();
      }

      await expect(root).toHaveClass(/ytmod-theater-wide/);
      await expect(page.locator('#secondary-inner #chat')).toBeVisible();
      await expect.poll(() => page.evaluate(() => initialChatTrace.resizeWidths)).toEqual([1000, 1000, 1000]);
      const trace = await page.evaluate(() => initialChatTrace);
      expect(trace.clicks).toEqual([
        ...(scenario.summary ? ['summary'] : []),
        ...(scenario.manual ? ['manual'] : ['guard', 'auto']),
      ]);
      expect(trace.scroll).toEqual(scrollBeforeLayout ? [scrollBeforeLayout] : []);
      expect(await page.evaluate(() => scrollY)).toBe(scrollBeforeLayout);

      await page.getByRole('button', { name: 'チャットを閉じる' }).click();
      await expect(page.locator('#chat')).toHaveCount(0);
      await expect(root).not.toHaveClass(/ytmod-theater-wide/);
      expect((await page.evaluate(() => initialChatTrace.clicks)).filter(event => event === 'auto' || event === 'manual')).toHaveLength(1);
    } finally {
      if (!page.isClosed()) {
        const trace = await page.evaluate(() => window.initialChatTrace).catch(() => null);
        await testInfo.attach('startup-chat-trace', { body: JSON.stringify(trace, null, 2), contentType: 'application/json' });
      }
    }
  });
}

// REQ-10: 幅と動画比から高さを決めるシアターを模擬。映像の四辺に黄色の目印を描く。
async function theaterPage(context) {
  const page = await context.newPage();
  await page.setViewportSize({ width: 1120, height: 800 });
  await page.goto(watchUrl);
  await page.addStyleTag({ content: `
    #full-bleed-container {
      margin-top: 56px;
      height: min(calc(100vw * var(--ratio)), 100vh - 100px);
      background: black;
    }
    #full-bleed-container #movie_player { width: 100%; height: 100%; }
    video { object-fit: contain; }
  ` });
  await page.evaluate(() => {
    const slot = document.querySelector('#fixture-player-slot');
    slot.id = 'full-bleed-container';
    slot.closest('ytd-watch-flexy').setAttribute('theater', '');
    window.changeVideo = async (width, height) => {
      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = '#105982';
      ctx.fillRect(0, 0, width, height);
      ctx.strokeStyle = '#ffc04a';
      ctx.lineWidth = 12;
      ctx.strokeRect(6, 6, width - 12, height - 12);
      slot.style.setProperty('--ratio', height / width);
      const video = slot.querySelector('video');
      video.srcObject?.getTracks().forEach(track => track.stop());
      video.srcObject = canvas.captureStream();
      await video.play();
    };
  });
  return page;
}

test('REQ-10 横長映像の四辺・黒帯・サイズ変更・動画の切替と解除', async ({ extension: { context } }) => {
  const page = await theaterPage(context);
  const player = page.locator('#movie_player');
  const root = page.locator('ytd-watch-flexy');
  await expect(root).not.toHaveClass(/ytmod-theater-ratio/);
  await page.evaluate(() => window.changeVideo(1120, 630));
  await expect(player).toHaveCSS('height', '630px');
  await expect(root).not.toHaveClass(/ytmod-theater-ratio/);
  await page.evaluate(() => window.changeVideo(1120, 480));
  await expect(player).toHaveCSS('height', '630px');
  await expect(root).toHaveClass(/ytmod-theater-ratio/);
  // 拡幅前のインライン寸法が残った状態でも四辺が収まることを確かめる。
  await page.locator('video').evaluate(video => {
    video.style.cssText = 'position:absolute; left:30px; top:0; width:800px; height:343px';
  });
  const image = await player.screenshot();
  const pixels = await page.evaluate(async data => {
    const img = new Image();
    img.src = 'data:image/png;base64,' + data;
    await img.decode();
    const canvas = document.createElement('canvas');
    canvas.width = img.width;
    canvas.height = img.height;
    const ctx = canvas.getContext('2d');
    ctx.drawImage(img, 0, 0);
    return [[560, 74], [560, 75], [0, 315], [1119, 315], [560, 554], [560, 555]]
      .map(([x, y]) => [...ctx.getImageData(x, y, 1, 1).data].slice(0, 3));
  }, image.toString('base64'));
  // Canvas → 動画の色空間変換で RGB が数段階ずれる。黒帯の境界座標は厳密に判定する。
  for (const index of [0, 5]) expect(pixels[index]).toEqual([0, 0, 0]);
  for (const [red, green, blue] of pixels.slice(1, 5)) {
    expect(Math.max(Math.abs(red - 255), Math.abs(green - 192), Math.abs(blue - 74))).toBeLessThanOrEqual(4);
  }
  await page.setViewportSize({ width: 960, height: 720 });
  await expect(player).toHaveCSS('height', '540px');
  await page.setViewportSize({ width: 960, height: 450 });
  await expect.poll(async () => (await player.boundingBox()).height).toBeLessThanOrEqual(394);
  await page.locator('#fixture-play').click();
  await expect(player).toHaveAttribute('data-play-clicks', '1');
  expect(await page.evaluate(() => [scrollY, document.documentElement.scrollWidth])).toEqual([0, 960]);
  await page.setViewportSize({ width: 1120, height: 800 });
  await page.locator('video').evaluate(video => video.removeAttribute('style'));
  for (const [width, height] of [[1120, 630], [640, 480], [360, 640]]) {
    await page.evaluate(([w, h]) => window.changeVideo(w, h), [width, height]);
    await expect(root).not.toHaveClass(/ytmod-theater-ratio/);
    await expect(player).toHaveCSS('height', width === 1120 ? '630px' : '700px');
    await page.evaluate(() => window.changeVideo(1120, 480));
    await expect(player).toHaveCSS('height', '630px');
  }
  await page.evaluate(() => {
    history.pushState({}, '', '/feed/subscriptions');
    document.dispatchEvent(new Event('yt-navigate-finish'));
  });
  await expect(player).toHaveCSS('height', '480px');
});

test('REQ-10 シアターと両全画面の往復・設定の保存とタブ同期', async ({ extension: { context, worker } }) => {
  const page = await theaterPage(context);
  const other = await theaterPage(context);
  for (const tab of [page, other]) {
    await tab.evaluate(() => window.changeVideo(1120, 480));
    await expect(tab.locator('#movie_player')).toHaveCSS('height', '630px');
  }
  const player = page.locator('#movie_player');
  const popup = await context.newPage();
  await popup.goto(popupUrl(worker));
  const setting = popup.locator('[name="theaterRatio"]');
  await expect(setting).toBeChecked();
  await setting.uncheck();
  for (const tab of [page, other]) await expect(tab.locator('#movie_player')).toHaveCSS('height', '480px');
  await popup.reload();
  await expect(setting).toBeEnabled();
  await expect(setting).not.toBeChecked();
  await setting.check();
  await page.bringToFront();
  await expect(player).toHaveCSS('height', '630px');
  await page.locator('.ytp-size-button').click();
  await expect(player).toHaveCSS('height', '480px');
  await page.locator('.ytp-size-button').click();
  await expect(player).toHaveCSS('height', '630px');
  await page.locator('.ytp-fullscreen-button').click();
  await expect.poll(() => page.evaluate(() => Boolean(document.fullscreenElement))).toBe(true);
  await expect(player).toHaveCSS('height', '800px');
  await page.evaluate(() => document.exitFullscreen());
  await expect(player).toHaveCSS('height', '630px');
  await page.locator('.ytmod-window-fullscreen-button').click();
  await expect(player).toHaveCSS('height', '800px');
  await page.keyboard.press('Escape');
  await expect(player).toHaveCSS('height', '630px');
});

test('REQ-10 チャット移動前後の実幅に追従し、字幕・操作欄とスクロール位置を保つ', async ({ extension: { context, worker } }) => {
  await worker.evaluate(() => chrome.storage.local.set({ youtubeModSettings: { openChatReplays: false } }));
  const page = await theaterPage(context);
  await page.addStyleTag({ content: `
    #full-bleed-container { width: calc(100% - 320px); }
    #secondary-inner { min-height: 1px; }
    #chat { width: 320px; height: 240px; }
    .ytp-caption-window-container { position: absolute; bottom: 60px; left: 40%; }
  ` });
  const player = page.locator('#movie_player');
  await page.evaluate(() => {
    window.scrollTo(0, 24);
    document.querySelector('#movie_player').insertAdjacentHTML('beforeend',
      '<div class="ytp-caption-window-container">Subtitle</div>');
    return window.changeVideo(1120, 480);
  });
  await expect(player).toHaveCSS('height', '450px');
  await page.evaluate(() => {
    document.querySelector('ytd-watch-flexy').insertAdjacentHTML('beforeend',
      '<div id="panels-full-bleed-container"><div id="chat-container"><ytd-live-chat-frame id="chat">Chat</ytd-live-chat-frame></div></div>');
  });
  await expect(page.locator('#secondary-inner #chat')).toBeVisible();
  await expect(player).toHaveCSS('width', '1120px');
  await expect(player).toHaveCSS('height', '630px');
  await expect(page.locator('.ytp-caption-window-container')).toBeInViewport({ ratio: 1 });
  await expect(page.locator('.ytp-chrome-bottom')).toBeInViewport({ ratio: 1 });
  expect(await page.evaluate(() => scrollY)).toBe(24);
  await page.locator('#chat-container').evaluate(node => node.remove());
  await expect(player).toHaveCSS('height', '450px');
  expect(await page.evaluate(() => scrollY)).toBe(24);
});

// BUG-14 調査用。現行版がどの行のトリガーを要求したかを記録する。
// 遷移中のクリック等も含め、直接削除実装後の期待値とは区別する。
test('BUG-14 後で見るの補助ボタンと既存メニュー・行・SPA 遷移の関係', async ({ extension: { context, worker } }) => {
  const page = await context.newPage();
  const playlist = 'https://www.youtube.com/playlist?list=WL';
  const row = id => `
    <ytd-playlist-video-renderer id="${id}">
      <a href="/watch?v=${id}&amp;list=WL">動画 ${id}</a>
      <ytd-menu-renderer><button class="dropdown-trigger" aria-label="その他の操作">…</button></ytd-menu-renderer>
    </ytd-playlist-video-renderer>`;
  await page.route(playlist, route => route.fulfill({
    contentType: 'text/html; charset=utf-8',
    body: `<!doctype html>
      ${row('aaaaaaaaaaa')}${row('bbbbbbbbbbb')}
      <ytd-menu-popup-renderer hidden><button id="remove">「後で見る」から削除</button></ytd-menu-popup-renderer>
      <script>
        window.clicks = [];
        const popup = document.querySelector('ytd-menu-popup-renderer');
        document.addEventListener('click', event => {
          if (event.target.id === 'remove') window.clicks.push('remove');
          if (!event.target.matches('.dropdown-trigger')) return;
          const owner = event.target.closest('ytd-playlist-video-renderer').id;
          window.clicks.push(owner);
          popup.dataset.owner = owner;
          popup.hidden = false;
        });
      </script>`,
  }));
  await worker.evaluate(() => chrome.storage.local.set({ youtubeModSettings: { watchLaterRemoveButton: true } }));
  await page.goto(playlist);
  const target = page.locator('#aaaaaaaaaaa .ytmod-remove-button');
  const popup = page.locator('ytd-menu-popup-renderer');
  const clicks = () => page.evaluate(() => window.clicks);

  await expect(page.locator('.ytmod-remove-button')).toHaveCount(2);
  await expect(popup).toBeHidden();
  await target.click();
  await expect(popup).toBeVisible();
  await expect(popup).toHaveAttribute('data-owner', 'aaaaaaaaaaa');
  await target.click();
  expect(await clicks()).toEqual(['aaaaaaaaaaa']);

  await popup.evaluate(element => { element.hidden = true; });
  await page.locator('#bbbbbbbbbbb .dropdown-trigger').evaluate(button => button.click());
  await target.click();
  await expect(popup).toBeVisible();
  await expect(popup).toHaveAttribute('data-owner', 'bbbbbbbbbbb');
  expect(await clicks()).toEqual(['aaaaaaaaaaa', 'bbbbbbbbbbb']);

  await popup.evaluate(element => { element.hidden = true; });
  await target.evaluate(button => {
    const row = button.closest('ytd-playlist-video-renderer');
    row.querySelector('.dropdown-trigger').addEventListener('click', () => window.clicks.push('detached'));
    row.remove();
    button.click();
  });
  expect(await clicks()).toEqual(['aaaaaaaaaaa', 'bbbbbbbbbbb']);

  const remaining = page.locator('#bbbbbbbbbbb .ytmod-remove-button');
  await remaining.evaluate(button => {
    document.dispatchEvent(new Event('yt-navigate-start'));
    button.click();
  });
  expect(await clicks()).toEqual(['aaaaaaaaaaa', 'bbbbbbbbbbb', 'bbbbbbbbbbb']);
  await remaining.evaluate(button => {
    history.pushState({}, '', '/playlist?list=PLother');
    document.querySelector('ytd-menu-popup-renderer').hidden = true;
    button.click();
  });
  expect(await clicks()).toEqual(['aaaaaaaaaaa', 'bbbbbbbbbbb', 'bbbbbbbbbbb']);
});
