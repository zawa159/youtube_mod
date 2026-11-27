/** チャットの展開と配置。通常・シアターとも関連動画の上に置く。 */
const getChat = (root) => root.querySelector('ytd-live-chat-frame#chat, ytd-live-chat-frame');
const open_chat_replays = ({ root, state }) => {
  if (state.chatOpened) return;
  const chat = getChat(root);
  if (!YOUTUBE_MOD.visible(chat)) return;
  const labels = new Set(['チャットのリプレイを表示', 'チャットを表示', 'show chat replay', 'show chat', 'show live chat replay'].map(YOUTUBE_MOD.normalize));
  const button = [...chat.querySelectorAll('button, [role="button"], tp-yt-paper-button')].find(element =>
    YOUTUBE_MOD.visible(element) && (labels.has(YOUTUBE_MOD.normalize(element.getAttribute('aria-label'))) || labels.has(YOUTUBE_MOD.normalize(element.textContent))));
  const collapsed = chat.hasAttribute('collapsed');
  const toggle = button ?? (collapsed ? YOUTUBE_MOD.firstVisible(chat, '#show-hide-button button, #show-hide-button [role="button"], #show-hide-button tp-yt-paper-button, #show-hide-button') : null);
  if (toggle) { state.chatOpened = true; toggle.click(); }
  else if (!collapsed && YOUTUBE_MOD.firstVisible(chat, 'iframe')) state.chatOpened = true;
};
const isTheaterMode = root => root.hasAttribute('theater') || root.hasAttribute('full-bleed-player');
const isFullscreenMode = root => root.hasAttribute('fullscreen') || Boolean(document.fullscreenElement) || Boolean(root.querySelector('#movie_player.ytp-fullscreen'));
// 全画面のチャット非表示と、チャット専用の予約幅の解放を分けて管理する。
let fullscreenChatHidden = false;
let fullscreenWideRoot = null;
let fullscreenPlayer = null;
let fullscreenPlayerObserver = null;
const hasOtherFullscreenPanel = root => {
  const panel = root.querySelector('#panels-full-bleed-container');
  if (!panel) return false;
  const visible = el => !el.hidden && el.getAttribute('aria-hidden') !== 'true' &&
    getComputedStyle(el).display !== 'none' && getComputedStyle(el).visibility !== 'hidden' &&
    (!el.matches('ytd-engagement-panel-section-list-renderer[visibility]') || el.getAttribute('visibility') === 'ENGAGEMENT_PANEL_VISIBILITY_EXPANDED');
  // チャットと別のパネルが共存する場合は、別パネルの領域を奪わない。
  const other = [...panel.querySelectorAll('ytd-engagement-panel-section-list-renderer, ytd-playlist-panel-renderer')].some(el => {
    for (let parent = el; parent && parent !== panel; parent = parent.parentElement) if (!visible(parent)) return false;
    return true;
  });
  return other || [...panel.children].some(el => visible(el) &&
    !el.matches('ytd-live-chat-frame, #chat-container') && !el.querySelector('ytd-live-chat-frame') &&
    Boolean(el.children.length || el.textContent.trim() || el.matches('iframe, video')));
};
const syncFullscreenChat = root => {
  // プレイヤーのクラスだけで全画面を切り替えるUIも監視する。監視対象はプレイヤー1要素のみ。
  const player = root?.querySelector('#movie_player') ?? null;
  if (player !== fullscreenPlayer) {
    fullscreenPlayerObserver?.disconnect();
    fullscreenPlayer = player;
    fullscreenPlayerObserver = null;
    if (player) {
      let wasFullscreen = player.classList.contains('ytp-fullscreen');
      fullscreenPlayerObserver = new MutationObserver(() => {
        const fullscreen = player.classList.contains('ytp-fullscreen');
        if (fullscreen === wasFullscreen) return;
        wasFullscreen = fullscreen;
        syncFullscreenChat(root);
      });
      fullscreenPlayerObserver.observe(player, { attributes: true, attributeFilter: ['class'] });
    }
  }
  const hidden = Boolean(root && YOUTUBE_MOD.config.hideFullscreenChat && isFullscreenMode(root));
  const wideRoot = hidden && (getChat(root) || root.hasAttribute('live-chat-present-and-expanded')) && !hasOtherFullscreenPanel(root) ? root : null;
  if (hidden === fullscreenChatHidden && wideRoot === fullscreenWideRoot) return;
  if (fullscreenWideRoot) fullscreenWideRoot.classList.remove('ytmod-fullscreen-wide');
  fullscreenChatHidden = hidden;
  fullscreenWideRoot = wideRoot;
  if (wideRoot) wideRoot.classList.add('ytmod-fullscreen-wide');
  refreshPlayerSize();
};
const moveChatNode = (parent, node, before) => {
  if (node === before || (node.parentNode === parent && node.nextSibling === before)) return;
  if (typeof parent.moveBefore === 'function' && parent.isConnected && node.isConnected) {
    try { parent.moveBefore(node, before); return; } catch { /* 非対応条件の場合は通常のDOM移動 */ }
  }
  parent.insertBefore(node, before);
};
let chatMove = null;
let resizeTimers = [];
// プレイヤーの内部サイズ計算を更新する。無限の resize 連鎖を防ぐため、変更時だけ呼ぶ。
const refreshPlayerSize = () => {
  resizeTimers.forEach(clearTimeout);
  resizeTimers = [0, 180, 500].map(delay => setTimeout(() => window.dispatchEvent(new Event('resize')), delay));
};
const clearChatClasses = root => {
  const wasWide = root.classList.contains('ytmod-theater-wide');
  root.classList.remove('ytmod-chat-layout', 'ytmod-theater-wide');
  root.style.removeProperty('--ytmod-chat-height');
  for (const el of root.querySelectorAll('.ytmod-chat-moved, .ytmod-empty-chat-panel')) el.classList.remove('ytmod-chat-moved', 'ytmod-empty-chat-panel');
  if (wasWide) refreshPlayerSize();
};
// 無効化・全画面・ページ離脱時だけ YouTube 側へ配置を返す。
const restore_Chat = () => {
  if (!chatMove) return;
  const { root, container, origin, next, destination } = chatMove;
  chatMove = null;
  clearChatClasses(root);
  if (!container.isConnected || container.parentNode !== destination) return;
  const theater = isTheaterMode(root) || isFullscreenMode(root);
  const panel = root.querySelector('#panels-full-bleed-container');
  let parent = origin;
  if (theater && panel && !panel.contains(origin)) parent = panel;
  if (!theater && !destination.contains(origin) && origin !== destination) parent = destination;
  if (!parent?.isConnected || container.contains(parent)) return;
  const before = parent === origin ? (next?.parentNode === parent ? next : null) : parent === destination ? parent.firstChild : null;
  moveChatNode(parent, container, before);
  refreshPlayerSize();
};
const move_Chat = ({ root }) => {
  const chat = getChat(root);
  const container = chat?.closest('#chat-container') ?? chat;
  const destination = root.querySelector('#secondary-inner');
  const theater = isTheaterMode(root);
  const fullscreen = isFullscreenMode(root);
  if (chatMove && (chatMove.root !== root || chatMove.container !== container || chatMove.destination !== destination || fullscreen)) restore_Chat();
  if (!chat || !container || !destination || fullscreen || container.contains(destination) || !YOUTUBE_MOD.visible(destination)) {
    clearChatClasses(root); return;
  }
  // YouTubeが切替時にチャットをパネルへ戻した場合にも再配置する。
  const panel = root.querySelector('#panels-full-bleed-container');
  if (panel?.contains(container)) panel.classList.remove('ytmod-empty-chat-panel');
  if (!YOUTUBE_MOD.visible(chat)) { clearChatClasses(root); return; }
  const oldWide = root.classList.contains('ytmod-theater-wide');
  const wasMoved = container.parentNode !== destination || destination.firstElementChild !== container;
  if (!chatMove || (container.parentNode !== destination && container.parentNode)) {
    chatMove = { root, container, origin: container.parentNode, next: container.nextSibling, destination };
  }
  if (wasMoved) moveChatNode(destination, container, destination.firstChild);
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
  if (wasMoved || oldWide !== wide) refreshPlayerSize();
};
