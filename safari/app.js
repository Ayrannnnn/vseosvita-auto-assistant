// Build with node safari/build.cjs. All site data stays separate from the panel.
(async () => {
'use strict';
const supported = host => /(^|\.)(vseosvita\.ua|naurok\.(ua|com\.ua))$/i.test(host);
if (top !== self || !supported(location.hostname) || document.getElementById('nota-safari-panel')) return;

const nativeRequest = typeof GM_xmlhttpRequest === 'function' ? GM_xmlhttpRequest : null;
function loadImage(details) {
    const url = new URL(details.url, location.href);
    if (!nativeRequest || url.protocol !== 'https:' || !supported(url.hostname)) {
        // External images must be readable by the browser without cross-origin credentials.
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 6500);
        fetch(url.href, {credentials:'omit', signal:controller.signal}).then(async response => {
            if (!response.ok || !response.headers.get('content-type')?.startsWith('image/')) throw Error();
            const text = details.responseType === 'text';
            const data = text ? await response.text() : await response.arrayBuffer();
            details.onload({status:200, response:data, responseText:text ? data : ''});
        }).catch(details.onerror).finally(() => clearTimeout(timer));
        return;
    }
    nativeRequest({...details, url:url.href, onabort:details.onerror});
}

function makeReader(document, GM_xmlhttpRequest) {
    const uiById=()=>null, isInsideUi=()=>false, savedSelectedText="", detectedQuizTopic="", showToast=()=>{};
    let isAdvancing=false;
    /* MOBILE_READER */
    return {
        read: prepare,
        answer,
        position: questionPosition,
        next: active => advanceWhenReady(active),
        submit: async active => {
            const ready = () => active() && sameQuestion(readCurrentQuestion()) &&
                (!question.plan || question.plan.confirmed?.());
            // Cached answers can finish before the previous click's debounce expires.
            while (isAdvancing && ready()) await new Promise(resolve=>setTimeout(resolve,75));
            return !!ready() && advanceWhenReady(ready);
        },
        changed() {
            const current = readCurrentQuestion();
            return !!current?.signature && !sameQuestion(current);
        },
        async sample(raw, fill) {
            const {plan} = captureVse();
            const decoded = decodeMobileAnswer(raw,plan);
            const applied = fill && await applyPlan(plan,decoded.values);
            return {display:decoded.display,applied};
        }
    };
}

const reader = makeReader(document, loadImage);
const host = document.createElement('div');
host.id = 'nota-safari-panel';
const root = host.attachShadow({mode:'closed'});
root.innerHTML = /* NOTA_PANEL */;
const $ = id => root.getElementById(id);
const panel = root.querySelector('section');
const naurok = location.hostname.includes('naurok.');
const sampleReader = makeReader($('practice'), loadImage);
const defaults = {fill:true, advance:false, remember:true, delay:false, deep:false, persist:false};
const fields = Object.keys(defaults);
let config = {...defaults, key:'', model:''};
let cache = new Map(), current = null, sampleIndex = -1, lastAnswer = '', skip = null;
let knownModels = [], checkedKey = '';
const sleep = ms => new Promise(resolve => setTimeout(resolve,ms));
const errorText = error => error?.message || 'Не удалось выполнить запрос';
const show = (text, error=false) => {
    $('out').textContent = text;
    $('out').classList.toggle('error',error);
    $('out').scrollTop = 0;
};
const note = text => { $('note').textContent = text; };
const updateCount = () => { $('count').textContent = 'Кэш · '+cache.size+' из 300'; };
const modelName = /^gemini-[a-z0-9.-]+$/i;
const storage = 'nota.settings.v1', cacheKey = 'nota.answers.v2';
function parseCache(obj) {
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) throw Error('Нужен файл кэша Nota');
    return new Map(Object.entries(obj).filter(([k,v]) => k.length && k.length < 100000 &&
        typeof v === 'string' && v.length < 32000).slice(-300));
}
try {
    const saved = await GM.getValue(storage,{});
    for (const key of fields) if (typeof saved[key] === 'boolean') config[key] = saved[key];
    if (saved.persist && typeof saved.key === 'string') config.key = saved.key;
    if (modelName.test(saved.model)) config.model = saved.model;
    cache = parseCache(await GM.getValue(cacheKey,{}));
} catch { show('Хранилище Userscripts недоступно',true); }
async function saveCache(updated) {
    const limited = parseCache(Object.fromEntries(updated));
    await GM.setValue(cacheKey,Object.fromEntries(limited));
    cache = limited;
    updateCount();
}

// Remount in the active top layer; keep controls above Safari's keyboard and safe area.
function position() {
    const viewport = window.visualViewport;
    const dy = viewport ? Math.max(0,innerHeight-viewport.offsetTop-viewport.height) : 0;
    host.style.setProperty('bottom','calc('+dy+'px + max(6px,env(safe-area-inset-bottom)))','important');
    host.style.setProperty('--max',Math.max(120,(viewport?.height || innerHeight)-48)+'px');
}
host.style.cssText = 'all:initial!important;position:fixed!important;display:block!important;right:8px!important;z-index:2147483647!important;max-width:calc(100vw - 16px)!important;';
function mount() {
    const target = document.fullscreenElement || document.webkitFullscreenElement ||
        document.querySelector('dialog[open]') || document.body || document.documentElement;
    if (host.parentNode !== target) target.append(host);
    position();
}
function compact(value) {
    panel.hidden = value;
    $('expand').hidden = !value;
    host.style.setProperty('width',value?'auto':'min(440px,calc(100vw - 16px))','important');
}
for (const event of ['fullscreenchange','webkitfullscreenchange']) document.addEventListener(event,mount);
window.visualViewport?.addEventListener('resize',position);
window.visualViewport?.addEventListener('scroll',position);
window.addEventListener('resize',position);
const observer = new MutationObserver(records => {
    if (!host.isConnected || records.some(r=>r.target.localName==='dialog' ||
        [...r.addedNodes].some(n=>n.nodeName==='DIALOG'))) mount();
});
observer.observe(document.documentElement,{childList:true,subtree:true,attributes:true,attributeFilter:['open']});
$('mini').onclick = () => compact(true);
$('next').textContent = naurok ? 'Відповісти' : 'Далее';
compact(false);
mount();

function google(key, endpoint, body, signal) {
    if (!key) throw Error('Введите ключ Gemini');
    if (!nativeRequest) throw Error('Обновите Userscripts и установите Nota заново');
    return new Promise((resolve,reject)=>{
        let request;
        const abort = () => { reject(Error('Остановлено')); request?.abort?.(); };
        const fail = () => reject(Error('Проверьте сеть и разрешения Userscripts'));
        const timeout = () => reject(Error('Gemini не ответил вовремя'));
        if (signal?.aborted) return abort();
        signal?.addEventListener('abort',abort,{once:true});
        const timer = setTimeout(()=>{ timeout(); request?.abort?.(); },65000);
        function cleanup() {
            clearTimeout(timer);
            signal?.removeEventListener('abort',abort);
        }
        try {
            request = nativeRequest({
                method:body?'POST':'GET',
                url:'https://generativelanguage.googleapis.com/v1beta/models'+endpoint,
                headers:{'x-goog-api-key':key,'Content-Type':'application/json'},
                ...(body ? {data:JSON.stringify(body)} : {}),
                responseType:'text', timeout:60000,
                onerror:()=>{cleanup();fail();}, ontimeout:()=>{cleanup();timeout();},
                onabort:()=>{cleanup();reject(Error('Остановлено'));},
                onload:res=>{
                    cleanup();
                    const status = res.status;
                    if (status !== 200) {
                        const reason = {400:'Проверьте ключ и формат запроса',401:'Проверьте ключ',
                            403:'Нет доступа к модели',404:'Модель недоступна',429:'Лимит Gemini исчерпан',
                            503:'Модель перегружена'}[status] || 'Запрос не выполнен';
                        reject(Object.assign(Error(reason+' · Gemini '+status),{status}));
                        return;
                    }
                    try { resolve(JSON.parse(res.responseText || res.response)); }
                    catch { reject(Error('Не удалось прочитать ответ Gemini')); }
                }
            });
        } catch { cleanup(); fail(); }
    });
}
async function models(key,signal,force=false) {
    if (!force && key === checkedKey && knownModels.length) return knownModels;
    const response = await google(key,'?pageSize=100',null,signal);
    const rank = n => (n.includes('lite')?0:n.includes('flash')?2:5) + Number(n.includes('preview'));
    const names = (response.models || []).filter(m=>m.supportedGenerationMethods?.includes('generateContent'))
        .map(m=>m.name.replace(/^models\//,'')).filter(n=>modelName.test(n) &&
            !/tts|audio|live|image|robotic|computer-use/.test(n)).sort((a,b)=>rank(a)-rank(b));
    if (!names.length) throw Error('Нет доступных моделей Gemini');
    checkedKey = key;
    knownModels = names;
    return names;
}
async function generate(q,signal) {
    const options = config.model ? [config.model] : await models(config.key,signal);
    const generationConfig = {temperature:0.1,maxOutputTokens:config.deep?8192:4096};
    if (q.json) generationConfig.responseMimeType = 'application/json';
    if (q.singleChoice) generationConfig.responseSchema = {
        type:'ARRAY',items:{type:'INTEGER'},minItems:1,maxItems:1
    };
    const parts = [{text:'Розв’яжи навчальне завдання. '+q.rule+'\n'+q.text},...q.images];
    const body = {contents:[{parts}],generationConfig};
    let last;
    for (const model of options.slice(0,4)) {
        try {
            const data = await google(config.key,'/'+model+':generateContent',body,signal);
            const candidate = data.candidates?.[0];
            const raw = candidate?.content?.parts?.filter(p=>!p.thought).map(p=>p.text).join('').trim();
            if (!raw || candidate?.finishReason === 'MAX_TOKENS') throw Error('Gemini не вернул полный ответ');
            return raw;
        } catch (error) {
            if (signal.aborted || ![404,429,503].includes(error.status)) throw error;
            last = error;
        }
    }
    throw last;
}

let checking;
function closeSettings() {
    checking?.abort();
    $('key').value = '';
    $('main').hidden = false;
    $('prefs').hidden = true;
    if (config.key !== checkedKey) checkedKey = '';
}
function settings() {
    stop();
    $('prefs').hidden = false;
    $('main').hidden = true;
    $('key').value = config.key;
    $('model').value = config.model;
    $('models').hidden = true;
    for (const name of fields) $(name).checked = config[name];
    note('');
    updateCount();
    panel.scrollTop = 0;
}
$('settings').onclick = settings;
$('close').onclick = closeSettings;
for (const event of ['keydown','keyup','keypress','paste','beforeinput','input']) {
    $('prefs').addEventListener(event, e => e.stopPropagation());
}
$('models').onchange = () => { $('model').value = $('models').value; };
$('check').onclick = async () => {
    const key = $('key').value.trim();
    checking?.abort();
    checking = new AbortController();
    const {signal} = checking;
    note('Проверяю доступ…');
    try {
        const names = await models(key,signal,true);
        if (signal.aborted) return;
        $('models').replaceChildren(new Option('Автовыбор модели',''), ...names.map(n=>new Option(n,n)));
        $('models').hidden = false;
        note('Ключ принят · моделей '+names.length);
    } catch (error) { if (!signal.aborted) note(errorText(error)); }
};
$('save').onclick = async () => {
    const values = Object.fromEntries(fields.map(k=>[k,$(k).checked]));
    values.key = $('key').value.trim();
    values.model = $('model').value.trim();
    if (values.model && !modelName.test(values.model)) return note('Укажите модель gemini-…');
    try {
        await GM.setValue(storage,{...values,key:values.persist ? values.key : ''});
        config = values;
        closeSettings();
        show('Настройки сохранены');
    } catch { note('Не удалось сохранить настройки в Userscripts'); }
};
$('export').onclick = () => {
    const content = JSON.stringify({schemaVersion:'vseosvita_qa_cache_v2',cache:Object.fromEntries(cache)});
    const url = URL.createObjectURL(new Blob([content],{type:'application/json'}));
    const a = document.createElement('a');
    a.href = url;
    a.download = 'nota-cache.json';
    root.append(a);
    a.click();
    a.remove();
    setTimeout(()=>URL.revokeObjectURL(url),60000);
};
$('import').onclick = () => $('file').click();
$('file').onchange = async () => {
    const file = $('file').files[0];
    if (!file) return;
    try {
        if (file.size > 4000000) throw Error();
        const entries = parseCache(JSON.parse(await file.text()).cache);
        await saveCache(new Map([...cache,...entries]));
        note('Импортировано · '+entries.size);
    } catch { note('Не удалось импортировать кэш Nota (JSON до 4 МБ)'); }
    finally { $('file').value = ''; }
};
$('clear').onclick = async () => {
    if (!confirm('Удалить все сохранённые ответы Nota?')) return;
    try { await saveCache(new Map()); note('Кэш очищен'); }
    catch { note('Не удалось сохранить изменения'); }
};

const samples = [
    ['Сколько будет 6 × 7?',1,[36,42,48],'[2]','42'],
    ['Столица Украины на украинском языке',3,[],'["Київ"]','Київ'],
    ['Выберите чётные числа',2,[2,3,4],'[1,3]','2,4']
];
function renderDemo() {
    const box = $('practice');
    lastAnswer = '';
    if (sampleIndex === samples.length) {
        box.textContent = 'Готово! Все ответы верны.';
        show('3 из 3 · Пробный тест завершён');
        return;
    }
    const [title,type,choices] = samples[sampleIndex];
    const fields = choices.length ? choices.map(v=>'<label>'+v+'<input type="'+(type===1?'radio':'checkbox')+'" name="sample" value="'+v+'"></label>').join('')
        : '<input type="text" placeholder="Ответ">';
    box.innerHTML = '<div class="question-item" data-quest_type="'+type+'"><h3 class="v-test-questions-title">'+title+'</h3>'+fields+'</div>';
    show('Вопрос '+(sampleIndex+1)+' из 3');
}
function demoNext() {
    if (sampleIndex >= samples.length) return false;
    const box = $('practice');
    const value = box.querySelector('input[type=text]')?.value.trim() ??
        [...box.querySelectorAll(':checked')].map(el=>el.value).join(',');
    if (value !== samples[sampleIndex][4]) { show('Попробуйте ещё раз',true); return false; }
    sampleIndex++;
    renderDemo();
    return sampleIndex < samples.length;
}
$('demo').onclick = () => {
    closeSettings();
    $('sample').hidden = false;
    $('next').textContent = 'Далее';
    sampleIndex = 0;
    renderDemo();
};
$('exit').onclick = () => {
    stop();
    sampleIndex = -1;
    $('sample').hidden = true;
    $('practice').replaceChildren();
    $('next').textContent = naurok ? 'Відповісти' : 'Далее';
    show('Nota · Safari');
};

function stop() {
    if (current) {
        current.abort();
        skip?.();
        show('Остановлено');
    }
}
function buttons(busy) {
    $('auto').textContent = busy?'Стоп':'Авто';
    $('solve').disabled = $('next').disabled = busy;
    $('expand').textContent = busy?'Стоп':'Nota';
}
function validate(signal) {
    if (signal.aborted || document.hidden) throw Error('Остановлено');
}
async function pause(signal) {
    show('Пауза · нажмите для пропуска');
    await new Promise(resolve=>{
        const timer = setTimeout(resolve,1800);
        skip = () => { clearTimeout(timer); resolve(); };
    });
    skip = null;
    validate(signal);
}
async function run(mode, fresh=false) {
    if (current) return;
    const demo = sampleIndex >= 0;
    if (demo && sampleIndex >= samples.length) return;
    if (!demo && mode !== 'next' && !config.key) return settings();
    const loop = mode === 'auto';
    if (loop && !demo && !confirm('Nota будет выбирать и отправлять ответы до остановки. Начать?')) return;
    current = new AbortController();
    const {signal} = current;
    const active = () => !signal.aborted && !document.hidden;
    buttons(true);
    lastAnswer = '';
    try {
        if (mode === 'next') {
            if (demo) demoNext();
            else if (!await reader.next(active)) throw Error('Кнопка перехода недоступна');
            else show('Переход выполнен');
            return;
        }
        let previous;
        do {
            validate(signal);
            show('Читаю вопрос…');
            const q = demo ? null : await reader.read();
            validate(signal);
            if (q?.error) throw Error(q.error);
            if (q?.missing) throw Error('Не все изображения доступны. Дождитесь загрузки и повторите.');
            const fingerprint = demo ? sampleIndex : JSON.stringify([reader.position(),q.signature]);
            if (previous === fingerprint) throw Error('Следующий вопрос не найден');
            previous = fingerprint;
            const cached = !demo && !fresh && config.remember && cache.has(q.signature);
            show(cached?'Из кэша…':demo?'Пробный тест…':'Gemini · решаю…');
            const raw = demo ? samples[sampleIndex][3] : cached ? cache.get(q.signature) : await generate(q,signal);
            validate(signal);
            if (config.delay) await pause(signal);
            const fill = loop || config.fill;
            const answer = demo ? await sampleReader.sample(raw,fill) : await reader.answer(raw,fill);
            validate(signal);
            if (answer.error) throw Error(answer.error);
            lastAnswer = answer.display;
            let label = (cached?'Кэш · ':'')+lastAnswer;
            if (!demo && config.remember && !cached && !answer.unverified) {
                try { await saveCache(new Map(cache).set(q.signature, raw)); }
                catch { label += ' · Кэш недоступен'; }
            }
            validate(signal);
            if (fill && !answer.applied) label += ' · Проверьте вручную';
            show(label,!!answer.unverified);
            if (!answer.applied || !(loop || config.advance)) return;
            await sleep(900);
            validate(signal);
            if (demo) {
                if (!demoNext()) return;
            } else {
                if (!await reader.submit(active)) throw Error('Проверьте выбор. Автопереход остановлен.');
                if (!loop) return;
                let changed = false;
                for (let i=0;i<30;i++) {
                    await sleep(400);
                    validate(signal);
                    if (reader.changed()) {changed=true;break;}
                }
                if (!changed) throw Error('Следующий вопрос не найден');
            }
        } while (loop);
    } catch (error) {
        if (!signal.aborted) show(errorText(error),true);
    } finally {
        current = null;
        buttons(false);
    }
}
$('auto').onclick = () => current ? stop() : run('auto');
$('next').onclick = () => run('next');
$('expand').onclick = () => { if (current) stop(); compact(false); };
let press;
$('solve').onpointerdown = () => { press = Date.now(); };
$('solve').onpointercancel = () => { press = 0; };
$('solve').oncontextmenu = e => e.preventDefault();
$('solve').onclick = () => { run('solve',!!press && Date.now()-press >= 550); press = 0; };
$('out').onclick = async () => {
    if (skip) return skip();
    if (!lastAnswer || current) return;
    try { await navigator.clipboard.writeText(lastAnswer); show('Скопировано · '+lastAnswer); }
    catch { show('Выделите и скопируйте ответ вручную\n'+lastAnswer); }
};
document.addEventListener('visibilitychange',()=>{ if (document.hidden) stop(); });
window.addEventListener('pagehide',stop);
})();
