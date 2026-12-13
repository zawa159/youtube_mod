/** 同じプレイヤーを top layer に表示し、YouTube の再生状態を引き継ぐ。 */
const windowFullscreen = (() => {
  const buttonClass = 'ytmod-window-fullscreen-button';
  const activeClass = 'ytmod-window-fullscreen';
  const label = 'ウィンドウ内フルスクリーン';
  let button = null;
  let buttonListener = null;
  let active = null;

  function updateButton(pressed) {
    if (!button) return;
    button.setAttribute('aria-pressed', String(pressed));
    button.title = pressed ? label + 'を解除' : label;
  }

  function exit(restore = true) {
    if (!active) return;
    const { player, placeholder, listeners, url, x, y, viewportWidth, viewportHeight, resized } = active;
    const needsLayout = resized || innerWidth !== viewportWidth || innerHeight !== viewportHeight;
    active = null;
    listeners.abort();
    if (player.matches(':popover-open')) player.hidePopover();
    player.removeAttribute('popover');
    player.classList.remove(activeClass);
    placeholder.remove();
    updateButton(false);
    if (restore && url === location.href) {
      if (button?.isConnected) button.focus({ preventScroll: true });
      if (scrollX !== x || scrollY !== y) window.scrollTo({ left: x, top: y, behavior: 'instant' });
      // 最大化中の resize で残った映像寸法を、元の枠に戻した後で再計算させる。
      if (needsLayout && player.isConnected) window.dispatchEvent(new Event('resize'));
    }
    YOUTUBE_MOD.debug('[window-fullscreen] exit', restore ? 'mode=user-toggle' : 'mode=cleanup');
  }

  function clear() {
    exit(false);
    buttonListener?.abort();
    buttonListener = null;
    button?.remove();
    button = null;
  }

  function toggle(root, player) {
    if (active) { exit(); return; }
    if (isFullscreenMode(root) || player.hasAttribute('popover') ||
        typeof player.showPopover !== 'function' || !player.querySelector('video')) {
      YOUTUBE_MOD.debug('[window-fullscreen] enter:skip', 'reason=player-unavailable');
      return;
    }

    const style = getComputedStyle(player);
    const placeholder = document.createElement('div');
    placeholder.setAttribute('aria-hidden', 'true');
    Object.assign(placeholder.style, {
      boxSizing: style.boxSizing, width: style.width, height: style.height,
      margin: style.margin, flex: style.flex, alignSelf: style.alignSelf, order: style.order,
      gridArea: style.gridArea, position: style.position, inset: style.inset,
      visibility: 'hidden', pointerEvents: 'none'
    });
    const listeners = new AbortController();
    const { signal } = listeners;
    const session = {
      player, placeholder, listeners, theater: isTheaterMode(root), url: location.href,
      x: scrollX, y: scrollY, viewportWidth: innerWidth, viewportHeight: innerHeight, resized: false,
    };
    active = session;
    player.before(placeholder);
    player.classList.add(activeClass);
    player.setAttribute('popover', 'manual');

    try {
      player.showPopover();
      if (!player.matches(':popover-open')) {
        YOUTUBE_MOD.debug('[window-fullscreen] enter:failed', 'reason=popover-not-open');
        exit(false);
        return;
      }
    } catch (error) {
      exit(false);
      YOUTUBE_MOD.warn('ウィンドウ内フルスクリーンを開始できませんでした:', error);
      return;
    }
    updateButton(true);
    YOUTUBE_MOD.debug('[window-fullscreen] enter');

    // F11 の往復では元と同じ寸法になるため、最大化中に変わった事実を保持する。
    window.addEventListener('resize', () => {
      if (innerWidth !== session.viewportWidth || innerHeight !== session.viewportHeight) session.resized = true;
    }, { signal });
    player.addEventListener('toggle', () => {
      if (!player.matches(':popover-open')) exit(false);
    }, { signal });
    window.addEventListener('keydown', event => {
      if (event.key !== 'Escape' || event.isComposing) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      exit();
    }, { capture: true, signal });
    // 標準操作へ切り替える場合は最大化だけを解き、元のクリックを通す。
    window.addEventListener('click', event => {
      if (event.target instanceof Element &&
          event.target.closest('.ytp-fullscreen-button, .ytp-size-button')?.closest('#movie_player') === player) exit(false);
    }, { capture: true, signal });
    document.addEventListener('fullscreenchange', () => {
      if (isFullscreenMode(root)) exit(false);
    }, { signal });
  }

  function sync(root) {
    const player = root?.querySelector('#movie_player');
    const nativeButton = player?.querySelector('.ytp-right-controls .ytp-fullscreen-button');
    if (!nativeButton || !player.querySelector('video') || typeof player.showPopover !== 'function') {
      clear();
      return;
    }
    const nativeFullscreen = isFullscreenMode(root);
    if (active && (active.player !== player || active.theater !== isTheaterMode(root) || nativeFullscreen)) exit(false);
    if (button && button.parentElement !== nativeButton.parentElement) clear();
    // SPA が操作欄を複製しても、イベントを持たないコピーは残さない。
    for (const copy of [...nativeButton.parentElement.getElementsByClassName(buttonClass)]) {
      if (copy !== button) copy.remove();
    }
    if (!button) {
      button = document.createElement('button');
      button.type = 'button';
      button.className = 'ytp-button ' + buttonClass;
      button.setAttribute('aria-label', label);
      button.setAttribute('aria-keyshortcuts', 'Shift+F');
      button.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M3 5h18v14H3zM6 8h4m-4 0v4m12 4h-4m4 0v-4" fill="none" stroke="currentColor" stroke-width="1.7"/></svg>';
      updateButton(false);
      buttonListener = new AbortController();
      window.addEventListener('click', event => {
        if (!(event.target instanceof Element) || event.target.closest('.' + buttonClass) !== button ||
            button.hidden) return;
        // プレイヤー側の捕捉リスナーより先に、拡張ボタンだけを処理する。
        event.preventDefault();
        event.stopImmediatePropagation();
        toggle(root, player);
      }, { capture: true, signal: buttonListener.signal });
      window.addEventListener('keydown', event => {
        if (!event.shiftKey || event.ctrlKey || event.altKey || event.metaKey || event.key.toLowerCase() !== 'f' ||
            event.isComposing || event.keyCode === 229) return;
        if (event.composedPath().some(node => node instanceof HTMLElement &&
            (node.isContentEditable || node.matches('input, textarea, select, [role="textbox"], [role="searchbox"], [role="combobox"]')))) return;
        if (!button.isConnected || YOUTUBE_MOD.watchRoot(YOUTUBE_MOD.videoId(location.href)) !== root) return;
        // YouTube 側に Shift+F を渡さず、押し続けた場合は表示を維持する。
        event.preventDefault();
        event.stopImmediatePropagation();
        if (!event.repeat && !button.hidden) toggle(root, player);
      }, { capture: true, signal: buttonListener.signal });
      nativeButton.before(button);
      YOUTUBE_MOD.debug('[window-fullscreen] button:ready');
    }
    if (button.hidden !== nativeFullscreen) button.hidden = nativeFullscreen;
  }

  function buttonChanged(node) {
    return node === button ? !node.isConnected : node.isConnected && node.classList.contains(buttonClass);
  }

  return { sync, clear, buttonChanged };
})();
