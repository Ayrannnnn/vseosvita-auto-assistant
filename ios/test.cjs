const {chromium,webkit}=require('playwright-core');
const {cases}=require('../tests/questions.browser.cjs');
const assert=require('node:assert/strict');
const path=require('node:path');
(async()=>{
    const b=process.argv.includes('--webkit') ? await webkit.launch() : await chromium.launch({channel:'chrome'});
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
        await popup.click('#solve');
        await popup.waitForSelector('#next:enabled');
        const result=await popup.textContent('output');
        console.log(result);
        assert.equal(result,'B');
        assert.equal(await p.locator('#oB').isChecked(),true);
        const {id}=await p.evaluate(()=>receive({action:'read'}));
        await p.locator('.v-test-questions-title').evaluate(el=>el.textContent='Another question');
        const stale=await p.evaluate(id=>receive({action:'answer',id,raw:'[2]'}),id);
        assert.match(stale.error,/Вопрос изменился/);
        for(const [typeId,type,html,answer] of cases){
            await p.evaluate(({typeId,html})=>{
                const item=document.querySelector('.question-item');
                item.dataset.quest_type=typeId;
                item.innerHTML='<div class="v-test-questions-title">Example</div>'+html;
                item.onclick=({target})=>{
                    const el=target.closest('button,.v-block-answers-cross-block');
                    if(!el)return;
                    el.classList.toggle('selected');
                    if(typeId===13)item.querySelector('.result').appendChild(el);
                };
            },{typeId,html});
            const q=await p.evaluate(()=>receive({action:'read'}));
            assert.ok(q.rule?.includes(type),type);
            const response=await p.evaluate(({id,raw})=>receive({action:'answer',id,raw}),
                {id:q.id,raw:JSON.stringify(answer)});
            assert.ok(response.display && response.applied && !response.unverified,type);
            console.log(type,'OK');
        }
        await p.goto('https://naurok.com.ua/test');
        await p.evaluate(()=>{
            window.browser={runtime:{onMessage:{addListener(fn){window.receive=fn}}}};
            const group=n=>'<div class="tb-question-text">Example '+n+'</div><div class="tb-answers is-multiple"><button class="tb-answer">A</button><button class="tb-answer">B</button></div>';
            document.querySelector('main').innerHTML='<div id="tb-app">'+group(1)+group(2)+'</div><button id="submit">Відповісти</button>';
            document.querySelectorAll('.tb-answer').forEach(el=>el.onclick=()=>el.classList.toggle('selected'));
            window.sent=0;
            document.querySelector('#submit').onclick=()=>sent++;
        });
        for(const file of ['../android/build/assets/reader.js','Web/content.js'])
            await p.addScriptTag({path:path.join(__dirname,file)});
        await popup.evaluate(()=>{
            window.confirm=()=>true;
            window.fetch=async()=>({ok:true,json:async()=>({candidates:[{content:{parts:[{text:'[[1,2],[2]]'}]}}]})});
        });
        await popup.click('#auto');
        await p.waitForFunction(()=>window.sent===1,null,{timeout:10000});
        await popup.click('#solve');
        await popup.waitForSelector('#next:enabled');
        assert.equal(await p.locator('.selected').count(),3);
        assert.equal(await p.evaluate(()=>sent),1);
        console.log('Naurok auto, submit and stop OK');
    } finally {await b.close()}
})();
