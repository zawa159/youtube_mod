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

async function expectCenteredWindowIcon(toggle) {
  await expect.poll(() => toggle.evaluate(button => {
    const control = button.getBoundingClientRect();
    const icon = button.querySelector('svg').getBoundingClientRect();
    const dx = icon.x + icon.width / 2 - (control.x + control.width / 2);
    const dy = icon.y + icon.height / 2 - (control.y + control.height / 2);
    return Math.max(Math.abs(dx), Math.abs(dy));
  })).toBeLessThan(1);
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

test('Flow Chat の本文だけをウィンドウ内全画面中に縮小する', async ({ extension }) => {
  await (await changeWindowFullscreen(extension, true)).close();
  const page = await extension.context.newPage();
  await page.goto(watchUrl);
  const toggle = windowToggle(page);
  await expect(toggle).toBeVisible();
  await page.evaluate(() => {
    // Flow Chat 0.1.3 が生成する1行、2行、ステッカーの構造を模擬する。
    const container = document.querySelector('#movie_player .html5-video-container');
    container.insertAdjacentHTML('beforeend', `
      <div class="ylcf-flow-message" id="flow-one-line" style="position:absolute;left:0;top:24px;width:200px;line-height:32px">
        <span id="flow-author">投稿者</span><span>:</span><span data-flow-body style="display:inline-block">コメント 😀</span>
      </div>
      <div class="ylcf-flow-message" id="flow-super-chat">
        <img alt="投稿者アイコン"><div><span>投稿者と金額</span><span data-flow-body>スーパーチャット</span></div>
      </div>
      <div class="ylcf-flow-message" id="flow-sticker">
        <div><span>投稿者</span><span id="flow-sticker-amount">金額</span></div><img alt="ステッカー">
      </div>
      <span id="fixture-other-overlay">ほかの表示</span>
    `);
    document.querySelector('#flow-one-line').animate([
      { transform: 'translateX(600px)' }, { transform: 'translateX(-200px)' }
    ], { duration: 5000 }).pause();
  });

  const body = page.locator('#flow-one-line [data-flow-body]');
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
  await expect(paidBody).toHaveCSS('scale', 'none');
  const originalLayout = await layout();
  const originalTextWidth = await body.evaluate(node => node.getBoundingClientRect().width);
  await toggle.click();
  await expectViewportPlayer(page);
  await expect(body).toHaveCSS('scale', '0.8');
  await expect(paidBody).toHaveCSS('scale', '0.8');
  for (const selector of ['#flow-author', '#flow-sticker-amount', '#fixture-other-overlay']) {
    await expect(page.locator(selector)).toHaveCSS('scale', 'none');
  }
  expect(await layout()).toEqual(originalLayout);
  expect(await body.evaluate(node => node.getBoundingClientRect().width)).toBeCloseTo(originalTextWidth * 0.8, 2);
  await page.locator('#flow-one-line').evaluate(message => {
    const newMessage = message.cloneNode(true);
    newMessage.id = 'flow-new';
    newMessage.firstElementChild.removeAttribute('id');
    message.after(newMessage);
  });
  await expect(page.locator('#flow-new [data-flow-body]')).toHaveCSS('scale', '0.8');

  await page.keyboard.press('Escape');
  await expect(body).toHaveCSS('scale', 'none');
  await expect(paidBody).toHaveCSS('scale', 'none');
  await page.getByRole('button', { name: 'シアター切替' }).click();
  await expect(page.locator('ytd-watch-flexy')).toHaveAttribute('theater', '');
  await expect(body).toHaveCSS('scale', 'none');

  await toggle.click();
  await expectViewportPlayer(page);
  await expect(body).toHaveCSS('scale', '0.8');
  await page.getByRole('button', { name: '標準フルスクリーン' }).click();
  await expect(page.locator('#movie_player:fullscreen')).toHaveCount(1);
  await expect(body).toHaveCSS('scale', 'none');
  await expect(paidBody).toHaveCSS('scale', 'none');
});

test('Shift+F で開閉し、長押しと標準の F キーを区別する', async ({ extension }) => {
  await (await changeWindowFullscreen(extension, true)).close();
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
  await (await changeWindowFullscreen(extension, true)).close();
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
  const page = await extension.context.newPage();
  await page.goto(watchUrl);
  const player = watchPlayer(page);
  const toggle = windowToggle(page);
  await expect(page.locator('#chat')).toBeVisible();
  await page.keyboard.press('Shift+F');
  await expect(player).not.toHaveAttribute('popover');

  await (await changeWindowFullscreen(extension, true)).close();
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
  await (await changeWindowFullscreen(extension, false)).close();
  await expect(toggle).toHaveCount(0);
  await page.keyboard.press('Shift+F');
  await expect(player).not.toHaveAttribute('popover');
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

test('プレイヤー側がクリックを捕捉する場合も拡張ボタンで最大化・解除できる', async ({ extension }) => {
  await (await changeWindowFullscreen(extension, true)).close();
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
