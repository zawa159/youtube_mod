/** ポップアップの入力値を保存する。設定の本体は config.js に定義。 */
const form = document.getElementById('settings');
const status = document.getElementById('status');
const reset = document.getElementById('reset');
const flowChatFontSize = form.elements.namedItem('flowChatFontSize');
const flowChatFontSizeValue = document.getElementById('flow-chat-font-size-value');
let settings = { ...YOUTUBE_MOD_DEFAULTS };
let saveQueue = Promise.resolve();
const setDisabled = value => { for (const input of form.elements) input.disabled = value; reset.disabled = value; };
function render() {
  for (const [key, value] of Object.entries(settings)) {
    const input = form.elements.namedItem(key);
    if (!input) continue;
    if (input.type === 'checkbox') input.checked = value;
    else input.value = value;
  }
  flowChatFontSizeValue.value = settings.flowChatFontSize + '%';
  flowChatFontSize.setAttribute('aria-valuetext', flowChatFontSizeValue.value);
}
function save(next) {
  settings = normalizeYoutubeModSettings(next);
  render();
  const snapshot = { ...settings };
  status.textContent = '保存中…';
  saveQueue = saveQueue.catch(() => {}).then(() => chrome.storage.local.set({ [YOUTUBE_MOD_SETTINGS_KEY]: snapshot }));
  const pending = saveQueue;
  pending.then(() => { if (saveQueue === pending) status.textContent = '保存しました'; }, error => {
    if (saveQueue === pending) status.textContent = '保存できませんでした';
    console.warn('[youtube_mod]', error);
  });
}
form.addEventListener('submit', event => event.preventDefault());
form.addEventListener('change', event => {
  const input = event.target;
  if (input === flowChatFontSize || !Object.hasOwn(settings, input.name)) return;
  if (!input.checkValidity()) { render(); status.textContent = '入力範囲を確認してください'; return; }
  const value = input.type === 'checkbox' ? input.checked : input.type === 'number' ? input.valueAsNumber : input.value;
  save({ ...settings, [input.name]: value });
});
flowChatFontSize.addEventListener('input', () => {
  save({ ...settings, flowChatFontSize: flowChatFontSize.valueAsNumber });
});
document.getElementById('reset-flow-chat-font-size').addEventListener('click', () => {
  save({ ...settings, flowChatFontSize: YOUTUBE_MOD_DEFAULTS.flowChatFontSize });
});
reset.addEventListener('click', () => save(YOUTUBE_MOD_DEFAULTS));
setDisabled(true);
const manifest = chrome.runtime.getManifest();
document.getElementById('version').textContent = 'v' + (manifest.version_name || manifest.version);
chrome.storage.local.get(YOUTUBE_MOD_SETTINGS_KEY).then(result => {
  settings = normalizeYoutubeModSettings(result[YOUTUBE_MOD_SETTINGS_KEY]);
  render(); setDisabled(false);
}).catch(error => { status.textContent = '読み込み失敗'; console.warn('[youtube_mod]', error); });
