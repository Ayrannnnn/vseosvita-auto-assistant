const {chromium}=require('playwright-core');
const {cases}=require('../tests/questions.browser.cjs');
const assert=require('node:assert/strict');
const path=require('node:path');
(async()=>{
    const b=await chromium.launch({channel:'chrome'});
    try {
        const p=await b.newPage();
        await p.route('**/*',r=>r.fulfill({contentType:'text/html',body:'<main></main>'}));
        await p.goto('https://vseosvita.ua/test');
        await p.evaluate(html=>{
            document.querySelector('main').innerHTML='<div class="question-item" data-quest_type="1"><div class="v-test-questions-title">Example</div>'+html+'</div>';
            window.browser={runtime:{onMessage:{addListener(fn){window.receive=fn}}}};
        },cases[0][2]);
        for(const file of ['../android/build/assets/reader.js','Web/content.js'])
            await p.addScriptTag({path:path.join(__dirname,file)});
        const popup=await b.newPage();
        await popup.exposeFunction('send',msg=>p.evaluate(m=>receive(m),msg));
        await popup.addInitScript(()=>{
            window.browser={tabs:{query:async()=>[{id:1}],sendMessage:(_,msg)=>send(msg)}};
            window.fetch=async(url,options)=>{
                if(!options.body.includes('Example')) throw Error('missing question');
                return {ok:true,json:async()=>({candidates:[{content:{parts:[{text:'[2]'}]}}]})};
            };
        });
        await popup.goto(require('url').pathToFileURL(path.join(__dirname,'Web/popup.html')).href);
        await popup.fill('input[type=password]','mock');
        await popup.click('button');
        await popup.waitForSelector('button:enabled');
        const result=await popup.textContent('output');
        console.log(result);
        assert.equal(result,'B');
        await popup.check('input[type=checkbox]');
        await popup.click('button');
        await popup.waitForSelector('button:enabled');
        assert.equal(await popup.textContent('output'),'[2]');
        assert.equal(await p.locator(':checked').count(),0);
        const {id}=await p.evaluate(()=>receive({action:'read'}));
        await p.locator('.v-test-questions-title').evaluate(el=>el.textContent='Another question');
        const stale=await p.evaluate(id=>receive({action:'answer',id,raw:'[2]'}),id);
        assert.match(stale.error,/Вопрос изменился/);
    } finally {await b.close()}
})();
