"""ホーム・関連動画の新形式と旧形式のメニュー開閉を模擬DOMで検証。"""
import os
from pathlib import Path
from playwright.sync_api import sync_playwright
ROOT = Path(__file__).resolve().parents[1]
HTML = '''<!doctype html><html><head><style>
body { margin:0; height:600px; }
[hidden] {display:none!important}
#cards {position:absolute;left:20px;top:20px;display:grid;gap:30px;}
#cards button {width:100px;height:30px;}
ytd-menu-popup-renderer,yt-sheet-view-model {display:block;position:absolute;left:170px;width:150px;height:55px;background:#ddd;}
#outside {position:absolute;left:450px;top:400px;}
</style></head><body>
<div id="cards">
<ytd-rich-item-renderer><yt-lockup-metadata-view-model><div class="ytLockupMetadataViewModelMenuButton"><button-view-model><button id="home" aria-label="その他の操作"><span>Home</span></button></button-view-model></div><button id="unrelated" aria-label="共有">共有</button></yt-lockup-metadata-view-model></ytd-rich-item-renderer>
<div id="related"><yt-lockup-metadata-view-model><div class="yt-lockup-metadata-view-model__menu-button"><button-view-model><button id="related-button" aria-label="その他の操作"><span>Related</span></button></button-view-model></div></yt-lockup-metadata-view-model></div>
<yt-lockup-metadata-view-model><div class="yt-lockup-metadata-view-model-wiz__menu-button"><button id="wiz" aria-label="More actions"><span>Wiz</span></button></div></yt-lockup-metadata-view-model>
<ytd-menu-renderer><button id="legacy" aria-label="その他の操作" class="dropdown-trigger" aria-expanded="false">Legacy</button></ytd-menu-renderer>
</div>
<ytd-popup-container><tp-yt-iron-dropdown id="dropdown" hidden><yt-sheet-view-model id="sheet"><button id="sheet-item">項目</button></yt-sheet-view-model></tp-yt-iron-dropdown><ytd-menu-popup-renderer id="legacy-popup" hidden><button id="legacy-item">項目</button></ytd-menu-popup-renderer></ytd-popup-container>
<div id="outside">outside</div>
<script>
window.opens=[]; window.selected=0;let owner=null;
const sheet=document.querySelector('#sheet'), dropdown=document.querySelector('#dropdown'), legacy=document.querySelector('#legacy-popup');
function close(){if(owner?.hasAttribute('aria-expanded'))owner.setAttribute('aria-expanded','false'); owner=null;dropdown.hidden=true;legacy.hidden=true;}
for(const id of ['home','related-button','wiz','legacy']){const trigger=document.getElementById(id);trigger.onclick=()=>{
 if(owner===trigger){close();return;}close();owner=trigger;
 if(trigger.hasAttribute('aria-expanded'))trigger.setAttribute('aria-expanded','true');
 const popup=id==='legacy'?legacy:sheet;popup.style.top=trigger.getBoundingClientRect().top+'px';
 if(id==='legacy')legacy.hidden=false;else dropdown.hidden=false;window.opens.push(id);
};}
document.addEventListener('mousedown',e=>{if(owner&&!owner.contains(e.target)&&!sheet.contains(e.target)&&!legacy.contains(e.target))close();});
for(const id of ['sheet-item','legacy-item'])document.getElementById(id).onclick=()=>{window.selected++;close();};
</script></body></html>'''
with sync_playwright() as p:
    browser=p.chromium.launch(executable_path=os.environ.get('CHROMIUM_PATH','/usr/bin/chromium'),headless=True,args=['--no-sandbox'])
    try:
        page=browser.new_page(viewport={'width':800,'height':600}); errors=[]
        page.on('pageerror',lambda e:errors.append(str(e)))
        page.set_content(HTML)
        for file in ['config.js','utils.js','features/menu.js']:page.add_script_tag(path=ROOT/file)
        page.evaluate('open_dropdown()')
        for id in ['home','related-button','wiz','legacy']:
            page.locator('#'+id).hover()
            page.wait_for_function('(id)=>window.opens.at(-1)===id',arg=id)
            popup=page.locator('#legacy-popup' if id=='legacy' else '#sheet')
            assert popup.is_visible()
            page.locator('#legacy-item' if id=='legacy' else '#sheet-item').hover()
            page.wait_for_timeout(450)
            assert popup.is_visible()
            page.locator('#outside').hover()
            popup.wait_for(state='hidden')
            print('PASS: open / enter / close',id)
        page.locator('#home').hover()
        page.locator('#related-button').hover()
        page.wait_for_function('window.opens.at(-1)==="related-button"')
        page.locator('#legacy').hover()
        page.wait_for_function('window.opens.at(-1)==="legacy"')
        page.locator('#wiz').hover()
        page.wait_for_function('window.opens.at(-1)==="wiz"')
        page.locator('#sheet-item').click()
        assert page.evaluate('window.selected')==1
        assert page.locator('#sheet').is_hidden()
        print('PASS: switching modern / legacy, selection')
        page.locator('#outside').hover();page.locator('#unrelated').hover()
        page.wait_for_timeout(450)
        assert page.locator('#sheet').is_hidden() and page.locator('#legacy-popup').is_hidden()
        page.locator('#home').hover();page.evaluate('YOUTUBE_MOD.config.openDropdown=false;disableAutoDropdown()')
        page.locator('#sheet').wait_for(state='hidden')
        page.locator('#related-button').hover();page.wait_for_timeout(450)
        assert page.locator('#sheet').is_hidden()
        assert not errors,errors
        print('PASS: unrelated buttons, disabled, no JS errors')
    finally:browser.close()
