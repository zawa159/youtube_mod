/** 後で見る専用。誤削除防止のため、標準メニューを開くところまでを補助する。 */
const add_playList_remove_button = () => {
  if (!YOUTUBE_MOD.isWatchLater()) return;
  for (const item of document.querySelectorAll('ytd-playlist-video-renderer')) {
    if (item.querySelector('.ytmod-remove-button')) continue;
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = '[後で見る] 削除メニューを開く';
    button.className = 'ytmod-remove-button';
    button.addEventListener('click', event => {
      event.preventDefault();
      event.stopPropagation();
      if (!YOUTUBE_MOD.isWatchLater() || !item.isConnected) return;
      const trigger = YOUTUBE_MOD.firstVisible(item, 'ytd-menu-renderer .dropdown-trigger, ytd-menu-renderer button, ytd-menu-renderer [role="button"]');
      if (!trigger) { YOUTUBE_MOD.warn('削除メニューが見つかりません。'); return; }
      // 既にホバーで開いている場合は閉じない。
      if (YOUTUBE_MOD.firstVisible(document, 'ytd-menu-popup-renderer')) {
        YOUTUBE_MOD.debug('[watch-later] menu:skip', 'reason=already-open');
        return;
      }
      trigger.click();
      YOUTUBE_MOD.debug('[watch-later] menu:requested');
    });
    item.append(button);
  }
};
