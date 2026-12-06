const assert = require('node:assert/strict');
const { cp, mkdir, mkdtemp, readFile, realpath, rm, writeFile } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { expect } = require('@playwright/test');
const { launchExtension } = require('./extension');

const extensionRoot = path.resolve(process.argv[2] || path.join(__dirname, '..'));
const runs = Number(process.argv[3] || 3);
const watchUrl = 'https://www.youtube.com/watch?v=abcdefghijk';

function instrumentation() {
  const counters = { checks: 0, queries: 0, syncs: 0, observers: 0, callbacks: 0, timers: 0 };
  const activeTimers = new Set();
  const activeObservers = new WeakSet();
  let observing = 0;
  class MeasuredObserver extends MutationObserver {
    constructor(callback) {
      super((records, observer) => {
        counters.callbacks++;
        callback(records, observer);
      });
    }
    observe(...args) {
      super.observe(...args);
      if (!activeObservers.has(this)) {
        activeObservers.add(this);
        counters.observers++;
        observing++;
      }
    }
    disconnect() {
      super.disconnect();
      if (activeObservers.delete(this)) observing--;
    }
  }
  globalThis.MutationObserver = MeasuredObserver;
  for (const prototype of [Document.prototype, Element.prototype]) {
    for (const name of ['querySelector', 'querySelectorAll', 'matches', 'closest', 'getElementsByClassName']) {
      const original = prototype[name];
      if (!original) continue;
      prototype[name] = function (...args) {
        counters.queries++;
        return original.apply(this, args);
      };
    }
  }

  const { setTimeout, clearTimeout, setInterval, clearInterval } = globalThis;
  globalThis.setTimeout = (callback, delay, ...args) => {
    const id = setTimeout(() => {
      activeTimers.delete(id);
      callback(...args);
    }, delay);
    counters.timers++;
    activeTimers.add(id);
    return id;
  };
  globalThis.setInterval = (...args) => {
    const id = setInterval(...args);
    counters.timers++;
    activeTimers.add(id);
    return id;
  };
  globalThis.clearTimeout = id => {
    activeTimers.delete(id);
    clearTimeout(id);
  };
  globalThis.clearInterval = id => {
    activeTimers.delete(id);
    clearInterval(id);
  };
  globalThis.youtubeModPerformance = { counters, snapshot: () => ({
    ...counters, activeTimers: activeTimers.size, activeObservers: observing,
  }) };
}

async function prepareExtension(folder) {
  await mkdir(folder);
  const manifest = JSON.parse(await readFile(path.join(extensionRoot, 'manifest.json'), 'utf8'));
  for (const file of ['features', 'assets', 'background.js', 'config.js', 'popup.css', 'popup.html', 'popup.js', 'utils.js', 'youtube_mod.css']) {
    await cp(path.join(extensionRoot, file), path.join(folder, file), { recursive: true });
  }
  const sites = manifest.content_scripts.find(script => script.js.includes('youtube_mod_main.js'));
  sites.js.unshift('performance-instrumentation.js');
  await writeFile(path.join(folder, 'manifest.json'), JSON.stringify(manifest));
  await writeFile(path.join(folder, 'performance-instrumentation.js'), '(' + instrumentation.toString() + ')();');
  for (const [file, declaration, counter] of [
    ['youtube_mod_main.js', /function (?:relatedMutation|classifyMutation)\([^)]*\) \{/, 'checks'],
    ['features/window-fullscreen.js', /function sync\(root\) \{/, 'syncs'],
  ]) {
    const source = await readFile(path.join(extensionRoot, file), 'utf8');
    assert.match(source, declaration);
    await writeFile(path.join(folder, file), source.replace(declaration, '$&\n    youtubeModPerformance.counters.' + counter + '++;'));
  }
}

async function rendererMetrics(session) {
  const { metrics } = await session.send('Performance.getMetrics');
  const values = Object.fromEntries(metrics.map(({ name, value }) => [name, value]));
  return { taskMs: values.TaskDuration * 1000, scriptMs: values.ScriptDuration * 1000 };
}

async function checkSavePanel(page) {
  await page.evaluate(() => {
    const root = document.querySelector('ytd-watch-flexy');
    root.querySelector('ytd-watch-metadata').insertAdjacentHTML('afterbegin',
      '<div id="actions"><button aria-label="再生リストに保存">保存</button></div>');
    document.body.insertAdjacentHTML('beforeend', [
      '<style>#actions {position:fixed;left:20px;top:100px}',
      'tp-yt-paper-dialog {position:fixed;left:200px;top:100px;background:white;padding:20px}',
      '[hidden] {display:none!important}</style>',
      '<ytd-popup-container><tp-yt-paper-dialog hidden><ytd-add-to-playlist-renderer>',
      '<button aria-label="閉じる">閉じる</button></ytd-add-to-playlist-renderer></tp-yt-paper-dialog></ytd-popup-container>',
    ].join(''));
    const dialog = document.querySelector('tp-yt-paper-dialog');
    const save = document.querySelector('#actions button');
    const response = [];
    let hoverStarted;
    const listeners = new AbortController();
    window.addEventListener('mouseover', event => {
      if (event.target === save) hoverStarted = performance.now();
    }, { capture: true, signal: listeners.signal });
    const observer = new MutationObserver(() => {
      if (!dialog.hidden && hoverStarted !== undefined) response.push(performance.now() - hoverStarted);
    });
    observer.observe(dialog, { attributes: true, attributeFilter: ['hidden'] });
    const close = dialog.querySelector('button');
    save.onclick = () => { dialog.hidden = false; };
    close.onclick = () => { dialog.hidden = true; };
    window.readPerformanceSaveResponse = () => {
      listeners.abort();
      observer.disconnect();
      save.onclick = null;
      close.onclick = null;
      delete window.readPerformanceSaveResponse;
      return response;
    };
  });
  const panel = page.locator('tp-yt-paper-dialog');
  const button = page.locator('#actions button');
  for (let n = 0; n < 3; n++) {
    await button.hover();
    await expect(panel).toBeVisible();
    await page.mouse.move(50, 500);
    await expect(panel).toBeHidden();
  }
  const times = await page.evaluate(() => window.readPerformanceSaveResponse());
  assert.equal(times.length, 3);
  return times.sort((a, b) => a - b)[1];
}

async function measure(context) {
  const tabs = await Promise.all([context.newPage(), context.newPage(), context.newPage()]);
  try {
    for (const page of tabs) {
      await page.setViewportSize({ width: 1000, height: 720 });
      await page.goto(watchUrl);
      await expect(page.locator('.ytmod-window-fullscreen-button')).toBeVisible();
      await expect(page.locator('#chat')).toBeVisible();
    }
    const page = tabs[0];
    await page.bringToFront();
    const session = await context.newCDPSession(page);
    const browserSession = await context.browser().newBrowserCDPSession();
    const sampleCpu = async () => {
      const { processInfo } = await browserSession.send('SystemInfo.getProcessInfo');
      return 1000 * processInfo.reduce((total, { cpuTime }) => total + cpuTime, 0);
    };
    const contexts = [];
    session.on('Runtime.executionContextCreated', ({ context }) => contexts.push(context));
    await session.send('Runtime.enable');
    await session.send('Performance.enable');
    const world = contexts.find(item => item.name === 'Youtube_mod');
    assert.ok(world);
    const counters = async () => {
      const { result, exceptionDetails } = await session.send('Runtime.evaluate', {
        contextId: world.id, expression: 'youtubeModPerformance.snapshot()', returnByValue: true,
      });
      assert.equal(exceptionDetails, undefined);
      return result.value;
    };
    const delta = (start, end) => Object.fromEntries(Object.keys(start).map(key => [key, end[key] - start[key]]));
    await page.waitForTimeout(3200);
    const idleStart = await rendererMetrics(session);
    const idleCpu = await sampleCpu();
    const idleCounters = await counters();
    await page.waitForTimeout(1000);
    const idle = { ...delta(idleStart, await rendererMetrics(session)), ...delta(idleCounters, await counters()),
      cpuMs: await sampleCpu() - idleCpu };

    const workStart = await rendererMetrics(session);
    const workStartedAt = performance.now();
    const workCpu = await sampleCpu();
    const workCounters = await counters();
    const latency = await page.evaluate(async () => {
      const original = document.querySelector('ytd-watch-flexy').cloneNode(true);
      const ad = document.body.appendChild(document.createElement('aside'));
      const delays = [];
      const frameDelays = [];
      for (let step = 0; step < 12; step++) {
        const id = String(step + 1).padStart(11, '0');
        document.dispatchEvent(new Event('yt-navigate-start'));
        history.pushState(null, '', step % 3 === 1 ? '/live/' + id : '/watch?v=' + id);
        const replacement = original.cloneNode(true);
        replacement.setAttribute('video-id', id);
        replacement.toggleAttribute('theater', step % 2 === 1);
        const chat = replacement.querySelector('#chat');
        const teaser = replacement.querySelector('#teaser-carousel');
        const premiere = step % 3 !== 1 && step % 4 === 2;
        if (premiere) {
          const markup = chat.outerHTML;
          chat.remove();
          teaser.querySelector('button').addEventListener('click', () => {
            setTimeout(() => replacement.querySelector('#secondary-inner').insertAdjacentHTML('afterbegin', markup), 60);
          }, { once: true });
        } else {
          teaser.remove();
          if (step % 4 === 0) chat.remove();
          else if (step % 3 === 2) {
            // 旧形式のライブアーカイブでは、折りたたまれたチャットをボタンで展開する。
            chat.setAttribute('collapsed', '');
            chat.insertAdjacentHTML('beforeend', '<button aria-label="Show chat replay">Open</button>');
            chat.querySelector('button').addEventListener('click', event => {
              chat.removeAttribute('collapsed');
              event.currentTarget.remove();
            }, { once: true });
          }
        }
        document.querySelector('ytd-watch-flexy').replaceWith(replacement);
        document.dispatchEvent(new Event('yt-navigate-finish'));

        await new Promise(resolve => setTimeout(resolve, 160));
        const control = replacement.querySelector('.ytp-right-controls');
        const next = control.cloneNode(true);
        const clone = next.querySelector('.ytmod-window-fullscreen-button');
        const ready = new Promise(resolve => {
          const observer = new MutationObserver(() => {
            const button = next.querySelector('.ytmod-window-fullscreen-button');
            if (!button || button === clone) return;
            observer.disconnect();
            resolve(performance.now() - started);
          });
          observer.observe(next, { childList: true });
        });
        const started = performance.now();
        control.replaceWith(next);
        for (let n = 0; n < 100; n++) {
          const span = document.createElement('span');
          ad.append(span);
          span.hidden = true;
          span.remove();
        }
        await new Promise(requestAnimationFrame);
        const button = next.querySelector('.ytmod-window-fullscreen-button');
        if (!button || button === clone) throw new Error('control was not synchronized before animation frame');
        frameDelays.push(performance.now() - started);
        delays.push(await ready);
        await new Promise(resolve => setTimeout(resolve, 120));
      }
      return { delays, frameDelays };
    });
    await page.keyboard.press('Shift+F');
    await expect(page.locator('#movie_player:popover-open')).toHaveCount(1);
    await page.keyboard.press('Escape');
    await page.getByRole('button', { name: '標準フルスクリーン' }).click();
    await expect(page.locator('#movie_player:fullscreen')).toHaveCount(1);
    await page.evaluate(() => document.exitFullscreen());
    const saveResponseMs = await checkSavePanel(page);
    const remaining = 8000 - (performance.now() - workStartedAt);
    assert.ok(remaining > 0, 'Scenario did not finish within the measurement window');
    await page.waitForTimeout(remaining);
    const work = { ...delta(workStart, await rendererMetrics(session)), ...delta(workCounters, await counters()),
      cpuMs: await sampleCpu() - workCpu };
    await browserSession.detach();

    await page.evaluate(() => {
      const root = document.querySelector('ytd-watch-flexy');
      root.id = 'performance-removed-root';
      const batch = document.createDocumentFragment();
      for (let n = 0; n < 1000; n++) batch.appendChild(document.createElement('i'));
      root.append(batch);
      root.remove();
    });
    await page.waitForTimeout(750);
    await session.send('HeapProfiler.collectGarbage');
    const memory = await session.send('Memory.getDOMCounters');
    const heap = await session.send('Runtime.getHeapUsage');
    const detached = await session.send('DOM.getDetachedDomNodes');
    const detachedRoot = detached.detachedNodes.find(({ treeNode }) => treeNode.attributes?.includes('performance-removed-root'));
    const median = values => values.sort((a, b) => a - b)[Math.floor(values.length / 2)];
    return {
      idle, work, ...memory, heapBytes: heap.usedSize,
      detachedRoot: Boolean(detachedRoot), detachedNodes: detached.detachedNodes.length,
      activeTimers: (await counters()).activeTimers, activeObservers: (await counters()).activeObservers,
      responseMs: median(latency.delays), frameResponseMs: median(latency.frameDelays), saveResponseMs,
    };
  } finally {
    await Promise.all(tabs.map(page => page.close()));
  }
}

async function main() {
  assert.ok(Number.isInteger(runs) && runs > 0);
  const temporaryRoot = await realpath(tmpdir());
  const directory = await mkdtemp(path.join(temporaryRoot, 'ytm-performance-'));
  try {
    const extension = path.join(directory, 'extension');
    await prepareExtension(extension);
    for (let run = 0; run < runs; run++) {
      const context = await launchExtension(path.join(directory, 'profile-' + run), true,
        ['--host-resolver-rules=MAP * ~NOTFOUND'], extension);
      try {
        await context.route(/^https?:\/\//, route => route.request().url() === watchUrl
          ? route.fulfill({ path: path.join(__dirname, 'tests', 'fixtures', 'watch.html'), contentType: 'text/html; charset=utf-8' })
          : route.abort());
        console.log(JSON.stringify(await measure(context)));
      } finally {
        await context.close();
      }
    }
  } finally {
    const resolved = await realpath(directory);
    assert.equal(path.dirname(resolved), temporaryRoot);
    assert.ok(path.basename(resolved).startsWith('ytm-performance-'));
    await rm(resolved, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
