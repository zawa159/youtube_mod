"""BUG-11: 新形式の通常モードはDOM移動のみ、シアターでは従来レイアウトを復元する。"""
import json, os
from pathlib import Path
from playwright.sync_api import sync_playwright
from smoke import HTML
ROOT=Path(__file__).resolve().parents[1]
SCRIPTS='\n'.join((ROOT/f).read_text() for f in json.loads((ROOT/'manifest.json').read_text())['content_scripts'][0]['js'])
CARD='''<div id="teaser-carousel"><yt-video-metadata-carousel-view-model role="button" aria-label="チャットのリプレイ" style="display:block"><yt-carousel-item-view-model><button id="teaser">パネルを開く</button></yt-carousel-item-view-model></yt-video-metadata-carousel-view-model></div>'''
with sync_playwright() as p:
    browser=p.chromium.launch(executable_path=os.environ.get('CHROMIUM_PATH','/usr/bin/chromium'),headless=True,args=['--no-sandbox'])
    try:
        for theater in (False,True):
            page=browser.new_page();errors=[];page.on('pageerror',lambda e:errors.append(str(e)))
            page.set_content(HTML);page.add_style_tag(path=ROOT/'youtube_mod.css')
            page.evaluate('''([card,theater])=>{const root=document.querySelector('ytd-watch-flexy');root.toggleAttribute('theater',theater);document.querySelector('ytd-watch-metadata').insertAdjacentHTML('beforeend',card);document.querySelector('#chat-container').hidden=true;document.querySelector('#teaser').onclick=()=>{window.chatClicks++;const container=document.querySelector('#chat-container');container.hidden=false;container.querySelector('#chat').removeAttribute('collapsed');container.querySelector('button').hidden=true;container.querySelector('iframe').hidden=false;document.querySelector('#teaser-carousel').remove()};window.mockUrl=new URL('https://www.youtube.com/watch?v=abcdefghijk');window.syntheticResizes=0;window.addEventListener('resize',e=>{if(!e.isTrusted)window.syntheticResizes++});}''',[CARD,theater])
            page.evaluate('''() => {const location={get href(){return window.mockUrl.href},get pathname(){return window.mockUrl.pathname},get search(){return window.mockUrl.search}};const chrome={runtime:{id:'test'},storage:{local:{get:async()=>({youtubeModSettings:{}})},onChanged:{addListener:fn=>window.changeSettings=s=>fn({youtubeModSettings:{newValue:s}},'local')}}};'''+SCRIPTS+'\n}')
            page.wait_for_function("document.querySelector('#chat-container').parentElement.id==='secondary-inner'")
            page.wait_for_timeout(1700)
            assert page.evaluate('window.chatClicks')==1
            def assert_layout(wide):
                assert page.locator('ytd-watch-flexy').evaluate("e=>e.classList.contains('ytmod-chat-layout')")==wide
                assert page.locator('ytd-watch-flexy').evaluate("e=>e.classList.contains('ytmod-theater-wide')")==wide
                assert page.locator('#chat').evaluate('e=>getComputedStyle(e).height') == '1024px' if wide else page.locator('#chat').evaluate('e=>getComputedStyle(e).height') != '1024px'
                assert page.locator('#player-full-bleed-container').evaluate('e=>e.clientWidth === e.parentElement.clientWidth')==wide
                assert page.locator('#secondary-inner').evaluate('e=>e.firstElementChild.id')=='chat-container'
            assert_layout(theater)
            if not theater: assert page.evaluate('window.syntheticResizes')==0
            # カード消失後も同じ動画でシアターの切替に追従する。
            for mode in (not theater, theater):
                page.evaluate("mode=>document.querySelector('ytd-watch-flexy').toggleAttribute('theater',mode)",mode)
                page.wait_for_function("mode=>document.querySelector('ytd-watch-flexy').classList.contains('ytmod-theater-wide')===mode",arg=mode)
                page.wait_for_timeout(650)
                assert_layout(mode)
            assert page.evaluate('window.chatClicks')==1
            # SPAで通常形式に戻った際、新形式の記憶を引き継がない。
            page.evaluate("""() => {window.mockUrl=new URL('https://www.youtube.com/watch?v=lmnopqrstuv');const root=document.querySelector('ytd-watch-flexy');root.setAttribute('video-id','lmnopqrstuv');document.dispatchEvent(new Event('yt-navigate-finish'));}""")
            page.wait_for_function("document.querySelector('ytd-watch-flexy').classList.contains('ytmod-chat-layout')")
            assert page.locator('#chat').evaluate('e=>getComputedStyle(e).height')=='1024px'
            assert page.locator('ytd-watch-flexy').evaluate("e=>e.classList.contains('ytmod-theater-wide')")==theater
            assert not errors,errors
            print('PASS: 新形式通常モード、シアター拡幅・往復切替、SPAで通常CSSに復帰、theater=',theater,flush=True)
            page.close()
    finally:browser.close()
