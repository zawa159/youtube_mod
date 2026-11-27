/** 右クリックメニューと、コンテンツスクリプトからのタブ生成要求を管理する。 */
const MENU_ID = 'playWithoutListNewTab';
const MESSAGE_ACTION = 'play_Without_List_NewTab_msg';

// プレイリスト関連情報だけ除去し、開始位置などの情報は維持する。
const createVideoUrl = (value) => {
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' || !['www.youtube.com', 'youtube.com'].includes(url.hostname)) return null;
    const id = url.pathname === '/watch' ? url.searchParams.get('v') : /^\/live\/([^/]+)\/?$/.exec(url.pathname)?.[1];
    if (!id || !/^[\w-]{11}$/.test(id)) return null;
    url.hostname = 'www.youtube.com';
    url.pathname = '/watch';
    url.searchParams.set('v', id);
    for (const key of ['list', 'index', 'start_radio', 'playnext']) url.searchParams.delete(key);
    return url.href;
  } catch { return null; }
};

// 要求元タブを基準に、同じウィンドウの右隣で開く。
const openVideoTab = async (value, sourceTab, active) => {
  const url = createVideoUrl(value);
  if (!url) throw new Error('対象外の動画URLです。');
  if (!Number.isInteger(sourceTab?.id)) throw new Error('要求元のタブが取得できません。');
  const tab = await chrome.tabs.get(sourceTab.id);
  await chrome.tabs.create({ url, windowId: tab.windowId, index: tab.index + 1, active });
};

chrome.runtime.onInstalled.addListener(() => {
  chrome.contextMenus.removeAll(() => {
    if (chrome.runtime.lastError) {
      console.warn('[youtube_mod]', chrome.runtime.lastError.message);
      return;
    }
    chrome.contextMenus.create({
      id: MENU_ID,
      title: 'リストを使わず新しいタブで再生',
      contexts: ['link'],
      targetUrlPatterns: ['https://www.youtube.com/watch*', 'https://youtube.com/watch*', 'https://www.youtube.com/live/*', 'https://youtube.com/live/*']
    }, () => {
      if (chrome.runtime.lastError) console.warn('[youtube_mod]', chrome.runtime.lastError.message);
    });
  });
});

chrome.contextMenus.onClicked.addListener((info, tab) => {
  if (info.menuItemId !== MENU_ID) return;
  openVideoTab(info.linkUrl, tab, true).catch(error => console.warn('[youtube_mod]', error));
});

chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
  if (request?.action !== MESSAGE_ACTION) return false;
  let originAllowed = false;
  try {
    const url = new URL(sender.url);
    originAllowed = url.protocol === 'https:' && ['www.youtube.com', 'youtube.com'].includes(url.hostname);
  } catch { /* 不正な送信元は拒否 */ }
  if (sender.id !== chrome.runtime.id || sender.frameId !== 0 || !originAllowed) {
    sendResponse({ ok: false, error: '対象外の送信元です。' });
    return false;
  }
  openVideoTab(request.url, sender.tab, false).then(
    () => sendResponse({ ok: true }),
    error => sendResponse({ ok: false, error: error.message })
  );
  // 非同期処理が完了するまで応答チャネルを保持する。
  return true;
});
