(() => {
  'use strict';

  const manifest = globalThis.chrome?.runtime?.getManifest?.();
  const supportedVersions = ['1.2.0.1', '1.2.0.2', '1.3.0', '1.3.0.1', '1.3.0.2', '1.3.0.3', '1.3.0.4', '1.3.1', '1.3.1.1', '1.3.1.2', '1.3.2', '1.3.2.1', '1.3.3', '1.3.3.1', '1.3.3.2', '1.4.0', '1.4.0.1', '1.4.1', '1.4.2', '1.5.0'];
  if (typeof checkAutoSave !== 'function' || typeof saveTimer === 'undefined' ||
      !supportedVersions.includes(manifest?.version)) {
    console.warn(`YouTube の動画タブの Console で、実行コンテキストを Youtube_mod（対応版 ${supportedVersions.join('、')}）に切り替えてください。`);
    return;
  }
  globalThis.youtubeModSaveProbe?.stop();

  const entries = [];
  const ids = new WeakMap();
  const saveTimers = new Set();
  const listeners = new AbortController();
  const originalSetTimeout = window.setTimeout;
  const originalClearTimeout = window.clearTimeout;
  const started = performance.now();
  const candidateSelector = [
    SAVE_DIALOG, SAVE_DIALOG_WRAPPER, SAVE_BACKDROP, MENU_POPUP, '[role="alertdialog"]',
    '[aria-modal="true"]', '[class*="backdrop" i]', 'ytd-popup-container > *',
  ].join(', ');
  const knownRoles = new Set(['alertdialog', 'button', 'checkbox', 'dialog', 'list', 'menu', 'menuitem']);
  let nextId = 0;
  let pointer = null;
  let lastMove = -Infinity;
  let saveTimerRunning = null;
  let previousState = '';
  let previousDom = '';
  let dropped = 0;
  let stopped = false;

  function note(type, data = {}) {
    if (entries.length === 480) {
      entries.shift();
      dropped++;
    }
    entries.push({ ms: Math.round(performance.now() - started), type, ...data });
  }

  // DOM はタグと診断用の連番で表す。本文や属性値をそのまま出力しない。
  function describe(node) {
    if (!(node instanceof Element)) return null;
    if (!ids.has(node)) ids.set(node, ++nextId);
    return { node: ids.get(node), tag: node.localName };
  }

  function parentOf(node) {
    return node.parentElement ?? node.getRootNode().host ?? null;
  }

  function pathOf(node) {
    const path = [];
    for (let element = node; element instanceof Element && path.length < 8; element = parentOf(element)) {
      path.push(describe(element));
    }
    return path;
  }

  function describePanel(element) {
    const style = getComputedStyle(element);
    const rect = element.getBoundingClientRect();
    const role = element.getAttribute('role');
    return {
      ...describe(element),
      path: pathOf(element),
      children: [...element.children].slice(0, 8).map(describe),
      role: knownRoles.has(role) ? role : null,
      connected: element.isConnected,
      visibleToExtension: YOUTUBE_MOD.visible(element),
      hidden: element.hasAttribute('hidden'),
      ariaHidden: element.getAttribute('aria-hidden') === 'true',
      modal: element.getAttribute('aria-modal') === 'true',
      open: element.hasAttribute('open') || element.hasAttribute('opened') || element.classList.contains('opened'),
      display: style.display,
      visibility: style.visibility,
      opacity: Number(style.opacity),
      pointerEvents: style.pointerEvents,
      rect: [rect.x, rect.y, rect.width, rect.height].map(Math.round),
    };
  }

  function currentState() {
    const save = autoSave;
    return {
      extensionPoint: menuPoint && { x: menuPoint.x, y: menuPoint.y },
      hovered: describe(hoveredMenuElement),
      save: save && {
        trigger: describe(save.trigger),
        list: describe(save.list),
        popup: describe(save.popup),
        popupVisible: YOUTUBE_MOD.visible(save.popup),
        overTrigger: pointOver(save.trigger),
        overPopup: pointOver(save.popup),
        closing: save.closingUntil !== null,
        dismissedPopup: describe(save.dismissedPopup),
        dismissedList: describe(save.dismissedList),
      },
      operation: autoMenu && {
        trigger: describe(autoMenu.trigger),
        popup: describe(autoMenu.popup),
        popupVisible: YOUTUBE_MOD.visible(autoMenu.popup),
      },
      timers: { save: saveTimer, operation: menuCloseTimer, switch: menuSwitchTimer },
    };
  }

  function sample() {
    try {
      const state = currentState();
      const serializedState = JSON.stringify(state);
      if (serializedState !== previousState) {
        note('extension.state', state);
        previousState = serializedState;
      }
      const candidates = [...document.querySelectorAll(candidateSelector)];
      const hits = pointer ? document.elementsFromPoint(pointer.x, pointer.y).slice(0, 5) : [];
      const knownSaveLists = [...document.querySelectorAll(SAVE_DIALOG)];
      const visibleCandidates = candidates.filter(YOUTUBE_MOD.visible);
      const fixedHits = hits.filter(element => getComputedStyle(element).position === 'fixed');
      const trackedPopup = autoSave?.popup ? [autoSave.popup] : [];
      const panels = new Set([...knownSaveLists, ...trackedPopup, ...visibleCandidates, ...fixedHits, ...candidates.slice(0, 8)]);
      const dom = {
        hitPaths: hits.map(pathOf),
        firstVisibleSaveList: describe(knownSaveLists.find(YOUTUBE_MOD.visible)),
        panels: [...panels].slice(0, 18).map(describePanel),
      };
      const serializedDom = JSON.stringify(dom);
      if (serializedDom !== previousDom) {
        note('dom.state', dom);
        previousDom = serializedDom;
      }
    } catch {
      note('sample.error');
    }
  }

  function onEvent(event) {
    if (event instanceof MouseEvent && event.isTrusted) {
      pointer = { x: event.clientX, y: event.clientY };
    }
    if (event.type === 'mousemove') {
      const now = performance.now();
      if (now - lastMove < 100) return;
      lastMove = now;
    }
    if (event.type === 'blur' && event.target !== window) return;
    note('event', {
      event: event.type,
      trusted: event.isTrusted,
      point: event instanceof MouseEvent ? { x: event.clientX, y: event.clientY } : null,
      target: describe(event.target),
      related: describe(event.relatedTarget),
      path: event.composedPath().filter(node => node instanceof Element).slice(0, 8).map(describe),
      duringSaveTimer: saveTimerRunning,
    });
  }

  // 拡張の保存チェックだけを計測し、YouTube の実行コンテキストには触れない。
  function observedSetTimeout(handler, delay, ...args) {
    if (handler !== checkAutoSave) return originalSetTimeout.apply(window, arguments);
    const timer = originalSetTimeout.call(window, function (...timerArgs) {
      saveTimers.delete(timer);
      if (stopped) return handler.apply(this, timerArgs);
      const save = autoSave;
      const requestedPopup = save?.dismissedPopup;
      const requestedList = save?.dismissedList;
      const deadline = save?.closingUntil;
      const deadlineReached = Number.isFinite(deadline) && performance.now() >= deadline;
      const openTimedOut = Boolean(save && performance.now() - save.started >= MENU_OPEN_TIMEOUT);
      saveTimerRunning = timer;
      note('save.timer.fire', { timer, deadlineReached, openTimedOut });
      sample();
      try {
        return handler.apply(this, timerArgs);
      } finally {
        if (save?.dismissedPopup && (save.dismissedPopup !== requestedPopup || save.dismissedList !== requestedList)) {
          note('save.close.request', {
            timer,
            popup: describe(save.dismissedPopup),
            list: describe(save.dismissedList),
            nativeDialog: save.dismissedPopup instanceof HTMLDialogElement,
          });
        }
        note('save.timer.return', {
          timer,
          trackingReleased: Boolean(save && autoSave !== save),
          visibleDialog: describe(getVisibleDialog()),
        });
        saveTimerRunning = null;
        sample();
      }
    }, delay, ...args);
    saveTimers.add(timer);
    note('save.timer.schedule', { timer, delayMs: delay });
    return timer;
  }

  function observedClearTimeout(timer) {
    if (saveTimers.delete(timer)) note('save.timer.cancel', { timer });
    return originalClearTimeout.apply(window, arguments);
  }

  function stop() {
    if (!stopped) {
      sample();
      stopped = true;
      listeners.abort();
      window.clearInterval(samplingTimer);
      originalClearTimeout.call(window, stopTimer);
      if (window.setTimeout === observedSetTimeout) window.setTimeout = originalSetTimeout;
      if (window.clearTimeout === observedClearTimeout) window.clearTimeout = originalClearTimeout;
      note('probe.stop');
    }
    return JSON.stringify({ version: manifest.version_name ?? manifest.version, dropped, entries }, null, 2);
  }

  window.setTimeout = observedSetTimeout;
  window.clearTimeout = observedClearTimeout;
  for (const type of ['mouseover', 'mouseout', 'mousemove', 'pointerdown', 'mousedown', 'click', 'close', 'cancel', 'blur']) {
    window.addEventListener(type, onEvent, { capture: true, passive: true, signal: listeners.signal });
  }
  const samplingTimer = window.setInterval(sample, 100);
  const stopTimer = originalSetTimeout.call(window, stop, 90_000);
  globalThis.youtubeModSaveProbe = { stop };
  note('probe.start', {
    saveEnabled: YOUTUBE_MOD.config.openSaveDialog,
    operationEnabled: YOUTUBE_MOD.config.openDropdown,
  });
  sample();
  console.info('保存パネル診断を開始しました。終了とコピーは copy(youtubeModSaveProbe.stop()) です。');
})();
