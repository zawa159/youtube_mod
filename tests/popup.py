"""ポップアップUIと保存を模擬Chrome APIでテストする。"""
import os
from pathlib import Path
from playwright.sync_api import sync_playwright
ROOT = Path(__file__).resolve().parents[1]
with sync_playwright() as p:
    browser = p.chromium.launch(executable_path=os.environ.get('CHROMIUM_PATH','/usr/bin/chromium'), headless=True,args=['--no-sandbox'])
    try:
        page = browser.new_page()
        errors = []
        page.on('pageerror', lambda e: errors.append(str(e)))
        page.set_content((ROOT/'popup.html').read_text().replace('<script src="config.js"></script><script src="popup.js"></script>',''))
        page.evaluate('''() => { window.saved = {youtubeModSettings:{moveChat:false, summaryMode:'focus'}}; window.chrome={runtime:{getManifest:()=>({version:'1.1.15'})},storage:{local:{get:async key=>({[key]:window.saved[key]}),set:async values=>Object.assign(window.saved,values)}}}; }''')
        page.add_script_tag(path=ROOT/'config.js')
        page.add_script_tag(path=ROOT/'popup.js')
        page.wait_for_function("!document.querySelector('[name=moveChat]').disabled")
        assert not page.locator('[name=moveChat]').is_checked()
        assert page.locator('[name=hideFullscreenChat]').is_checked()
        assert page.locator('[name=openSaveDialog]').is_checked()
        page.locator('[name=openSaveDialog]').uncheck()
        page.wait_for_function('window.saved.youtubeModSettings.openSaveDialog === false')
        page.locator('[name=hideFullscreenChat]').uncheck()
        page.wait_for_function('window.saved.youtubeModSettings.hideFullscreenChat === false')
        assert page.locator('[name=summaryMode]').input_value()=='focus'
        page.locator('[name=moveChat]').check()
        page.locator('[name=summaryMode]').select_option('always')
        page.wait_for_function("window.saved.youtubeModSettings.moveChat && window.saved.youtubeModSettings.summaryMode==='always'")
        page.locator('[name=chatHeight]').fill('800')
        page.locator('[name=chatHeight]').press('Tab')
        page.wait_for_function('window.saved.youtubeModSettings.chatHeight===800')
        page.locator('#reset').click()
        page.wait_for_function('window.saved.youtubeModSettings.chatHeight===1024 && window.saved.youtubeModSettings.hideFullscreenChat === true')
        assert not errors, errors
        print('PASS: popup 保存設定の読込、ON/OFF、展開モード、高さ、初期設定への復元')
    finally: browser.close()
