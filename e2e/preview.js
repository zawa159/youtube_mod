const path = require('node:path');
const { getExtensionWorker, launchExtension, popupUrl } = require('./extension');

async function preview() {
  const address = process.argv[2] ? new URL(process.argv[2]) : null;
  if (address && (address.protocol !== 'https:' ||
      !['www.youtube.com', 'youtube.com'].includes(address.hostname) ||
      address.username || address.password || address.port)) {
    throw new Error('YouTube の HTTPS URL を指定してください。');
  }

  const context = await launchExtension(path.join(__dirname, '.preview-profile'), false);
  const closed = new Promise(resolve => context.once('close', resolve));
  try {
    const worker = await getExtensionWorker(context);
    const popup = context.pages()[0] ?? await context.newPage();
    await popup.goto(popupUrl(worker));
    await popup.locator('[name="openChatReplays"]:enabled').waitFor({ timeout: 10_000 });
    console.log('Youtube_mod の設定画面を開きました。ブラウザを閉じると終了します。');

    if (address) {
      const page = await context.newPage();
      await page.goto(address.href, { waitUntil: 'domcontentloaded' }).catch(() => {
        if (!page.isClosed()) console.warn('指定ページへの移動を確認できませんでした。ブラウザで確認してください。');
      });
    }
    await closed;
  } finally {
    await context.close();
  }
}

preview().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
