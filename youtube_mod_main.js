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
  const retries = new Set();
  let fullscreenNeedsSync = true;
  let chatRetryTimer = null;
  let lastRun = 0;
  let watchRootWaitStarted = null;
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
    cancelInitialChatLayout();
    theaterRatio.clear();
    windowFullscreen.clear();
    stopChatTeaserScrollGuard?.();
    restore_Chat();
    if (previousRoot) {
      debug('[navigation] watch-root:released');
      previousRoot.classList.remove('ytmod-menu-newline', 'ytmod-hide-thanks', 'ytmod-hide-clip');
      clearChatClasses(previousRoot, previousRoot.isConnected);
    }
    previousRoot = null;
    fullscreenNeedsSync = true;
    syncFullscreenChat(null);
  }
  function resetReplacedRoot() {
    clearRoot();
    // 同一動画の表示形式は引き継ぎ、新しく描画された要素へ機能を適用する。
    state = {
      ...state, summaryOpened: false, summaryRequested: state.summaryRequested || config.summaryMode === 'always',
      chatOpened: false, chatAttempt: null, chatTeaserRequested: false, initialTheater: undefined,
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
    const videoChanged = id !== previousVideo;
    watchRootWaitStarted = null;
    if (videoChanged) {
      clearRoot();
      state = newState();
      previousVideo = id;
    }
    previousUrl = href;
    navigating = false;
    document.documentElement.classList.toggle('ytmod-watch-later', config.watchLaterRemoveButton && YOUTUBE_MOD.isWatchLater());
    if (config.debug) {
      const page = id ? (location.pathname === '/watch' ? 'watch' : 'live') : YOUTUBE_MOD.isWatchLater() ? 'watch-later' : 'other';
      debug('[navigation] changed', 'page=' + page, 'videoChanged=' + videoChanged);
    }
    return true;
  }
  function executeFunctions() {
    scheduled = null;
    lastRun = performance.now();
    releaseDetachedRoot();
    synchronizeUrl();
    if (previousVideo) {
      const root = watchRoot(previousVideo);
      if (!root) {
        if (config.debug && watchRootWaitStarted === null) {
          watchRootWaitStarted = lastRun;
          debug('[navigation] watch-root:waiting');
        }
        theaterRatio.clear();
        windowFullscreen.clear();
        fullscreenNeedsSync = true;
        return; // DOM生成または再表示待ち
      }
      if (previousRoot && root !== previousRoot) resetReplacedRoot();
      if (config.debug && (!previousRoot || watchRootWaitStarted !== null)) {
        const waitedMs = watchRootWaitStarted === null ? 0 : Math.round(lastRun - watchRootWaitStarted);
        debug('[navigation] watch-root:ready', 'waitedMs=' + waitedMs);
        watchRootWaitStarted = null;
      }
      previousRoot = root;
      if (!isTheaterMode(root)) state.initialTheater = false;
      else state.initialTheater ??= true;
      if (fullscreenNeedsSync) syncWindowFullscreen(root);
      syncFullscreenChat(root);
      if (!navigating) theaterRatio.sync(root);
      if (!config.menuNewline) root.classList.remove('ytmod-menu-newline');
      if (!config.hiddenThanks) root.classList.remove('ytmod-hide-thanks');
      if (!config.hiddenClip) root.classList.remove('ytmod-hide-clip');
      if (!config.moveChat) { restore_Chat(); clearChatClasses(root); }
      const currentState = state;
      runFunctions(enabledFunctions(functionVideoArray), { root, state, schedule, retryChat: () => {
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
  function syncWindowFullscreen(root) {
    if (!config.windowFullscreen || navigating) return;
    fullscreenNeedsSync = false;
    windowFullscreen.sync(root);
  }
  function cancelPageRetries() {
    for (const timer of retries) clearTimeout(timer);
    retries.clear();
  }
  function initializePage() {
    if (synchronizeUrl()) cancelPageRetries();
    navigating = false;
    fullscreenNeedsSync = true;
    schedule();
    // 同じページの連続イベントでは、未実行の再試行を共有する。
    if (retries.size) return;
    for (const delay of [250, 1000, 3000]) {
      const timer = setTimeout(() => {
        retries.delete(timer);
        schedule();
      }, delay);
      retries.add(timer);
    }
  }
  function setupEventListeners() {
    document.addEventListener('yt-navigate-start', () => {
      if (!navigating) debug('[navigation] start');
      navigating = true;
      cancelPageRetries();
      cancelChatRetry();
      cancelInitialChatLayout();
      theaterRatio.clear();
      windowFullscreen.clear();
    });
    document.addEventListener('yt-navigate-finish', initializePage);
    window.addEventListener('pagehide', () => {
      theaterRatio.clear();
      windowFullscreen.clear();
      cancelInitialChatLayout();
    });
    document.addEventListener('yt-page-data-updated', schedule);
    window.addEventListener('popstate', initializePage);
    window.addEventListener('hashchange', initializePage);
    window.addEventListener('pageshow', initializePage);
    document.addEventListener('fullscreenchange', initializePage);
    // メタデータの確定、同じ video 要素での解像度変更、読み込み解除を既存の実行予約にまとめる。
    function videoChanged(event) {
      if (config.theaterRatio && !navigating && event.target.matches?.('video.html5-main-video')) schedule();
    }
    for (const type of ['loadedmetadata', 'resize', 'emptied']) {
      document.addEventListener(type, videoChanged, true);
    }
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
          debug('[chat] replay:manual-toggle');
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
  const WATCH_RELEVANT = 'ytd-watch-flexy, ytd-watch-metadata, #description-inline-expander, #description, #chat, #chat-container, #secondary, #secondary-inner, #panels-full-bleed-container, #full-bleed-container, #player-full-bleed-container, #movie_player';
  const PLAYLIST_RELEVANT = 'ytd-playlist-video-list-renderer, ytd-playlist-video-renderer';
  const WATCH_DESCENDANTS = 'ytd-watch-metadata, #chat, #chat-container';
  const PLAYER_STRUCTURE = '#movie_player, .ytp-right-controls, .ytp-fullscreen-button, video';
  const PLAYER_MODE_ATTRIBUTES = new Set(['theater', 'fullscreen', 'full-bleed-player']);
  const includesElement = (node, selector) => node.matches(selector) ||
    (node.childElementCount > 0 && Boolean(node.querySelector(selector)));

  function classifyMutation(mutation, changes) {
    const target = mutation.target;
    if (!(target instanceof Element)) return;
    if (!changes.refresh && !changes.targets.has(target)) {
      changes.targets.add(target);
      changes.refresh = target.matches(changes.selector) || Boolean(target.closest(changes.descendants));
    }
    if (mutation.type === 'attributes') {
      if (changes.checkPlayer && !changes.sync) {
        changes.sync = target.matches(PLAYER_STRUCTURE) ||
          (target === previousRoot && PLAYER_MODE_ATTRIBUTES.has(mutation.attributeName));
      }
      return;
    }
    for (const nodes of [mutation.addedNodes, mutation.removedNodes]) {
      for (const node of nodes) {
        if (!(node instanceof Element) || changes.nodes.has(node)) continue;
        changes.nodes.add(node);
        if (!changes.refresh) changes.refresh = includesElement(node, changes.selector);
        if (changes.checkPlayer && !changes.sync) {
          changes.sync = includesElement(node, PLAYER_STRUCTURE) || windowFullscreen.buttonChanged(node);
        }
        if (changes.refresh && (changes.sync || !changes.checkPlayer)) return;
      }
    }
  }
  function setupMutationObserver() {
    const observer = new MutationObserver(mutations => {
      releaseDetachedRoot();
      if (location.href !== previousUrl) { initializePage(); return; }
      const watchingVideo = Boolean(previousVideo);
      if (!watchingVideo && (!config.watchLaterRemoveButton || !YOUTUBE_MOD.isWatchLater())) return;
      const changes = {
        selector: watchingVideo ? WATCH_RELEVANT : PLAYLIST_RELEVANT,
        descendants: watchingVideo ? WATCH_DESCENDANTS : 'ytd-playlist-video-renderer',
        checkPlayer: watchingVideo && config.windowFullscreen,
        targets: new Set(), nodes: new Set(), refresh: false, sync: false,
      };
      for (const mutation of mutations) {
        classifyMutation(mutation, changes);
        if (changes.refresh && (changes.sync || !changes.checkPlayer)) break;
      }
      if (changes.refresh) schedule();
      if (changes.sync) {
        fullscreenNeedsSync = true;
        // 複製された操作欄には次の操作より先にイベントを登録する。
        if (!navigating && previousRoot?.isConnected) syncWindowFullscreen(previousRoot);
        else schedule();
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
    const started = config.debug ? performance.now() : null;
    if (started !== null) debug('[init] start', 'version=' + chrome.runtime.getManifest().version);
    document.documentElement.classList.toggle('ytmod-hide-fullscreen-chat', config.hideFullscreenChat);
    runFunctions(functionInitializeArray, {});
    setupEventListeners();
    setupMutationObserver();
    initializePage();
    if (started !== null) debug('[init] ready', 'setupMs=' + Math.round(performance.now() - started));
  }
  function applySettings(saved, source) {
    const old = { ...config };
    Object.assign(config, normalizeYoutubeModSettings(saved));
    if (old.debug !== config.debug) watchRootWaitStarted = null;
    if (config.debug) {
      const keys = Object.keys(config).filter(key => source !== 'change' || old[key] !== config[key]);
      if (keys.length) debug('[settings] ' + source, keys.map(key => key + '=' + config[key]).join(' '));
    }
    if (old.flowChatFontSize !== config.flowChatFontSize) {
      document.documentElement.style.setProperty('--ytmod-flow-chat-scale', config.flowChatFontSize / 100);
      // 文字サイズだけを変えるときは CSS の更新で完了する。
      if (Object.keys(config).every(key => key === 'flowChatFontSize' || old[key] === config[key])) return;
    }
    document.documentElement.classList.toggle('ytmod-hide-fullscreen-chat', config.hideFullscreenChat);
    if (old.summaryMode !== config.summaryMode) {
      state.summaryOpened = false;
      state.summaryRequested = config.summaryMode === 'always';
    }
    if (old.openDropdown && !config.openDropdown) disableAutoDropdown();
    if (!config.theaterRatio) theaterRatio.clear();
    if (old.windowFullscreen !== config.windowFullscreen) {
      fullscreenNeedsSync = config.windowFullscreen;
      if (!config.windowFullscreen) windowFullscreen.clear();
    }
    if (!config.openChatReplays) {
      cancelChatRetry();
      stopChatTeaserScrollGuard?.();
    }
    if (!config.openChatReplays || !config.moveChat) state.pendingChatTeaserLayout = false;
    if (!config.moveChat) cancelInitialChatLayout();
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
    applySettings(changes[YOUTUBE_MOD_SETTINGS_KEY].newValue, 'change');
  });
  chrome.storage.local.get(YOUTUBE_MOD_SETTINGS_KEY).then(result => {
    if (!settingsChanged) applySettings(result[YOUTUBE_MOD_SETTINGS_KEY], result[YOUTUBE_MOD_SETTINGS_KEY] ? 'loaded' : 'defaults');
  }).catch(error => warn('設定読み込み失敗:', error)).finally(initialize);
})();
