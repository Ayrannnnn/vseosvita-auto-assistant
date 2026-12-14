// No Java bridge: the activity polls for a single result. No API key in the page.
let question, result, generation = 0;
const current = () => {
    const q = captureQuestionData();
    return q && question && q.signature === question.signature && q.plan?.root === question.plan?.root;
};
async function prepare() {
    const q = captureQuestionData();
    question = q;
    if (!q) return {error:'Откройте вопрос или выделите его текст'};
    const images = [];
    for (const url of q.imageUrls.slice(0,6)) {
        try {
            const image = await fetchImageAsBase64(url);
            if (image && image.data.length < 2500000) images.push({inlineData:image});
        } catch {}
    }
    return {signature:q.signature, text:q.formattedBody, images, missing:q.imageUrls.length-images.length,
        rule:q.rule || ({single:'Лише літера правильної відповіді.',multiple:'Літери через кому.',matching:'Пари 1-А, 2-Б.',ordering:'Літери за порядком через кому.'})[q.qType] || 'Дай стислу відповідь.',
        json:!!q.plan, preview:!!q.plan?.preview};
}
async function answer(raw,fill) {
    if (!current()) return {error:'Вопрос изменился. Повторите запрос.'};
    const q = question;
    const decoded=q.plan ? decodePlan(raw,q.plan) : null;
    const display=decoded?.display || formatChoiceAnswer(sanitizeAnswer(raw),q);
    let applied=false;
    if(fill && !q.plan?.preview && q.qType!=='auto') {
        applied=decoded ? await applyPlan(q.plan,decoded.values) : await applyAutoAnswer(parseAnswer(raw,q.qType));
    }
    return {display,applied:!!applied};
}
window.notaMobile = {
    start(action,raw,fill) {
        const id=++generation;
        result=null;
        Promise.resolve().then(async()=>{
            if(action==='read') return prepare();
            if(action==='answer') return answer(raw,fill);
            if(action==='next') return {sent:await advanceWhenReady()};
            if(action==='submit') {
                const ready=()=>current() && (!question.plan || question.plan.confirmed?.());
                return {sent:!!ready() && await advanceWhenReady(ready)};
            }
            if(action==='changed') return {changed:!!captureQuestionData() && !current()};
        }).then(r=>{if(id===generation) result=r},()=>{if(id===generation)result={error:'Проверьте формат задания или повторите запрос'}});
        return id;
    },
    poll(id) {return id===generation ? result : {error:'Запрос прерван'};}
};
