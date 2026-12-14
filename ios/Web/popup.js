const button = document.querySelector('button');
const output = document.querySelector('output');
button.onclick = async () => {
    const key = document.querySelector('input[type=password]').value.trim();
    const explain = document.querySelector('input[type=checkbox]').checked;
    if (!key) return output.textContent = 'Введите ключ Gemini';
    button.disabled = true;
    output.textContent = 'Читаю задание…';
    try {
        const [tab] = await browser.tabs.query({active:true,currentWindow:true});
        const send = async message => {
            const result = await browser.tabs.sendMessage(tab.id, message);
            if (result.error) throw Error(result.error);
            return result;
        };
        const q = await send({action:'read'});
        if (q.missing) throw Error('Не все изображения загрузились. Повторите запрос.');
        output.textContent = 'Жду ответа Gemini…';
        const generationConfig = {temperature:0.1};
        if (!explain && q.json) generationConfig.responseMimeType = 'application/json';
        if (!explain && q.singleChoice) generationConfig.responseSchema = {type:'ARRAY', items:{type:'INTEGER'}, minItems:1, maxItems:1};
        const rule = explain ? 'Поясни розв’язання крок за кроком мовою завдання. Додай перевірку.' : q.rule;
        const parts = [{text:'Розв’яжи завдання. '+rule+'\n'+q.text}, ...q.images];
        const response = await fetch('https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent',{
            signal:AbortSignal.timeout(60000), redirect:'error',
            method:'POST',headers:{'Content-Type':'application/json','x-goog-api-key':key},
            body:JSON.stringify({contents:[{parts}],generationConfig})
        });
        if (!response.ok) throw Error(({400:'Проверьте ключ и формат задания',403:'Нет доступа к модели',429:'Лимит Gemini исчерпан. Попробуйте позже'})[response.status] || 'Gemini HTTP '+response.status);
        const raw = (await response.json()).candidates?.[0]?.content?.parts?.filter(p=>!p.thought).map(p=>p.text).join('');
        if (!raw) throw Error('Gemini не вернул ответ');
        output.textContent = (await send({action:explain?'verify':'answer',raw,id:q.id})).display;
    } catch (error) {
        output.textContent = error.message || 'Проверьте доступ к сайту';
    } finally { button.disabled = false; }
};
