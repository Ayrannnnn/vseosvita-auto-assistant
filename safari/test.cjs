// Run with node safari/test.cjs --webkit or node safari/test.cjs --chrome.
// Load the exact installable userscript. Only the extension APIs and quiz sites are fixtures.
const assert = require('node:assert/strict');
const path = require('node:path');
const {chromium, webkit} = require('playwright-core');
const {cases} = require('../tests/questions.browser.cjs');
const script = path.join(__dirname, 'nota.user.js');

function mockUserscripts() {
    const attach = Element.prototype.attachShadow;
    Element.prototype.attachShadow = function(opts) {
        return attach.call(this, {...opts, mode: 'open'});
    };
    window.mock = {store:{}, calls:[], answer:[2], submits:0};
    const toURL = URL.createObjectURL.bind(URL);
    URL.createObjectURL = blob => {
        mock.exported = blob;
        return toURL(blob);
    };
    HTMLAnchorElement.prototype.click = function() {
        if (!this.download) throw Error('Unexpected link');
    };
    window.GM = {
        async getValue(key, fallback) { return mock.store[key] ?? fallback; },
        async setValue(key, value) { mock.store[key] = JSON.parse(JSON.stringify(value)); }
    };
    window.GM_xmlhttpRequest = opts => {
        const url = new URL(opts.url);
        if (url.hostname !== 'generativelanguage.googleapis.com') throw Error('Unexpected request');
        if (opts.headers['x-goog-api-key'] !== 'fixture-only-never-sent') throw Error('Missing key');
        const post = opts.method === 'POST';
        const model = {name:'models/gemini-3.5-flash-lite', supportedGenerationMethods:['generateContent']};
        const body = post ? {candidates:[{content:{parts:[{text:JSON.stringify(mock.answer)}]}}]} : {models:[model]};
        mock.calls.push({method:opts.method, body:post ? JSON.parse(opts.data) : null});
        const send = () => opts.onload({status:200, response:body, responseText:JSON.stringify(body)});
        if (post && mock.hold) mock.release = send;
        else setTimeout(send, 10);
        return {abort:() => opts.onabort?.()};
    };
}

async function load(page, host) {
    await page.goto('https://' + host + '/test/start/offline');
    await page.evaluate(mockUserscripts);
    await page.addScriptTag({path:script});
    await page.tap('#settings');
    await page.fill('#key', 'fixture-only-never-sent');
    assert.equal(await page.isChecked('#persist'), false);
    await page.tap('#check');
    await page.waitForFunction(() => mock.calls.some(c => c.method === 'GET'));
    await page.waitForSelector('#models');
    await page.tap('#save');
    await page.waitForSelector('#key',{state:'hidden'});
    assert.equal(await page.evaluate(() => JSON.stringify(mock.store).includes('fixture-only-never-sent')),false);
    await page.tap('#mini');
    await page.tap('#expand');
    await page.waitForSelector('#solve');
}

async function idle(page) {
    await page.locator('#auto').filter({hasText:/Авто/i}).waitFor();
}

async function vse(page) {
    await load(page,'vseosvita.ua');
    for (const [id,type,html,answer,expected] of cases) {
        await page.evaluate(({id,html,answer}) => {
            mock.answer = answer;
            mock.events = [];
            const main = document.querySelector('main');
            main.innerHTML = '<div class="question-item" data-quest_type="'+id+'"><div class="v-test-questions-title">Question '+id+'</div>'+html+'</div>';
            main.onchange = ({target}) => mock.events.push(target.labels?.[0]?.textContent || target.value);
            main.onclick = ({target}) => {
                const el = target.closest('button,.v-block-answers-cross-block');
                if (!el) return;
                mock.events.push(el.textContent);
                el.classList.toggle('selected');
                if (id===13) main.querySelector('.result').appendChild(el);
            };
        },{id,html,answer});
        await page.tap('#solve');
        await idle(page);
        const events = await page.evaluate(() => mock.events);
        assert.deepEqual(events,expected,type+' '+await page.innerText('#out'));
        const request = await page.evaluate(() => mock.calls.filter(c => c.method==='POST').at(-1).body);
        assert.ok(request.contents[0].parts[0].text.includes('Тип: '+type+'.'),type);
        if (id===1) {
            assert.equal(request.generationConfig.responseMimeType,'application/json');
            assert.equal(request.generationConfig.responseSchema.maxItems,1);
            await page.evaluate(() => document.querySelector('#oB').checked=false);
            await page.tap('#solve');
            await idle(page);
            assert.equal(await page.isChecked('#oB'),true);
            assert.equal(await page.evaluate(() => mock.calls.filter(c=>c.method==='POST').length),1);
            const box = await page.locator('#solve').boundingBox();
            await page.mouse.click(box.x+box.width/2,box.y+box.height/2,{delay:650});
            await idle(page);
            assert.equal(await page.evaluate(() => mock.calls.filter(c=>c.method==='POST').length),2);
        }
        console.log(type, 'OK');
    }
}

async function transfer(page) {
    await page.tap('#settings');
    await page.tap('#export');
    await page.waitForFunction(() => !!mock.exported);
    const text = await page.evaluate(() => mock.exported.text());
    assert.ok(!text.includes('fixture-only-never-sent'));
    const {cache:saved,schemaVersion} = JSON.parse(text);
    assert.equal(schemaVersion,'vseosvita_qa_cache_v2');
    assert.equal(Object.keys(saved).length,cases.length);
    assert.ok(Object.values(saved).every(value=>typeof value==='string'));
    await page.tap('#clear');
    await page.locator('#count').filter({hasText:/\b0\b/}).waitFor();
    await page.setInputFiles('#file',{name:'cache.json',mimeType:'application/json',buffer:Buffer.from(text)});
    await page.locator('#count').filter({hasText:String(cases.length)}).waitFor();
    await page.check('#persist');
    await page.tap('#save');
    await page.waitForSelector('#key',{state:'hidden'});
    assert.ok(await page.evaluate(() => JSON.stringify(mock.store).includes('fixture-only-never-sent')));
    await page.tap('#settings');
    await page.uncheck('#persist');
    await page.tap('#save');
    await page.waitForSelector('#key',{state:'hidden'});
    assert.equal(await page.evaluate(() => JSON.stringify(mock.store).includes('fixture-only-never-sent')),false);
    console.log('Cache transfer and opt-in key storage OK');
}

async function transitions(page) {
    await page.evaluate(() => {
        const main = document.querySelector('main');
        main.onclick = null;
        main.innerHTML = '<span class="v-numbertest-num">1 / 20</span><div class="v-test-timer-new"><svg><text>39:57</text></svg></div><div class="v-test-question"><div class="v-test-questions-title">Decimal test</div><label><input type="radio" name="q">1,5</label><label><input type="radio" name="q">2,5</label></div><button class="v-blue-button-test">Далі</button>';
        main.querySelector('button').onclick = () => mock.submits++;
        mock.answer = {answer:2.5};
        mock.hold = true;
    });
    await page.tap('#solve');
    await page.waitForFunction(() => !!mock.release);
    await page.evaluate(() => {
        document.querySelector('svg text').textContent='39:40';
        const q = document.querySelector('.v-test-question');
        q.replaceWith(q.cloneNode(true));
        mock.release();
        delete mock.release;
    });
    await idle(page);
    assert.equal(await page.isChecked('main label:nth-of-type(2) input'),true);
    await page.tap('#next');
    await idle(page);
    assert.equal(await page.evaluate(() => mock.submits),1);
    await page.evaluate(() => {
        document.querySelector('.v-test-questions-title').textContent='Different test';
        document.querySelector('main :checked').checked=false;
    });
    await page.tap('#solve');
    await page.waitForFunction(() => !!mock.release);
    await page.evaluate(() => {
        document.querySelector('.v-numbertest-num').textContent='2 / 20';
        mock.release();
        mock.hold = false;
        mock.answer = [99];
    });
    await idle(page);
    assert.equal(await page.locator('main :checked').count(),0);
    assert.match(await page.innerText('#out'),/изменил/i);
    await page.tap('#auto');
    await idle(page);
    assert.equal(await page.locator('main :checked').count(),0);
    assert.equal(await page.evaluate(() => mock.submits),1);
    console.log('Timer, re-render, decimal answer, next, stale and invalid answers OK');
}

async function naurok(page) {
    await load(page,'naurok.com.ua');
    await page.evaluate(() => {
        const group = n => '<div class="tb-question-text">Group '+n+'</div><div class="tb-answers is-multiple"><button class="tb-answer">A</button><button class="tb-answer">B</button></div>';
        document.querySelector('main').innerHTML='<div id="tb-app">'+group(1)+group(2)+'</div><button id="submit">Відповісти</button>';
        document.querySelectorAll('.tb-answer').forEach(el => el.onclick=()=>el.classList.toggle('selected'));
        document.querySelector('#submit').onclick=()=>mock.submits++;
        mock.answer = [[1,2],[2]];
    });
    await page.tap('#auto');
    await page.waitForFunction(() => mock.submits===1);
    await page.tap('#auto');
    await idle(page);
    const prompt = await page.evaluate(() => mock.calls.find(c=>c.method==='POST').body.contents[0].parts[0].text);
    assert.ok(prompt.includes('Group 1') && prompt.includes('Group 2'));
    assert.deepEqual(await page.locator('.selected').allTextContents(),['A','B','B']);
    assert.equal(await page.evaluate(() => mock.submits),1);
    console.log('Naurok groups, auto, Відповісти and stop OK');
}

async function sequence(page) {
    await load(page,'www.vseosvita.ua');
    await page.evaluate(() => {
        const dialog = document.createElement('dialog');
        document.body.append(dialog);
        dialog.showModal();
    });
    await page.tap('#mini');
    await page.tap('#expand');
    await page.evaluate(() => {
        document.querySelector('dialog').close();
        const main = document.querySelector('main');
        const canvas = document.createElement('canvas');
        canvas.width = canvas.height = 80;
        canvas.getContext('2d').fillRect(5,5,40,40);
        const frame = n => {
            main.innerHTML = '<div class="question-item" data-quest_type="1"><div class="v-test-questions-title">Question '+n+'</div><img src="'+canvas.toDataURL()+'"><label><input type="radio" name="opt">A</label><label><input type="radio" name="opt">B</label></div><button class="v-blue-button-test">Далі</button>';
            main.querySelector('button').onclick = () => {
                if (!main.querySelectorAll('input')[1].checked) return;
                mock.submits++;
                if (n===2) mock.hold = true;
                frame(n+1);
            };
        };
        frame(1);
    });
    await page.tap('#auto');
    await page.waitForFunction(()=>!!mock.release);
    assert.equal(await page.evaluate(()=>mock.submits),2);
    assert.equal(await page.evaluate(()=>mock.calls.find(c=>c.method==='POST').body.contents[0].parts[1].inlineData.mimeType),'image/png');
    await page.tap('#auto');
    await idle(page);
    await page.evaluate(()=>mock.release());
    await page.waitForTimeout(200);
    assert.equal(await page.locator('main :checked').count(),0);
    assert.equal(await page.evaluate(()=>mock.submits),2);
    console.log('Modal, image attachment, consecutive auto and in-flight stop OK');
}

async function demo(page) {
    await page.goto('https://vseosvita.ua/test');
    await page.evaluate(mockUserscripts);
    await page.addScriptTag({path:script});
    await page.tap('#settings');
    const shot = async name => {
        if (process.argv.includes('--screenshots'))
            await page.locator('#nota-safari-panel').screenshot({path:path.join(__dirname,name+'.png')});
    };
    await shot('settings');
    await page.tap('#demo');
    await shot('demo');
    await page.tap('#auto');
    await page.locator('#out').filter({hasText:/3 из 3/i}).waitFor({timeout:20000});
    assert.equal(await page.evaluate(() => mock.calls.length),0);
    console.log('Offline demo without a key OK');
}

async function main() {
    const browser = process.argv.includes('--webkit') ? await webkit.launch() : await chromium.launch({channel:'chrome'});
    const page = await browser.newPage({viewport:{width:390,height:844},isMobile:true,hasTouch:true});
    try {
        const errors = [];
        page.setDefaultTimeout(10000);
        page.on('pageerror',err => errors.push(err.message));
        page.on('dialog',dialog => dialog.accept());
        await page.route('**/*', r => r.request().isNavigationRequest()
            ? r.fulfill({contentType:'text/html',body:'<meta name="viewport" content="width=device-width"><main></main>'}) : r.abort());
        await vse(page);
        await transfer(page);
        await transitions(page);
        await naurok(page);
        await sequence(page);
        await demo(page);
        assert.deepEqual(errors,[]);
    } catch (error) {
        console.error(await page.locator('#out').allTextContents());
        throw error;
    } finally {
        await browser.close();
    }
}
main().catch(err=>{console.error(err);process.exitCode=1});
