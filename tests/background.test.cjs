const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');
const callbacks = {}, created = [], menus = [];
const chrome = {
  runtime: {id:'test',onInstalled:{addListener:f=>callbacks.install=f},onMessage:{addListener:f=>callbacks.message=f}},
  contextMenus: {removeAll:f=>f(),create:(menu,f)=>{menus.push(menu);f()},onClicked:{addListener:f=>callbacks.click=f}},
  tabs: {get:async id=>({id,index:4,windowId:7}),create:async opts=>created.push(opts)}
};
const context = vm.createContext({URL,chrome,console});
vm.runInContext(fs.readFileSync(path.join(__dirname,'../background.js'),'utf8'),context);
const convert = url=>vm.runInContext(`createVideoUrl(${JSON.stringify(url)})`,context);
(async()=>{
  callbacks.install();assert.equal(menus.length,1);
  const url='https://www.youtube.com/watch?v=abcdefghijk&list=WL&index=4&t=42&start_radio=1&playnext=1';
  assert.equal(convert(url),'https://www.youtube.com/watch?v=abcdefghijk&t=42');
  assert.equal(convert('https://www.youtube.com/live/abcdefghijk?list=WL'),'https://www.youtube.com/watch?v=abcdefghijk');
  for(const bad of ['https://evil.example/watch?v=abcdefghijk','https://www.youtube.com/watch?list=WL','https://www.youtube.com/watch?v=x','broken']) assert.equal(convert(bad),null);
  const result=await new Promise(resolve=>{
    assert.equal(callbacks.message({action:'play_Without_List_NewTab_msg',url},{id:'test',frameId:0,url,tab:{id:3}},resolve),true);
  });
  assert.equal(result.ok,true);assert.equal(created.length,1);assert.equal(created[0].active,false);assert.equal(created[0].windowId,7);assert.equal(created[0].index,5);
  callbacks.click({menuItemId:'playWithoutListNewTab',linkUrl:url},{id:3});await new Promise(resolve=>setImmediate(resolve));
  assert.equal(created.length,2);assert.equal(created[1].active,true);
  const reject=await new Promise(resolve=>callbacks.message({action:'play_Without_List_NewTab_msg',url},{id:'test',frameId:1,url,tab:{id:3}},resolve));
  assert.equal(reject.ok,false);assert.equal(created.length,2);
  console.log('PASS: URL検証・加工、メニュー登録、タブ位置、active切替、iframe拒否（Chrome APIスタブ）');
})().catch(e=>{console.error(e);process.exitCode=1});
