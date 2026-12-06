const path = require('node:path');
const { chromium } = require('@playwright/test');

const extensionPath = path.resolve(__dirname, '..');

function launchExtension(profilePath, headless, extraArgs = [], loadPath = extensionPath) {
  return chromium.launchPersistentContext(profilePath, {
    channel: 'chromium',
    headless,
    viewport: null,
    args: [
      ...extraArgs,
      `--disable-extensions-except=${loadPath}`,
      `--load-extension=${loadPath}`,
    ],
  });
}

async function getExtensionWorker(context) {
  const isExtensionWorker = worker => worker.url().startsWith('chrome-extension://') &&
    worker.url().endsWith('/background.js');
  return context.serviceWorkers().find(isExtensionWorker) ??
    await context.waitForEvent('serviceworker', { predicate: isExtensionWorker, timeout: 10_000 });
}

function popupUrl(worker) {
  return new URL('popup.html', worker.url()).href;
}

module.exports = { launchExtension, getExtensionWorker, popupUrl };
