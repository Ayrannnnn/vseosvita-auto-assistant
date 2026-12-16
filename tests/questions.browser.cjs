const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const { chromium, firefox } = require('playwright-core');

const script = fs.readFileSync(path.resolve(__dirname, '../gemini-quiz-assistant.user.js'), 'utf8')
    .replace('setInterval(ensureHUD, 700);', 'window.nota = {captureQuestionData, uiById, decodePlan, applyPlan, findNextButton};');

const radio = (type, label) => `<div class="v-test-questions-radio-block"><input type="${type}" id="o${label}" name="opt"><label for="o${label}">${label}</label></div>`;
const dropdown = (a,b) => `<select><option value="">?</option><option>${a}</option><option>${b}</option></select>`;
const cases = [
    [1, 'single', radio('radio','A') + radio('radio','B'), [2], ['B']],
    [2, 'multiple', ['A','B','C'].map(c=>radio('checkbox',c)).join(''), [1,3], ['A','C']],
    [3, 'text', '<input type="text">', ['1,25'], ['1,25']],
    [4, 'matching', ['1','А','2','Б'].map(key=>`<div class="v-block-answers-cross-block"><i class="v-block-answers-table-numb">${key}</i> item</div>`).join(''), [2,1], ['1 item','Б item','2 item','А item']],
    [5, 'multiText', '<input type="text"><input type="number">', ['a,b','-3'], ['a,b','-3']],
    [6, 'gaps', '<span class="vr-fill-the-gap"><input></span> і <span class="vr-fill-the-gap"><input></span>', ['вода','сіль'], ['вода','сіль']],
    [7, 'dropdown', dropdown('cats','dogs') + dropdown('red','green'), [2,1], ['dogs','red']],
    [8, 'ordering', ['C','A','B'].map(x=>`<div class="v-test-questions-select-block">${x}<select class="vr-queue-select"><option>?</option><option>1</option><option>2</option><option>3</option></select></div>`).join(''), [2,3,1], ['3','1','2']],
    [12, 'boolean', '<button class="item-true-false">Правда</button><button class="item-true-false">Неправда</button>', [2], ['Неправда']],
    [13, 'words', '<div class="word-queue-test_question_sentence-row">' + ['C','A','B'].map(w=>`<button class="word-queue-test_question_sentence-item">${w}</button>`).join('') + '</div><div class="result"></div>', [2,3,1], ['A','B','C']],
    [16, 'range', '<input type="range" min="-3" max="3" step="0.5">', [-1.5], ['-1.5']],
    [17, 'connector', ['A','B','C','D'].map((c,i)=>`<button class="match-quest_card ${i%2?'desc':'title'}">${c}</button>`).join(''), [2,1], ['A','D','C','B']],
    [18, 'free', '<textarea></textarea>', ['Речення, два.\nДругий рядок!'], ['Речення, два.\nДругий рядок!']]
];

async function setup(browser, host, cacheEnabled = false) {
    const page = await browser.newPage();
    page.setDefaultTimeout(5000);
    page.on('pageerror', e => { console.error(e); process.exitCode = 1; });
    await page.route('**/*', route => route.request().isNavigationRequest()
        ? route.fulfill({contentType:'text/html',body:'<input id="outside" value="keep"><main></main>'}) : route.abort());
    await page.goto('https://' + host + '/test');
    await page.evaluate(useCache => {
        window.calls = [];
        window.cache = {};
        window.GM_getValue = (key,d) => ({ GEMINI_API_KEY:'fixture-key-never-sent-anywhere', SMART_DELAY_ENABLED:false, LOCAL_CACHE_ENABLED:useCache, ANSWER_CACHE_V10:cache, AUTO_ADVANCE_NEXT:false })[key] ?? d;
        window.GM_xmlhttpRequest = opts => {
            const body = JSON.parse(opts.data);
            calls.push(body.contents[0].parts[0].text);
            window.config = body.generationConfig;
            const responseText = JSON.stringify(window.reply ?? {candidates:[{content:{parts:[{text:JSON.stringify(window.answer)}]}}]});
            setTimeout(() => opts.onload({status:200,responseText}), window.latency || 30);
        };
    },cacheEnabled);
    await page.addScriptTag({content:script});
    return page;
}

async function vse(page) {
    for (const [id,type,html,answer,expected] of cases) {
        if (process.env.NOTA_PREVIEWS) {
            const source = fs.readFileSync(path.join(process.env.NOTA_PREVIEWS, id+'.html'),'utf8');
            const parsed = await page.evaluate(source => {
                const dom = new DOMParser().parseFromString(source,'text/html');
                const preview = dom.querySelector('.vr-quest');
                preview.querySelectorAll('script,style,iframe,object').forEach(el => el.remove());
                document.querySelector('main').replaceChildren(preview);
                const q = nota.captureQuestionData();
                return [q?.qType, !!q?.questionText, !!q?.plan.preview];
            },source);
            assert.deepEqual(parsed,[type,true,true], 'public preview ' + id);
        }
        await page.evaluate(({id,html,answer}) => {
            window.answer = answer;
            window.events = [];
            const root = document.querySelector('main');
            root.innerHTML = `<div hidden><div class="v-test-questions-title">Hidden</div></div><div class="question-item" data-quest_type="${id}"><div class="v-test-questions-title">Завдання ${id}</div>${html}</div>`;
            root.onclick = ({target}) => {
                const el = target.closest('button,.v-block-answers-cross-block');
                if (!el) return;
                events.push(el.textContent);
                el.classList.toggle('selected');
                if (id === 13) root.querySelector('.result').appendChild(el);
            };
            root.onchange = ({target}) => events.push(target.labels?.[0]?.textContent || target.value);
        },{id,html,answer});
        await page.keyboard.press('Alt+q');
        await page.waitForTimeout([4,17,13].includes(id) ? 720 : 410);
        const state = await page.evaluate(() => [events,calls.at(-1),document.querySelector('#outside').value,nota.uiById('gemini-out').innerText]);
        assert.deepEqual(state[0],expected, type + ' ' + JSON.stringify(state));
        assert.ok(state[1].includes('Тип: '+type+'.'));
        if (id === 7) assert.ok(state[1].includes('green'));
        assert.equal(state[2],'keep');
        console.log(type,'OK');
    }
}

async function naurok(page) {
    if (process.env.NOTA_PREVIEWS) {
        const html = fs.readFileSync(path.join(process.env.NOTA_PREVIEWS,'naurok.html'),'utf8');
        assert.deepEqual(await page.evaluate(html => {
            const article = new DOMParser().parseFromString(html,'text/html').querySelector('article');
            document.querySelector('main').replaceChildren(article);
            const q = nota.captureQuestionData();
            return [q.qType,q.plan.preview,q.plan.nodes.length > 1];
        },html),['multiple',true,true]);
    }
    await page.evaluate(() => {
        const part = (title,multiple) => `<div class="tb-question"><div class="tb-question-text">${title}</div>
            <div class="tb-answers ${multiple?'is-multiple':''}">${['A','B','C'].map(key=>`<button class="tb-answer" aria-pressed="false"><span class="tb-answer-key">${key}</span><span class="tb-rich">${title}${key}</span></button>`).join('')}</div></div>`;
        const main = document.querySelector('main');
        main.innerHTML = '<div id="tb-app" data-mode="play"><div class="tb-game"><div hidden>'+part('Hidden',false)+'</div>'+part('One',false)+part('Two',true)+'</div></div><button hidden>Відповісти</button><button class="tb-btn is-primary">Підказка</button>';
        window.answer = [[2],[1,3]];
        window.events = [];
        main.onclick = ({target}) => {
            const el = target.closest('button');
            events.push(el.innerText);
            el.setAttribute('aria-pressed','true');
        };
    });
    await page.keyboard.press('Alt+q');
    await page.waitForTimeout(700);
    const r = await page.evaluate(()=>[events,calls[0]]);
    assert.deepEqual(r[0],['BOneB','ATwoA','CTwoC']);
    assert.ok(!r[1].includes('Hidden') && r[1].includes('OneA') && r[1].includes('TwoC'));
    await page.evaluate(() => {
        nota.uiById('gemini-next-btn').click();
        setTimeout(()=>document.querySelector('main').insertAdjacentHTML('beforeend','<button><span>Відповісти</span> (3)</button>'),250);
    });
    await page.waitForTimeout(800);
    assert.deepEqual(await page.evaluate(()=>events.slice(3)),['Відповісти (3)']);
    console.log('Naurok mixed groups + delayed submit OK');
}

async function responseFormats(page, naurok) {
    async function ask(index, text, finishReason='STOP', thought=false) {
        await page.evaluate(({index,text,finishReason,thought,naurok}) => {
            const main = document.querySelector('main');
            const labels = ['1,5','2,5','4'];
            const title = 'Test '+index;
            main.innerHTML = naurok
                ? '<div id="tb-app"><div class="tb-question-text">'+title+'</div><div class="tb-answers">'+labels.map((s,i)=>
                    '<button class="tb-answer"><span class="tb-answer-key">'+'ABC'[i]+'</span><span class="tb-rich">'+s+'</span></button>').join('')+'</div></div>'
                : '<div class="question-item" data-quest_type="1"><div class="v-test-questions-title">'+title+'</div>'+labels.map(s=>'<label><input type="radio" name="opt">'+s+'</label>').join('')+'</div>';
            main.onclick = e=>e.target.closest('.tb-answer')?.classList.add('selected');
            window.reply = {candidates:[{finishReason,content:{parts:[{text,thought}]}}]};
            nota.uiById('gemini-out').innerText = 'wait';
        },{index,text,finishReason,thought,naurok});
        await page.keyboard.press('Alt+q');
        await page.waitForFunction(()=>!/^wait|Поиск ответа/.test(nota.uiById('gemini-out').innerText));
        await page.waitForTimeout(160);
        return page.evaluate(()=>({
            selected:[...document.querySelectorAll('main .tb-answer,main input')].map((el,i)=>el.matches('.selected,:checked')?i+1:0).filter(Boolean),
            output:nota.uiById('gemini-out').innerText,
            config:window.config
        }));
    }
    for (const value of ['["2"]','{"answer":2}','["2,5"]','[[2]]','Ответ: [2]',...(naurok?['B','["B) 2,5"]']:[])]) {
        const result = await ask(value,value);
        assert.deepEqual(result.selected,[2],value+' => '+result.output);
        assert.equal(result.config.responseMimeType,'application/json');
        assert.equal(result.config.responseSchema.items.type,'INTEGER');
        assert.equal(result.config.responseSchema.maxItems,1);
    }
    for (const [value,finish,thought,pattern] of [
        ['[1,2]','STOP',false,/вручную/i],
        ['[7]','STOP',false,/вручную/i],
        ['[2]','MAX_TOKENS',false,/лимит|оборвал/i],
        ['[2]','STOP',true,/пуст|нет ответа|не вернул/i],
        ['','SAFETY',false,/заблок|огранич/i]
    ]) {
        const result = await ask('Invalid '+value+finish,value,finish,thought);
        assert.deepEqual(result.selected,[]);
        assert.match(result.output,pattern);
    }
    console.log(naurok?'Naurok':'Vseosvita','alternative formats, invalid and incomplete replies OK');
    await page.close();
}

async function groupedCache(page) {
    await page.evaluate(()=>{
        const group = (n,mode) => '<div class="tb-question-text">Q'+n+'</div><div class="tb-answers '+mode+'"><button class="tb-answer">Red</button><button class="tb-answer">Blue</button></div>';
        const main = document.querySelector('main');
        main.innerHTML = '<div id="tb-app">'+group(1,'')+group(2,'is-multiple')+'</div><button>Відповісти</button>';
        window.sent = 0;
        main.onclick = e => e.target.matches('.tb-answer') ? e.target.classList.toggle('selected') : sent++;
        cache[nota.captureQuestionData().signature] = '[99]';
        window.answer = {answers:['2',['A','B']]};
    });
    await page.keyboard.press('Alt+q');
    await page.waitForFunction(()=>document.querySelectorAll('.selected').length===3);
    assert.deepEqual(await page.evaluate(()=>Object.values(cache)),['[[2],[1,2]]']);
    assert.deepEqual(await page.evaluate(()=>[config.responseSchema.items.type,config.responseSchema.maxItems]),['ARRAY',2]);
    await page.waitForTimeout(200);
    await page.evaluate(()=>{
        document.querySelectorAll('.selected').forEach(el=>el.classList.remove('selected'));
        window.answer = [[99]];
    });
    await page.keyboard.press('Alt+q');
    await page.waitForFunction(()=>document.querySelectorAll('.selected').length===3);
    assert.equal(await page.evaluate(()=>calls.length),1);
    await page.waitForTimeout(200);
    await page.evaluate(()=>{
        document.querySelectorAll('.selected').forEach(el=>el.classList.remove('selected'));
        document.querySelector('.tb-question-text').textContent = 'New question';
        window.answer = [[2]];
        nota.uiById('gemini-opt-advance').click();
        nota.uiById('gemini-opt-autopilot').click();
    });
    await page.waitForFunction(()=>nota.uiById('gemini-out').innerText.includes('вручную'));
    assert.deepEqual(await page.evaluate(()=>[document.querySelectorAll('.selected').length, sent,
        nota.uiById('gemini-opt-autopilot').checked, Object.keys(cache).length]),[0,0,false,1]);
    console.log('Naurok groups, stale cache recovery and autopilot stop OK');
    await page.close();
}

async function guardrails(page) {
    const result = await page.evaluate(async () => {
        const main = document.querySelector('main');
        const fails = [];
        for (const [id,markup,bad] of [
            [5,'<input><input>',['one']],
            [7,'<select><option>A</option></select>',[2]],
            [8,'<select></select><select></select>',[1,1]],
            [16,'<input type="range" min="0" max="5" step="1">',[5.5]],
            [3,'<input type="number">',['abc']]
        ]) {
            main.innerHTML = '<div class="question-item" data-quest_type="'+id+'"><div class="v-test-questions-title">Question</div>'+markup+'</div>';
            const {plan} = nota.captureQuestionData();
            const before = plan.nodes.map(el => el.value);
            let applied = false;
            try {
                const solution = nota.decodePlan(JSON.stringify(bad),plan);
                applied = await nota.applyPlan(plan,solution.values);
            } catch (error) {
                assertInvalid(error);
            }
            if (applied || plan.nodes.some((el,i)=>el.value!==before[i])) fails.push(id);
        }
        return fails;
        function assertInvalid(error) {
            if (!error.message.includes('Неполный')) throw error;
        }
    });
    assert.deepEqual(result,[]);
    console.log('5 invalid responses rejected OK');
    assert.ok(await page.evaluate(async () => {
        const main = document.querySelector('main');
        main.innerHTML = '<div data-quest_type="16"><div class="v-test-questions-title">Шкала</div><button role="slider" aria-valuenow="0" aria-valuemin="-5" aria-valuemax="5"></button></div>';
        const slider = main.querySelector('button');
        slider.onkeydown = e => slider.setAttribute('aria-valuenow',Number(slider.getAttribute('aria-valuenow')) + (e.key === 'ArrowLeft' ? -1 : 1));
        const {plan} = nota.captureQuestionData();
        return await nota.applyPlan(plan,[-3]) && slider.getAttribute('aria-valuenow') === '-3';
    }));
    console.log('ARIA slider OK');
}

async function changedQuestion(page) {
    await page.evaluate(() => {
        const main = document.querySelector('main');
        main.innerHTML = '<div class="question-item"><div class="v-test-questions-title">First</div><input type="text"></div><button>Далі</button>';
        window.sent = 0;
        main.querySelector('button').onclick = () => sent++;
        window.answer = ['old'];
        window.latency = 250;
        nota.uiById('gemini-opt-advance').click();
    });
    await page.keyboard.press('Alt+q');
    await page.waitForFunction(()=>calls.length===1);
    await page.evaluate(()=>document.querySelector('.v-test-questions-title').innerText='Second');
    await page.waitForTimeout(450);
    assert.equal(await page.locator('main input').inputValue(),'');
    await page.keyboard.press('Alt+q');
    await page.waitForFunction(()=>document.querySelector('main input').value==='old');
    await page.locator('main input').fill('manual edit');
    await page.waitForTimeout(1400);
    assert.equal(await page.evaluate(()=>sent),0);
    console.log('Changed question and edited answer not submitted OK');
}

async function sequence(page) {
    await page.evaluate(() => {
        window.sent = [];
        const main = document.querySelector('main');
        const questions = [
            ['<input type="text">', ['Київ'],3],
            ['<select><option value="">?</option><option>one</option><option>two</option></select>',[2],7],
            ['<input type="range" min="-5" max="10">',[6],16]
        ];
        function render(i) {
            if (!questions[i]) { main.innerHTML = 'Тест завершено'; return; }
            const [html, data, type] = questions[i];
            window.answer = data;
            main.innerHTML = '<div class="question-item" data-quest_type="'+type+'"><div class="v-test-questions-title">Питання '+i+'</div>'+html+'</div><button class="v-blue-button-test">Далі</button>';
            main.querySelector('button').onclick = () => {
                sent.push(main.querySelector('input,select').value);
                render(i+1);
            };
        }
        render(0);
        nota.uiById('gemini-opt-advance').click();
        nota.uiById('gemini-opt-autopilot').click();
    });
    await page.waitForFunction(()=>sent.length===3,null,{timeout:12000});
    assert.deepEqual(await page.evaluate(()=>sent),['Київ','two','6']);
    console.log('3-question automatic sequence OK');
}

async function delayedSubmit(page) {
    await page.evaluate(() => {
        const main = document.querySelector('main');
        main.innerHTML = '<div id="tb-app"><div class="tb-game"><span class="tb-chip">Кілька правильних відповідей</span><div class="tb-question-text">Choose</div><div class="tb-answers"><button class="tb-answer">One</button><button class="tb-answer">Two</button><button class="tb-answer">Three</button></div></div></div><button disabled id="confirm" aria-label="Відповісти"></button>';
        window.sent = [];
        window.answer = [1,3];
        const confirm = main.querySelector('#confirm');
        main.querySelectorAll('.tb-answer').forEach(el => el.onclick = () => {
            el.classList.toggle('is-selected');
            setTimeout(() => confirm.disabled = false, 1350);
        });
        confirm.onclick = () => sent.push([...main.querySelectorAll('.is-selected')].map(el=>el.textContent));
        nota.uiById('gemini-opt-advance').click();
    });
    await page.keyboard.press('Alt+q');
    await page.waitForFunction(()=>sent.length);
    assert.deepEqual(await page.evaluate(()=>sent),[['One','Three']]);
    console.log('Naurok external multiple hint + asynchronous enable OK');
}

module.exports = {cases};
if (require.main === module) (async()=>{
    const browser = process.argv[2] === 'firefox' ? await firefox.launch() : await chromium.launch({channel:'chrome'});
    try {
        await responseFormats(await setup(browser,'naurok.com.ua'),true);
        await responseFormats(await setup(browser,'vseosvita.ua'),false);
        await groupedCache(await setup(browser,'naurok.ua',true));
        const first = await setup(browser,'vseosvita.ua');
        await vse(first);
        await guardrails(first);
        await first.close();
        await naurok(await setup(browser,'naurok.com.ua'));
        await delayedSubmit(await setup(browser,'naurok.ua'));
        await changedQuestion(await setup(browser,'vseosvita.ua'));
        await sequence(await setup(browser,'vseosvita.ua'));
    } finally { await browser.close(); }
})().catch(e=>{console.error(e);process.exitCode=1});
