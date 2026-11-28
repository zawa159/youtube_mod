"""MAIN world の予防処理でスクロール要求自体が抑止されることを確認する。"""
import json, os
from pathlib import Path
from playwright.sync_api import sync_playwright
ROOT = Path(__file__).resolve().parents[1]
HTML = '''<style>body{margin:0;min-height:4000px}ytd-watch-flexy,ytd-watch-metadata,yt-video-metadata-carousel-view-model,yt-carousel-item-view-model,ytd-live-chat-frame{display:block}button{padding:6px}</style>
<ytd-watch-flexy video-id="abcdefghijk"><div style="height:1000px">動画</div><ytd-watch-metadata><div id="teaser-carousel"><yt-video-metadata-carousel-view-model role="button" aria-label="チャットのリプレイ"><yt-carousel-item-view-model><button id="teaser" aria-disabled="true">パネルを開く</button></yt-carousel-item-view-model></yt-video-metadata-carousel-view-model></div></ytd-watch-metadata><div id="secondary-inner"></div></ytd-watch-flexy>
<script>window.clicks=0;document.querySelector('#teaser').onclick=()=>{window.clicks++;document.querySelector('#secondary-inner').innerHTML='<ytd-live-chat-frame id="chat"><div style="height:100px;overflow:auto" id="chat-scroll"><div style="height:500px">chat</div></div></ytd-live-chat-frame>';document.querySelector('#teaser').focus();document.querySelector('#teaser').scrollIntoView();window.immediateY=scrollY;setTimeout(()=>window.scrollTo(0,1300),250);setTimeout(()=>window.scrollTo(0,1600),800)};</script>'''
with sync_playwright() as p:
    browser=p.chromium.launch(executable_path=os.environ.get('CHROMIUM_PATH','/usr/bin/chromium'),headless=True,args=['--no-sandbox'])
    try:
        scripts='\n'.join((ROOT/f).read_text() for f in json.loads((ROOT/'manifest.json').read_text())['content_scripts'][0]['js'])
        for scenario in ['top','nonzero','wheel','navigation','disabled','expiry','manual']:
            page=browser.new_page(); errors=[]; page.on('pageerror',lambda e:errors.append(str(e)))
            page.set_content(HTML)
            page.add_style_tag(path=ROOT/"youtube_mod.css")
            page.add_script_tag(path=ROOT/"features/chat-scroll-page.js")
            page.evaluate("window.originalScroll=scrollTo;window.originalInto=Element.prototype.scrollIntoView;window.originalFocus=HTMLElement.prototype.focus;window.samples=[];window.addEventListener('scroll',()=>samples.push(scrollY));")
            page.evaluate('''() => {window.mockUrl=new URL('https://www.youtube.com/watch?v=abcdefghijk');const location={get href(){return window.mockUrl.href},get pathname(){return window.mockUrl.pathname},get search(){return window.mockUrl.search}};const chrome={runtime:{id:'test'},storage:{local:{get:async()=>({youtubeModSettings:{moveChat:false}})},onChanged:{addListener:fn=>window.changeSettings=settings=>fn({youtubeModSettings:{newValue:settings}},'local')}}};''' + scripts + '\n}')
            page.wait_for_timeout(200)
            if scenario=='manual': page.evaluate('window.changeSettings({openChatReplays:false,moveChat:false})')
            initial=300 if scenario=='nonzero' else 0
            page.evaluate(f'window.scrollTo(0,{initial});document.querySelector("#teaser").setAttribute("aria-disabled","false")')
            if scenario=='manual': page.locator('#teaser').click()
            page.wait_for_function('window.clicks===1')
            if scenario in ['top','nonzero','expiry']:
                page.wait_for_timeout(1050);assert page.evaluate('scrollY')==initial,scenario
                assert all(y==initial for y in page.evaluate('samples')),scenario
                assert page.evaluate('immediateY')==initial,scenario
                page.evaluate('document.querySelector("#chat-scroll").scrollTop=80');assert page.evaluate('document.querySelector("#chat-scroll").scrollTop')==80
                if scenario=='expiry':
                    page.wait_for_timeout(550);assert page.evaluate('scrollTo===originalScroll && Element.prototype.scrollIntoView===originalInto && HTMLElement.prototype.focus===originalFocus && !document.documentElement.classList.contains("ytmod-chat-scroll-guard")');page.evaluate('scrollTo(0,650)');page.wait_for_timeout(100);assert page.evaluate('scrollY')==650
            elif scenario=='wheel':
                page.mouse.move(100,100);page.mouse.wheel(0,500);page.wait_for_timeout(1100);assert page.evaluate('scrollY')>0
            elif scenario=='navigation':
                page.evaluate("document.dispatchEvent(new Event('yt-navigate-start'));window.mockUrl=new URL('https://www.youtube.com/watch?v=lmnopqrstuv');document.querySelector('ytd-watch-flexy').setAttribute('video-id','lmnopqrstuv');document.querySelector('#teaser').remove();document.dispatchEvent(new Event('yt-navigate-finish'))")
                page.wait_for_timeout(1000);assert page.evaluate('scrollY')==1600
            elif scenario=='disabled':
                page.evaluate('window.changeSettings({openChatReplays:false,moveChat:false})');page.wait_for_timeout(1000);assert page.evaluate('scrollY')==1600
            else:
                page.wait_for_timeout(1000);assert page.evaluate('scrollY')==1600
            if scenario in ['wheel','navigation','disabled','expiry','manual']:
                assert page.evaluate('scrollTo===originalScroll && Element.prototype.scrollIntoView===originalInto && HTMLElement.prototype.focus===originalFocus'),scenario
            assert not errors,errors
            print('PASS:',scenario,flush=True);page.close()
    finally: browser.close()
