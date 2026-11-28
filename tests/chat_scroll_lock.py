"""スクロールAPIを差し替えるだけでは防げない経路と、制限解除を確認する。"""
import json, os, io
from PIL import Image
from pathlib import Path
from playwright.sync_api import sync_playwright
ROOT = Path(__file__).resolve().parents[1]
HTML = '''<!doctype html><html><head><style>body{margin:0;min-height:4000px}ytd-watch-flexy,ytd-watch-metadata,yt-video-metadata-carousel-view-model,yt-carousel-item-view-model,ytd-live-chat-frame{display:block}button{padding:6px}</style></head><body>
<ytd-watch-flexy video-id="abcdefghijk"><div id="player" style="height:1000px;background:rgb(60,120,180)">動画</div><ytd-watch-metadata><div id="teaser-carousel"><yt-video-metadata-carousel-view-model role="button" aria-label="チャットのリプレイ"><yt-carousel-item-view-model><button id="teaser" aria-disabled="true">パネルを開く</button></yt-carousel-item-view-model></yt-video-metadata-carousel-view-model></div></ytd-watch-metadata><div id="secondary-inner"></div></ytd-watch-flexy>
<script>const cachedScroll = window.scrollTo.bind(window); const cachedInto = Element.prototype.scrollIntoView; const cachedFocus = HTMLElement.prototype.focus;
window.clicks=0;window.samples=[];window.immediate=[];
const sample=()=>({y:scrollY,top:document.querySelector('#player').getBoundingClientRect().top,width:document.querySelector('#player').getBoundingClientRect().width});
window.baseline=sample();function frame(){samples.push(sample());requestAnimationFrame(frame)}requestAnimationFrame(frame);
function force(){document.scrollingElement.scrollTop=1500;immediate.push(sample());cachedScroll(0,1400);immediate.push(sample());cachedInto.call(document.querySelector('#teaser'));immediate.push(sample());cachedFocus.call(document.querySelector('#teaser'));immediate.push(sample())}
document.querySelector('#teaser').onclick=()=>{window.clicks++;document.querySelector('#secondary-inner').innerHTML='<ytd-live-chat-frame id="chat"><div style="height:100px;overflow:auto" id="chat-scroll"><div style="height:500px">chat</div></div></ytd-live-chat-frame>';force();setTimeout(force,250);setTimeout(force,800)};</script></body></html>'''
with sync_playwright() as p:
    browser=p.chromium.launch(executable_path=os.environ.get('CHROMIUM_PATH','/usr/bin/chromium'),headless=True,args=['--no-sandbox'])
    try:
        scripts='\n'.join((ROOT/f).read_text() for f in json.loads((ROOT/'manifest.json').read_text())['content_scripts'][0]['js'])
        for scenario in ['top','wheel','navigation','disabled','expiry','nonzero']:
            page=browser.new_page(); errors=[];page.on('pageerror',lambda e:errors.append(str(e)))
            page.set_content(HTML);page.add_style_tag(path=ROOT/'youtube_mod.css');page.add_script_tag(path=ROOT/'features/chat-scroll-page.js')
            page.evaluate('''() => {window.mockUrl=new URL('https://www.youtube.com/watch?v=abcdefghijk');const location={get href(){return window.mockUrl.href},get pathname(){return window.mockUrl.pathname},get search(){return window.mockUrl.search}};const chrome={runtime:{id:'test'},storage:{local:{get:async()=>({youtubeModSettings:{moveChat:false}})},onChanged:{addListener:fn=>window.changeSettings=settings=>fn({youtubeModSettings:{newValue:settings}},'local')}}};''' + scripts + '\n}')
            page.wait_for_timeout(200)
            if scenario=='nonzero':page.evaluate('scrollTo(0,300)')
            page.evaluate('document.querySelector("#teaser").setAttribute("aria-disabled","false")');page.wait_for_function('clicks===1')
            if scenario=='nonzero':
                assert not page.evaluate('document.documentElement.classList.contains("ytmod-chat-scroll-lock")')
            else:
                assert page.evaluate('document.documentElement.classList.contains("ytmod-chat-scroll-lock")'),scenario
                assert page.evaluate('getComputedStyle(document.body).position!=="fixed" && getComputedStyle(document.body).overflow==="clip"'),scenario
                if scenario=='top':
                    image=Image.open(io.BytesIO(page.screenshot())).convert('RGB')
                    assert image.getpixel((100,100))==(60,120,180), 'player paint'
                if scenario in ['top','expiry']:
                    page.wait_for_timeout(1050)
                    assert page.evaluate('immediate.length===12 && immediate.every(s=>s.y===0 && s.top===baseline.top && s.width===baseline.width)'),page.evaluate('immediate')
                    assert page.evaluate('samples.every(s=>s.y===0 && s.top===baseline.top && s.width===baseline.width)'),scenario
                    page.evaluate('document.querySelector("#chat-scroll").scrollTop=80');assert page.evaluate('document.querySelector("#chat-scroll").scrollTop')==80
                elif scenario=='wheel':page.mouse.move(100,100);page.mouse.wheel(0,500)
                elif scenario=='navigation':page.evaluate("document.dispatchEvent(new Event('yt-navigate-start'))")
                elif scenario=='disabled':page.evaluate('window.changeSettings({openChatReplays:false,moveChat:false})')
            page.wait_for_timeout(1700)
            assert page.evaluate('!document.documentElement.classList.contains("ytmod-chat-scroll-lock") && !document.documentElement.classList.contains("ytmod-chat-scroll-guard") && getComputedStyle(document.body).position!=="fixed" && document.documentElement.scrollHeight>innerHeight'),scenario
            page.evaluate('scrollTo(0,650)');page.wait_for_timeout(50);assert page.evaluate('scrollY')==650,scenario
            assert not errors,errors
            print('PASS:',scenario,flush=True);page.close()
    finally:browser.close()
