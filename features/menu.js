/** メニュー配置とボタン非表示はCSSで行い、YouTubeの要素は削除しない。 */
const menu_newline = ({ root }) => YOUTUBE_MOD.setClass(root, 'ytmod-menu-newline', true);
const hidden_Thanks = ({ root }) => YOUTUBE_MOD.setClass(root, 'ytmod-hide-thanks', true);
const hidden_clip = ({ root }) => YOUTUBE_MOD.setClass(root, 'ytmod-hide-clip', true);

// 旧レンダラーと新しい動画カード（ホーム・関連動画等）の両方に対応する。
// 動画カードのメニュー領域に限定し、通常の操作ボタンには反応しない。
const MENU_TRIGGER = [
  'ytd-menu-renderer button.dropdown-trigger',
  'ytd-menu-renderer .dropdown-trigger button',
  'ytd-menu-renderer button[aria-label="その他の操作"]',
  'ytd-menu-renderer button[aria-label="Action menu"]',
  'ytd-menu-renderer button[aria-label="More actions"]',
  '.yt-lockup-metadata-view-model__menu-button button',
  '.yt-lockup-metadata-view-model-wiz__menu-button button',
  '.ytLockupMetadataViewModelMenuButton button',
].join(', ');
// 新形式のメニューは sheet-view-model として別のポップアップ領域に生成される。
const MENU_POPUP = [
  'ytd-menu-popup-renderer',
  'ytd-popup-container tp-yt-iron-dropdown yt-sheet-view-model',
].join(', ');
const MENU_CLOSE_DELAY = 350; // ボタンとメニューの間を移動するための猶予（ms）
const MENU_OPEN_TIMEOUT = 1200;
let hoveredMenuElement = null;
let autoMenu = null; // ホバーで開いたメニューだけを管理する
let menuCloseTimer = null;
let menuSwitchTimer = null;

const getVisibleMenu = () => YOUTUBE_MOD.firstVisible(document, MENU_POPUP);
// 保存先の選択ダイアログなどを、別のホバーメニューで上書きしない。
const getVisibleDialog = () => YOUTUBE_MOD.firstVisible(document,
  'ytd-add-to-playlist-renderer, ytd-popup-container tp-yt-paper-dialog, ytd-popup-container yt-dialog-view-model, [role="dialog"][aria-modal="true"]');
// コンテナやリンクではなく、カーソル直下の実際のボタンだけを対象にする。
// 検索結果の説明文・動画リンクなどへの意図しない自動クリックを防ぐ。
const MENU_LINK = 'a[href], [role="link"]';
const MENU_LABEL = /^(?:その他の操作(?:を表示|メニュー)?|その他のオプション|操作メニュー|その他|メニュー|action menu|more actions|more options|menu)$/i;
const isSafeMenuTrigger = button => {
  if (!(button instanceof HTMLButtonElement) || !button.matches(MENU_TRIGGER) ||
      button.disabled || button.getAttribute('aria-disabled') === 'true' ||
      button.closest(MENU_LINK) || button.querySelector(MENU_LINK)) return false;
  const label = YOUTUBE_MOD.normalize(button.getAttribute('aria-label') || button.getAttribute('title'));
  // 明示されたラベルがメニュー以外の操作なら、クラスが一致してもクリックしない。
  if (label) return MENU_LABEL.test(label);
  // ラベルなしの場合も、明示的なメニュー属性かアイコン専用ボタンに限定する。
  const text = YOUTUBE_MOD.normalize(button.textContent);
  return button.getAttribute('aria-haspopup') === 'menu' || MENU_LABEL.test(text) || !text;
};
const menuTriggerOf = node => {
  if (!(node instanceof Element) || node.closest(MENU_LINK)) return null;
  const button = node.closest('button');
  return isSafeMenuTrigger(button) ? button : null;
};
// 動画再生ページの操作列にある「保存」ボタンのみ許可する。
// 保存済み・再生リスト全体の保存・動画カードのリンク等は対象外。
const SAVE_LABEL = /^(?:保存|保存する|再生リストに保存(?:する)?|save|save to playlist)$/i;
const saveTriggerOf = node => {
  if (!(node instanceof Element) || node.closest(MENU_LINK)) return null;
  const button = node.closest('button');
  if (!button ||
      !button.closest('ytd-watch-metadata :is(#actions, #actions-inner, #top-level-buttons-computed, #flexible-item-buttons)') ||
      button.disabled || button.getAttribute('aria-disabled') === 'true' ||
      button.querySelector(MENU_LINK) || !YOUTUBE_MOD.visible(button)) return null;
  const label = YOUTUBE_MOD.normalize(button.getAttribute('aria-label') || button.getAttribute('title') || button.textContent);
  if (!SAVE_LABEL.test(label)) return null;
  const root = YOUTUBE_MOD.watchRoot(YOUTUBE_MOD.videoId(location.href));
  return root?.contains(button) ? button : null;
};
let lastSaveTrigger = null;
let lastSaveTime = -Infinity;
const openSaveDialog = trigger => {
  if (!YOUTUBE_MOD.config.openSaveDialog || saveTriggerOf(trigger) !== trigger ||
      getVisibleMenu() || getVisibleDialog() || triggerExpanded(trigger)) return;
  // ダイアログ生成待ちの間に同じボタンを連打しない。
  if (lastSaveTrigger === trigger && performance.now() - lastSaveTime < 500) return;
  lastSaveTrigger = trigger;
  lastSaveTime = performance.now();
  // 保存先を選ぶダイアログなので、カーソルが外れても自動では閉じない。
  trigger.click();
};
const insideMenu = (element, node) => Boolean(element && node instanceof Node && element.contains(node));
const cancelMenuClose = () => { clearTimeout(menuCloseTimer); menuCloseTimer = null; };
const forgetAutoMenu = () => {
  cancelMenuClose();
  clearTimeout(menuSwitchTimer);
  menuSwitchTimer = null;
  autoMenu = null;
};
const resolveAutoPopup = () => {
  if (!autoMenu) return null;
  // YouTubeのポップアップはトリガーとは別のDOMに遅れて生成される場合がある。
  if (!autoMenu.popup) autoMenu.popup = getVisibleMenu();
  return YOUTUBE_MOD.visible(autoMenu.popup) ? autoMenu.popup : null;
};
const isOverAutoMenu = () => Boolean(autoMenu && (insideMenu(autoMenu.trigger, hoveredMenuElement) || insideMenu(resolveAutoPopup(), hoveredMenuElement)));
const triggerExpanded = trigger => trigger.matches('[aria-expanded="true"]') || Boolean(trigger.querySelector('[aria-expanded="true"]'));

const openHoveredMenu = trigger => {
  if (!YOUTUBE_MOD.config.openDropdown || !isSafeMenuTrigger(trigger) || !YOUTUBE_MOD.visible(trigger) || getVisibleMenu() || getVisibleDialog() || triggerExpanded(trigger)) return;
  autoMenu = { trigger, popup: null, started: performance.now() };
  trigger.click();
  resolveAutoPopup();
};
const dismissAutoMenu = () => {
  if (!autoMenu) return;
  const { trigger } = autoMenu;
  const popup = resolveAutoPopup();
  forgetAutoMenu();
  if (!popup || getVisibleMenu() !== popup) return;
  // YouTubeの外側クリックによる閉鎖を利用する。実際のリンク等はクリックしない。
  // トリガーに明示的な展開状態がある場合は、閉じる操作を優先する。
  if (isSafeMenuTrigger(trigger) && YOUTUBE_MOD.visible(trigger) && triggerExpanded(trigger)) trigger.click();
  if (YOUTUBE_MOD.visible(popup) && getVisibleMenu() === popup) {
    const target = document.body;
    target.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, composed: true, cancelable: true, pointerType: 'mouse', button: 0, buttons: 1 }));
    if (YOUTUBE_MOD.visible(popup)) target.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, composed: true, cancelable: true, button: 0, buttons: 1 }));
    if (YOUTUBE_MOD.visible(popup)) target.dispatchEvent(new MouseEvent('click', { bubbles: true, composed: true, cancelable: true, button: 0 }));
  }
};
const openNextHoveredMenu = (attempt = 0) => {
  menuSwitchTimer = null;
  if (autoMenu || getVisibleDialog()) return;
  const save = YOUTUBE_MOD.config.openSaveDialog && saveTriggerOf(hoveredMenuElement);
  const trigger = save || (YOUTUBE_MOD.config.openDropdown && menuTriggerOf(hoveredMenuElement));
  if (!trigger || !YOUTUBE_MOD.visible(trigger)) return;
  // 閉じるアニメーション中に次のポップアップを開かない。
  if (getVisibleMenu()) {
    if (attempt < 8) menuSwitchTimer = setTimeout(() => openNextHoveredMenu(attempt + 1), 50);
    return;
  }
  if (save) openSaveDialog(save);
  else openHoveredMenu(trigger);
};
const scheduleMenuClose = () => {
  if (!autoMenu || menuCloseTimer !== null) return;
  menuCloseTimer = setTimeout(() => {
    menuCloseTimer = null;
    if (!autoMenu || isOverAutoMenu()) return;
    // 遅延生成されたメニューを取りこぼさないよう、短時間だけ待つ。
    if (!autoMenu.popup && performance.now() - autoMenu.started < MENU_OPEN_TIMEOUT) {
      scheduleMenuClose();
      return;
    }
    dismissAutoMenu();
    openNextHoveredMenu();
  }, MENU_CLOSE_DELAY);
};
const updateHoveredMenu = node => {
  hoveredMenuElement = node instanceof Element ? node : null;
  if (!YOUTUBE_MOD.config.openDropdown) return;
  if (autoMenu) {
    resolveAutoPopup();
    if (autoMenu.popup && !YOUTUBE_MOD.visible(autoMenu.popup)) forgetAutoMenu();
    else if (!autoMenu.popup && performance.now() - autoMenu.started >= MENU_OPEN_TIMEOUT) forgetAutoMenu();
  }
  if (autoMenu) {
    if (isOverAutoMenu()) cancelMenuClose();
    else scheduleMenuClose();
  }
};
const handleMenuMouseOver = event => {
  updateHoveredMenu(event.target);
  if (autoMenu || menuSwitchTimer !== null || getVisibleDialog()) return;
  const save = YOUTUBE_MOD.config.openSaveDialog && saveTriggerOf(event.target);
  if (save) {
    if (!insideMenu(save, event.relatedTarget)) openSaveDialog(save);
    return;
  }
  if (!YOUTUBE_MOD.config.openDropdown) return;
  const trigger = menuTriggerOf(event.target);
  if (!trigger || insideMenu(trigger, event.relatedTarget)) return;
  openHoveredMenu(trigger);
};
const handleMenuMouseOut = event => updateHoveredMenu(event.relatedTarget);
const open_dropdown = () => {
  // SPAで要素が追加されても、Documentへの登録は一度だけでよい。
  document.addEventListener('mouseover', handleMenuMouseOver, true);
  document.addEventListener('mouseout', handleMenuMouseOut, true);
  // 手動クリック・キーボード操作で開いたメニューは自動閉鎖の対象外とする。
  document.addEventListener('click', event => { if (event.isTrusted) forgetAutoMenu(); }, true);
  document.addEventListener('keydown', event => { if (event.isTrusted) forgetAutoMenu(); }, true);
  document.addEventListener('yt-navigate-finish', () => { forgetAutoMenu(); hoveredMenuElement = null; });
  window.addEventListener('blur', () => { hoveredMenuElement = null; scheduleMenuClose(); });
};
const disableAutoDropdown = () => {
  hoveredMenuElement = null;
  dismissAutoMenu();
  forgetAutoMenu();
};
