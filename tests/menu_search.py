"""検索結果の説明・リンク・別の操作をホバーしてもクリックされない回帰テスト。"""
import os
from pathlib import Path
from playwright.sync_api import sync_playwright
ROOT=Path(__file__).resolve().parents[1]
HTML='''<!doctype html><html><head><style>
body{margin:0;height:700px} [hidden]{display:none!important}
#search{display:grid;gap:10px;width:360px;margin:20px} #search>*{display:block}
button,a,span{display:inline-block;min-height:20px} ytd-menu-popup-renderer{display:block;position:absolute;left:420px;top:100px;width:160px;height:100px;background:#ccc} #outside{position:absolute;left:650px;top:500px}
</style></head><body><div id="search">
<ytd-video-renderer><ytd-menu-renderer><div class="dropdown-trigger" id="wrapper">
<a id="video-link" href="/watch?v=abcdefghijk">動画タイトル</a><span id="description">動画の概要欄</span>
<button id="real-menu" aria-label="その他の操作"><span>⋮</span></button></div></ytd-menu-renderer></ytd-video-renderer>
<ytd-video-renderer><ytd-menu-renderer><a class="dropdown-trigger" id="legacy-link" href="/watch?v=abcdefghijk">別の動画</a></ytd-menu-renderer></ytd-video-renderer>
<ytd-menu-renderer><button id="play" class="dropdown-trigger" aria-label="動画を再生">再生</button><button id="text-button" class="dropdown-trigger">概要の詳細</button></ytd-menu-renderer>
<div class="yt-lockup-metadata-view-model__menu-button"><a id="modern-link" href="/watch?v=abcdefghijk">動画リンク</a><button id="modern-play" aria-label="Play">Play</button><button id="modern-menu" aria-label="More actions">⋮</button></div>
<a id="linked-wrapper" href="/watch?v=abcdefghijk"><ytd-menu-renderer><button id="linked-button" class="dropdown-trigger" aria-label="その他の操作">⋮</button></ytd-menu-renderer></a>
<ytd-menu-renderer><button id="icon-menu" class="dropdown-trigger"><svg width="18" height="18"><circle cx="9" cy="9" r="3"/></svg></button></ytd-menu-renderer>
</div><ytd-menu-popup-renderer id="popup" hidden><button>項目</button></ytd-menu-popup-renderer><div id="outside">outside</div>
<script>
window.unwanted=[];window.opens=[];const popup=document.querySelector('#popup');
for(const id of ['wrapper','video-link','description','legacy-link','play','text-button','modern-link','modern-play','linked-wrapper','linked-button']){
 document.getElementById(id).addEventListener('click',e=>{if(e.target.closest('#real-menu'))return;window.unwanted.push(id);e.preventDefault();});}
for(const id of ['real-menu','modern-menu','icon-menu']) document.getElementById(id).onclick=e=>{e.stopPropagation();window.opens.push(id);popup.hidden=false;};
document.addEventListener('mousedown',e=>{if(!popup.contains(e.target))popup.hidden=true;});
</script></body></html>'''
with sync_playwright() as p:
    browser=p.chromium.launch(executable_path=os.environ.get('CHROMIUM_PATH','/usr/bin/chromium'),headless=True,args=['--no-sandbox'])
    try:
        page=browser.new_page(viewport={'width':850,'height':700});errors=[]
        page.on('pageerror',lambda e:errors.append(str(e)))
        page.set_content(HTML)
        for file in ['config.js','utils.js','features/menu.js']:page.add_script_tag(path=ROOT/file)
        page.evaluate('open_dropdown()')
        for id in ['video-link','description','legacy-link','play','text-button','modern-link','modern-play','linked-button']:
            page.locator('#'+id).hover();page.wait_for_timeout(60)
            assert page.evaluate('window.unwanted.length===0 && window.opens.length===0'),id
        print('PASS: search description, links, play/other buttons do not receive synthetic clicks')
        for id in ['real-menu','modern-menu','icon-menu']:
            page.locator('#'+id).hover();page.wait_for_function('(id)=>window.opens.at(-1)===id',arg=id)
            assert page.locator('#popup').is_visible()
            page.locator('#outside').hover();page.locator('#popup').wait_for(state='hidden')
        assert page.evaluate('window.unwanted.length===0')
        # Normal user clicks still reach the original link handler.
        page.locator('#video-link').click();assert page.evaluate('window.unwanted.includes("video-link")')
        assert not errors,errors
        print('PASS: real legacy/nested/modern buttons open & close; manual click remains available')
    finally: browser.close()
