/** 複数の機能で利用する共通処理。 */
const YOUTUBE_MOD = (() => {
  const config = YOUTUBE_MOD_CONFIG;
  const debug = (...args) => { if (config.debug) console.debug('[youtube_mod]', ...args); };
  const warn = (...args) => console.warn('[youtube_mod]', ...args);
  const parseUrl = (value) => {
    try {
      const url = new URL(value, location.href);
      if (url.protocol !== 'https:' || !['www.youtube.com', 'youtube.com'].includes(url.hostname)) return null;
      return url;
    } catch { return null; }
  };
  const videoId = (value) => {
    const url = parseUrl(value);
    if (!url) return null;
    const id = url.pathname === '/watch' ? url.searchParams.get('v') : /^\/live\/([^/]+)\/?$/.exec(url.pathname)?.[1];
    return id && /^[\w-]{11}$/.test(id) ? id : null;
  };
  const isWatchLater = () => location.pathname === '/playlist' && new URLSearchParams(location.search).get('list') === 'WL';
  const visible = (element) => Boolean(element?.isConnected && element.getClientRects().length &&
    !element.closest('[hidden], [aria-hidden="true"]') && getComputedStyle(element).visibility !== 'hidden');
  const firstVisible = (root, selector) => [...root.querySelectorAll(selector)].find(visible) ?? null;
  const setClass = (element, name, enabled) => { if (element) element.classList.toggle(name, Boolean(enabled)); };
  const watchRoot = (id) => {
    if (!id) return null;
    return [...document.querySelectorAll('ytd-watch-flexy')].find(root => {
      const renderedId = root.getAttribute('video-id');
      return visible(root) && (!renderedId || renderedId === id);
    }) ?? null;
  };
  const normalize = (value) => (value ?? '').normalize('NFKC').replace(/\s+/g, ' ').trim().toLowerCase();
  return { config, debug, warn, parseUrl, videoId, isWatchLater, visible, firstVisible, setClass, watchRoot, normalize };
})();
