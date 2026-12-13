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
const PANEL_RETRY_DELAY = 50;
let menuPoint = null;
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
const SAVE_SHEET_LAYOUT = 'ytd-popup-container tp-yt-iron-dropdown yt-sheet-view-model yt-contextual-sheet-layout';
const SAVE_DIALOG = [
  'ytd-add-to-playlist-renderer',
  `${SAVE_SHEET_LAYOUT} yt-list-view-model:has(toggleable-list-item-view-model)`,
].join(', ');
const SAVE_DIALOG_WRAPPER = 'tp-yt-paper-dialog, yt-dialog-view-model, [role="dialog"], dialog';
const SAVE_BACKDROP = 'tp-yt-iron-overlay-backdrop';
let autoSave = null;
let saveTimer = null;

const resolveAutoSave = save => {
  // 本体を基準に探し直す。外側のダイアログが残る場合や、DOM が置き換わる場合がある。
  if (!YOUTUBE_MOD.visible(save.list)) save.list = YOUTUBE_MOD.firstVisible(document, SAVE_DIALOG);
  if (!save.list) return null;
  // 新形式ではフッターも含むシート全体を、ポインターが留まれる範囲にする。
  const layout = save.list.closest(SAVE_SHEET_LAYOUT);
  const wrappers = layout
    ? [layout, layout.closest('yt-sheet-view-model'), layout.closest('tp-yt-iron-dropdown')]
    : [save.list.closest(SAVE_DIALOG_WRAPPER)];
  const firstOpen = YOUTUBE_MOD.config.debug && !save.popup;
  save.popup = wrappers.find(YOUTUBE_MOD.visible) ?? save.list;
  if (firstOpen) YOUTUBE_MOD.debug('[save-panel] open:success', 'elapsedMs=' + Math.round(performance.now() - save.started));
  return save.popup;
};

const openSaveDialog = trigger => {
  if (triggerExpanded(trigger)) return;
  const save = {
    trigger, list: null, popup: null, started: performance.now(),
    closingUntil: null, dismissedPopup: null, dismissedList: null,
  };
  autoSave = save;
  document.addEventListener('mousemove', trackSavePointer, true);
  YOUTUBE_MOD.debug('[save-panel] open:requested');
  trigger.click();
  if (autoSave === save) resolveAutoSave(save);
};
const insideMenu = (element, node) => Boolean(element && node instanceof Node && element.contains(node));
const cancelMenuClose = () => { clearTimeout(menuCloseTimer); menuCloseTimer = null; };
const forgetAutoMenu = () => {
  cancelMenuClose();
  clearTimeout(menuSwitchTimer);
  menuSwitchTimer = null;
  autoMenu = null;
};
const forgetDetachedMenus = () => {
  if (hoveredMenuElement && !hoveredMenuElement.isConnected) {
    hoveredMenuElement = null;
    menuPoint = null;
  }
  if (autoMenu && !autoMenu.trigger.isConnected) forgetAutoMenu();
  if (autoSave && !autoSave.trigger.isConnected) forgetAutoSave();
};
const resolveAutoPopup = () => {
  if (!autoMenu) return null;
  // YouTubeのポップアップはトリガーとは別のDOMに遅れて生成される場合がある。
  if (!autoMenu.popup) {
    autoMenu.popup = getVisibleMenu();
    if (autoMenu.popup && YOUTUBE_MOD.config.debug) {
      YOUTUBE_MOD.debug('[action-menu] open:success', 'elapsedMs=' + Math.round(performance.now() - autoMenu.started));
    }
  }
  return YOUTUBE_MOD.visible(autoMenu.popup) ? autoMenu.popup : null;
};
const isOverAutoMenu = () => Boolean(autoMenu && (insideMenu(autoMenu.trigger, hoveredMenuElement) || insideMenu(resolveAutoPopup(), hoveredMenuElement)));
const triggerExpanded = trigger => trigger.matches('[aria-expanded="true"]') || Boolean(trigger.querySelector('[aria-expanded="true"]'));

const openHoveredMenu = trigger => {
  if (!YOUTUBE_MOD.config.openDropdown || !isSafeMenuTrigger(trigger) || !YOUTUBE_MOD.visible(trigger) || getVisibleMenu() || getVisibleDialog() || triggerExpanded(trigger)) return;
  autoMenu = { trigger, popup: null, started: performance.now() };
  YOUTUBE_MOD.debug('[action-menu] open:requested');
  trigger.click();
  resolveAutoPopup();
};
const dismissAutoMenu = () => {
  if (!autoMenu) return;
  const { trigger, started } = autoMenu;
  const popup = resolveAutoPopup();
  forgetAutoMenu();
  if (!popup || getVisibleMenu() !== popup) {
    if (!popup && YOUTUBE_MOD.config.debug && performance.now() - started >= MENU_OPEN_TIMEOUT) {
      YOUTUBE_MOD.debug('[action-menu] open:failed', 'reason=menu-missing');
    }
    return;
  }
  // YouTubeの外側クリックによる閉鎖を利用する。実際のリンク等はクリックしない。
  // トリガーに明示的な展開状態がある場合は、閉じる操作を優先する。
  if (isSafeMenuTrigger(trigger) && YOUTUBE_MOD.visible(trigger) && triggerExpanded(trigger)) trigger.click();
  if (YOUTUBE_MOD.visible(popup) && getVisibleMenu() === popup) dismissFromOutside(popup);
  YOUTUBE_MOD.debug('[action-menu] close:requested');
};
const dismissFromOutside = (popup, target = document.body) => {
  target.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, composed: true, cancelable: true, pointerType: 'mouse', button: 0, buttons: 1 }));
  if (YOUTUBE_MOD.visible(popup)) target.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, composed: true, cancelable: true, button: 0, buttons: 1 }));
  if (YOUTUBE_MOD.visible(popup)) target.dispatchEvent(new MouseEvent('click', { bubbles: true, composed: true, cancelable: true, button: 0 }));
};
const dismissAutoSave = popup => {
  const close = [...popup.querySelectorAll('button, [role="button"]')].find(button => !button.disabled &&
    button.getAttribute('aria-disabled') !== 'true' && YOUTUBE_MOD.visible(button) &&
    /^(?:閉じる|キャンセル|close|cancel)$/i.test(YOUTUBE_MOD.normalize(button.getAttribute('aria-label') || button.textContent)));
  if (close) close.click();
  else if (popup instanceof HTMLDialogElement) popup.close();
  else dismissFromOutside(popup, elementUnderMenuPointer()?.closest(SAVE_BACKDROP) ?? document.body);
};

const openNextHoveredMenu = (attempt = 0) => {
  menuSwitchTimer = null;
  if (autoMenu || autoSave) return;
  const save = YOUTUBE_MOD.config.openSaveDialog && saveTriggerOf(hoveredMenuElement);
  const trigger = save || (YOUTUBE_MOD.config.openDropdown && menuTriggerOf(hoveredMenuElement));
  if (!trigger || !YOUTUBE_MOD.visible(trigger) || getVisibleDialog()) return;
  if (getVisibleMenu()) {
    if (attempt < MENU_OPEN_TIMEOUT / PANEL_RETRY_DELAY) {
      menuSwitchTimer = setTimeout(() => openNextHoveredMenu(attempt + 1), PANEL_RETRY_DELAY);
    }
    return;
  }
  if (save) openSaveDialog(save);
  else openHoveredMenu(trigger);
};

const elementUnderMenuPointer = () => menuPoint && document.elementFromPoint(menuPoint.x, menuPoint.y);
const pointOver = element => {
  if (!menuPoint || !YOUTUBE_MOD.visible(element)) return false;
  const { left, top, right, bottom } = element.getBoundingClientRect();
  return left <= menuPoint.x && menuPoint.x < right && top <= menuPoint.y && menuPoint.y < bottom;
};
const cancelSaveCheck = () => { clearTimeout(saveTimer); saveTimer = null; };
const forgetAutoSave = () => {
  cancelSaveCheck();
  document.removeEventListener('mousemove', trackSavePointer, true);
  autoSave = null;
};
const scheduleSaveCheck = (delay = MENU_CLOSE_DELAY) => {
  if (saveTimer === null) saveTimer = setTimeout(checkAutoSave, delay);
};
const checkAutoSave = () => {
  saveTimer = null;
  const save = autoSave;
  const popup = resolveAutoSave(save);
  const now = performance.now();
  if (save.closingUntil === null) {
    if (!popup && !save.popup?.isConnected && now - save.started < MENU_OPEN_TIMEOUT) {
      scheduleSaveCheck(PANEL_RETRY_DELAY);
      return;
    }
    // 背面オーバーレイがイベントを受けても、保存ボタンの座標に留まる間は閉じない。
    if (popup && (pointOver(save.trigger) || pointOver(popup))) return;
    if (!popup && !save.popup && now - save.started >= MENU_OPEN_TIMEOUT) {
      YOUTUBE_MOD.debug('[save-panel] open:failed', 'reason=list-missing');
    }
    save.closingUntil = now + MENU_OPEN_TIMEOUT;
  }
  const underPointer = elementUnderMenuPointer();
  if (!popup && !getVisibleDialog() && !underPointer?.closest(SAVE_BACKDROP)) {
    forgetAutoSave();
    if (save.dismissedPopup) YOUTUBE_MOD.debug('[save-panel] close:success');
    hoveredMenuElement = underPointer;
    // 展開しなかった保存ボタンを、ポインターが留まっているだけで再クリックしない。
    if (save.dismissedPopup || !insideMenu(save.trigger, underPointer)) openNextHoveredMenu();
    return;
  }
  if (now >= save.closingUntil) {
    YOUTUBE_MOD.debug('[save-panel] close:failed', 'reason=timeout');
    forgetAutoSave();
    return;
  }
  // 閉鎖中の差し替えに備え、ダイアログと保存先リストの組み合わせごとに一度だけ閉じる。
  if (popup && (popup !== save.dismissedPopup || save.list !== save.dismissedList)) {
    save.dismissedPopup = popup;
    save.dismissedList = save.list;
    dismissAutoSave(popup);
    YOUTUBE_MOD.debug('[save-panel] close:requested');
  }
  if (autoSave === save) scheduleSaveCheck(PANEL_RETRY_DELAY);
};
const updateSavePointer = (event, node) => {
  const { clientX: x, clientY: y } = event;
  menuPoint = x >= 0 && x < innerWidth && y >= 0 && y < innerHeight ? { x, y } : null;
  if (!autoSave || autoSave.closingUntil !== null) return;
  const { trigger, popup } = autoSave;
  if (insideMenu(trigger, node) || (insideMenu(popup, node) &&
      (!(popup instanceof HTMLDialogElement) || node !== popup || pointOver(popup)))) {
    if (saveTimer !== null) cancelSaveCheck();
  } else {
    scheduleSaveCheck();
  }
};
const trackSavePointer = event => updateSavePointer(event, event.target);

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
    else if (!autoMenu.popup && performance.now() - autoMenu.started >= MENU_OPEN_TIMEOUT) {
      YOUTUBE_MOD.debug('[action-menu] open:failed', 'reason=menu-missing');
      forgetAutoMenu();
    }
  }
  if (autoMenu) {
    if (isOverAutoMenu()) cancelMenuClose();
    else scheduleMenuClose();
  }
};
const handleMenuMouseOver = event => {
  updateHoveredMenu(event.target);
  updateSavePointer(event, event.target);
  if (autoMenu || menuSwitchTimer !== null) return;
  const save = YOUTUBE_MOD.config.openSaveDialog && saveTriggerOf(event.target);
  const trigger = save || (YOUTUBE_MOD.config.openDropdown && menuTriggerOf(event.target));
  if (!trigger || insideMenu(trigger, event.relatedTarget)) return;
  if (autoSave && autoSave.closingUntil === null && trigger === autoSave.trigger &&
      (autoSave.popup || performance.now() - autoSave.started >= MENU_OPEN_TIMEOUT) && !resolveAutoSave(autoSave)) {
    // YouTube 側で閉じた後、保存ボタンに戻れば再びホバーで開ける。
    forgetAutoSave();
  }
  openNextHoveredMenu();
};
const handleMenuMouseOut = event => {
  updateHoveredMenu(event.relatedTarget);
  updateSavePointer(event, event.relatedTarget);
};
const open_dropdown = () => {
  // SPAで要素が追加されても、Documentへの登録は一度だけでよい。
  document.addEventListener('mouseover', handleMenuMouseOver, true);
  document.addEventListener('mouseout', handleMenuMouseOut, true);
  // 手動クリック・キーボード操作で開いたメニューは自動閉鎖の対象外とする。
  document.addEventListener('click', event => {
    if (!event.isTrusted) return;
    forgetAutoMenu();
    // 保存先の選択やダイアログ外のクリックで、ホバー展開の追跡を解除しない。
    if (autoSave && saveTriggerOf(event.target)) forgetAutoSave();
  }, true);
  document.addEventListener('keydown', event => {
    if (!event.isTrusted) return;
    forgetAutoMenu();
    if (autoSave?.closingUntil === null && insideMenu(autoSave.popup, event.target)) cancelSaveCheck();
  }, true);
  document.addEventListener('yt-navigate-start', forgetAutoSave);
  document.addEventListener('yt-navigate-finish', () => {
    forgetAutoMenu();
    forgetAutoSave();
    hoveredMenuElement = null;
    menuPoint = null;
  });
  window.addEventListener('blur', () => {
    hoveredMenuElement = null;
    menuPoint = null;
    scheduleMenuClose();
    if (autoSave) scheduleSaveCheck();
  });
};
const disableAutoDropdown = () => {
  hoveredMenuElement = null;
  dismissAutoMenu();
  forgetAutoMenu();
};
