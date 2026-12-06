/** 実行管理：初期化、画面遷移、DOM変更を分離する。 */
(() => {
  const { config, debug, warn, videoId, watchRoot } = YOUTUBE_MOD;
  const functionInitializeArray = [play_Without_List_NewTab, open_dropdown];
  // 実行時に設定を判定する（ポップアップからの変更を反映）。
  const functionVideoArray = [
    ['menuNewline', menu_newline], ['hiddenThanks', hidden_Thanks], ['hiddenClip', hidden_clip],
    ['summaryMode', open_summary], ['openChatReplays', open_chat_replays], ['moveChat', move_Chat]
  ];
  const functionArray = [['watchLaterRemoveButton', add_playList_remove_button]];
  const enabledFunctions = entries => entries.filter(([key]) => key === 'summaryMode' ? config[key] !== 'off' : config[key]).map(([,func]) => func);

  let initialized = false;
  let previousUrl = '';
  let navigating = false;
  let previousVideo = null;
  let previousRoot = null;
  let state = newState();
  let scheduled = null;
  let retries = [];
  let chatRetryTimer = null;
  let lastRun = 0;
  const MIN_INTERVAL = 150;
  function newState() {
    return {
      summaryOpened: false, summaryRequested: config.summaryMode === 'always',
      chatOpened: false, chatAttempt: null, chatTeaserRequested: false, chatTeaserLayout: false, pendingChatTeaserLayout: false,
    };
  }
  function runFunctions(functions, context) {
    for (const func of functions) {
      try { func(context); } catch (error) { warn(`${func.name}:`, error); }
    }
  }
  function cancelChatRetry() {
    clearTimeout(chatRetryTimer);
    chatRetryTimer = null;
  }
  function clearRoot() {
    cancelChatRetry();
    windowFullscreen.clear();
    stopChatTeaserScrollGuard?.();
    restore_Chat();
    if (previousRoot) {
      previousRoot.classList.remove('ytmod-menu-newline', 'ytmod-hide-thanks', 'ytmod-hide-clip');
      clearChatClasses(previousRoot, previousRoot.isConnected);
    }
    previousRoot = null;
    syncFullscreenChat(null);
  }
  function resetReplacedRoot() {
    clearRoot();
    // 同一動画の表示形式は引き継ぎ、新しく描画された要素へ機能を適用する。
    state = {
      ...state, summaryOpened: false, summaryRequested: state.summaryRequested || config.summaryMode === 'always',
      chatOpened: false, chatAttempt: null, chatTeaserRequested: false,
    };
  }
  function releaseDetachedRoot() {
    if (!previousRoot || previousRoot.isConnected) return;
    resetReplacedRoot();
    forgetDetachedMenus();
    cancelPlayerResize();
  }
  function synchronizeUrl() {
    const href = location.href;
    if (previousUrl === href) return false;
    const id = videoId(href);
    if (id !== previousVideo) {
      clearRoot();
      state = newState();
      previousVideo = id;
    }
    previousUrl = href;
    navigating = false;
    document.documentElement.classList.toggle('ytmod-watch-later', config.watchLaterRemoveButton && YOUTUBE_MOD.isWatchLater());
    debug('画面遷移', href);
    return true;
  }
  function executeFunctions() {
    scheduled = null;
    lastRun = performance.now();
    releaseDetachedRoot();
    synchronizeUrl();
    if (previousVideo) {
      const root = watchRoot(previousVideo);
      if (!root) { windowFullscreen.clear(); return; } // DOM生成待ち
      if (previousRoot && root !== previousRoot) resetReplacedRoot();
      previousRoot = root;
      if (config.windowFullscreen && !navigating) windowFullscreen.sync(root);
      syncFullscreenChat(root);
      if (!config.menuNewline) root.classList.remove('ytmod-menu-newline');
      if (!config.hiddenThanks) root.classList.remove('ytmod-hide-thanks');
      if (!config.hiddenClip) root.classList.remove('ytmod-hide-clip');
      if (!config.moveChat) { restore_Chat(); clearChatClasses(root); }
      const currentState = state;
      runFunctions(enabledFunctions(functionVideoArray), { root, state, retryChat: () => {
        cancelChatRetry();
        chatRetryTimer = setTimeout(() => {
          chatRetryTimer = null;
          if (state === currentState && config.openChatReplays) schedule();
        }, 1650);
      } });
    } else {
      runFunctions(enabledFunctions(functionArray), { state });
    }
  }
  // デバウンスだけでは更新が続くページで実行されないため、最小実行間隔を設ける。
  function schedule() {
    if (scheduled !== null) return;
    scheduled = setTimeout(executeFunctions, Math.max(0, MIN_INTERVAL - (performance.now() - lastRun)));
  }
  function initializePage() {
    navigating = false;
    synchronizeUrl();
    for (const timer of retries) clearTimeout(timer);
    schedule();
    // SPAの遅延生成を補助。連続遷移では古いタイマーを破棄する。
    retries = [250, 1000, 3000].map(delay => setTimeout(schedule, delay));
  }
  function setupEventListeners() {
    document.addEventListener('yt-navigate-start', () => {
      navigating = true;
      windowFullscreen.clear();
    });
    document.addEventListener('yt-navigate-finish', initializePage);
    window.addEventListener('pagehide', windowFullscreen.clear);
    document.addEventListener('yt-page-data-updated', schedule);
    window.addEventListener('popstate', initializePage);
    window.addEventListener('hashchange', initializePage);
    window.addEventListener('pageshow', initializePage);
    document.addEventListener('fullscreenchange', initializePage);
    // シアター切替ボタンのクリック、シークバーへのポインタ移動も補助手段にする。
    document.addEventListener('click', event => {
      if (event.target instanceof Element && event.target.closest('.ytp-size-button, .ytp-fullscreen-button')) initializePage();
      // ユーザーが手動で閉じたチャットを自動展開し直さない。
      if (event.isTrusted && previousRoot && videoId(location.href) === previousVideo) {
        const chat = getChat(previousRoot);
        const teaserToggle = isManualChatTeaserToggle(previousRoot, event.target);
        if (teaserToggle) state.chatTeaserLayout = true;
        if ((chat && isManualChatToggle(chat, event.target)) || teaserToggle) {
          state.chatOpened = true;
          state.pendingChatTeaserLayout = false;
        }
      }
    }, true);
    let lastSeekCheck = -Infinity;
    document.addEventListener('pointerover', event => {
      if (!config.moveChat || !(event.target instanceof Element)) return;
      const bar = event.target.closest('.ytp-progress-bar-container, .ytp-progress-bar, .ytp-chrome-bottom');
      if (!bar || (event.relatedTarget instanceof Node && bar.contains(event.relatedTarget))) return;
      if (performance.now() - lastSeekCheck < 500) return;
      lastSeekCheck = performance.now();
      schedule();
      if (previousRoot?.classList.contains('ytmod-theater-wide')) refreshPlayerSize();
    }, true);
    window.addEventListener('focus', () => {
      synchronizeUrl();
      if (config.summaryMode === 'focus' && previousVideo) state.summaryRequested = true;
      schedule();
    });
    // 独自イベントが変わった場合にもURL変更を検知する軽量な補助手段。
    setInterval(() => { if (location.href !== previousUrl) initializePage(); }, 1000);
  }
  const WATCH_RELEVANT = 'ytd-watch-flexy, ytd-watch-metadata, #description-inline-expander, #description, #chat, #chat-container, #secondary, #secondary-inner, #panels-full-bleed-container, #full-bleed-container, #player-full-bleed-container';
  const PLAYLIST_RELEVANT = 'ytd-playlist-video-list-renderer, ytd-playlist-video-renderer';
  function relatedMutation(mutation, selector) {
    const target = mutation.target;
    if (!(target instanceof Element)) return false;
    if (target.closest(selector) && (target.matches(selector) || target.closest('ytd-watch-metadata, #chat, #chat-container, ytd-playlist-video-renderer'))) return true;
    if (mutation.type !== 'childList') return false;
    // 関連するDOMが追加・削除されたときだけ処理を予約する。
    return [...mutation.addedNodes, ...mutation.removedNodes].some(node => node instanceof Element && (node.matches(selector) || node.querySelector(selector)));
  }
  function setupMutationObserver() {
    const observer = new MutationObserver(mutations => {
      releaseDetachedRoot();
      if (location.href !== previousUrl) { initializePage(); return; }
      const selector = previousVideo ? WATCH_RELEVANT : config.watchLaterRemoveButton && YOUTUBE_MOD.isWatchLater() ? PLAYLIST_RELEVANT : null;
      if (selector && mutations.some(mutation => relatedMutation(mutation, selector))) schedule();
      if (previousVideo && config.windowFullscreen && mutations.some(mutation =>
        relatedMutation(mutation, '#movie_player, .ytp-right-controls, .ytp-fullscreen-button, video.html5-main-video'))) {
        // 操作欄の複製で生じるイベント未登録のボタンを次の操作前に置き換える。
        if (!navigating && previousRoot?.isConnected) windowFullscreen.sync(previousRoot);
        schedule();
      }
    });
    observer.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['hidden', 'collapsed', 'theater', 'fullscreen', 'full-bleed-player', 'video-id', 'aria-expanded', 'aria-label', 'aria-disabled', 'disabled', 'live-chat-present-and-expanded', 'is-two-columns_', 'chat-collapsed']
    });
  }
  function initialize() {
    if (initialized) return;
    initialized = true;
    document.documentElement.classList.toggle('ytmod-hide-fullscreen-chat', config.hideFullscreenChat);
    runFunctions(functionInitializeArray, {});
    setupEventListeners();
    setupMutationObserver();
    initializePage();
  }
  function applySettings(saved) {
    const old = { ...config };
    Object.assign(config, normalizeYoutubeModSettings(saved));
    document.documentElement.classList.toggle('ytmod-hide-fullscreen-chat', config.hideFullscreenChat);
    if (old.summaryMode !== config.summaryMode) {
      state.summaryOpened = false;
      state.summaryRequested = config.summaryMode === 'always';
    }
    if (old.openDropdown && !config.openDropdown) disableAutoDropdown();
    if (old.windowFullscreen && !config.windowFullscreen) windowFullscreen.clear();
    if (!config.openChatReplays) {
      cancelChatRetry();
      stopChatTeaserScrollGuard?.();
    }
    if (!config.openChatReplays || !config.moveChat) state.pendingChatTeaserLayout = false;
    if (!old.openChatReplays && config.openChatReplays) { state.chatOpened = false; state.chatAttempt = null; state.chatTeaserRequested = false; }
    document.documentElement.classList.toggle('ytmod-watch-later', config.watchLaterRemoveButton && YOUTUBE_MOD.isWatchLater());
    if (!config.watchLaterRemoveButton) document.querySelectorAll('.ytmod-remove-button').forEach(el => el.remove());
    if (initialized) schedule();
  }
  // 起動直後から保存済み設定を使用する。取得中の変更も取りこぼさない。
  let settingsChanged = false;
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local' || !changes[YOUTUBE_MOD_SETTINGS_KEY]) return;
    settingsChanged = true;
    applySettings(changes[YOUTUBE_MOD_SETTINGS_KEY].newValue);
  });
  chrome.storage.local.get(YOUTUBE_MOD_SETTINGS_KEY).then(result => {
    if (!settingsChanged) applySettings(result[YOUTUBE_MOD_SETTINGS_KEY]);
  }).catch(error => warn('設定読み込み失敗:', error)).finally(initialize);
})();
