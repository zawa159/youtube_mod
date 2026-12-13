/** 概要欄内だけを対象に、動画ごとに一度展開する。 */
const open_summary = ({ root, state }) => {
  if (state.summaryOpened || !state.summaryRequested) return;
  const description = root.querySelector('ytd-watch-metadata #description-inline-expander, ytd-watch-metadata #description ytd-text-inline-expander, ytd-watch-metadata #description, #description-inline-expander');
  if (!description) {
    if (YOUTUBE_MOD.config.debug && !state.summaryWaiting) {
      state.summaryWaiting = true;
      YOUTUBE_MOD.debug('[description] open:waiting', 'reason=description-missing');
    }
    return;
  }
  const visible = YOUTUBE_MOD.visible;
  const label = el => YOUTUBE_MOD.normalize(el.getAttribute('aria-label') || el.textContent);
  const expandLabels = ['もっと見る', 'さらに表示', '詳細を表示', 'show more', 'more', '...more', '...もっと見る'];
  const collapseLabels = ['一部を表示', '折りたたむ', 'show less', 'less'];
  const controls = [...description.querySelectorAll('button, [role="button"], tp-yt-paper-button, #expand, #collapse')];
  const expand = controls.find(el => visible(el) && (el.id === 'expand' || expandLabels.includes(label(el)))) ??
    YOUTUBE_MOD.firstVisible(description, 'button[aria-expanded="false"], [role="button"][aria-expanded="false"]');
  // 展開ボタンがある場合は、別の aria-expanded=true を誤って展開済みと判定しない。
  if (expand) {
    state.summaryOpened = true;
    expand.click();
    YOUTUBE_MOD.debug('[description] open:requested');
    return;
  }
  const collapse = controls.find(el => visible(el) && (el.id === 'collapse' || collapseLabels.includes(label(el))));
  if (collapse) {
    state.summaryOpened = true;
    YOUTUBE_MOD.debug('[description] open:skip', 'reason=already-expanded');
  }
};
