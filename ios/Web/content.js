browser.runtime.onMessage.addListener(({action, raw, id}) => {
    if (!['read','answer','verify'].includes(action)) return;
    if (action !== 'read' && (!session || id !== session)) return Promise.resolve({error:'Откройте вопрос заново'});
    if (action === 'read') session = crypto.randomUUID();
    const token = session;
    const request = window.notaMobile.start(action === 'verify' ? 'answer' : action, raw, false);
    return new Promise(resolve => {
        let tries = 0;
        const timer = setInterval(() => {
            const result = window.notaMobile.poll(request);
            if (!result && ++tries < 400) return;
            clearInterval(timer);
            if (action === 'verify' && result && !result.error) return resolve({display:raw});
            resolve(result ? {...result, id:token} : {error:'Время ожидания истекло'});
        }, 50);
    });
});
let session;
