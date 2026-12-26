/** 機能の既定値。ポップアップから chrome.storage.local に保存する。 */
const YOUTUBE_MOD_DEFAULTS = Object.freeze({
  playWithoutList: true,        // 中クリックでリストなし再生
  menuNewline: true,            // メニューを次の段へ
  hiddenThanks: true,           // Thanksを非表示
  hiddenClip: true,             // クリップを非表示
  summaryMode: 'always',         // 'focus': タブ復帰時、'always': 自動展開、'off': 無効
  openChatReplays: true,        // チャットを自動展開
  moveChat: true,               // チャットを動画下の右側へ移動
  hideFullscreenChat: true,     // フルスクリーン時のみチャットを非表示
  chatHeight: 1024,             // チャットの高さ（px）
  openDropdown: true,           // マウスオーバーでメニューを開く
  openSaveDialog: true,         // 動画ページの保存先選択をマウスオーバーで開く
  watchLaterRemoveButton: false, // 後で見るの削除メニューを開く補助ボタン（試験機能）
  theaterRatio: true,           // 横長動画のシアター枠を16:9に統一
  windowFullscreen: true,       // 動画プレイヤーにウィンドウ内最大化ボタンを追加
  flowChatFontSize: 70,          // ウィンドウ内フルスクリーン時の Flow Chat 本文とユーザーアイコンの倍率（%）
  debug: false                  // 開発用ログ
});

const YOUTUBE_MOD_SETTINGS_KEY = 'youtubeModSettings';
// 各機能は同じオブジェクトを参照し、設定変更を即時反映する。
const YOUTUBE_MOD_CONFIG = { ...YOUTUBE_MOD_DEFAULTS };
function normalizeYoutubeModSettings(saved) {
  const result = { ...YOUTUBE_MOD_DEFAULTS };
  for (const key of Object.keys(result)) {
    const value = saved?.[key];
    if (typeof result[key] === 'boolean' && typeof value === 'boolean') result[key] = value;
  }
  if (['always', 'focus', 'off'].includes(saved?.summaryMode)) result.summaryMode = saved.summaryMode;
  if (typeof saved?.chatHeight === 'number' && Number.isFinite(saved.chatHeight)) result.chatHeight = Math.max(200, Math.min(3000, Math.round(saved.chatHeight)));
  const flowChatFontSize = saved?.flowChatFontSize;
  if (Number.isFinite(flowChatFontSize)) {
    result.flowChatFontSize = Math.max(30, Math.min(150, Math.round(flowChatFontSize / 5) * 5));
  }
  return result;
}
