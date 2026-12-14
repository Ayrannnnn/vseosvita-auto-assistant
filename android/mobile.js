// No Java bridge: the activity polls for a single result. No API key in the page.
let question, result, generation = 0;
function decodeMobileAnswer(raw, plan) {
    try {
        return decodePlan(raw, plan);
    } catch (error) {
        if (!['single', 'multiple', 'boolean'].includes(plan.type)) throw error;
        let value = raw.trim();
        try { value = JSON.parse(value); } catch {}
        if (value && !Array.isArray(value) && typeof value === 'object') value = value.answer ?? value.answers;
        const options = Array.isArray(value) ? value : [value];
        const normalize = text => String(text).trim().replace(/^(?:відповідь|ответ|answer)\s*:\s*/i, '')
            .replace(/(\d)[,.](?=\d)/g, '$1.').replace(/\s+/g, ' ').toLowerCase();
        const indices = options.map(option => {
            if (typeof option === 'number' && Number.isInteger(option)) return option;
            const matches = plan.labels.map((label, i) => normalize(label) === normalize(option) ? i + 1 : 0).filter(Boolean);
            return matches.length === 1 ? matches[0] : 0;
        });
        return decodePlan(JSON.stringify(indices), plan);
    }
}
function questionPosition() {
    return document.querySelector('.v-numbertest-num')?.textContent.trim() || '';
}
function readCurrentQuestion() {
    if (question?.plan) return isNaurokHost() ? captureNaurokGroups() : captureVse();
    return captureQuestionData();
}
function sameQuestion(candidate) {
    return !!candidate && !!question && candidate.signature === question.signature
        && question.position === questionPosition();
}
async function prepare() {
    const q = captureQuestionData();
    question = q;
    if (!q) return {error:'Откройте вопрос или выделите его текст'};
    q.position = questionPosition();
    const images = [];
    for (const url of q.imageUrls.slice(0,6)) {
        try {
            const image = await fetchImageAsBase64(url);
            if (image && image.data.length < 2500000) images.push({inlineData:image});
        } catch {}
    }
    return {signature:q.signature, text:q.formattedBody, images, missing:q.imageUrls.length-images.length,
        rule:q.rule || ({single:'Лише літера правильної відповіді.',multiple:'Літери через кому.',matching:'Пари 1-А, 2-Б.',ordering:'Літери за порядком через кому.'})[q.qType] || 'Дай стислу відповідь.',
        json:!!q.plan, singleChoice:['single','boolean'].includes(q.plan?.type), preview:!!q.plan?.preview};
}
async function answer(raw,fill) {
    const latest = readCurrentQuestion();
    if (!sameQuestion(latest)) return {error:'Вопрос изменился. Повторите запрос.'};
    latest.position = question.position;
    question = latest;
    const q = question;
    let decoded;
    try { decoded = q.plan ? decodeMobileAnswer(raw, q.plan) : null; }
    catch { return {display:'Проверьте ответ вручную\n' + String(raw).trim().slice(0, 2000),
        applied:false, unverified:true}; }
    const display=decoded?.display || formatChoiceAnswer(sanitizeAnswer(raw),q);
    let applied=false;
    try {
        if(fill && !q.plan?.preview && q.qType!=='auto') {
            applied=decoded ? await applyPlan(q.plan,decoded.values) : await applyAutoAnswer(parseAnswer(raw,q.qType));
        }
    } catch { return {display:display + '\nВыберите вариант вручную.', applied:false}; }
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
                const ready=()=>sameQuestion(readCurrentQuestion()) && (!question.plan || question.plan.confirmed?.());
                return {sent:!!ready() && await advanceWhenReady(ready)};
            }
            if(action==='changed') {
                const latest = readCurrentQuestion();
                return {changed:!!latest?.signature && !sameQuestion(latest)};
            }
        }).then(r=>{if(id===generation) result=r},()=>{if(id===generation)result={error:'Проверьте формат задания или повторите запрос'}});
        return id;
    },
    poll(id) {return id===generation ? result : {error:'Запрос прерван'};}
};
