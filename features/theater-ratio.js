/** シアターのうち、16:9 より横長の映像だけにレターボックスを適用する。 */
const theaterRatio = (() => {
  const { config, debug } = YOUTUBE_MOD;
  let activeRoot = null;
  let player = null;
  let width = 0;
  const size = new ResizeObserver(entries => {
    for (const entry of entries) {
      // チャットの有無でプレイヤー幅が変わる。高さだけの変化は無視する。
      if (entry.target !== player || entry.contentRect.width === width) continue;
      width = entry.contentRect.width;
      if (width > 0) {
        activeRoot.style.setProperty('--ytmod-theater-height', width * 9 / 16 + 'px');
        activeRoot.classList.add('ytmod-theater-ratio');
        if (config.debug) debug('[theater] width', width);
      }
    }
  });

  function clear() {
    if (!activeRoot) return;
    size.disconnect();
    activeRoot.classList.remove('ytmod-theater-ratio');
    activeRoot.style.removeProperty('--ytmod-theater-height');
    activeRoot = player = null;
    width = 0;
    debug('[theater] restored');
  }

  function sync(root) {
    if (!config.theaterRatio || !root || !isTheaterMode(root) || isFullscreenMode(root)) {
      clear();
      return;
    }
    const next = root.querySelector(':is(#full-bleed-container, #player-full-bleed-container, #player-theater-container, #player-wide-container) #movie_player');
    const video = next?.querySelector('video.html5-main-video');
    if (!video?.readyState || !video.videoHeight || video.videoWidth * 9 <= video.videoHeight * 16) {
      clear();
      return;
    }
    if (player === next && activeRoot === root) return;
    clear();
    activeRoot = root;
    player = next;
    size.observe(player);
    if (config.debug) debug('[theater] wide', video.videoWidth, video.videoHeight);
  }

  return { sync, clear };
})();
