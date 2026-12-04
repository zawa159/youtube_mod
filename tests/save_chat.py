"""保存ボタンの安全なホバーとチャット遅延生成を模擬DOMで検証。"""
import json, os
from pathlib import Path
from playwright.sync_api import sync_playwright
ROOT = Path(__file__).resolve().parents[1]
HTML = '''<style>
body{margin:0} ytd-watch-flexy,ytd-watch-metadata,ytd-live-chat-frame,ytd-add-to-playlist-renderer{display:block} [hidden]{display:none!important} button{padding:8px} iframe{width:100px;height:50px} #outside{position:absolute;top:300px;left:20px} ytd-add-to-playlist-renderer{position:absolute;top:150px;left:280px;background:white;border:1px solid;padding:10px}
</style><ytd-watch-flexy video-id="abcdefghijk"><ytd-watch-metadata><div id="actions"><button id="save" aria-label="保存する"><span>保存</span></button><button id="saved" aria-label="保存済み">保存済み</button><button id="share" aria-label="共有">共有</button></div></ytd-watch-metadata><button id="outsideSave" aria-label="保存する">別の保存</button><a href="/watch?v=abcdefghijk"><button id="linkSave" aria-label="保存する">リンク内</button></a><div id="secondary-inner"><ytd-live-chat-frame id="chat"><iframe src="about:blank"></iframe></ytd-live-chat-frame></div></ytd-watch-flexy>
<ytd-popup-container><ytd-add-to-playlist-renderer hidden><label><input type="checkbox" id="wl">後で見る</label><button id="close">閉じる</button></ytd-add-to-playlist-renderer></ytd-popup-container><div id="outside">outside</div><script>
window.saves=0;window.other=0;window.chatClicks=0;const dialog=document.querySelector('ytd-add-to-playlist-renderer');document.querySelector('#save').onclick=()=>{window.saves++;dialog.hidden=false};document.querySelector('#close').onclick=()=>dialog.hidden=true;for(const id of ['saved','share','outsideSave','linkSave'])document.getElementById(id).onclick=()=>window.other++;
window.addToggle=()=>{const chat=document.querySelector('#chat');chat.setAttribute('collapsed','');const button=document.createElement('button');button.id='replay';button.setAttribute('aria-label','チャット リプレイを表示');button.textContent='チャット リプレイを表示';chat.append(button);button.onclick=()=>{window.chatClicks++;chat.removeAttribute('collapsed');button.hidden=true;}};
</script>'''
with sync_playwright() as p:
    browser=p.chromium.launch(executable_path=os.environ.get('CHROMIUM_PATH','/usr/bin/chromium'),headless=True,args=['--no-sandbox'])
    try:
        page=browser.new_page(); errors=[];page.on('pageerror',lambda e:errors.append(str(e)))
        page.set_content(HTML)
        scripts='\n'.join((ROOT/f).read_text() for f in json.loads((ROOT/'manifest.json').read_text())['content_scripts'][0]['js'])
        page.evaluate('''() => {const location = new URL('https://www.youtube.com/watch?v=abcdefghijk');const chrome={runtime:{id:'test'},storage:{local:{get:async()=>({youtubeModSettings:{moveChat:false}})},onChanged:{addListener:fn=>window.changeSettings=settings=>fn({youtubeModSettings:{newValue:settings}},'local')}}};''' + scripts + '\n}')
        page.wait_for_timeout(500)
        for id in ['saved','share','outsideSave','linkSave']: page.locator('#'+id).hover()
        assert page.evaluate('window.other')==0
        page.locator('#save').hover();page.locator('ytd-add-to-playlist-renderer').wait_for(state='visible')
        page.mouse.move(170, 100);page.wait_for_timeout(100)
        page.locator('#wl').hover();page.wait_for_timeout(500)
        assert page.locator('ytd-add-to-playlist-renderer').is_visible()
        page.locator('#wl').check();assert page.locator('#wl').is_checked()
        page.locator('#outside').hover()
        page.locator('ytd-add-to-playlist-renderer').wait_for(state='hidden')
        page.evaluate('window.changeSettings({openSaveDialog:false,moveChat:false})');page.locator('#save').hover();page.wait_for_timeout(200);assert page.evaluate('window.saves')==1
        page.evaluate('window.changeSettings({openSaveDialog:true,openDropdown:false,moveChat:false})');page.locator('#outside').hover();page.locator('#save').hover();page.wait_for_function('window.saves===2')
        print('PASS: 保存のみホバー、誤クリック防止、選択中の維持、範囲外で閉鎖、独立ON/OFF')
        # 先に iframe が表示され、遅れて展開ボタンが生成されるケース。
        page.evaluate('window.addToggle()');page.wait_for_function('window.chatClicks===1');page.wait_for_timeout(1800);assert page.evaluate('window.chatClicks')==1
        # 手動で閉じた後は再展開しない。
        page.evaluate('''() => {const chat=document.querySelector('#chat');const close=document.createElement('button');close.id='closechat';close.textContent='チャットを閉じる';chat.append(close);close.onclick=()=>{close.hidden=true;chat.setAttribute('collapsed','');document.querySelector('#replay').hidden=false;};}''')
        page.locator('#close').click();page.locator('#closechat').click();page.wait_for_timeout(1800);assert page.evaluate('window.chatClicks')==1
        assert not errors, errors
        print('PASS: iframe先行生成、表記揺れ、重複クリック防止、手動閉鎖維持')
    finally:browser.close()
