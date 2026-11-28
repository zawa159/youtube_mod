"""模擬YouTube DOMでコンテンツスクリプトを動かすテスト（Chrome APIはスタブ）。
要 Python 3 / playwright / Chromium。実サイトへのアクセスは行わない。
CHROMIUM_PATH で実行ファイルを変更可能。
"""
import os
import tempfile
from pathlib import Path
from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parents[1]
CHROMIUM = os.environ.get('CHROMIUM_PATH', '/usr/bin/chromium')
VIDEO_A = 'abcdefghijk'
VIDEO_B = 'lmnopqrstuv'
HTML = '''<!doctype html><html><head><style>
body {margin:0}
ytd-watch-flexy,ytd-watch-metadata,ytd-live-chat-frame,ytd-menu-renderer,ytd-button-renderer {display:block}
[hidden] {display:none!important} iframe {width:100px;height:100px}
#full-bleed-container {width:100%;height:250px;overflow:hidden} #player-full-bleed-container {width:65%;height:100%}
#movie_player {width:100%;height:100%;position:relative} .html5-video-container {width:100%;height:100%;position:relative}
#secondary-inner {display:flex;flex-direction:column}
</style></head><body>
<ytd-watch-flexy video-id="abcdefghijk" theater>
<div id="full-bleed-container"><div id="player-full-bleed-container"><div id="movie_player"><div class="html5-video-container"><video class="html5-main-video" style="width:65%;height:80%;left:20px;top:10px;position:absolute"></video></div><div class="ytp-chrome-bottom" style="position:absolute;left:12px;bottom:0;width:65%;height:20px"></div></div></div></div>
<ytd-watch-metadata><div id="top-row"><span>title</span><div><ytd-button-renderer id="thanks"><button aria-label="Thanks">Thanks</button></ytd-button-renderer><button aria-label="クリップ">clip</button></div></div>
<div id="description-inline-expander"><button id="expand" onclick="this.hidden=true;document.querySelector('#collapse').hidden=false;window.summaryClicks++">もっと見る</button><button id="collapse" hidden onclick="this.hidden=true;document.querySelector('#expand').hidden=false">一部を表示</button></div></ytd-watch-metadata>
<div id="columns"><div id="secondary"><div id="secondary-inner"><div id="related">related</div></div></div></div>
<div id="panels-full-bleed-container"><div id="chat-container"><ytd-live-chat-frame id="chat" collapsed><div id="show-hide-button"><button aria-label="チャットのリプレイを表示" onclick="window.chatClicks++;this.hidden=true;document.querySelector('#chat').removeAttribute('collapsed');document.querySelector('#chat iframe').hidden=false">チャットのリプレイを表示</button></div><iframe hidden src="about:blank"></iframe></ytd-live-chat-frame></div></div>
</ytd-watch-flexy>
<a id="link" href="https://www.youtube.com/watch?v=lmnopqrstuv&amp;list=PLabc&amp;index=2&amp;t=42&amp;start_radio=1"><span>video</span></a>
<ytd-menu-renderer><button class="dropdown-trigger" aria-label="その他の操作" onclick="window.menuClicks++"><span id="hover-one">one</span><span id="hover-two">two</span></button></ytd-menu-renderer>
<script>window.chatClicks=0;window.summaryClicks=0;window.menuClicks=0;</script>
</body></html>'''

def run():
    import json
    with sync_playwright() as p:
        browser = p.chromium.launch(executable_path=CHROMIUM, headless=True, args=['--no-sandbox'])
        try:
            page = browser.new_page()
            errors = []
            page.on('pageerror', lambda e: errors.append(str(e)))
            page.set_content(HTML)
            page.add_style_tag(path=ROOT / 'youtube_mod.css')
            manifest = json.loads((ROOT / 'manifest.json').read_text())
            scripts = '\n'.join((ROOT / f).read_text() for f in manifest['content_scripts'][0]['js'])
            page.evaluate("""() => {
              window.mockUrl = new URL('https://www.youtube.com/watch?v=abcdefghijk');
              window.messages=[];window.resizeCount=0;window.addEventListener("resize",()=>window.resizeCount++);window.savedSettings={};
            }""")
            page.evaluate("""() => {
              const location = {get href(){return window.mockUrl.href},get pathname(){return window.mockUrl.pathname},get search(){return window.mockUrl.search}};
              const chrome = {runtime: {id: 'test', sendMessage: async message => {window.messages.push(message);return {ok:true}}}, storage:{local:{get:async key=>({[key]:window.savedSettings})},onChanged:{addListener:fn=>window.changeSettings=(settings)=>{window.savedSettings=settings;fn({youtubeModSettings:{newValue:settings}},'local')}}}};
            """ + scripts + "\n}")
            page.wait_for_function("document.querySelector('#chat-container').parentElement.id === 'secondary-inner'")
            assert page.locator('#thanks').is_hidden()
            assert page.locator('button[aria-label="クリップ"]').is_hidden()
            assert page.locator('#top-row').evaluate("e=>getComputedStyle(e).flexDirection") == 'column'
            assert page.evaluate('window.chatClicks') == 1
            assert page.locator('#chat').evaluate('e=>getComputedStyle(e).height') == '1024px'
            assert page.locator('#panels-full-bleed-container').is_hidden()
            print('PASS: 初期化、メニュー、チャット自動展開・移動', flush=True)
            page.wait_for_function('window.summaryClicks === 1')
            page.locator('#collapse').click()
            page.evaluate("window.dispatchEvent(new Event('focus'));document.dispatchEvent(new Event('yt-navigate-finish'))")
            page.wait_for_timeout(400)
            assert page.evaluate('window.summaryClicks') == 1
            print('PASS: 概要欄の初回展開、手動折りたたみ維持', flush=True)
            page.wait_for_function("document.querySelector('ytd-watch-flexy').classList.contains('ytmod-theater-wide')")
            assert page.locator('#player-full-bleed-container').evaluate('e=>e.clientWidth === e.parentElement.clientWidth')
            assert page.locator('video').evaluate('e=>e.clientWidth === e.parentElement.clientWidth && getComputedStyle(e).objectFit === "contain"')
            page.wait_for_function('window.resizeCount > 0')
            # YouTubeが解除時にチャットを一覧の後ろへ戻すケースも模擬。
            page.evaluate("document.querySelector('ytd-watch-flexy').removeAttribute('theater');document.querySelector('#secondary-inner').append(document.querySelector('#chat-container'))")
            page.wait_for_function("!document.querySelector('ytd-watch-flexy').classList.contains('ytmod-theater-wide')")
            assert page.locator('#chat-container').evaluate('e=>e.parentElement.id') == 'secondary-inner'
            assert page.locator('#secondary-inner').evaluate('e=>e.firstElementChild.id') == 'chat-container'
            assert page.locator('#player-full-bleed-container').evaluate('e=>e.clientWidth < e.parentElement.clientWidth')
            page.evaluate("document.querySelector('ytd-watch-flexy').setAttribute('theater','')")
            page.wait_for_function("document.querySelector('ytd-watch-flexy').classList.contains('ytmod-theater-wide')")
            assert page.locator('#secondary-inner').evaluate('e=>e.firstElementChild.id') == 'chat-container'
            print('PASS: シアター幅、解除時のチャット順序、再切替', flush=True)
            # 全画面時のみチャットを隠し、解除時に従来の配置へ戻す。
            page.evaluate("document.querySelector('ytd-watch-flexy').setAttribute('fullscreen','');document.dispatchEvent(new Event('fullscreenchange'))")
            page.wait_for_function("document.querySelector('#chat-container').parentElement.id === 'panels-full-bleed-container'")
            assert page.locator('#chat').is_hidden()
            assert page.locator('#panels-full-bleed-container').is_hidden()
            for selector in ['#full-bleed-container', '#player-full-bleed-container', '#movie_player', '.html5-video-container', 'video']:
                assert page.locator(selector).evaluate('e=>e.clientWidth === innerWidth && e.clientHeight === innerHeight'), selector
            assert page.locator('video').evaluate('e=>getComputedStyle(e).objectFit === "contain"')
            assert page.locator('.ytp-chrome-bottom').evaluate('e=>e.clientWidth === innerWidth-24')
            page.evaluate("const panel=document.querySelector('#panels-full-bleed-container');const wrapper=document.createElement('div');wrapper.id='chat-wrapper';panel.append(wrapper);wrapper.append(document.querySelector('#chat-container'))")
            assert page.locator('#panels-full-bleed-container').is_hidden()
            assert page.locator('#movie_player').evaluate('e=>e.clientWidth === innerWidth')
            page.evaluate("const panel=document.querySelector('#panels-full-bleed-container');panel.append(document.querySelector('#chat-container'));document.querySelector('#chat-wrapper').remove()")
            # 他のパネルは非表示にしない。
            page.evaluate("document.querySelector('#panels-full-bleed-container').insertAdjacentHTML('beforeend','<div id=other-panel>playlist</div>')")
            assert page.locator('#other-panel').is_visible()
            assert page.locator('#player-full-bleed-container').evaluate('e=>e.clientWidth < innerWidth')
            page.locator('#other-panel').evaluate('e=>e.remove()')
            page.evaluate('window.changeSettings({hideFullscreenChat:false})')
            page.wait_for_function("!document.documentElement.classList.contains('ytmod-hide-fullscreen-chat')")
            assert page.locator('#chat').is_visible()
            assert page.locator('#player-full-bleed-container').evaluate('e=>e.clientWidth < innerWidth')
            page.evaluate('window.changeSettings({hideFullscreenChat:true,moveChat:false})')
            page.wait_for_function("document.documentElement.classList.contains('ytmod-hide-fullscreen-chat')")
            assert page.locator('#chat').is_hidden()
            assert page.locator('#movie_player').evaluate('e=>e.clientWidth === innerWidth')
            page.evaluate('window.changeSettings({})')
            page.evaluate("document.querySelector('ytd-watch-flexy').removeAttribute('fullscreen');document.dispatchEvent(new Event('fullscreenchange'))")
            page.wait_for_function("document.querySelector('#secondary-inner').firstElementChild.id === 'chat-container'")
            assert page.locator('#chat').is_visible()
            assert page.locator('#full-bleed-container').evaluate('e=>e.clientHeight === 250')
            page.evaluate("document.querySelector('#movie_player').classList.add('ytp-fullscreen')")
            assert page.locator('#chat').is_hidden()
            assert page.locator('#movie_player').evaluate('e=>e.clientWidth === innerWidth')
            page.evaluate("document.querySelector('#movie_player').classList.remove('ytp-fullscreen')")
            assert page.locator('#chat').is_visible()
            # チャットなしの通常動画は全画面でもYouTube標準のサイズを維持する。
            page.evaluate("window.detachedChat=document.querySelector('#chat-container');window.detachedChat.remove();document.querySelector('ytd-watch-flexy').setAttribute('fullscreen','')")
            assert page.locator('#movie_player').evaluate('e=>e.clientHeight < innerHeight')
            page.evaluate("document.querySelector('ytd-watch-flexy').removeAttribute('fullscreen');document.querySelector('#secondary-inner').prepend(window.detachedChat)")
            print('PASS: 全画面の映像・操作バー拡幅、ラッパー対応、設定独立、解除時復元、他パネル保持', flush=True)
            page.evaluate("window.changeSettings({moveChat:false,hiddenThanks:false,playWithoutList:false})")
            page.wait_for_function("!document.querySelector('ytd-watch-flexy').classList.contains('ytmod-theater-wide') && document.querySelector('#chat-container').parentElement.id === 'panels-full-bleed-container'")
            assert page.locator('#thanks').is_visible()
            assert page.locator('#link span').evaluate("e=>e.dispatchEvent(new MouseEvent('auxclick',{button:1,bubbles:true,cancelable:true}))")
            assert page.evaluate('window.messages.length') == 0
            page.evaluate('window.changeSettings({})')
            page.wait_for_function("document.querySelector('ytd-watch-flexy').classList.contains('ytmod-theater-wide')")
            assert page.locator('#thanks').is_hidden()
            print('PASS: 保存設定の変更で即時OFF・ON', flush=True)
            page.locator('#hover-one').hover()
            page.locator('#hover-two').hover()
            assert page.evaluate('window.menuClicks') == 1
            print('PASS: マウスオーバーの子要素間移動で重複クリックしない', flush=True)
            page.evaluate("for(let i=0;i<10;i++){document.dispatchEvent(new Event('yt-navigate-finish'));document.querySelector('#description-inline-expander').append(document.createElement('span'))}")
            page.wait_for_timeout(400)
            assert page.evaluate('window.chatClicks') == 1
            assert page.locator('#link span').evaluate("e=>!e.dispatchEvent(new MouseEvent('auxclick',{button:1,bubbles:true,cancelable:true}))")
            assert page.evaluate('window.messages.length') == 1
            assert page.evaluate("window.messages[0].url.includes('list=PLabc')")
            print('PASS: 中クリック1回で送信1回、デフォルト動作抑制', flush=True)
            page.evaluate("""window.mockUrl=new URL('https://www.youtube.com/watch?v=lmnopqrstuv');
              const root=document.querySelector('ytd-watch-flexy');root.setAttribute('video-id','lmnopqrstuv');
              const chat=document.querySelector('#chat');chat.setAttribute('collapsed','');
              chat.querySelector('button').hidden=false;chat.querySelector('iframe').hidden=true;
              document.dispatchEvent(new Event('yt-navigate-finish'));""")
            page.wait_for_function('window.chatClicks === 2')
            page.evaluate("window.mockUrl=new URL('https://www.youtube.com/');document.dispatchEvent(new Event('yt-navigate-finish'))")
            page.wait_for_function("!document.querySelector('ytd-watch-flexy').classList.contains('ytmod-chat-layout')")
            assert page.locator('#chat-container').evaluate('e=>e.parentElement.id') == 'panels-full-bleed-container'
            page.evaluate("document.querySelector('#link').outerHTML='<a id=dynamic href=\"https://www.youtube.com/watch?v=lmnopqrstuv&amp;list=WL\">new</a>'")
            assert page.locator('#dynamic').evaluate("e=>!e.dispatchEvent(new MouseEvent('auxclick',{button:1,bubbles:true,cancelable:true}))")
            assert page.evaluate('window.messages.length') == 2
            print('PASS: SPA模擬遷移、チャット状態初期化、動的リンクへの中クリック', flush=True)
            assert not errors, errors
            print('PASS: 模擬ページJavaScriptエラーなし', flush=True)
        finally:
            browser.close()

if __name__ == '__main__':
    run()
