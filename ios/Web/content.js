browser.runtime.onMessage.addListener(({action, raw, id}) => {
    if (action !== 'read' && action !== 'answer') return;
    if (action === 'answer' && id !== session) return Promise.resolve({error:'Откройте вопрос заново'});
    if (action === 'read') session = crypto.randomUUID();
    const token = session;
    const request = window.notaMobile.start(action, raw, false);
    return new Promise(resolve => {
        let tries = 0;
        const timer = setInterval(() => {
            const result = window.notaMobile.poll(request);
            if (!result && ++tries < 400) return;
            clearInterval(timer);
            resolve(result ? {...result, id:token} : {error:'Время ожидания истекло'});
        }, 50);
    });
});
let session;
