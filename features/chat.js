/** チャットの展開と配置。通常・シアターとも関連動画の上に置く。 */
const getChat = (root) => root.querySelector('ytd-live-chat-frame#chat, ytd-live-chat-frame');
// 表記揺れを吸収し、チャットを開く操作だけを対象にする。
const CHAT_OPEN_LABEL = /^(?:チャット(?:の)?リプレイ(?:を)?(?:表示|開く)(?:する)?|チャット(?:を)?(?:表示|開く)(?:する)?|show(?: live)? chat(?: replay)?|open(?: live)? chat(?: replay)?)$/i;
const CHAT_CLOSE_LABEL = /^(?:チャット(?:の)?リプレイ(?:を)?(?:非表示|閉じる)(?:にする)?|チャット(?:を)?(?:非表示|閉じる)(?:にする)?|閉じる|hide(?: live)? chat(?: replay)?|close(?: live)? chat(?: replay)?|close)$/i;
const chatLabelMatches = (el, pattern) => [el.getAttribute('aria-label'), el.getAttribute('title'), el.textContent].some(value => {
  const label = YOUTUBE_MOD.normalize(value);
  return pattern.test(label) || (/^[\u3000-\u9fff]/.test(label) && pattern.test(label.replace(/\s+/g, '')));
});
const chatControls = 'button, [role="button"], tp-yt-paper-button';
const chatToggle = chat => {
  const controls = [...chat.querySelectorAll(chatControls)].filter(el => YOUTUBE_MOD.visible(el) && !el.disabled && el.getAttribute('aria-disabled') !== 'true');
  const open = controls.find(el => chatLabelMatches(el, CHAT_OPEN_LABEL) && !chatLabelMatches(el, CHAT_CLOSE_LABEL));
  if (open) return open;
  // 旧UIでは collapsed 属性と専用の開閉ボタンを組み合わせて判定できる。
  if (chat.hasAttribute('collapsed')) return controls.find(el => el.closest('#show-hide-button') && !chatLabelMatches(el, CHAT_CLOSE_LABEL)) ?? null;
  return null;
};
const isManualChatToggle = (chat, target) => {
  const button = target instanceof Element && target.closest(chatControls);
  return Boolean(button && chat.contains(button) && (button.closest('#show-hide-button') || chatLabelMatches(button, CHAT_OPEN_LABEL) || chatLabelMatches(button, CHAT_CLOSE_LABEL)));
};
// 概要欄下の新形式：チャット専用カードにある「パネルを開く」だけを対象にする。
const CHAT_TEASER = 'ytd-watch-metadata #teaser-carousel yt-video-metadata-carousel-view-model[role="button"]';
const isChatTeaser = el => /^(?:チャット(?:の)?リプレイ|チャット|(?:live )?chat(?: replay)?)$/i.test(YOUTUBE_MOD.normalize(el.getAttribute('aria-label')));
// 動画の途中でカードが消えても、同じ動画では新形式と記憶する。
const hasChatTeaser = root => [...root.querySelectorAll(CHAT_TEASER)].some(card => isChatTeaser(card) && YOUTUBE_MOD.visible(card));
const chatTeaserToggle = root => {
  for (const card of root.querySelectorAll(CHAT_TEASER)) {
    if (!isChatTeaser(card) || !YOUTUBE_MOD.visible(card) || card.getAttribute('aria-expanded') === 'true' || card.getAttribute('aria-disabled') === 'true') continue;
    const button = [...card.querySelectorAll('yt-carousel-item-view-model button')].find(el =>
      YOUTUBE_MOD.visible(el) && !el.disabled && el.getAttribute('aria-disabled') !== 'true' &&
      el.getAttribute('aria-expanded') !== 'true' && !el.closest('a[href]') &&
      chatLabelMatches(el, /^(?:パネルを開く|open panel)$/i));
    if (button) return button;
  }
  return null;
};
const isManualChatTeaserToggle = (root, target) => {
  const card = target instanceof Element && target.closest(CHAT_TEASER);
  return Boolean(card && root.contains(card) && isChatTeaser(card));
};
// カードの自動クリックは YouTube 側のフォーカス移動・スクロールを伴うことがある。
// 自動展開時だけ元のページ位置を維持し、ユーザー操作や遷移があれば即座に解除する。
const CHAT_TEASER_SCROLL_GUARD_MS = 1500;
let stopChatTeaserScrollGuard = null;
const clickChatTeaser = (root, teaser) => {
  stopChatTeaserScrollGuard?.();
  const video = YOUTUBE_MOD.videoId(location.href);
  const x = window.scrollX;
  const y = window.scrollY;
  const controller = new AbortController();
  const { signal } = controller;
  let timer;
  const stop = () => {
    controller.abort();
    clearTimeout(timer);
    document.dispatchEvent(new Event('ytmod-chat-scroll-end'));
    if (stopChatTeaserScrollGuard === stop) stopChatTeaserScrollGuard = null;
  };
  stopChatTeaserScrollGuard = stop;
  const restorePosition = () => {
    if (!root.isConnected || !YOUTUBE_MOD.config.openChatReplays ||
        isFullscreenMode(root) || YOUTUBE_MOD.videoId(location.href) !== video) {
      stop();
      return;
    }
    if (window.scrollX !== x || window.scrollY !== y) {
      if (YOUTUBE_MOD.config.debug) chatDiagnostic('scroll:correct', { toX: x, toY: y });
      // smooth が指定されたページでも即座に戻し、スクロールアニメーションを発生させない。
      window.scrollTo({ left: x, top: y, behavior: 'instant' });
    }
  };
  const cancelOnInput = event => { if (event.isTrusted) stop(); };
  for (const type of ['wheel', 'pointerdown', 'touchstart', 'keydown']) {
    window.addEventListener(type, cancelOnInput, { capture: true, passive: true, signal });
  }
  document.addEventListener('yt-navigate-start', stop, { signal });
  window.addEventListener('popstate', stop, { signal });
  document.addEventListener('fullscreenchange', stop, { signal });
  // window のスクロールだけを対象にし、チャット内のスクロールには干渉しない。
  window.addEventListener('scroll', restorePosition, { passive: true, signal });
  timer = setTimeout(stop, CHAT_TEASER_SCROLL_GUARD_MS);
  document.dispatchEvent(new Event('ytmod-chat-scroll-start'));
  try {
    chatDiagnostic('teaser:before');
    teaser.click();
    chatDiagnostic('teaser:after');
    restorePosition();
  } catch (error) {
    stop();
    throw error;
  }
};
const open_chat_replays = ({ root, state, retryChat }) => {
  if (state.chatOpened || state.chatTeaserRequested) return;
  const chat = getChat(root);
  const chatVisible = YOUTUBE_MOD.visible(chat);
  const toggle = chatVisible ? chatToggle(chat) : null;
  if (!toggle) {
    // 新形式はチャット本体が未生成・非表示でも、概要欄側のカードから開ける。
    const teaser = !isFullscreenMode(root) && chatTeaserToggle(root);
    if (teaser) {
      // パネルを閉じた場合に再度開かないよう、新形式では動画ごとに一度だけ要求する。
      // これはクリック要求済みの記録であり、実際の展開成功の判定とは区別する。
      state.chatTeaserRequested = true;
      state.chatTeaserLayout = true;
      state.pendingChatTeaserLayout = YOUTUBE_MOD.config.moveChat;
      clickChatTeaser(root, teaser);
      YOUTUBE_MOD.debug('[chat] replay:requested', 'control=teaser');
      return;
    }
    // iframe が先に生成されても、それだけで展開完了にはしない。
    if (chatVisible && state.chatAttempt && !chat.hasAttribute('collapsed') && YOUTUBE_MOD.firstVisible(chat, 'iframe')) {
      state.chatOpened = true;
      YOUTUBE_MOD.debug('[chat] replay:confirmed');
    }
    return;
  }
  const now = performance.now();
  const previous = state.chatAttempt;
  // 反映が遅い場合のみ再試行。連打や無限ループを防止する。
  if (previous && (previous.count >= 3 || now - previous.time < 1600)) return;
  state.chatAttempt = { count: (previous?.count ?? 0) + 1, time: now };
  toggle.click();
  if (YOUTUBE_MOD.config.debug) YOUTUBE_MOD.debug('[chat] replay:requested', 'control=panel', 'attempt=' + state.chatAttempt.count);
  retryChat?.();
};
const isTheaterMode = root => root.hasAttribute('theater') || root.hasAttribute('full-bleed-player');
const isFullscreenMode = root => root.hasAttribute('fullscreen') || Boolean(document.fullscreenElement) || Boolean(root.querySelector('#movie_player.ytp-fullscreen'));
// CSSの非表示切替後にプレイヤーのサイズ計算を更新する（状態が変わった時のみ）。
let fullscreenChatHidden = false;
const syncFullscreenChat = root => {
  const hidden = Boolean(root && YOUTUBE_MOD.config.hideFullscreenChat && isFullscreenMode(root));
  if (hidden === fullscreenChatHidden) return;
  fullscreenChatHidden = hidden;
  YOUTUBE_MOD.debug(hidden ? '[chat] fullscreen:hidden' : '[chat] fullscreen:restored');
  refreshPlayerSize('fullscreen');
};
const chatDiagnostic = (label, extra) => {
  if (!YOUTUBE_MOD.config.debug) return;
  YOUTUBE_MOD.debug('BUG-11', JSON.stringify({ t: Math.round(performance.now()), phase: label, x: window.scrollX, y: window.scrollY, ...extra }));
};
const moveChatNode = (parent, node, before) => {
  if (node === before || (node.parentNode === parent && node.nextSibling === before)) return;
  if (typeof parent.moveBefore === 'function' && parent.isConnected && node.isConnected) {
    try { parent.moveBefore(node, before); return; } catch { /* 非対応条件の場合は通常のDOM移動 */ }
  }
  parent.insertBefore(node, before);
};
let chatMove = null;
let chatLayoutAnchorFrame;
const suppressChatLayoutAnchoring = () => {
  const html = document.documentElement;
  html.classList.add('ytmod-chat-layout-no-anchor');
  cancelAnimationFrame(chatLayoutAnchorFrame);
  // チャット配置と拡幅をブラウザーが反映した後にスクロールアンカーを戻す。
  chatLayoutAnchorFrame = requestAnimationFrame(() => {
    chatLayoutAnchorFrame = requestAnimationFrame(() => html.classList.remove('ytmod-chat-layout-no-anchor'));
  });
};
const resizeTimers = new Map();
let resizeReason = null;
const cancelPlayerResize = () => {
  for (const timer of resizeTimers.values()) clearTimeout(timer);
  resizeTimers.clear();
  resizeReason = null;
};
// プレイヤーの内部サイズ計算を更新する。無限の resize 連鎖を防ぐため、変更時だけ呼ぶ。
const refreshPlayerSize = (reason = 'chat-layout') => {
  // 同じ描画前に入った要求は一度の再計算にまとめる。
  if (resizeTimers.has(0)) {
    resizeReason = reason;
    return;
  }
  cancelPlayerResize();
  resizeReason = reason;
  for (const delay of [0, 180, 500]) {
    resizeTimers.set(delay, setTimeout(() => {
      resizeTimers.delete(delay);
      const currentReason = resizeReason;
      if (YOUTUBE_MOD.config.debug) chatDiagnostic('resize:before', { delay, reason: currentReason });
      window.dispatchEvent(new Event('resize'));
      if (YOUTUBE_MOD.config.debug) chatDiagnostic('resize:after', { delay, reason: currentReason });
      if (!resizeTimers.size) resizeReason = null;
    }, delay));
  }
};
const clearChatClasses = (root, resize = true) => {
  const wasWide = root.classList.contains('ytmod-theater-wide');
  root.classList.remove('ytmod-chat-layout', 'ytmod-theater-wide');
  root.style.removeProperty('--ytmod-chat-height');
  for (const el of root.querySelectorAll('.ytmod-chat-moved, .ytmod-empty-chat-panel')) el.classList.remove('ytmod-chat-moved', 'ytmod-empty-chat-panel');
  if (wasWide && resize) refreshPlayerSize();
};
// 無効化・全画面・ページ離脱時だけ YouTube 側へ配置を返す。
const restore_Chat = () => {
  if (!chatMove) return;
  const { root, container, origin, next, destination } = chatMove;
  chatMove = null;
  clearChatClasses(root, root.isConnected);
  if (!root.isConnected || !container.isConnected || container.parentNode !== destination) {
    YOUTUBE_MOD.debug('[chat] restore:skip', 'reason=layout-changed');
    return;
  }
  const theater = isTheaterMode(root) || isFullscreenMode(root);
  const panel = root.querySelector('#panels-full-bleed-container');
  let parent = origin;
  if (theater && panel && !panel.contains(origin)) parent = panel;
  if (!theater && !destination.contains(origin) && origin !== destination) parent = destination;
  if (!parent?.isConnected || container.contains(parent)) {
    YOUTUBE_MOD.debug('[chat] restore:skip', 'reason=parent-unavailable');
    return;
  }
  const before = parent === origin ? (next?.parentNode === parent ? next : null) : parent === destination ? parent.firstChild : null;
  moveChatNode(parent, container, before);
  YOUTUBE_MOD.debug('[chat] restore:success');
  refreshPlayerSize();
};
// 初期シアターではネイティブのチャット配置のまま、関連要素のサイズが落ち着くのを待つ。
const INITIAL_CHAT_LAYOUT_QUIET_MS = 120;
let initialChatLayout = null;
const cancelInitialChatLayout = () => {
  if (!initialChatLayout) return;
  initialChatLayout.observer.disconnect();
  clearTimeout(initialChatLayout.timer);
  initialChatLayout = null;
};
const initialChatLayoutReady = (root, container, destination, schedule) => {
  const player = root.querySelector('#movie_player');
  if (!initialChatLayout || initialChatLayout.player !== player || initialChatLayout.container !== container ||
      initialChatLayout.destination !== destination) {
    cancelInitialChatLayout();
    if (!player) return false;
    const pending = { player, container, destination, ready: false, timer: null };
    pending.observer = new ResizeObserver(() => {
      pending.ready = false;
      clearTimeout(pending.timer);
      if (!player.offsetWidth || !player.offsetHeight) return;
      pending.timer = setTimeout(() => {
        pending.ready = true;
        schedule();
      }, INITIAL_CHAT_LAYOUT_QUIET_MS);
    });
    initialChatLayout = pending;
    for (const node of [player, container, destination]) pending.observer.observe(node, { box: 'border-box' });
    chatDiagnostic('layout:waiting-for-native-size');
  }
  if (!initialChatLayout.ready) return false;
  cancelInitialChatLayout();
  chatDiagnostic('layout:native-size-ready');
  return true;
};
const reportChatMoveWait = (state, reason) => {
  if (state.chatMoveWait === reason) return;
  state.chatMoveWait = reason;
  YOUTUBE_MOD.debug('[chat] move:waiting', 'reason=' + reason);
};
const move_Chat = ({ root, state, schedule }) => {
  // BUG-11: 新形式の通常モードはDOM移動のみでスクロールを防ぐ。
  // シアターでは従来の拡幅とチャット配置を維持する。
  const theater = isTheaterMode(root);
  if (!theater) cancelInitialChatLayout();
  state.chatTeaserLayout ||= state.chatTeaserRequested || hasChatTeaser(root);
  const nativeLayout = state.chatTeaserLayout && !theater;
  if (nativeLayout) {
    clearChatClasses(root, false);
    if (resizeReason === 'chat-layout') cancelPlayerResize();
  }
  const chat = getChat(root);
  const container = chat?.closest('#chat-container') ?? chat;
  const destination = root.querySelector('#secondary-inner');
  const fullscreen = isFullscreenMode(root);
  if (chatMove && (chatMove.root !== root || chatMove.container !== container || chatMove.destination !== destination || fullscreen)) restore_Chat();
  if (!chat || !container || !destination || fullscreen || container.contains(destination) || !YOUTUBE_MOD.visible(destination)) {
    cancelInitialChatLayout();
    clearChatClasses(root);
    if (YOUTUBE_MOD.config.debug) reportChatMoveWait(state, fullscreen ? 'fullscreen' : !chat ? 'chat-missing' : 'destination-unavailable');
    return;
  }
  // YouTubeが切替時にチャットをパネルへ戻した場合にも再配置する。
  const panel = root.querySelector('#panels-full-bleed-container');
  if (panel?.contains(container)) panel.classList.remove('ytmod-empty-chat-panel');
  if (!YOUTUBE_MOD.visible(chat)) {
    cancelInitialChatLayout();
    clearChatClasses(root);
    if (YOUTUBE_MOD.config.debug) reportChatMoveWait(state, 'chat-hidden');
    return;
  }
  if (YOUTUBE_MOD.config.debug) state.chatMoveWait = null;
  if (state.initialTheater && state.chatTeaserLayout) {
    if (!initialChatLayoutReady(root, container, destination, schedule)) return;
    state.initialTheater = false;
  }
  // パネルの生成がクリック用ガードより遅れても、最初のシアター配置時の補正を防ぐ。
  if (state.pendingChatTeaserLayout && theater) suppressChatLayoutAnchoring();
  state.pendingChatTeaserLayout = false;
  const oldWide = root.classList.contains('ytmod-theater-wide');
  const wasMoved = container.parentNode !== destination || destination.firstElementChild !== container;
  if (!chatMove || (container.parentNode !== destination && container.parentNode)) {
    chatMove = { root, container, origin: container.parentNode, next: container.nextSibling, destination };
  }
  if (wasMoved) {
    if (YOUTUBE_MOD.config.debug) chatDiagnostic('move:before', { from: container.parentElement?.id, to: destination.id, theater });
    moveChatNode(destination, container, destination.firstChild);
    if (YOUTUBE_MOD.config.debug) chatDiagnostic('move:after', { parent: container.parentElement?.id, theater });
  }
  if (nativeLayout) {
    if (wasMoved) chatDiagnostic('layout:native-teaser');
    return;
  }
  root.classList.add('ytmod-chat-layout');
  container.classList.add('ytmod-chat-moved');
  const height = `${YOUTUBE_MOD.config.chatHeight}px`;
  if (root.style.getPropertyValue('--ytmod-chat-height') !== height) root.style.setProperty('--ytmod-chat-height', height);
  // 他のパネル（プレイリスト等）が存在するときは横幅を奪わない。
  const hasOtherPanel = panel && [...panel.children].some(el => {
    // 自分が隠したパネルでも、新しい子パネルの出現を検知できるようにする。
    if (el.hidden || el.getAttribute('aria-hidden') === 'true' || getComputedStyle(el).display === 'none') return false;
    return Boolean(el.children.length || el.textContent.trim() || el.matches('iframe, video, ytd-engagement-panel-section-list-renderer, ytd-playlist-panel-renderer'));
  });
  const emptyPanel = panel && !panel.contains(container) && !hasOtherPanel;
  if (panel) panel.classList.toggle('ytmod-empty-chat-panel', Boolean(theater && emptyPanel));
  const wide = theater && (!panel || emptyPanel);
  root.classList.toggle('ytmod-theater-wide', wide);
  if (wasMoved || oldWide !== wide) {
    if (YOUTUBE_MOD.config.debug) chatDiagnostic('css:applied', { theater, wide });
    refreshPlayerSize();
  }
};
