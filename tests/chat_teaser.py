"""ユーザー提供のチャットカード構造を再現。実サイトではなく模擬DOM。"""
import json, os
from pathlib import Path
from playwright.sync_api import sync_playwright
ROOT = Path(__file__).resolve().parents[1]
HTML = '''<style>ytd-watch-flexy,ytd-watch-metadata,yt-video-metadata-carousel-view-model,yt-carousel-item-view-model,ytd-live-chat-frame{display:block} [hidden]{display:none!important} button{padding:6px}</style>
<ytd-watch-flexy video-id="abcdefghijk"><ytd-watch-metadata><div id="teaser-carousel">
<yt-video-metadata-carousel-view-model role="button" aria-label="コメント"><yt-carousel-item-view-model><button id="other">パネルを開く</button></yt-carousel-item-view-model></yt-video-metadata-carousel-view-model>
</div></ytd-watch-metadata><div id="secondary-inner"></div></ytd-watch-flexy>
<script>window.clicks=0;window.other=0;document.querySelector('#other').onclick=()=>window.other++;
window.addCard=()=>{document.querySelector('#teaser-carousel').insertAdjacentHTML('beforeend',`<yt-video-metadata-carousel-view-model class="ytVideoMetadataCarouselViewModelHost" tabindex="0" role="button" aria-label="チャットのリプレイ"><h2>チャットのリプレイ</h2><yt-carousel-item-view-model aria-label="チャットのリプレイ"><yt-text-carousel-item-view-model><span>この動画のライブ配信時のコメントを見る。</span><button-view-model><button id="teaser" aria-disabled="true"><div>パネルを開く</div></button></button-view-model></yt-text-carousel-item-view-model></yt-carousel-item-view-model></yt-video-metadata-carousel-view-model>`);document.querySelector('#teaser').onclick=()=>{window.clicks++;document.querySelector('#secondary-inner').innerHTML='<ytd-live-chat-frame id="chat"><iframe src="about:blank"></iframe></ytd-live-chat-frame>';};};</script>'''
with sync_playwright() as p:
    browser=p.chromium.launch(executable_path=os.environ.get('CHROMIUM_PATH','/usr/bin/chromium'),headless=True,args=['--no-sandbox'])
    try:
        page=browser.new_page();errors=[];page.on('pageerror',lambda e:errors.append(str(e)))
        page.set_content(HTML)
        scripts='\n'.join((ROOT/f).read_text() for f in json.loads((ROOT/'manifest.json').read_text())['content_scripts'][0]['js'])
        page.evaluate('''() => {window.mockUrl=new URL('https://www.youtube.com/watch?v=abcdefghijk');const location={get href(){return window.mockUrl.href},get pathname(){return window.mockUrl.pathname},get search(){return window.mockUrl.search}};const chrome={runtime:{id:'test'},storage:{local:{get:async()=>({youtubeModSettings:{moveChat:false}})},onChanged:{addListener:fn=>window.changeSettings=settings=>fn({youtubeModSettings:{newValue:settings}},'local')}}};''' + scripts + '\n}')
        page.wait_for_timeout(400);assert page.evaluate('window.other')==0
        page.evaluate('window.addCard()');page.wait_for_timeout(400);assert page.evaluate('window.clicks')==0
        page.locator('#teaser').evaluate("e=>e.setAttribute('aria-disabled','false')")
        page.wait_for_function('window.clicks===1');assert page.locator('#chat').count()==1
        # クリック後もカードが残るケース・チャットを手動で閉じたケースで再要求しない。
        page.locator('#chat').evaluate('e=>e.remove()');page.evaluate("document.dispatchEvent(new Event('yt-navigate-finish'))")
        page.wait_for_timeout(3400);assert page.evaluate('window.clicks')==1
        # 次の動画では設定OFFを尊重し、ONに戻すと再び一度だけ開く。
        page.evaluate("window.changeSettings({openChatReplays:false,moveChat:false});window.mockUrl=new URL('https://www.youtube.com/watch?v=lmnopqrstuv');document.querySelector('ytd-watch-flexy').setAttribute('video-id','lmnopqrstuv');document.dispatchEvent(new Event('yt-navigate-finish'))")
        page.wait_for_timeout(400);assert page.evaluate('window.clicks')==1
        page.evaluate('window.changeSettings({openChatReplays:true,moveChat:false})');page.wait_for_function('window.clicks===2')
        assert page.evaluate('window.other')==0;assert not errors,errors
        print('PASS: 新形式、遅延生成、無効ボタン、無関係カード、再展開防止、SPA・設定切替')
    finally:browser.close()
