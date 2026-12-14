const solve = document.querySelector('#solve');
const next = document.querySelector('#next');
const auto = document.querySelector('#auto');
const output = document.querySelector('output');
const sleep = ms => new Promise(resolve=>setTimeout(resolve,ms));
let pending;
async function run(mode) {
    if (pending) { pending.abort(); return; }
    const key = document.querySelector('input').value.trim();
    if (!key && mode !== 'next') return output.textContent = 'Введите ключ Gemini';
    if (mode === 'auto' && !confirm('Авто будет отмечать и отправлять ответы. Запустить?')) return;
    pending = new AbortController();
    const {signal} = pending;
    solve.textContent = 'Стоп';
    next.disabled = auto.disabled = true;
    try {
        const [tab] = await browser.tabs.query({active:true,currentWindow:true});
        const send = async message => {
            signal.throwIfAborted();
            const result = await browser.tabs.sendMessage(tab.id, message);
            signal.throwIfAborted();
            if (!result) throw Error('Откройте тест и разрешите доступ к сайту');
            if (result.error) throw Error(result.error);
            return result;
        };
        if (mode === 'next') {
            output.textContent = (await send({action:'next'})).sent ? '' : 'Кнопка перехода недоступна';
            return;
        }
        do {
            output.textContent = 'Читаю задание…';
            const q = await send({action:'read'});
            if (q.missing) throw Error('Не все изображения загрузились. Повторите запрос.');
            output.textContent = 'Решаю…';
            const generationConfig = {temperature:0.1};
            if (q.json) generationConfig.responseMimeType = 'application/json';
            if (q.singleChoice) generationConfig.responseSchema = {type:'ARRAY', items:{type:'INTEGER'}, minItems:1, maxItems:1};
            const parts = [{text:'Розв’яжи завдання. '+q.rule+'\n'+q.text}, ...q.images];
            const response = await fetch('https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent',{
                signal,redirect:'error',method:'POST',headers:{'Content-Type':'application/json','x-goog-api-key':key},
                body:JSON.stringify({contents:[{parts}],generationConfig})
            });
            if (!response.ok) throw Error(({400:'Проверьте ключ и формат задания',403:'Нет доступа к модели',429:'Лимит Gemini исчерпан'})[response.status] || 'Gemini HTTP '+response.status);
            const raw = (await response.json()).candidates?.[0]?.content?.parts?.filter(p=>!p.thought).map(p=>p.text).join('');
            if (!raw) throw Error('Gemini не вернул ответ');
            const answer = await send({action:'answer',raw,id:q.id});
            output.textContent = answer.display;
            if (!answer.applied) { output.textContent += ' · Выберите вручную'; return; }
            if (mode !== 'auto') return;
            await sleep(1200);
            if (!(await send({action:'submit',id:q.id})).sent) { output.textContent += ' · Проверьте выбор'; return; }
            let changed = false;
            for(let i=0;i<30;i++) {
                await sleep(400);
                if ((await send({action:'changed',id:q.id})).changed) { changed=true; break; }
            }
            if (!changed) throw Error('Следующий вопрос не найден');
        } while (!signal.aborted);
    } catch(error) {
        output.textContent = signal.aborted ? 'Остановлено' : error.message;
    } finally {
        pending = null;
        solve.textContent = 'Решить';
        next.disabled = auto.disabled = false;
    }
}
for(const button of [solve,next,auto]) button.onclick = () => run(button.id);
window.addEventListener('pagehide',()=>pending?.abort());
