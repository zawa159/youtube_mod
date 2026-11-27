"""ホバー開閉、複数メニュー、テーマ変更を実Chromiumの模擬DOMで検証する。"""
import os
from pathlib import Path
from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parents[1]
HTML = '''<!doctype html><html><head><style>
body { margin:0; height:600px; background:white; color:black; }
ytd-menu-renderer {position:absolute;left:20px;display:block;}
#row-a {top:30px;} #row-b {top:210px;}
.dropdown-trigger {width:100px;height:32px;}
ytd-menu-popup-renderer {position:absolute;left:150px;width:160px;height:100px;background:#ccc;display:block;}
[hidden]{display:none!important}
#outside {position:absolute;left:450px;top:400px;}
#theme {position:absolute;left:400px;top:20px;color:black;}
</style></head><body>
<ytd-menu-renderer id="row-a"><button class="dropdown-trigger" aria-label="その他の操作" id="a" aria-expanded="false"><span>Menu A</span></button></ytd-menu-renderer>
<ytd-menu-renderer id="row-b"><button class="dropdown-trigger" aria-label="その他の操作" id="b"><span>Menu B</span></button></ytd-menu-renderer>
<ytd-menu-popup-renderer id="popup" hidden><button id="item">項目</button></ytd-menu-popup-renderer>
<div id="outside">outside</div><div id="theme"><button class="ytmod-remove-button">削除補助</button></div>
<script>
window.opens=[];window.selection=0;let owner=null;
const popup=document.querySelector('#popup');
function close(){if(owner?.hasAttribute('aria-expanded'))owner.setAttribute('aria-expanded','false');owner=null;popup.hidden=true;}
for(const id of ['a','b']){const trigger=document.getElementById(id);trigger.onclick=()=>{
  if(owner===trigger){close();return;}
  close();owner=trigger;if(trigger.hasAttribute('aria-expanded'))trigger.setAttribute('aria-expanded','true');
  popup.style.top=(id==='a'?30:210)+'px';popup.hidden=false;window.opens.push(id);
};}
document.addEventListener('mousedown',e=>{if(!popup.hidden&&!popup.contains(e.target)&&!owner?.contains(e.target))close();});
document.getElementById('item').onclick=()=>{window.selection++;close();};
</script></body></html>'''

with sync_playwright() as p:
    browser = p.chromium.launch(executable_path=os.environ.get('CHROMIUM_PATH','/usr/bin/chromium'),headless=True,args=['--no-sandbox'])
    try:
        page=browser.new_page(viewport={'width':800,'height':600})
        errors=[]
        page.on('pageerror',lambda error: errors.append(str(error)))
        page.set_content(HTML)
        page.add_style_tag(path=ROOT/'youtube_mod.css')
        for file in ['config.js','utils.js','features/menu.js']:
            page.add_script_tag(path=ROOT/file)
        page.evaluate('open_dropdown(); document.documentElement.classList.add("ytmod-watch-later")')
        page.locator('#a span').hover()
        page.wait_for_function('!document.querySelector("#popup").hidden')
        # ボタンと独立したポップアップの隙間を通ってもすぐに閉じない。
        page.mouse.move(135,45)
        page.wait_for_timeout(100)
        page.locator('#item').hover()
        page.wait_for_timeout(450)
        assert page.locator('#popup').is_visible()
        page.locator('#item').click()
        assert page.evaluate('window.selection')==1
        assert page.locator('#popup').is_hidden()
        print('PASS: ポップアップへの移動・項目クリック')
        page.locator('#a').hover()
        page.locator('#b').hover()
        page.wait_for_function('window.opens.at(-1)==="b" && !document.querySelector("#popup").hidden')
        page.wait_for_timeout(450)
        assert page.locator('#popup').is_visible()
        page.locator('#outside').hover()
        page.wait_for_function('document.querySelector("#popup").hidden')
        print('PASS: 別メニューへ連続移動・外側で閉じる（aria-expandedなしも確認）')
        # キーボードで明示的に開いたメニューは自動閉鎖しない。
        page.locator('#a').focus()
        page.keyboard.press('Enter')
        page.wait_for_function('!document.querySelector("#popup").hidden')
        page.locator('#outside').hover()
        page.wait_for_timeout(500)
        assert page.locator('#popup').is_visible()
        page.locator('#outside').click()
        assert page.locator('#popup').is_hidden()
        page.locator('#a').hover()
        page.evaluate('YOUTUBE_MOD.config.openDropdown=false;disableAutoDropdown()')
        assert page.locator('#popup').is_hidden()
        page.locator('#b').hover()
        page.wait_for_timeout(450)
        assert page.locator('#popup').is_hidden()
        print('PASS: 手動メニュー保持、OFF時閉鎖・自動展開停止')
        button=page.locator('.ytmod-remove-button')
        page.locator('#outside').hover()
        def colors():
            return button.evaluate('e=>[getComputedStyle(e).color,getComputedStyle(e).backgroundColor]')
        assert colors()==['rgb(15, 15, 15)','rgb(255, 255, 255)'],colors()
        page.evaluate('document.documentElement.setAttribute("dark", "")')
        assert colors()==['rgb(241, 241, 241)','rgb(15, 15, 15)'],colors()
        button.hover()
        assert colors()==['rgb(241, 241, 241)','rgb(48, 48, 48)'],colors()
        page.locator('#outside').hover()
        page.evaluate('document.documentElement.style.setProperty("--yt-spec-text-primary","#eee");document.documentElement.style.setProperty("--yt-spec-base-background","#212121")')
        assert colors()==['rgb(238, 238, 238)','rgb(33, 33, 33)'],colors()
        page.evaluate('document.documentElement.classList.remove("ytmod-watch-later")')
        assert button.is_hidden()
        assert not errors,errors
        print('PASS: ライト/ダーク、テーマ変数、ホバー時の色、OFF表示')
    finally:
        browser.close()
