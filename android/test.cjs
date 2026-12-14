const {cases}=require('../tests/questions.browser.cjs');
const {chromium}=require('playwright-core');
const assert=require('node:assert/strict');
const path=require('node:path');

async function main(){
    const b=await chromium.launch({channel:'chrome'});
    try{
        const page=await b.newPage({viewport:{width:393,height:672},isMobile:true,hasTouch:true});
        await page.route('**/*',r=>r.fulfill({contentType:'text/html',body:'<meta name="viewport" content="width=device-width"><main></main>'}));
        async function load(host){
            await page.goto('https://'+host+'/test');
            await page.addScriptTag({path:path.join(__dirname,'build/assets/reader.js')});
        }
        async function run(method,values){
            const id=await page.evaluate(([op,raw])=>notaMobile.start(op,raw,true),[method,JSON.stringify(values)]);
            const result=await page.waitForFunction(i=>notaMobile.poll(i),id,{timeout:5000});
            const data=await result.jsonValue();
            assert.ok(!data.error, data.error);
            return data;
        }
        await load('vseosvita.ua');
        for(const [id,type,html,answer,expected] of cases){
            await page.evaluate(({id,html})=>{
                window.events=[];
                const m=document.querySelector('main');
                m.innerHTML='<div class="question-item" data-quest_type="'+id+'"><div class="v-test-questions-title">Question '+id+'</div>'+html+'</div>';
                m.onchange=({target})=>events.push(target.labels?.[0]?.textContent || target.value);
                m.onclick=({target})=>{
                    const el=target.closest('button,.v-block-answers-cross-block');
                    if(!el)return;
                    events.push(el.textContent);
                    el.classList.toggle('selected');
                    if(id===13)m.querySelector('.result').appendChild(el);
                };
            },{id,html});
            const question=await run('read');
            assert.ok(question.rule.includes(type),type);
            const applied=await run('answer',answer);
            assert.ok(applied.applied,type);
            assert.deepEqual(await page.evaluate(()=>events),expected);
            console.log(type,'OK');
        }
        await load('naurok.com.ua');
        await page.evaluate(()=>{
            const group=n=>'<div class="tb-question-text">Question '+n+'</div><div class="tb-answers is-multiple"><button class="tb-answer">A</button><button class="tb-answer">B</button></div>';
            document.querySelector('main').innerHTML='<div id="tb-app">'+group(1)+group(2)+'</div><button id="submit">Відповісти</button>';
            document.querySelectorAll('.tb-answer').forEach(el=>el.onclick=()=>el.classList.toggle('selected'));
            window.sent=0;
            document.querySelector('#submit').onclick=()=>sent++;
        });
        assert.ok((await run('read')).text.includes('Question 2'));
        assert.ok((await run('answer',[[1,2],[2]])).applied);
        assert.ok((await run('submit')).sent);
        assert.equal(await page.evaluate(()=>sent),1);
        console.log('Naurok groups and submit OK');
    }finally{await b.close();}
}
main().catch(e=>{console.error(e);process.exitCode=1});
