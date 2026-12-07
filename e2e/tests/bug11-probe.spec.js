const path = require('node:path');
const { test, expect } = require('@playwright/test');
const { prepareStartupProbe } = require('../bug11-startup-probe');
const { launchExtension } = require('../extension');

for (const label of ['A', 'B', 'C']) {
  test('BUG-11 診断が変化 ' + label + ' を区別する', async ({ page }) => {
    await page.setContent(
      '<style>body{height:3000px} #movie_player{width:740px;height:300px}</style>' +
      '<ytd-watch-flexy theater><div id="movie_player"></div><div id="description">説明欄</div></ytd-watch-flexy>'
    );
    await page.addScriptTag({ path: path.join(__dirname, '..', 'bug11-scroll-probe.js') });
    const { report, restored } = await page.evaluate(async variant => {
      const originalScrollTo = window.scrollTo;
      const frame = () => new Promise(requestAnimationFrame);
      scrollTo(0, 460);
      await frame();
      youtubeModBug11.start({ variant: 'dev', traceCalls: true });
      if (variant === 'C') {
        document.querySelector('#movie_player').style.width = '1000px';
      } else {
        scrollTo(0, 607);
      }
      await frame();
      await frame();
      if (variant === 'B') {
        scrollTo(0, 460);
        await frame();
        await frame();
      }
      return { report: youtubeModBug11.stop(), restored: window.scrollTo === originalScrollTo };
    }, label);
    expect(restored).toBe(true);
    expect(report.summary.label).toBe(label);
    expect(report.summary.start.y).toBe(460);
    expect(report.summary.end.y).toBe(label === 'A' ? 607 : 460);
    expect(report.summary.peakY).toBe(label === 'C' ? 460 : 607);
    expect(report.frames.length).toBeGreaterThan(2);
    if (label === 'B') {
      expect(report.summary.observedDurationMs).toBeGreaterThan(0);
      expect(report.events.some(event => event.kind === 'call' && event.method === 'scrollTo')).toBe(true);
    }
    if (label === 'C') {
      expect(report.summary.end.player.rect[2]).toBe(1000);
      expect(report.events.some(event => event.kind === 'ResizeObserver')).toBe(true);
    }
  });
}

test('BUG-11 診断アドオンは直接アクセスと再読み込みでページの初期処理より前に起動する', async ({}, testInfo) => {
  const addon = testInfo.outputPath('startup-addon');
  await prepareStartupProbe(addon);
  const context = await launchExtension(testInfo.outputPath('profile'), true, [], addon);
  try {
    const url = 'https://www.youtube.com/watch?v=abcdefghijk';
    await context.route('**/*', route => {
      if (route.request().url() !== url) return route.abort();
      return route.fulfill({
        contentType: 'text/html',
        body: [
          '<script>window.installedAtFirstScript = typeof youtubeModBug11 === "object";</script>',
          '<style>body{height:3000px} #movie_player{width:740px;height:300px}</style>',
          '<ytd-watch-flexy theater><div id="movie_player"></div><div id="description"><button>Expand</button></div></ytd-watch-flexy>',
          '<script>document.querySelector("button").click(); scrollTo(0, 460);</script>',
        ].join(''),
      });
    });
    const page = context.pages()[0] ?? await context.newPage();
    await page.goto(url);
    for (let i = 0; i < 2; i++) {
      if (i) await page.reload();
      const result = await page.evaluate(() => ({
        installed: window.installedAtFirstScript,
        report: youtubeModBug11.stop(),
      }));
      expect(result.installed).toBe(true);
      expect(result.report.documentStart).toBe(true);
      expect(result.report.summary.start.player).toBeNull();
      expect(result.report.summary.end.player.rect[2]).toBe(740);
      expect(result.report.summary.end.y).toBe(460);
      expect(result.report.events.map(event => event.kind)).toEqual(expect.arrayContaining(['description-click', 'DOMContentLoaded', 'load']));
    }
  } finally {
    await context.close();
  }
});
