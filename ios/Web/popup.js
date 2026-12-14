const button = document.querySelector('button');
const output = document.querySelector('output');
button.onclick = async () => {
    const key = document.querySelector('input').value.trim();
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
        if (q.json) generationConfig.responseMimeType = 'application/json';
        if (q.singleChoice) generationConfig.responseSchema = {type:'ARRAY', items:{type:'INTEGER'}, minItems:1, maxItems:1};
        const parts = [{text:'Розв’яжи завдання. '+q.rule+'\n'+q.text}, ...q.images];
        const response = await fetch('https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent',{
            method:'POST',headers:{'Content-Type':'application/json','x-goog-api-key':key},
            body:JSON.stringify({contents:[{parts}],generationConfig})
        });
        if (!response.ok) throw Error('Gemini HTTP '+response.status);
        const raw = (await response.json()).candidates?.[0]?.content?.parts?.filter(p=>!p.thought).map(p=>p.text).join('');
        if (!raw) throw Error('Gemini не вернул ответ');
        output.textContent = (await send({action:'answer',raw,id:q.id})).display;
    } catch (error) {
        output.textContent = error.message || 'Проверьте доступ к сайту';
    } finally { button.disabled = false; }
};
