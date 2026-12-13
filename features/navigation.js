/** 中クリックのイベント委譲。初期化時だけ登録する。 */
const handleMiddleClick = (event) => {
  if (!YOUTUBE_MOD.config.playWithoutList) return;
  if (event.button !== 1 || !event.cancelable || event.defaultPrevented || event.shiftKey || event.ctrlKey || event.altKey || event.metaKey) return;
  const link = event.target instanceof Element ? event.target.closest('a[href]') : null;
  if (!link || !YOUTUBE_MOD.videoId(link.href)) return;
  if (!chrome.runtime?.id) return; // 拡張機能の再読み込み後など
  event.preventDefault();
  try {
    chrome.runtime.sendMessage({ action: 'play_Without_List_NewTab_msg', url: link.href }).then(response => {
      if (!response?.ok) YOUTUBE_MOD.warn('タブ生成失敗:', response?.error ?? '応答なし');
      else YOUTUBE_MOD.debug('[video-tab] open:success', 'trigger=middle-click');
    }).catch(error => YOUTUBE_MOD.warn('タブ生成失敗:', error));
  } catch (error) { YOUTUBE_MOD.warn('メッセージ送信失敗:', error); }
};
const play_Without_List_NewTab = () => document.addEventListener('auxclick', handleMiddleClick, true);
