/** MAIN world: 自動チャット展開中だけ、ページ側のスクロール要求を描画前に抑止する。 */
(() => {
  'use strict';
  const START = 'ytmod-chat-scroll-start';
  const END = 'ytmod-chat-scroll-end';
  const MAX_MS = 1500;
  const nativeAdd = EventTarget.prototype.addEventListener;
  let stop = null;
  nativeAdd.call(document, END, () => stop?.(), true);
  nativeAdd.call(document, START, () => {
    stop?.();
    const controller = new AbortController();
    const { signal } = controller;
    const restore = [];
    const initialX = window.scrollX, initialY = window.scrollY;
    const root = document.documentElement;
    let timer;
    const finish = () => {
      controller.abort();
      clearTimeout(timer);
      for (const undo of restore.reverse()) undo();
      root.classList.remove('ytmod-chat-scroll-guard', 'ytmod-chat-scroll-lock');
      root.style.removeProperty('--ytmod-scroll-lock-width');
      root.style.removeProperty('--ytmod-scroll-lock-height');
      if (stop === finish) stop = null;
    };
    stop = finish;
    // API はこの短い区間だけ差し替え、終了時に他のスクリプトの変更を上書きしない。
    const wrap = (obj, key, make) => {
      const desc = Object.getOwnPropertyDescriptor(obj, key);
      if (!desc || typeof desc.value !== 'function' || !desc.writable) return;
      const wrapper = make(desc.value);
      try {
        Object.defineProperty(obj, key, { ...desc, value: wrapper });
        restore.push(() => {
          try { if (obj[key] === wrapper) Object.defineProperty(obj, key, desc); } catch { /* ページによる再定義 */ }
        });
      } catch { /* 非対応環境では従来の位置補正を利用 */ }
    };
    const samePosition = args => {
      const first = args[0];
      if (first && typeof first === 'object') return (first.left ?? window.scrollX) === initialX && (first.top ?? window.scrollY) === initialY;
      return Number(first) === initialX && Number(args[1]) === initialY;
    };
    for (const key of ['scroll', 'scrollTo', 'scrollBy']) {
      wrap(window, key, original => function (...args) {
        // 拡張機能の補助補正と同一座標への移動は許可する。
        if (key !== 'scrollBy' && samePosition(args)) return original.apply(this, args);
      });
    }
    const inWatch = element => element instanceof Element && Boolean(element.closest('ytd-watch-flexy, ytd-engagement-panel-section-list-renderer'));
    for (const key of ['scrollIntoView', 'scrollIntoViewIfNeeded']) {
      wrap(Element.prototype, key, original => function (...args) {
        if (!inWatch(this)) return original.apply(this, args);
        // チャット内部の独立スクロールは許可する（iframe は別の実行環境）。
        if (this.closest('ytd-live-chat-frame') && !this.matches('ytd-live-chat-frame')) return original.apply(this, args);
      });
    }
    wrap(HTMLElement.prototype, 'focus', original => function (options) {
      if (inWatch(this)) return original.call(this, { ...options, preventScroll: true });
      return original.call(this, options);
    });
    root.classList.add('ytmod-chat-scroll-guard');
    // 上端でのみ、ページ本体を通常フローのまま一時的にクリップする。APIの差し替えでは防げない
    // scrollTopへの直接代入、キャッシュ済みAPI、ブラウザのフォーカス移動も
    // 文書のスクロール範囲をなくすことで抑える。途中まで読んでいるページには適用しない。
    if (initialX === 0 && initialY === 0 && document.body && document.scrollingElement === root) {
      const body = document.body.getBoundingClientRect();
      if (body.width > 0) {
        root.style.setProperty('--ytmod-scroll-lock-width', `${body.width}px`);
        root.style.setProperty('--ytmod-scroll-lock-height', `${Math.max(0, root.clientHeight - Math.max(0, body.top))}px`);
        root.classList.add('ytmod-chat-scroll-lock');
        // 自動クリック前にスタイルを確定させる。
        void root.scrollHeight;
      }
    }
    const cancelOnInput = event => { if (event.isTrusted) finish(); };
    for (const type of ['wheel', 'pointerdown', 'touchstart', 'keydown']) {
      nativeAdd.call(window, type, cancelOnInput, { capture: true, passive: true, signal });
    }
    nativeAdd.call(document, 'yt-navigate-start', finish, { signal });
    nativeAdd.call(window, 'popstate', finish, { signal });
    nativeAdd.call(document, 'fullscreenchange', finish, { signal });
    timer = setTimeout(finish, MAX_MS);
  }, true);
})();
