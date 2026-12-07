(() => {
  'use strict';

  globalThis.youtubeModBug11?.stop();
  const selectors = {
    player: '#movie_player',
    chat: 'ytd-live-chat-frame#chat, #chat-container, ytd-live-chat-frame',
    description: '#description-inline-expander, #description, ytd-watch-metadata',
    layout: '#full-bleed-container, #player-full-bleed-container, #secondary-inner, #panels-full-bleed-container',
  };
  const describe = element => {
    if (element === document.scrollingElement || element === document || element === window) return 'document';
    if (!(element instanceof Element)) return null;
    for (const [name, selector] of Object.entries(selectors)) {
      if (element.matches(selector)) return name;
    }
    return element.localName;
  };
  const round = value => Math.round(value * 10) / 10;
  function videoId() {
    const url = new URL(location.href);
    const id = url.searchParams.get('v') ?? /^\/live\/([^/]+)\/?$/.exec(url.pathname)?.[1];
    return /^[\w-]{11}$/.test(id ?? '') ? id : null;
  }
  function watchElements(id) {
    const roots = Array.from(document.querySelectorAll('ytd-watch-flexy'));
    const root = roots.find(element => element.getAttribute('video-id') === id && !element.hidden) ??
      roots.find(element => !element.hidden);
    return {
      root,
      player: root?.querySelector(selectors.player),
      chat: root?.querySelector(selectors.chat),
      description: root?.querySelector('#description-inline-expander, #description') ?? root?.querySelector('ytd-watch-metadata'),
    };
  }
  function geometry(element) {
    if (!element) return null;
    const { x, y, width, height } = element.getBoundingClientRect();
    return { rect: [x, y, width, height].map(round), overflowAnchor: getComputedStyle(element).overflowAnchor };
  }
  const limit = 2400;
  let current;
  let report;
  function stop() {
    current?.stop();
    return report;
  }

  function start({ variant = 'unspecified', login = 'unknown', durationMs = 9000, traceCalls = false, documentStart = false } = {}) {
    stop();
    const approvedVariants = ['extension-off', 'stable', 'dev', 'move-only', 'anchor-off', 'unspecified'];
    if (!approvedVariants.includes(variant) || !['signed-in', 'signed-out', 'unknown'].includes(login)) {
      throw new TypeError('Use a documented variant and login label');
    }
    const duration = Number.isFinite(durationMs) ? Math.max(1000, Math.min(15000, durationMs)) : 9000;
    const controller = new AbortController();
    const restorations = [];
    const frames = [];
    const events = [];
    const viewport = [innerWidth, innerHeight];
    const started = performance.now();
    const time = () => round(performance.now() - started);
    let dropped = 0;
    let frameId;
    let timer;
    let before;
    let seen;
    let resizeTargets = new Set();
    const log = (kind, detail = {}) => {
      if (events.length >= limit) { dropped++; return; }
      events.push({ t: time(), kind, x: round(scrollX), y: round(scrollY), ...detail });
    };
    const sizes = new ResizeObserver(entries => log('ResizeObserver', {
      targets: entries.map(entry => [describe(entry.target), round(entry.contentRect.width), round(entry.contentRect.height)]),
    }));

    const sample = kind => {
      const id = videoId();
      const { root, player, chat, description } = watchElements(id);
      const scrolling = document.scrollingElement;
      const frame = {
        t: time(), kind, videoId: id, x: round(scrollX), y: round(scrollY),
        document: scrolling && {
          scrollTop: round(scrolling.scrollTop), width: scrolling.scrollWidth, height: scrolling.scrollHeight,
          overflowAnchor: getComputedStyle(scrolling).overflowAnchor,
        },
        theater: Boolean(root && (root.hasAttribute('theater') || root.hasAttribute('full-bleed-player'))),
        player: geometry(player), chat: geometry(chat), description: geometry(description),
        chatParent: describe(chat?.parentElement),
        chatPlacementCss: Boolean(root?.classList.contains('ytmod-chat-layout')),
        wideTheaterCss: Boolean(root?.classList.contains('ytmod-theater-wide')),
        anchorGuard: document.documentElement?.classList.contains('ytmod-chat-layout-no-anchor') ?? false,
        clickGuard: document.documentElement?.classList.contains('ytmod-chat-scroll-guard') ?? false,
      };
      if (seen?.chat !== chat || seen?.parent !== chat?.parentElement) {
        log('chat-dom', { present: Boolean(chat), parent: frame.chatParent });
        seen = { chat, parent: chat?.parentElement };
      }
      const targets = new Set(kind === 'stop' ? [] : [player, chat, description, scrolling].filter(Boolean));
      for (const node of resizeTargets) if (!targets.has(node)) sizes.unobserve(node);
      for (const node of targets) if (!resizeTargets.has(node)) sizes.observe(node);
      resizeTargets = targets;
      if (frames.length < limit) frames.push(frame);
      else dropped++;
      return frame;
    };
    const on = (target, type, listener) => target.addEventListener(type, listener, {
      capture: true, passive: true, signal: controller.signal,
    });
    on(window, 'scroll', event => {
      const target = describe(event.target);
      log('scroll', { target, scrollTop: round(target === 'document' ? (document.scrollingElement?.scrollTop ?? scrollY) : (event.target.scrollTop ?? 0)) });
    });
    on(window, 'resize', event => log('resize', { trusted: event.isTrusted }));
    on(document, 'focusin', event => log('focusin', { target: describe(event.target) }));
    on(document, 'click', event => {
      if (!(event.target instanceof Element)) return;
      if (event.target.closest('#teaser-carousel')) log('chat-teaser-click', { trusted: event.isTrusted });
      else if (event.target.closest('#description-inline-expander, #description')) {
        log('description-click', { trusted: event.isTrusted });
      }
    });
    on(document, 'DOMContentLoaded', () => log('DOMContentLoaded'));
    on(window, 'load', event => { if (event.target === document) log('load'); });
    for (const event of ['yt-navigate-start', 'yt-navigate-finish', 'ytmod-chat-scroll-start', 'ytmod-chat-scroll-end']) {
      on(document, event, () => log(event));
    }
    for (const type of ['wheel', 'pointerdown', 'touchstart', 'keydown']) {
      on(window, type, event => { if (event.isTrusted) log('input', { type }); });
    }
    if (traceCalls) {
      for (const [prototype, names] of [
        [window, ['scrollTo', 'scrollBy']],
        [Element.prototype, ['scrollTo', 'scrollBy', 'scrollIntoView']],
        [HTMLElement.prototype, ['focus']],
      ]) {
        for (const name of names) {
          const original = Object.getOwnPropertyDescriptor(prototype, name);
          if (typeof original?.value !== 'function' || !original.writable) continue;
          const wrapped = function (...args) {
            log('call', { method: name, target: describe(this), preventScroll: name === 'focus' && args[0]?.preventScroll === true });
            return Reflect.apply(original.value, this, args);
          };
          Object.defineProperty(prototype, name, { ...original, value: wrapped });
          restorations.push(() => {
            if (prototype[name] === wrapped) Object.defineProperty(prototype, name, original);
          });
        }
      }
    }
    before = sample('start');
    const tick = () => { sample('frame'); frameId = requestAnimationFrame(tick); };
    frameId = requestAnimationFrame(tick);
    current = {
      mark: () => { before = sample('mark'); },
      stop: () => {
        clearTimeout(timer);
        cancelAnimationFrame(frameId);
        controller.abort();
        restorations.reverse().forEach(restore => restore());
        const last = sample('stop');
        sizes.disconnect();
        resizeTargets.clear();
        seen = null;
        current = null;
        const series = [
          ...frames.filter(frame => frame.t >= before.t).map(({ t, y }) => ({ t, y })),
          ...events.filter(event => event.kind === 'scroll' && event.target === 'document' && event.t >= before.t)
            .map(({ t, y }) => ({ t, y })),
        ].sort((a, b) => a.t - b.t);
        const threshold = 2;
        const peakY = Math.max(before.y, ...series.map(point => point.y));
        const minY = Math.min(before.y, ...series.map(point => point.y));
        const first = series.find(point => point.y >= before.y + threshold);
        const lastAway = series.findLastIndex(point => Math.abs(point.y - before.y) >= threshold);
        const returned = first && series[lastAway + 1];
        const layoutChanged = frames.some(frame => frame.t >= before.t && ['player', 'chat', 'description'].some(key =>
          before[key] && frame[key] && frame[key].rect.some((value, i) => Math.abs(value - before[key].rect[i]) >= threshold)));
        const label = first ? (last.y >= before.y + threshold ? 'A' : returned ? 'B' : 'other-scroll') :
          (before.y - minY >= threshold ? 'other-scroll' : layoutChanged ? 'C' : 'no-observed-change');
        report = {
          variant, login, viewport, traceCalls, documentStart, navigationStartOffsetMs: round(started), dropped,
          summary: {
            label, watchedVideoId: last.videoId, start: before, end: last, peakY, minY,
            firstDownMs: first?.t ?? null,
            returnMs: returned?.t ?? null,
            observedDurationMs: first ? round((returned?.t ?? last.t) - first.t) : null,
            stillAway: Boolean(first && !returned),
          },
          events, frames,
        };
      },
    };
    timer = setTimeout(stop, duration);
  }
  globalThis.youtubeModBug11 = { start, mark: () => current?.mark(), stop, report: () => report };
})();
