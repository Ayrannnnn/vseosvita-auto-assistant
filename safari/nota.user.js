// ==UserScript==
// @name        Nota для Safari
// @namespace   https://github.com/Ayrannnnn/vseosvita-auto-assistant
// @description Всеосвіта и На Урок · выбор ответов, переходы, режим «Авто»
// @version     10.9.3
// @match       https://vseosvita.ua/*
// @match       https://*.vseosvita.ua/*
// @match       https://naurok.ua/*
// @match       https://*.naurok.ua/*
// @match       https://naurok.com.ua/*
// @match       https://*.naurok.com.ua/*
// @inject-into content
// @noframes
// @run-at      document-end
// @grant       GM.getValue
// @grant       GM.setValue
// @grant       GM_xmlhttpRequest
// @connect     generativelanguage.googleapis.com
// @connect     vseosvita.ua
// @connect     naurok.ua
// @connect     naurok.com.ua
// @updateURL   https://raw.githubusercontent.com/Ayrannnnn/vseosvita-auto-assistant/main/safari/nota.meta.js
// @downloadURL https://raw.githubusercontent.com/Ayrannnnn/vseosvita-auto-assistant/main/safari/nota.user.js
// ==/UserScript==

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
    function sanitizeAnswer(rawText) {
        if (!rawText) return "";
        let s = String(rawText);
        const fence = s.match(/```(?:json|md|markdown)?\s*([\s\S]*?)```/i);
        if (fence && fence[1] && fence[1].trim()) s = fence[1];
        s = s
            .replace(/^Відповідь:\s*/i, '')
            .replace(/^Ответ:\s*/i, '')
            .replace(/^Правильна відповідь:\s*/i, '')
            .replace(/^Правильный ответ:\s*/i, '')
            .replace(/^Вірна відповідь:\s*/i, '')
            .split(/\n?наступні кроки/i)[0]
            .split(/\n?next steps/i)[0]
            .split(/\n?пояснення:/i)[0]
            .split(/\n?обґрунтування:/i)[0]
            .replace(/[*_`]/g, '')
            .trim();
        return s;
    }
const LETTERS_CYR = ['А', 'Б', 'В', 'Г', 'Д', 'Е', 'Є', 'Ж', 'З'];
    const LETTERS_LAT = ['A', 'B', 'C', 'D', 'E', 'F', 'G'];

    function isNaurokHost() {
        return /(^|\.)naurok\.(ua|com\.ua)$/i.test(window.location.hostname);
    }

    function getNaurokActiveQuestion(root) {
        if (!root || typeof root.querySelector !== 'function') return null;
        const question = root.querySelector('.tb-question-text');
        const answerGroup = root.querySelector('.tb-answers');
        const options = Array.from(root.querySelectorAll('.tb-answers .tb-answer'));
        if (!question || !answerGroup || options.length < 2) return null;
        return { question, answerGroup, options };
    }

    function getNaurokGameRoot() {
        if (!isNaurokHost()) return null;
        const app = document.querySelector('#tb-app[data-mode="play"]');
        const root = app && app.querySelector('.tb-game');
        return getNaurokActiveQuestion(root) ? root : null;
    }

    function isVisibleElement(el) {
        if (!el) return false;
        const style = window.getComputedStyle(el);
        if (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0') return false;
        return true;
    }

    // Очистка текста DOM-элемента без искажений detached-клонирования
    function extractCleanText(el) {
        if (!el) return "";
        const raw = (el.innerText || el.textContent || "").trim();
        return raw;
    }

    // Поиск вариантов ответов (одиночный и множественный выбор) с ограничением по контейнеру
    function findOptionElements(scopeRoot = null) {
        const hudEl = uiById('gemini-direct-hud');
        const modalEl = uiById('gemini-key-modal');
        const isOutsideHUD = el => (!hudEl || !hudEl.contains(el)) && (!modalEl || !modalEl.contains(el)) && !el.closest('header, nav, footer');
        if (isNaurokHost()) {
            const root = scopeRoot || getNaurokGameRoot();
            const activeQuestion = getNaurokActiveQuestion(root);
            if (!activeQuestion) return [];
            return activeQuestion.options.filter(isVisibleElement).map(el => {
                const label = extractCleanText(el.querySelector('.tb-answer-key'));
                const body = extractCleanText(el.querySelector('.tb-rich'));
                return {
                    key: label,
                    input: null,
                    clickable: el,
                    text: label ? `${label}) ${body}` : extractCleanText(el),
                    el
                };
            });
        }
        // Keep all option discovery inside the supplied question container.
        const searchRoots = scopeRoot ? [scopeRoot] : [document];

        for (const root of searchRoots) {
            // 1. Стандартные radio / checkbox вне HUD (с проверкой видимости обертки)
            const inputs = Array.from(root.querySelectorAll('input[type="radio"], input[type="checkbox"]'))
                .filter(el => isOutsideHUD(el))
                .filter(el => {
                    const wrap = el.closest('label') || el.closest('.c-test-answer, .b-test-answers__item, .v-block-answers-item, .test-answer-item, li, div') || el.parentElement || el;
                    return isVisibleElement(wrap);
                });

            if (inputs.length >= 2) {
                return inputs.map(inp => {
                    const label = inp.closest('label') || inp.closest('.c-test-answer, .b-test-answers__item, .v-block-answers-item, .test-answer-item, li, div') || inp.parentElement || inp;
                    return {
                        input: inp,
                        clickable: label,
                        text: extractCleanText(label) || (inp.value || '').trim(),
                        el: label
                    };
                });
            }

            // 2. Классы блоков вариантов Всеосвіти
            const selectors = [
                '.v-block-answers-item',
                '.v-test-answers-item',
                '.c-test-answer',
                '.c-test-answers__item',
                '.b-test-answers__item',
                '.test-answer-item',
                '.b-test__answer',
                '[data-option-id]',
                '[data-answer]',
                '[data-answer-id]',
                '[class*="answer-item"]',
                '[class*="answers__item"]',
                '[class*="test-option"]',
                '[class*="quiz-option"]',
                '[role="radio"]',
                '[role="checkbox"]'
            ];

            for (const sel of selectors) {
                const found = Array.from(root.querySelectorAll(sel)).filter(el => isOutsideHUD(el) && isVisibleElement(el));
                if (found.length >= 2) {
                    return found.map(el => ({
                        input: el.querySelector('input[type="radio"], input[type="checkbox"]') || null,
                        clickable: el,
                        text: extractCleanText(el),
                        el: el
                    }));
                }
            }
        }

        // 3. Fallback: элементы со строками "а) ...", "б) ..."
        const fallbackRoot = scopeRoot || document;
        const allItems = Array.from(fallbackRoot.querySelectorAll('label, div, li, p'))
            .filter(el => isOutsideHUD(el) && isVisibleElement(el))
            .filter(el => {
                if (el.children.length > 4) return false;
                const t = extractCleanText(el);
                return /^[а-гa-d1-9][\)\.]/i.test(t) && t.length > 2 && t.length < 250;
            });

        if (allItems.length >= 2) {
            return allItems.map(el => ({
                input: el.querySelector('input') || null,
                clickable: el,
                text: extractCleanText(el),
                el: el
            }));
        }

        return [];
    }

    // ==================== MATHJAX / LATEX / SVG ====================

    // Сбор математических формул (MathJax/LaTeX) из области вопроса:
    // TeX-аннотации MathJax, alttext у <math>, data-formula/alt у картинок формул
    function collectMathText(rootElements) {
        const hudEl = uiById('gemini-direct-hud');
        const modalEl = uiById('gemini-key-modal');
        const outside = el => el && (!hudEl || !hudEl.contains(el)) && (!modalEl || !modalEl.contains(el));
        const formulas = new Set();

        for (const root of (rootElements || []).filter(Boolean)) {
            // 1. MathJax v3: TeX-аннотация внутри mjx-container
            root.querySelectorAll('mjx-container annotation[encoding="application/x-tex"], math annotation[encoding="application/x-tex"]').forEach(a => {
                const tex = (a.textContent || '').trim();
                if (tex) formulas.add(tex);
            });
            // 2. MathML <math alttext="...">
            root.querySelectorAll('math[alttext]').forEach(m => {
                const tex = (m.getAttribute('alttext') || '').trim();
                if (tex) formulas.add(tex);
            });
            // 3. Картинки формул с data-formula / LaTeX в alt
            root.querySelectorAll('img[data-formula], img[data-latex], span[data-formula]').forEach(el => {
                const tex = (el.getAttribute('data-formula') || el.getAttribute('data-latex') || '').trim();
                if (tex) formulas.add(tex);
            });
            root.querySelectorAll('img[alt]').forEach(img => {
                const alt = (img.getAttribute('alt') || '').trim();
                if (/\\(frac|sqrt|int|sum|lim|left|right|cdot|times|pi|alpha|beta|gamma|le|ge|neq)/.test(alt)) formulas.add(alt);
            });
        }

        if (formulas.size === 0) return '';
        const lines = Array.from(formulas).slice(0, 12).map((f, i) => `Формула ${i + 1} (LaTeX): ${f}`);
        return `\n\nМАТЕМАТИЧНІ ФОРМУЛИ ПИТАННЯ (у форматі LaTeX):\n${lines.join('\n')}`;
    }

    // Сериализация inline-SVG в data-URL (для растеризации через canvas)
    function svgToDataUrl(svgEl) {
        try {
            const clone = svgEl.cloneNode(true);
            const w = parseFloat(svgEl.getAttribute('width') || svgEl.viewBox?.baseVal?.width || svgEl.getBoundingClientRect().width || 0);
            const h = parseFloat(svgEl.getAttribute('height') || svgEl.viewBox?.baseVal?.height || svgEl.getBoundingClientRect().height || 0);
            if (!w || !h || w < 32 || h < 32) return null; // отсекаем иконки
            clone.setAttribute('width', w);
            clone.setAttribute('height', h);
            clone.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
            const xml = new XMLSerializer().serializeToString(clone);
            return `data:image/svg+xml;base64,${btoa(unescape(encodeURIComponent(xml)))}`;
        } catch (e) { return null; }
    }

    // Растеризация SVG data-URL в PNG base64 (графики и схемы в SVG не теряются)
    function rasterizeSvgDataUrl(dataUrl) {
        return new Promise((resolve) => {
            try {
                const img = new Image();
                img.onload = () => {
                    try {
                        const canvas = document.createElement('canvas');
                        const scale = Math.min(2, Math.max(1, 800 / Math.max(img.width, img.height)));
                        canvas.width = Math.round(img.width * scale);
                        canvas.height = Math.round(img.height * scale);
                        const ctx = canvas.getContext('2d');
                        ctx.fillStyle = '#ffffff';
                        ctx.fillRect(0, 0, canvas.width, canvas.height); // прозрачный фон → белый
                        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
                        const png = canvas.toDataURL('image/png');
                        const m = png.match(/^data:(image\/png);base64,(.+)$/);
                        if (m) resolve({ mimeType: m[1], data: m[2] });
                        else resolve(null);
                    } catch (e) { resolve(null); }
                };
                img.onerror = () => resolve(null);
                img.src = dataUrl;
            } catch (e) { resolve(null); }
        });
    }

    // Поиск подходящих изображений в области вопроса и вариантов
    function collectContentImages(rootElements) {
        const hudEl = uiById('gemini-direct-hud');
        const seen = new Set();
        const urls = [];

        const roots = rootElements.filter(Boolean);
        if (roots.length === 0) return urls;

        for (const root of roots) {
            const imgs = Array.from(root.querySelectorAll('img'));
            for (const img of imgs) {
                if (hudEl && hudEl.contains(img)) continue;
                const src = img.currentSrc || img.src || img.getAttribute('data-src') || '';
                if (!src || seen.has(src)) continue;

                const lower = src.toLowerCase();
                // Пропускаем иконки интерфейса, логотипы и аватарки
                if (lower.includes('avatar') || lower.includes('logo') || lower.includes('emoji') || lower.includes('favicon')) continue;

                const rect = img.getBoundingClientRect();
                const w = img.naturalWidth || rect.width || img.width || 0;
                const h = img.naturalHeight || rect.height || img.height || 0;
                if (w > 0 && h > 0 && (w < 32 || h < 32)) continue;

                seen.add(src);
                urls.push(src);
                if (urls.length >= 4) return urls;
            }

            // Графики и схемы, отрисованные в inline-SVG (не <img>)
            const svgs = Array.from(root.querySelectorAll('svg')).filter(s =>
                (!hudEl || !hudEl.contains(s)) && !s.closest('#gemini-key-modal')
            );
            for (const svg of svgs) {
                const dataUrl = svgToDataUrl(svg);
                if (!dataUrl || seen.has(dataUrl)) continue;
                seen.add(dataUrl);
                urls.push(dataUrl);
                if (urls.length >= 4) return urls;
            }
        }
        return urls;
    }

    // Конвертация картинки в base64 с обходом CORS через GM_xmlhttpRequest
    function fetchImageAsBase64(url) {
        return new Promise((resolve) => {
            (async () => {
            try {
                if (!url) { resolve(null); return; }

                if (url.startsWith('data:image/')) {
                    const match = url.match(/^data:(image\/[a-zA-Z0-9+.-]+);base64,(.+)$/);
                    if (match && !match[1].includes('svg')) {
                        resolve({ mimeType: match[1], data: match[2] });
                        return;
                    }
                    // SVG data-URL → растеризуем в PNG через canvas
                    if (match && match[1].includes('svg')) {
                        resolve(await rasterizeSvgDataUrl(url));
                        return;
                    }
                    resolve(null);
                    return;
                }

                if (url.toLowerCase().includes('.svg')) {
                    // Удалённый SVG: скачиваем текст, сериализуем в data-URL, растеризуем
                    if (typeof GM_xmlhttpRequest !== 'undefined') {
                        GM_xmlhttpRequest({
                            method: 'GET',
                            url: url,
                            responseType: 'text',
                            timeout: 6000,
                            onload: async function (res) {
                                if (res.status >= 200 && res.status < 300 && res.responseText) {
                                    try {
                                        const xml = String(res.responseText);
                                        const dataUrl = `data:image/svg+xml;base64,${btoa(unescape(encodeURIComponent(xml)))}`;
                                        resolve(await rasterizeSvgDataUrl(dataUrl));
                                        return;
                                    } catch (e) {}
                                }
                                resolve(null);
                            },
                            onerror: () => resolve(null),
                            ontimeout: () => resolve(null)
                        });
                        return;
                    }
                    resolve(null);
                    return;
                }

                // Попытка через GM_xmlhttpRequest (обходит CORS!)
                if (typeof GM_xmlhttpRequest !== 'undefined') {
                    GM_xmlhttpRequest({
                        method: 'GET',
                        url: url,
                        responseType: 'arraybuffer',
                        timeout: 6000,
                        onload: function (res) {
                            if (res.status >= 200 && res.status < 300 && res.response) {
                                try {
                                    const bytes = new Uint8Array(res.response);
                                    if (bytes.length < 100 || bytes.length > 4 * 1024 * 1024) {
                                        resolve(null);
                                        return;
                                    }
                                    let binary = '';
                                    const chunkSize = 8192;
                                    for (let i = 0; i < bytes.length; i += chunkSize) {
                                        binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunkSize));
                                    }
                                    const b64 = btoa(binary);
                                    let mime = 'image/jpeg';
                                    const lower = url.toLowerCase();
                                    if (lower.includes('.png')) mime = 'image/png';
                                    else if (lower.includes('.webp')) mime = 'image/webp';
                                    else if (lower.includes('.gif')) mime = 'image/gif';
                                    resolve({ mimeType: mime, data: b64 });
                                    return;
                                } catch (e) {}
                            }
                            resolve(null);
                        },
                        onerror: () => resolve(null),
                        ontimeout: () => resolve(null)
                    });
                    return;
                }

                // Canvas fallback если запущено без GM_xmlhttpRequest
                const img = Array.from(document.querySelectorAll('img')).find(i => (i.currentSrc || i.src) === url);
                if (img && img.complete && img.naturalWidth > 0) {
                    const canvas = document.createElement('canvas');
                    canvas.width = img.naturalWidth;
                    canvas.height = img.naturalHeight;
                    const ctx = canvas.getContext('2d');
                    ctx.drawImage(img, 0, 0);
                    const dataUrl = canvas.toDataURL('image/jpeg', 0.85);
                    const m = dataUrl.match(/^data:(image\/[a-zA-Z0-9+.-]+);base64,(.+)$/);
                    if (m) { resolve({ mimeType: m[1], data: m[2] }); return; }
                }
            } catch (e) {}
            resolve(null);
            })();
        });
    }

    function captureNaurokQuestion(game) {
        if (!game) return null;

        const activeQuestion = getNaurokActiveQuestion(game);
        if (!activeQuestion) return null;

        const questionText = extractCleanText(activeQuestion.question);
        const answerOptions = activeQuestion.options.map((button, index) => {
            const key = extractCleanText(button.querySelector('.tb-answer-key')) || LETTERS_LAT[index] || String(index + 1);
            const text = extractCleanText(button.querySelector('.tb-rich')) || '[варіант із зображенням]';
            return { key, text, el: button };
        });
        const isMultiple = activeQuestion.answerGroup.classList.contains('is-multiple') ||
            activeQuestion.answerGroup.classList.contains('is-check') ||
            activeQuestion.answerGroup.getAttribute('data-type') === 'multiple' ||
            /кілька|multiple/i.test(activeQuestion.answerGroup.getAttribute('aria-label') || '');
        const imageRoots = [activeQuestion.question, ...activeQuestion.options];
        const imageUrls = collectContentImages(imageRoots);
        const mathBlock = collectMathText(imageRoots);
        const formattedBody = `${questionText}\n\nВаріанти відповідей:\n${answerOptions.map(option => `${option.key}) ${option.text}`).join('\n')}${mathBlock}`;

        if (questionText.length < 4 || answerOptions.length < 2) return null;
        return {
            qType: isMultiple ? 'multiple' : 'single',
            questionText,
            formattedBody,
            signature: (formattedBody + '|' + imageUrls.join(',')).replace(/\s+/g, ' '),
            imageUrls,
            answerOptions
        };
    }

    // Извлечение полного структурированного контекста вопроса
    // IDs used by the public Vseosvita question catalogue (not the filter display order).
    const vseTypes = {
        1: 'single', 2: 'multiple', 3: 'text', 4: 'matching', 5: 'multiText',
        6: 'gaps', 7: 'dropdown', 8: 'ordering', 12: 'boolean', 13: 'words',
        16: 'range', 17: 'connector', 18: 'free'
    };

    function visibleVse(el) {
        return el && el.getClientRects().length > 0 && isVisibleElement(el)
            && !el.closest('[hidden], [aria-hidden="true"], [inert], header, nav, .search');
    }

    function captureVse() {
        const visible = selector => [...document.querySelectorAll(selector)].filter(visibleVse);
        const preciseTitles = visible('.v-test-questions-title');
        const titles = preciseTitles.length ? preciseTitles : visible('.v-test-question, .c-test-question, .test-question, .b-test__question');
        const title = titles.find(el => el.closest('.active, [aria-current="true"]'))
            || titles.find(el => el.getBoundingClientRect().bottom > 0 && el.getBoundingClientRect().top < innerHeight) || titles[0];
        const container = title?.closest('[data-quest_type], [data-quest-type]')
            || title?.closest('.question-item, .vr-quest, .v-test-go, .v-test-container, form.test-form, .v-block-test, .question-block_body')
            || visible('[data-quest_type], [data-quest-type], .v-test-go, .question-item, form.test-form')[0]
            || title?.closest('form, main, section');
        if (!container) return null;
        const root = title?.closest('.question-block_body, .v-test-question') || container.querySelector('.question-block_body') || container;
        const all = selector => [...root.querySelectorAll(selector)].filter(visibleVse);
        const label = el => el?.labels?.[0] || el?.closest('.v-test-questions-radio-block, label');
        const choices = [...root.querySelectorAll('input[type=radio],input[type=checkbox]')]
            .filter(el => visibleVse(el) || visibleVse(label(el)));
        const fields = all('input:not([type]), input[type=text], input[type=number], textarea, [contenteditable=true], [contenteditable=""]');
        const selects = all('select');
        const sliders = all('input[type=range], [role=slider]');
        const buttons = all('.item-true-false');
        const words = all('.word-queue-test_question_sentence-item');
        const blocks = all('.v-block-answers-cross-block');
        const cards = all('.match-quest_card');
        const sorted = all('.v-sort-item, .ui-sortable > *, [data-sort]');
        const gaps = all('.vr-fill-the-gap, .vr-fill-the-gap-select');
        const typeId = container.getAttribute('data-quest_type') || container.getAttribute('data-quest-type');
        const inferred = buttons.length ? 'boolean' : cards.length ? 'connector' : blocks.length ? 'matching'
            : words.length ? 'words' : sliders.length ? 'range'
            : sorted.length || selects.some(el => el.matches('.vr-queue-select')) ? 'ordering'
            : selects.length ? 'dropdown' : gaps.length ? 'gaps'
            : choices.length > 1 ? (choices[0].type === 'checkbox' ? 'multiple' : 'single')
            : fields.some(el => el.matches('textarea,[contenteditable]')) ? 'free'
            : fields.length > 1 ? 'multiText' : fields.length ? 'text' : '';
        const qType = typeId ? vseTypes[typeId] : inferred;
        if (!qType) return typeId ? { unsupported: true } : null;

        const stem = (title && root.contains(title) ? title : root).cloneNode(true);
        stem.querySelectorAll('script,style,.v-test-go-body-test-button,[class*="timer"],[hidden]').forEach(el => el.remove());
        const markers = stem.querySelectorAll('.vr-fill-the-gap,.vr-fill-the-gap-select');
        const blanks = markers.length ? markers : stem.querySelectorAll('select,input:not([type]),input[type=text],input[type=number],textarea,[contenteditable]');
        blanks.forEach((el, i) => el.replaceWith(' [' + (i + 1) + '] '));
        const questionText = stem.textContent.replace(/\s+/g, ' ').trim() || container.dataset.title || '';
        const imageUrls = collectContentImages([root]);
        const describe = el => [extractCleanText(el), ...[...el.querySelectorAll('img')].map(img => {
            const n = imageUrls.indexOf(img.currentSrc || img.src || img.dataset.src);
            return img.alt || (n >= 0 ? 'Зображення ' + (n + 1) : '');
        })].filter(Boolean).join(' ');
        const numbered = list => list.map((item, i) => (i + 1) + ') ' + item).join('\n');
        const plan = { root, container, type: qType, nodes: [], preview: !!container.closest('.is-view') };
        let details = '', instruction = '';
        if (['single','multiple','boolean'].includes(qType)) {
            if (!choices.length && !buttons.length && !container.closest('.is-view')) return null;
            plan.nodes = buttons.length ? buttons : choices;
            plan.labels = plan.nodes.map(el => describe(label(el) || el) || el.value);
            details = numbered(plan.labels);
            instruction = qType === 'multiple' ? 'Номери всіх правильних варіантів.' : 'Один номер правильного варіанта.';
        } else if (['matching','connector'].includes(qType) && !selects.length) {
            const items = cards.length ? cards : blocks;
            const right = el => el.matches('.desc') || el.closest('.v-col-last')
                || /^[А-ЯІЇЄA-Z]/i.test(extractCleanText(el.querySelector('.v-block-answers-table-numb')));
            plan.nodes = items.filter(el => !right(el));
            plan.right = items.filter(right);
            details = 'Ліворуч:\n' + numbered(plan.nodes.map(describe)) + '\nПраворуч:\n' + numbered(plan.right.map(describe));
            instruction = 'Для кожного лівого елемента за порядком вкажи номер правого, 0 якщо пари немає. Не повторюй номер.';
        } else if (qType === 'words' || qType === 'ordering') {
            plan.nodes = words.length ? words : selects.length ? selects : sorted;
            plan.ranks = !!selects.length;
            plan.labels = plan.nodes.map(el => {
                const row = el.closest('.v-test-questions-select-block, tr, li');
                if (!row || !plan.ranks) return describe(el);
                const copy = row.cloneNode(true);
                copy.querySelectorAll('select').forEach(select => select.remove());
                return describe(copy);
            });
            details = numbered(plan.labels);
            instruction = 'Вкажи номери елементів у правильному порядку, кожен рівно один раз.';
        } else if (selects.length || qType === 'dropdown') {
            plan.nodes = selects;
            plan.options = selects.map(el => [...el.options].filter(o => !o.disabled && o.value !== '' && !/^(\?|оберіть|виберіть|select)/i.test(o.text.trim())));
            const rows = plan.options.length ? plan.options.map(opts => opts.map(o => o.text.trim()))
                : gaps.map(el => extractCleanText(el.querySelector('strong')).split(/,\s*/));
            plan.optionLabels = rows;
            details = rows.map((opts, i) => '[' + (i+1) + '] ' + numbered(opts)).join('\n');
            instruction = 'Для кожного пропуску вкажи номер відповіді з його власного списку.';
        } else if (qType === 'range') {
            plan.nodes = sliders;
            details = all('.range-mark-label').map(describe).join(' ') + ' ' + sliders.map(el =>
                JSON.stringify({ min: el.min || el.getAttribute('aria-valuemin') || 0, max: el.max || el.getAttribute('aria-valuemax') || 100, step: el.step || el.dataset.step || 1 })).join(' ');
            instruction = 'Вкажи числове значення для кожної шкали без одиниць виміру.';
        } else {
            plan.nodes = fields;
            details = numbered(fields.map(el => el.getAttribute('aria-label') || extractCleanText(label(el) || el.parentElement.querySelector('.control-label')) || el.placeholder || 'Відповідь'));
            instruction = qType === 'free' ? 'Дай повну відповідь на завдання одним текстовим рядком.'
                : 'Для кожного поля у порядку появи вкажи окремий рядок. Збережи коми, знаки та регістр.';
        }
        plan.count = plan.nodes.length || gaps.length || (['range','free'].includes(qType) ? 1 : 0);
        const count = plan.count;
        const formattedBody = [questionText, details, collectMathText([root])].filter(Boolean).join('\n');
        const rule = 'Тип: ' + qType + '. ' + instruction + ' Поверни лише JSON-масив без пояснень. Нумерація від 1. Кількість елементів завдання: ' + count;
        return { qType, questionText, formattedBody, imageUrls, plan, rule,
            signature: JSON.stringify(['vse2', qType, formattedBody, imageUrls, count]) };
    }

    function captureNaurokGroups() {
        const root = document.querySelector('#tb-app') || document.querySelector('.tb-game') || document;
        const groups = [...root.querySelectorAll('.tb-answers, .question-options, .quiz-answers, .tb-single-opts')].filter(visibleVse);
        const previews = groups.filter(el => el.matches('.tb-single-opts'));
        if (previews.length > 1) {
            const current = previews.find(el => el.getBoundingClientRect().bottom > 0 && el.getBoundingClientRect().top < innerHeight) || previews[0];
            groups.splice(0, groups.length, current);
        }
        if (!groups.length) return null;
        const titles = [...root.querySelectorAll('.tb-question-text,.question-text,.quiz-question-text,.tb-single-q-text')].filter(visibleVse);
        const parts = [];
        for (const group of groups) {
            const title = titles.filter(t => t.compareDocumentPosition(group) & Node.DOCUMENT_POSITION_FOLLOWING).pop();
            if (!title) return null;
            let nodes = [...group.querySelectorAll('.tb-answer,.tb-single-opt,.answer-option,[role=radio],[role=checkbox]')].filter(visibleVse);
            nodes = nodes.filter(el => !nodes.some(parent => parent !== el && parent.contains(el)));
            if (nodes.length < 2) return null;
            const labels = nodes.map((el,i) => {
                const key = extractCleanText(el.querySelector('.tb-answer-key')) || LETTERS_LAT[i] || i+1;
                return key + ') ' + (extractCleanText(el.querySelector('.tb-rich') || el) || el.querySelector('img')?.alt || '[зображення]');
            });
            const section = group.closest('.tb-question,.question-item,.quiz-question,.tb-single-q, .tb-game') || group.parentElement;
            const hint = [title.innerText, group.getAttribute('aria-label'), ...[...section.querySelectorAll('.tb-question-hint,.tb-hint,.question-hint,.tb-question-type,.tb-chip,.tb-instruction')].filter(visibleVse).map(el => el.innerText)].join(' ');
            const multiple = group.matches('.is-multiple,.is-check,.is-multi,[data-type=multiple],[aria-multiselectable=true]')
                || nodes.some(el => el.matches('[role=checkbox],input[type=checkbox]') || el.querySelector('input[type=checkbox],.is-check,.tb-answer-checkbox'))
                || /кілька|декілька|оберіть\s+(усі|всі)|кількох|несколько|выберите все|multiple|дві правильн|три правильн/i.test(hint);
            parts.push({ title, group, nodes, labels, multiple });
        }
        const roots = [...new Set(parts.flatMap(p => [p.title, p.group]))];
        const imageUrls = collectContentImages(roots);
        const formattedBody = parts.map((p,i) => 'Питання ' + (i+1) + (p.multiple ? ' (кілька відповідей)' : ' (одна відповідь)') +
            '\n' + extractCleanText(p.title) + '\n' + p.labels.map((label,j) => (j+1) + '. ' + label).join('\n')).join('\n\n') + collectMathText(roots);
        return { qType: parts.length > 1 ? 'groups' : parts[0].multiple ? 'multiple' : 'single',
            questionText: extractCleanText(parts[0].title), formattedBody, imageUrls,
            signature: JSON.stringify(['naurok2', formattedBody, imageUrls]),
            plan: { type: 'groups', parts, root, preview: !!previews.length, nodes: parts.flatMap(p => p.nodes) },
            rule: 'Поверни лише JSON. Для кожного питання дай масив номерів правильних варіантів від 1, без літер. ' +
                (parts.length === 1 ? 'Один масив, наприклад [2].' : 'Масив з ' + parts.length + ' масивів у порядку питань, наприклад [[2],[1,3]].') };
    }

    function decodePlan(raw, plan) {
        const data = JSON.parse(String(raw).trim().replace(/^\x60{3}(?:json)?\s*|\s*\x60{3}$/gi, ''));
        const values = Array.isArray(data) ? data : [data];
        const { nodes, type } = plan;
        const index = (n, max) => Number.isInteger(n) && n >= 1 && n <= max;
        const unique = a => new Set(a).size === a.length;
        const choices = (a, count, multi) => Array.isArray(a) && a.length && (multi || a.length === 1)
            && unique(a) && a.every(n => index(n, count));
        let valid = false, display = '';
        if (type === 'groups') {
            const answers = plan.parts.length === 1 && !Array.isArray(values[0]) ? [values] : values;
            valid = answers.length === plan.parts.length && answers.every((a,i) => choices(a, plan.parts[i].nodes.length, plan.parts[i].multiple));
            if (valid) return { values: answers, display: answers.map((a,i) =>
                (answers.length > 1 ? (i+1) + '. ' : '') + a.map(n => plan.parts[i].labels[n-1]).join(', ')).join('\n') };
        } else if (['single','multiple','boolean'].includes(type)) {
            valid = choices(values, nodes.length, type === 'multiple');
            display = values.map(n => plan.labels[n-1]).join(', ');
        } else if (plan.right) {
            valid = values.length === nodes.length && values.every(n => n === 0 || index(n, plan.right.length))
                && unique(values.filter(Boolean)) && values.some(Boolean) && (type !== 'connector' || !values.includes(0));
            display = values.map((n,i) => (i+1) + ' → ' + (n || '—')).join(', ');
        } else if (plan.options) {
            valid = values.length === plan.optionLabels.length && values.every((n,i) => index(n, plan.optionLabels[i].length));
            if (valid) display = values.map((n,i) => plan.optionLabels[i][n-1]).join(' · ');
        } else if (type === 'ordering' || type === 'words') {
            valid = values.length === nodes.length && choices(values, nodes.length, true);
            display = values.map(n => plan.labels[n-1]).join(type === 'words' ? ' ' : ' → ');
        } else {
            valid = values.length === plan.count && values.every(v =>
                (typeof v === 'string' || typeof v === 'number') && String(v).trim() !== '');
            display = values.join(' · ');
        }
        if (!valid || !plan.count) throw Error('Неполный или неверный ответ');
        return { values, display };
    }

    function optionSelected(el) {
        return el.matches(':checked,.active,.selected,.is-selected,.is-active,.checked,.is-checked,.matched,.connected,[aria-selected=true],[aria-pressed=true],[aria-checked=true]')
            || !!el.querySelector('input:checked');
    }

    async function applyPlan(plan, values) {
        const { nodes, type } = plan;
        const wait = () => new Promise(resolve => setTimeout(resolve, 100));
        if (plan.preview || !nodes.length || nodes.some(el => !el.isConnected || el.matches(':disabled,[readonly],[aria-disabled=true]'))) return false;
        if (type === 'groups' || ['single','multiple','boolean'].includes(type)) {
            const parts = plan.parts || [{ nodes, multiple: type === 'multiple' }];
            for (const [i, part] of parts.entries()) {
                const wanted = plan.parts ? values[i] : values;
                for (const [j, el] of part.nodes.entries()) {
                    const choose = wanted.includes(j+1);
                    if (!el.isConnected) return false;
                    if ((choose || part.multiple) && optionSelected(el) !== choose) {
                        el.click();
                        await wait();
                    }
                }
            }
            plan.confirmed = () => parts.every((part,i) => part.nodes.every((el,j) =>
                el.isConnected && optionSelected(el) === (plan.parts ? values[i] : values).includes(j+1)));
            return plan.confirmed();
        }
        if (plan.right) {
            for (const [i,n] of values.entries()) {
                if (!n) continue;
                nodes[i].click();
                await wait();
                plan.right[n-1].click();
                await wait();
            }
            plan.confirmed = () => values.every((n,i) => !n || (optionSelected(nodes[i]) && optionSelected(plan.right[n-1])));
            return plan.confirmed();
        }
        if (type === 'words' || (type === 'ordering' && !plan.ranks)) {
            const desired = values.map(n => nodes[n-1]);
            const current = () => [...plan.root.querySelectorAll('*')].filter(el => nodes.includes(el));
            if (type === 'words' && !nodes[0].closest('.ui-sortable') && !nodes[0].draggable) {
                for (const el of desired) { el.click(); await wait(); }
            } else {
                for (const [i,el] of desired.entries()) {
                    const target = current()[i];
                    if (!target) return false;
                    if (target !== el) {
                        dragSortableItem(el.querySelector('.ui-sortable-handle') || el, target, false);
                        await wait();
                    }
                }
            }
            plan.confirmed = () => {
                const order = current();
                return desired.every((el,i) => order[i] === el) && (type !== 'words' || nodes.every(optionSelected)
                    || nodes.every(el => !el.closest('.word-queue-test_question_sentence-row')));
            };
            return plan.confirmed();
        }

        // A custom ARIA slider has no native value setter. Only accept a value
        // confirmed by the widget after its own keyboard handler runs.
        if (type === 'range' && nodes.some(el => el.matches('[role=slider]:not(input)'))) {
            if (nodes.length !== 1) return false;
            const slider = nodes[0];
            const read = () => Number(slider.getAttribute('aria-valuenow'));
            const start = read(), end = Number(String(values[0]).replace(',', '.'));
            const step = Number(slider.dataset.step || 1);
            const steps = Math.abs(end - start) / step;
            if (!slider.hasAttribute('aria-valuenow') || !Number.isFinite(end) || !(step > 0)
                || end < Number(slider.getAttribute('aria-valuemin') ?? 0)
                || end > Number(slider.getAttribute('aria-valuemax') ?? 100)
                || steps > 200 || Math.abs(steps - Math.round(steps)) > 1e-6) return false;
            const key = end > start ? 'ArrowRight' : 'ArrowLeft';
            for (let i = 0; i < Math.round(steps); i++) {
                const previous = read();
                for (const event of ['keydown','keyup']) {
                    slider.dispatchEvent(new KeyboardEvent(event, {key, code:key, bubbles:true, cancelable:true}));
                }
                await new Promise(resolve => setTimeout(resolve, 16));
                if (!slider.isConnected || Math.abs(read()-end) >= Math.abs(previous-end)) return false;
                if (Math.abs(read()-end) < 1e-6) break;
            }
            plan.confirmed = () => slider.isConnected && Math.abs(read()-end) < 1e-6;
            return plan.confirmed();
        }

        // Resolve every value before the first edit. A position list is the inverse of item order.
        const edits = nodes.map((el,i) => {
            if (plan.ranks) {
                const rank = values.indexOf(i+1)+1;
                const option = [...el.options].find(o => !o.disabled && Number(o.text.trim()) === rank);
                return option?.value;
            }
            if (plan.options) return plan.options[i][values[i]-1].value;
            const value = String(values[i]);
            if (el.matches('input[type=range], input[type=number]')) {
                const probe = el.cloneNode();
                const numeric = value.replace(',', '.');
                probe.value = numeric;
                if (!numeric.trim() || !probe.value || !probe.validity.valid || Number(probe.value) !== Number(numeric)) return;
                return probe.value;
            }
            if (el.maxLength >= 0 && value.length > el.maxLength) return;
            return value;
        });
        if (edits.some(v => v === undefined)) return false;
        for (const [i,el] of nodes.entries()) {
            if (!el.isConnected) return false;
            if (el.isContentEditable) el.textContent = edits[i];
            else Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value').set.call(el, edits[i]);
            for (const event of ['input','change']) el.dispatchEvent(new Event(event, { bubbles: true }));
        }
        await wait();
        plan.confirmed = () => nodes.every((el,i) => el.isConnected && (el.isContentEditable ? el.textContent : el.value) === edits[i]
            && (!el.validity || el.validity.valid));
        return plan.confirmed();
    }

    function captureQuestionData(forceManual = false) {
        const hudEl = uiById('gemini-direct-hud');
        const modalEl = uiById('gemini-key-modal');
        const isOutsideHUD = el => (!hudEl || !hudEl.contains(el)) && (!modalEl || !modalEl.contains(el));

        // 0. Проверяем, выделил ли пользователь текст вручную прямо сейчас
        const activeSel = window.getSelection() ? window.getSelection().toString().trim() : "";
        if (activeSel.length >= 6 && (!hudEl || !hudEl.contains(window.getSelection().anchorNode))) {
            return {
                qType: 'auto',
                questionText: activeSel,
                formattedBody: activeSel,
                signature: activeSel.replace(/\s+/g, ' '),
                imageUrls: []
            };
        }

        if (isNaurokHost()) {
            return captureNaurokGroups() || captureNaurokQuestion(getNaurokGameRoot());
        }

        const structured = captureVse();
        if (structured) return structured.unsupported ? null : structured;

        // 1. Поиск заголовка/формулировки вопроса
        const qTitleSelectors = [
            '.v-test-question',
            '.c-test-question',
            '.test-question',
            '.b-test__question',
            '.v-test-questions-title',
            '.v-quest-title',
            '[class*="test-question"]',
            '[class*="quiz-question"]'
        ];

        let qTitleEl = null;
        let qTitle = "";
        for (const s of qTitleSelectors) {
            const el = document.querySelector(s);
            if (el && isOutsideHUD(el) && isVisibleElement(el)) {
                const txt = extractCleanText(el);
                if (txt.length >= 4) {
                    qTitleEl = el;
                    qTitle = txt;
                    break;
                }
            }
        }

        // Основной блок вопроса
        const fullContainers = [
            '.v-test-go',
            '.v-test-container',
            '.question-item',
            '.b-test-item',
            'form.test-form',
            '.v-block-test'
        ];
        let mainContainer = null;
        for (const sel of fullContainers) {
            const el = document.querySelector(sel);
            if (el && isOutsideHUD(el) && isVisibleElement(el) && extractCleanText(el).length > 10) {
                mainContainer = el;
                break;
            }
        }

        // Проверка типа: Соответствие (Matching)
        const crossWrap = document.querySelector('.v-block-answers-cross-wrapper, .v-cross-wrap, .question-match-quest_container, .n-cross-wrap-kahhot, .v-block-answers-cross');
        const selects = Array.from(document.querySelectorAll('select, .v-test-questions-select-block select')).filter(el => isOutsideHUD(el) && isVisibleElement(el) && !el.closest('header, nav, .search, #search, .lang-switch'));
        const sortItems = Array.from(document.querySelectorAll('.v-sort-item, .ui-sortable-handle, [class*="sort-item"], [data-sort]')).filter(el => isOutsideHUD(el) && isVisibleElement(el));

        const combinedLower = (qTitle + " " + (mainContainer ? extractCleanText(mainContainer) : "")).toLowerCase();
        const isOrderingHint = /послідовн|хронолог|порядок|розташуй|встановіть\s+черговість/i.test(combinedLower);

        // Собираем картинки из блока вопроса и вариантов
        const imageRoots = [qTitleEl, crossWrap, mainContainer].filter(Boolean);
        let options = findOptionElements(mainContainer);
        options.forEach(o => { if (o.el) imageRoots.push(o.el); });
        const imageUrls = collectContentImages(imageRoots);
        // Формулы MathJax/LaTeX из области вопроса добавляем в текст задания
        const mathBlock = collectMathText(imageRoots);

        // А) Соответствие (Matching cross-wrapper или selects/matrix)
        if (crossWrap && isOutsideHUD(crossWrap) && isVisibleElement(crossWrap)) {
            const wrapTxt = extractCleanText(crossWrap);
            if (wrapTxt.length > 4) {
                const title = qTitle || "Встановіть відповідність:";
                const body = `${title}\n\n${wrapTxt}${mathBlock}`;
                return {
                    qType: isOrderingHint ? 'ordering' : 'matching',
                    questionText: title,
                    formattedBody: body,
                    signature: (body + "|" + imageUrls.join(',')).replace(/\s+/g, ' '),
                    imageUrls
                };
            }
        }

        // Б) Select dropdowns (Matching или Ordering)
        if (selects.length >= 2) {
            let selectSummary = "";
            selects.forEach((sel, idx) => {
                const row = sel.closest('tr, .row, .v-row, .v-block-answers-item, li, div') || sel.parentElement;
                const rowTxt = row ? extractCleanText(row).replace(extractCleanText(sel), '').trim() : `Позиція ${idx + 1}`;
                const optList = Array.from(sel.options)
                    .filter(o => o.value !== '' && !/оберіть|виберіть|select/i.test(o.text))
                    .map((o, oi) => `${LETTERS_CYR[oi] || (oi + 1)}) ${o.text.trim()}`);
                selectSummary += `${idx + 1}. ${rowTxt || `Елемент ${idx + 1}`}` + (idx === 0 && optList.length ? `\nВаріанти вибору:\n${optList.join('\n')}` : '') + `\n`;
            });
            const title = qTitle || (isOrderingHint ? "Встановіть правильну послідовність:" : "Встановіть відповідність:");
            const body = `${title}\n\n${selectSummary.trim()}${mathBlock}`;
            return {
                qType: isOrderingHint ? 'ordering' : 'matching',
                questionText: title,
                formattedBody: body,
                signature: (body + "|" + imageUrls.join(',')).replace(/\s+/g, ' '),
                imageUrls
            };
        }

        // В) Sortable / Ordering элементы
        if (sortItems.length >= 2 || (isOrderingHint && options.length >= 2)) {
            const list = sortItems.length >= 2 ? sortItems.map((el, i) => ({ el, text: extractCleanText(el) })) : options;
            const lines = list.map((o, i) => `${LETTERS_CYR[i] || (i + 1)}) ${o.text.replace(/^[А-ЯA-Z0-9][\)\.]\s*/, '')}`);
            const body = `${qTitle || "Розташуйте в правильній послідовності:"}\n\nЕлементи:\n${lines.join('\n')}${mathBlock}`;
            return {
                qType: 'ordering',
                questionText: qTitle || body,
                formattedBody: body,
                signature: (body + "|" + imageUrls.join(',')).replace(/\s+/g, ' '),
                imageUrls
            };
        }

        // Г) Одиночный или Множественный выбор (с точным форматированием вариантов)
        if (options.length >= 2) {
            const hasCheckboxes = options.some(o => o.input && o.input.type === 'checkbox') ||
                /кілька\s+правильних|декілька\s+варіантів|кілька\s+варіантів|оберіть\s+усі|multiple/i.test(combinedLower);

            const formattedOpts = options.map((opt, idx) => {
                const t = opt.text.trim();
                const letter = LETTERS_CYR[idx] || String(idx + 1);
                const imgInside = opt.el && opt.el.querySelector('img') ? ' [Зображення до варіанта]' : '';
                if (/^[А-Яа-яЄєІіЇїA-Za-z0-9](?:[\)\.]|\n)/.test(t)) {
                    return `${t.replace(/^([А-Яа-яЄєІіЇїA-Za-z0-9])\n+/, '$1) ')}${imgInside}`;
                }
                return `${letter}) ${t || '[Варіант без тексту]'}${imgInside}`;
            });

            let stem = qTitle;
            const stemScope = mainContainer || (options[0].el ? (options[0].el.closest('form, .block, .container, section, main') || options[0].el.parentElement?.parentElement?.parentElement) : null);
            if (!stem && stemScope) {
                const clone = stemScope.cloneNode(true);
                clone.querySelectorAll('#gemini-direct-hud, #gemini-key-modal, .v-test-timer, .c-test-timer, [class*="timer"], .v-test-go-body-test-button, .v-block-answers, .c-test-answers, .b-test-answers, .v-test-answers-item, input, label, script, style').forEach(n => n.remove());
                stem = (clone.textContent || "").replace(/\s+/g, ' ').trim();
            }

            const body = `${stem ? stem + "\n\n" : ""}Варіанти відповідей:\n${formattedOpts.join('\n')}${mathBlock}`;
            const answerOptions = options.map((option, index) => {
                const match = option.text.trim().match(/^([А-Яа-яЄєІіЇїA-Za-z0-9])(?:[\)\.]\s*|\n+)(.*)$/);
                return {
                    key: match ? match[1] : LETTERS_CYR[index] || String(index + 1),
                    text: match ? match[2].trim() : option.text.trim(),
                    el: option.el
                };
            });
            return {
                qType: hasCheckboxes ? 'multiple' : 'single',
                questionText: stem || body,
                formattedBody: body,
                signature: (body + "|" + imageUrls.join(',')).replace(/\s+/g, ' '),
                imageUrls,
                answerOptions
            };
        }

        // Д) Открытый ввод текста / числа (если нет опций)
        const textInputs = Array.from(document.querySelectorAll('input[type="text"], input[type="number"], textarea'))
            .filter(el => isOutsideHUD(el) && isVisibleElement(el) && !el.closest('header, nav, .search, #search'));

        if (textInputs.length > 0 && qTitle) {
            return {
                qType: 'text',
                questionText: qTitle,
                formattedBody: qTitle + mathBlock,
                signature: (qTitle + "|text|" + imageUrls.join(',')).replace(/\s+/g, ' '),
                imageUrls
            };
        }

        // Е) Резервный захват полного контейнера (классический режим v9.5)
        if (mainContainer) {
            const clone = mainContainer.cloneNode(true);
            clone.querySelectorAll('#gemini-direct-hud, #gemini-key-modal, .v-test-timer, .c-test-timer, [class*="timer"], .v-test-go-body-test-button, script, style').forEach(n => n.remove());
            const txt = (mainContainer.innerText || clone.textContent || "").trim();
            if (txt.length >= 10) {
                return {
                    qType: textInputs.length > 0 ? 'text' : 'auto',
                    questionText: qTitle || txt,
                    formattedBody: txt + mathBlock,
                    signature: (txt + "|" + imageUrls.join(',')).replace(/\s+/g, ' '),
                    imageUrls
                };
            }
        }

        // Ж) Fallback на старое выделение текста если автоматика ничего не нашла
        if (forceManual && savedSelectedText && savedSelectedText.length > 4) {
            return {
                qType: 'auto',
                questionText: savedSelectedText,
                formattedBody: savedSelectedText,
                signature: savedSelectedText.replace(/\s+/g, ' '),
                imageUrls: []
            };
        }

        return null;
    }

    // ==================== ТАЙМЕР И УМНАЯ ЗАДЕРЖКА ====================
    function getRemainingTestTimeSeconds() {
        const hudEl = uiById('gemini-direct-hud');
        const timerSelectors = ['.c-test-timer', '.test-timer', '.b-test__timer', '[class*="timer"]', '.v-test-timer'];
        for (const sel of timerSelectors) {
            const el = document.querySelector(sel);
            if (el && (!hudEl || !hudEl.contains(el))) {
                const m = (el.innerText || '').match(/\b(\d{1,2}):(\d{2})(?::(\d{2}))?\b/);
                if (m) {
                    return m[3] !== undefined ? parseInt(m[1]) * 3600 + parseInt(m[2]) * 60 + parseInt(m[3]) : parseInt(m[1]) * 60 + parseInt(m[2]);
                }
            }
        }
        return null;
    }

    function calculateSmartDelay(questionText, remainingSec) {
        if (!smartDelayEnabled || delayProfile === 'none') return 0;
        if (isNaurokHost() && delayProfile === 'smart') return 1;
        if (delayProfile === 'fast') {
            if (remainingSec !== null && remainingSec < 60) return 1;
            return 2 + Math.floor(Math.random() * 3); // 2-4 сек
        }

        const qLen = (questionText || '').length;
        let readingTime = Math.min(8, Math.max(3, Math.round(qLen / 30)));
        let thinkTime = 5 + Math.floor(Math.random() * 7); // 5-11 сек
        let total = readingTime + thinkTime;

        if (remainingSec !== null) {
            if (remainingSec < 90) {
                total = 1;
            } else if (remainingSec < 240) {
                total = Math.min(total, 4 + Math.floor(Math.random() * 2));
            } else if (remainingSec < 600) {
                total = Math.min(total, 6 + Math.floor(Math.random() * 4));
            }
        }
        return Math.max(1, Math.round(total));
    }

    function getQuizTopic() {
        if (detectedQuizTopic) return detectedQuizTopic;
        let title = (document.title || '').replace(/Всеосвіта/i, '').replace(/[-–|]/g, ' ').trim();
        return title.length > 3 ? title : "";
    }

    // ==================== КЛИКИ И ПОДСВЕТКА ====================
    function safeClick(element) {
        if (!element) return;
        try { element.scrollIntoView({ behavior: 'smooth', block: 'center' }); } catch (e) {}

        const win = (typeof unsafeWindow !== 'undefined' ? unsafeWindow : window);
        const PointerEvt = win.PointerEvent || window.PointerEvent;
        const MouseEvt = win.MouseEvent || window.MouseEvent;

        if (PointerEvt) {
            try {
                element.dispatchEvent(new PointerEvt('pointerdown', { bubbles: true, cancelable: true, isPrimary: true, button: 0 }));
                element.dispatchEvent(new PointerEvt('pointerup', { bubbles: true, cancelable: true, isPrimary: true, button: 0 }));
            } catch (err) {}
        }

        if (MouseEvt) {
            ['mousedown', 'mouseup'].forEach(name => {
                try {
                    element.dispatchEvent(new MouseEvt(name, { bubbles: true, cancelable: true, button: 0, view: win }));
                } catch (err) {
                    try { element.dispatchEvent(new MouseEvent(name, { bubbles: true, cancelable: true, button: 0 })); } catch (e) {}
                }
            });
        }

        try {
            if (typeof element.click === 'function') element.click();
            else element.dispatchEvent(new MouseEvt('click', { bubbles:true, cancelable:true }));
        } catch (e) {}
    }

    function highlightElement(el, badgeText = null) {
        if (!el || !el.style) return;
        try {
            el.style.transition = 'all 0.3s ease';
            el.style.outline = '3px solid #22c55e';
            el.style.backgroundColor = 'rgba(34, 197, 94, 0.2)';
            if (badgeText) {
                let oldBadge = el.querySelector('.gemini-order-badge');
                if (oldBadge) oldBadge.remove();
                const badge = document.createElement('span');
                badge.className = 'gemini-order-badge';
                badge.innerText = badgeText;
                badge.style.cssText = 'display:inline-block; background:#16a34a; color:#fff; font-weight:bold; font-size:12px; padding:2px 7px; border-radius:6px; margin-right:6px;';
                el.prepend(badge);
            }
        } catch (e) {}
    }

    // ==================== ПАРСЕР ОТВЕТА ====================
    function parseAnswer(ans, expectedType = 'auto') {
        if (!ans) return { type: 'unknown', raw: '' };
        const clean = sanitizeAnswer(ans);

        // 1. Пары соответствия: "1-Г, 2-Б, 3-В, 4-А"
        const matchPairs = [];
        const pairRegex = /(\d+)[\s:\-–—]+([А-Яа-яЄєІіЇїA-Za-z])/g;
        let match;
        while ((match = pairRegex.exec(clean)) !== null) {
            matchPairs.push([parseInt(match[1], 10), match[2].toUpperCase()]);
        }
        if (matchPairs.length >= 2) {
            return {
                type: expectedType === 'ordering' ? 'ordering_pairs' : 'matching',
                pairs: matchPairs,
                letters: matchPairs.map(p => p[1]),
                raw: clean
            };
        }

        // 2. Последовательность: "В, А, Г, Б" или "1, 3, 2, 4"
        if (expectedType === 'ordering') {
            const tokens = clean.split(/[,;\->→\s]+/).map(t => t.trim().replace(/[\)\.]/g, '').toUpperCase()).filter(t => /^[А-ЯЄІЇA-Z0-9]$/.test(t));
            if (tokens.length >= 2) {
                return { type: 'ordering', sequence: tokens, raw: clean };
            }
        }

        // 3. Множественный выбор: "А, В" или "а) текст, в) текст"
        if (expectedType === 'multiple' || clean.includes(',') || clean.includes(';') || clean.includes('\n')) {
            const tokens = clean.split(/[,;\n]+/).map(t => t.trim()).filter(Boolean);
            const letters = [];
            for (const tok of tokens) {
                const m = tok.match(/^([А-Яа-яЄєІіЇїA-Za-z0-9])(?:[\)\.\:\n]|$)/);
                if (m) letters.push(m[1].toUpperCase());
            }
            if (letters.length >= 2 && (expectedType === 'multiple' || letters.length === tokens.length)) {
                return { type: 'multiple', letters: [...new Set(letters)], raw: clean };
            }
        }

        // 4. Открытый текст
        if (expectedType === 'text') {
            return { type: 'text', raw: clean.replace(/^["«']|["»']$/g, '').trim() };
        }

        // 5. Одиночный выбор: "Б) 1991" или просто "Б" (без ложного срабатывания на "У Карпатах")
        const strongLead = clean.match(/^([А-Яа-яЄєІіЇїA-Za-z0-9])(?:[\)\.\:\-–\n]|$)/);
        const spaceLead = !strongLead ? clean.match(/^([АБВГДЕЄЖЗA-G1-9])\s+\S/i) : null;
        const leadLetter = strongLead ? strongLead[1].toUpperCase() : (spaceLead ? spaceLead[1].toUpperCase() : null);

        return {
            type: 'single',
            letter: leadLetter,
            hasStrongPrefix: Boolean(strongLead),
            raw: clean
        };
    }

    function findOptionIndexByLetter(letter, options) {
        if (!letter || !options || options.length === 0) return -1;
        const lettr = letter.trim().toUpperCase();

        for (let i = 0; i < options.length; i++) {
            if (String(options[i].key || '').trim().toUpperCase() === lettr) return i;
        }

        if (isNaurokHost() && options.every(option => /^[A-Z]$/.test(String(option.key || '').trim()))) {
            const latinLookalikes = { 'А': 'A', 'В': 'B', 'С': 'C', 'Е': 'E', 'К': 'K', 'М': 'M', 'Н': 'H', 'О': 'O', 'Р': 'P', 'Т': 'T', 'Х': 'X' };
            const latinKey = latinLookalikes[lettr];
            if (latinKey) {
                const index = options.findIndex(option => option.key === latinKey);
                if (index >= 0) return index;
            }
        }

        // 1. По явному префиксу текста: "А) ...", "А. ..."
        for (let i = 0; i < options.length; i++) {
            const optText = options[i].text.trim().toUpperCase();
            if (optText.startsWith(lettr + ')') || optText.startsWith(lettr + '.') || optText.startsWith(lettr + ' ') || optText.startsWith(lettr + '\n') || optText === lettr) {
                return i;
            }
        }

        // 2. По алфавитному или числовому индексу
        let idx = LETTERS_CYR.indexOf(lettr);
        if (idx === -1) idx = LETTERS_LAT.indexOf(lettr);
        if (idx === -1 && /^[1-9]$/.test(lettr)) idx = parseInt(lettr, 10) - 1;
        if (idx === -1) {
            // Римская нумерация вариантов (I–X), частая в 5+ вариантах
            const ROMAN = ['I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII', 'IX', 'X'];
            const ri = ROMAN.indexOf(lettr);
            if (ri !== -1) idx = ri;
        }
        if (idx >= 0 && idx < options.length) {
            return idx;
        }

        // 3. По value у input
        for (let i = 0; i < options.length; i++) {
            if (options[i].input && (options[i].input.value || '').toUpperCase() === lettr) {
                return i;
            }
        }

        return -1;
    }

    function findMatchingBlock(identifier) {
        const hudEl = uiById('gemini-direct-hud');
        const idStr = String(identifier).trim().toUpperCase();

        const crossBlocks = Array.from(document.querySelectorAll('.v-block-answers-cross-block, .rk-cross__item, .matcher_item-content-box, .v-block-answers-table-numb, [class*="cross-block"]'))
            .filter(el => !hudEl || !hudEl.contains(el));

        for (const el of crossBlocks) {
            const numb = el.querySelector('.v-block-answers-table-numb, .numb-item, b, strong, i');
            if (numb) {
                const t = numb.innerText.trim().toUpperCase().replace(/[\)\.]/g, '');
                if (t === idStr) return el;
            }
            const selfText = (el.innerText || '').trim().toUpperCase().replace(/[\)\.]/g, '');
            if (selfText === idStr) return el;
        }

        const allItems = Array.from(document.querySelectorAll('.v-col-6 > div, .v-col-6 > p, .v-col-6 > li, .v-col-6, [class*="cross_row"] > *'))
            .filter(el => !hudEl || !hudEl.contains(el));

        for (const el of allItems) {
            if (el.children.length > 5) continue;
            const txt = (el.innerText || '').trim().toUpperCase();
            if (txt.startsWith(idStr + ')') || txt.startsWith(idStr + '.') || txt.startsWith(idStr + ' ') || txt.startsWith(idStr + '\n')) {
                return el;
            }
        }
        return null;
    }

    // Select'ы строго внутри блока вопроса (защита от фильтров/языковых select страницы)
    function getQuestionSelects(hudEl, scopeRoot = null) {
        const visible = el => (!hudEl || !hudEl.contains(el)) && isVisibleElement(el);
        if (scopeRoot) return Array.from(scopeRoot.querySelectorAll('select')).filter(visible);
        const containers = document.querySelectorAll('.v-test-container, .v-block-test, form.test-form, .question-item, .v-block-answers-cross-wrapper, .v-cross-wrap, .v-test-questions-select-block');
        const scoped = [];
        for (const c of containers) {
            scoped.push(...Array.from(c.querySelectorAll('select')).filter(visible));
        }
        if (scoped.length > 0) return scoped;
        return Array.from(document.querySelectorAll('select')).filter(el => visible(el) && !el.closest('header, nav, .search, #search, .v-header, .lang-switch'));
    }

    // Эмуляция jQuery UI sortable drag-and-drop (ordering): pointer/mouse события,
    // ui-sortable слушает именно события мыши, а не порядок DOM
    function dragSortableItem(handleEl, targetEl, dropBottomHalf) {
        try {
            const r1 = handleEl.getBoundingClientRect();
            const r2 = targetEl.getBoundingClientRect();
            if (!r1.width || !r2.width) return false;
            const startX = r1.left + r1.width / 2;
            const startY = r1.top + r1.height / 2;
            const endX = r2.left + r2.width / 2;
            const endY = dropBottomHalf ? r2.bottom - Math.max(2, r2.height * 0.2) : r2.top + Math.max(2, r2.height * 0.2);
            const mk = (type, x, y, target) => {
                const win = (typeof unsafeWindow !== 'undefined' ? unsafeWindow : window);
                const P = win.PointerEvent || window.PointerEvent;
                const M = win.MouseEvent || window.MouseEvent;
                const opts = { bubbles: true, cancelable: true, button: 0, buttons: type === 'pointerup' || type === 'mouseup' ? 0 : 1, clientX: x, clientY: y, view: window };
                try { if (P) (target || handleEl).dispatchEvent(new P(type === 'mousedown' ? 'pointerdown' : type === 'mousemove' ? 'pointermove' : 'pointerup', { ...opts, pointerId: 1, pointerType: 'mouse', isPrimary: true })); } catch (e) {}
                try { (target || handleEl).dispatchEvent(new M(type, opts)); } catch (e) {}
            };
            mk('mousedown', startX, startY);
            mk('mousemove', startX, startY + 1, document);
            const steps = 6;
            for (let s = 1; s <= steps; s++) {
                const x = startX + (endX - startX) * (s / steps);
                const y = startY + (endY - startY) * (s / steps);
                mk('mousemove', x, y, document);
            }
            mk('mousemove', endX, endY, document);
            mk('mouseup', endX, endY, document);
            return true;
        } catch (e) {
            return false;
        }
    }

    // Применение последовательности к ui-sortable: позиция за позицией
    async function applySortableOrdering(sortItems, sequence) {
        try {
            // Массив id исходных элементов в нужном порядке
            const desired = [];
            for (const letter of sequence) {
                const idx = findOptionIndexByLetter(letter, sortItems.map(el => ({ el, text: extractCleanText(el), clickable: el })));
                if (idx < 0) return false;
                desired.push(sortItems[idx]);
            }
            let moved = 0;
            for (let pos = 0; pos < desired.length; pos++) {
                const current = Array.from(sortItems[0].parentElement.children).filter(c => sortItems.includes(c));
                const targetNow = desired[pos];
                const curIdx = current.indexOf(targetNow);
                if (curIdx === pos) continue;
                const dropRef = current[pos] === targetNow ? current[pos + 1] : current[pos];
                if (!dropRef) continue;
                const handle = targetNow.matches('.ui-sortable-handle') ? targetNow : (targetNow.querySelector('.ui-sortable-handle') || targetNow);
                const ok = dragSortableItem(handle, dropRef, curIdx < pos); // вверх — на верхнюю половину, вниз — на нижнюю
                if (ok) {
                    moved++;
                    await new Promise(r => setTimeout(r, 350)); // пауза, как ui-sortable.start требует между drag'ами
                }
            }
            return moved > 0;
        } catch (e) {
            return false;
        }
    }

    async function handleTextInput(answerText, scopeRoot = null) {
        try {
            const hudEl = uiById('gemini-direct-hud');
            const inputRoot = scopeRoot || document;
            const inputs = Array.from(inputRoot.querySelectorAll('input[type="text"], input[type="number"], textarea'))
                .filter(el => (!hudEl || !hudEl.contains(el)) && isVisibleElement(el) && !el.closest('header, nav, .search'));

            // Многополевой ввод (несколько пропусков): заполняем по порядку
            if (inputs.length > 1) {
                const parts = String(answerText).split(/\s*[;,]\s*|\n+/).map(s => s.trim()).filter(Boolean);
                let filled = 0;
                for (let i = 0; i < Math.min(inputs.length, parts.length); i++) {
                    try {
                        const el = inputs[i];
                        const proto = el.tagName === 'TEXTAREA' ? window.HTMLTextAreaElement.prototype : window.HTMLInputElement.prototype;
                        const nativeSetter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
                        if (nativeSetter) nativeSetter.call(el, parts[i]);
                        else el.value = parts[i];
                        el.dispatchEvent(new Event('input', { bubbles: true }));
                        el.dispatchEvent(new Event('change', { bubbles: true }));
                        highlightElement(el);
                        filled++;
                        await new Promise(r => setTimeout(r, 120));
                    } catch (err) {}
                }
                return filled > 0;
            }

            const textInput = inputs[0];
            if (!textInput) return false;

            const cleanVal = String(answerText).trim();
            const proto = textInput.tagName === 'TEXTAREA' ? window.HTMLTextAreaElement.prototype : window.HTMLInputElement.prototype;
            const nativeSetter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
            if (nativeSetter) {
                nativeSetter.call(textInput, cleanVal);
            } else {
                textInput.value = cleanVal;
            }
            textInput.focus();
            textInput.dispatchEvent(new Event('input', { bubbles: true }));
            textInput.dispatchEvent(new Event('change', { bubbles: true }));
            textInput.dispatchEvent(new KeyboardEvent('keyup', { bubbles: true }));
            highlightElement(textInput);
            return true;
        } catch (e) {
            return false;
        }
    }

    function resolveNaurokOption(answer, options) {
        if (!answer || !Array.isArray(options) || options.length === 0) return -1;

        const clean = String(answer).trim();
        const prefix = clean.match(/^([А-Яа-яЄєІіЇїA-Za-z0-9])(?:[\)\.\:\-–—]\s*|\s*$)(.*)$/);
        if (prefix) {
            const key = prefix[1].toUpperCase();
            const keyMatches = options
                .map((option, index) => ({ option, index }))
                .filter(({ option }) => String(option.key || '').toUpperCase() === key);
            if (keyMatches.length === 1) return keyMatches[0].index;
        }

        const answerText = (prefix ? prefix[2] : clean).replace(/\s+/g, ' ').trim().toLowerCase();
        if (answerText) {
            const textMatches = options
                .map((option, index) => ({ option, index }))
                .filter(({ option }) => String(option.text || '').replace(/\s+/g, ' ').trim().toLowerCase() === answerText);
            if (textMatches.length === 1) return textMatches[0].index;
        }

        if (prefix) {
            const latinLookalikes = { 'А': 'A', 'В': 'B', 'С': 'C', 'Е': 'E', 'К': 'K', 'М': 'M', 'Н': 'H', 'О': 'O', 'Р': 'P', 'Т': 'T', 'Х': 'X' };
            const key = latinLookalikes[prefix[1].toUpperCase()];
            const keyMatches = options
                .map((option, index) => ({ option, index }))
                .filter(({ option }) => String(option.key || '').toUpperCase() === key);
            if (key && keyMatches.length === 1) return keyMatches[0].index;
        }

        return -1;
    }

    function formatChoiceAnswer(answer, qData) {
        const clean = String(answer || '').trim();
        if (!qData || qData.qType !== 'single') return clean;

        if (Array.isArray(qData.answerOptions)) {
            const index = resolveNaurokOption(clean, qData.answerOptions);
            if (index >= 0) {
                const option = qData.answerOptions[index];
                return `Вариант ${option.key} (значение: ${option.text})`;
            }
        }

        const match = clean.match(/^([А-Яа-яЄєІіЇїA-Za-z0-9])\s*[\)\.]\s*(.+)$/);
        return match ? `Вариант ${match[1].toUpperCase()} (значение: ${match[2].trim()})` : clean;
    }

    // ==================== ПРИМЕНЕНИЕ ОТВЕТА (УНИВЕРСАЛЬНЫЙ РЕШАТЕЛЬ) ====================
    async function applyAutoAnswer(parsed) {
        if (!parsed) return false;
        const hudEl = uiById('gemini-direct-hud');
        const answerScope = isNaurokHost() ? getNaurokGameRoot() : null;

        // 1. Встановлення відповідності (Matching)
        if (parsed.type === 'matching' || parsed.type === 'ordering_pairs') {
            const pairs = parsed.pairs;

            // Способ А: Интерактивные кросс-блоки
            let clickedCount = 0;
            for (const [num, letter] of pairs) {
                const leftEl = findMatchingBlock(num);
                const rightEl = findMatchingBlock(letter);
                if (leftEl && rightEl) {
                    safeClick(leftEl);
                    highlightElement(leftEl);
                    await new Promise(r => setTimeout(r, 200));
                    safeClick(rightEl);
                    highlightElement(rightEl);
                    await new Promise(r => setTimeout(r, 200));
                    clickedCount++;
                }
            }
            if (clickedCount > 0) return true;

            // Способ Б: Выпадающие списки <select> (строго внутри блока вопроса)
            const selects = getQuestionSelects(hudEl, answerScope);
            if (selects.length > 0) {
                pairs.forEach(([num, letter]) => {
                    const sIdx = num - 1;
                    if (sIdx >= 0 && sIdx < selects.length) {
                        const sel = selects[sIdx];
                        const opts = Array.from(sel.options);
                        let opt = opts.find(o => {
                            const t = o.text.trim().toUpperCase();
                            return t === letter || t.startsWith(letter + ')') || t.startsWith(letter + '.') || t.startsWith(letter + ' ') || o.value.toUpperCase() === letter;
                        });
                        if (!opt) {
                            let lIdx = LETTERS_CYR.indexOf(letter);
                            if (lIdx === -1) lIdx = LETTERS_LAT.indexOf(letter);
                            const validOpts = opts.filter(o => o.value !== '' && !/оберіть|виберіть|select/i.test(o.text));
                            if (lIdx >= 0 && lIdx < validOpts.length) opt = validOpts[lIdx];
                        }
                        if (opt) {
                            sel.value = opt.value;
                            sel.dispatchEvent(new Event('change', { bubbles: true }));
                            sel.dispatchEvent(new Event('input', { bubbles: true }));
                            highlightElement(sel);
                        }
                    }
                });
                return true;
            }

            // Способ В: Табличная матрица радиокнопок
            const radios = Array.from((answerScope || document).querySelectorAll('input[type="radio"]')).filter(el => !hudEl || !hudEl.contains(el));
            const grouped = {};
            radios.forEach(r => {
                const name = r.name || 'default';
                if (!grouped[name]) grouped[name] = [];
                grouped[name].push(r);
            });
            const groupNames = Object.keys(grouped);
            if (groupNames.length >= 2 && grouped[groupNames[0]].length >= 3) {
                pairs.forEach(([num, letter]) => {
                    const rowIdx = num - 1;
                    let colIdx = LETTERS_CYR.indexOf(letter);
                    if (colIdx === -1) colIdx = LETTERS_LAT.indexOf(letter);
                    if (rowIdx >= 0 && rowIdx < groupNames.length && colIdx >= 0) {
                        const rowRadios = grouped[groupNames[rowIdx]];
                        if (colIdx < rowRadios.length) {
                            const radio = rowRadios[colIdx];
                            safeClick(radio.closest('label') || radio);
                            highlightElement(radio.closest('label') || radio);
                        }
                    }
                });
                return true;
            }
            return false;
        }

        // 2. Последовательности (Ordering)
        if (parsed.type === 'ordering') {
            const selects = getQuestionSelects(hudEl, answerScope);
            if (selects.length >= parsed.sequence.length) {
                parsed.sequence.forEach((letter, sIdx) => {
                    const sel = selects[sIdx];
                    const opts = Array.from(sel.options);
                    let opt = opts.find(o => {
                        const t = o.text.trim().toUpperCase();
                        return t.startsWith(letter + ')') || t.startsWith(letter + '.') || t === letter || o.value.toUpperCase() === letter;
                    });
                    if (!opt) {
                        let lIdx = LETTERS_CYR.indexOf(letter);
                        if (lIdx === -1) lIdx = LETTERS_LAT.indexOf(letter);
                        const validOpts = opts.filter(o => o.value !== '' && !/оберіть|виберіть/i.test(o.text));
                        if (lIdx >= 0 && lIdx < validOpts.length) opt = validOpts[lIdx];
                    }
                    if (opt) {
                        sel.value = opt.value;
                        sel.dispatchEvent(new Event('change', { bubbles: true }));
                        highlightElement(sel);
                    }
                });
                return true;
            }

            // Реальная сортировка drag-and-drop (jQuery UI sortable)
            const sortItemsDD = Array.from((answerScope || document).querySelectorAll('.ui-sortable .ui-sortable-handle, .ui-sortable > [class*="sort-item"], .v-sort-item'))
                .filter(el => (!hudEl || !hudEl.contains(el)) && isVisibleElement(el));
            if (sortItemsDD.length >= 2 && sortItemsDD.length >= parsed.sequence.length) {
                const okDD = await applySortableOrdering(sortItemsDD, parsed.sequence);
                if (okDD) {
                    sortItemsDD.forEach((el, i) => highlightElement(el, `#${i + 1}`));
                    return true;
                }
            }

            // Подсветка и нумерация элементов для сортировки / последовательного клика (fallback)
            const options = findOptionElements(answerScope);
            const sortItems = Array.from((answerScope || document).querySelectorAll('.v-sort-item, .ui-sortable-handle, [class*="sort-item"]')).filter(el => !hudEl || !hudEl.contains(el));
            const targetList = sortItems.length >= 2 ? sortItems.map(el => ({ el, clickable: el, text: extractCleanText(el) })) : options;
            if (targetList.length >= 2) {
                parsed.sequence.forEach((letter, orderIdx) => {
                    const idx = findOptionIndexByLetter(letter, targetList);
                    if (idx >= 0 && targetList[idx]) {
                        highlightElement(targetList[idx].el || targetList[idx].clickable, `#${orderIdx + 1}`);
                    }
                });
                return true;
            }
            return false;
        }

        // 3. Множественный выбор (Checkboxes)
        if (parsed.type === 'multiple') {
            const options = findOptionElements(answerScope);
            let count = 0;
            for (const lettr of parsed.letters) {
                const idx = findOptionIndexByLetter(lettr, options);
                if (idx >= 0 && idx < options.length) {
                    const item = options[idx];
                    if (item.input && item.input.type === 'checkbox') {
                        if (!item.input.checked) {
                            safeClick(isVisibleElement(item.input) ? item.input : item.clickable);
                            if (!item.input.checked) {
                                item.input.checked = true;
                                item.input.dispatchEvent(new Event('change', { bubbles: true }));
                            }
                        }
                    } else if (isNaurokHost()) {
                        if (item.clickable.getAttribute('aria-pressed') !== 'true') item.clickable.click();
                    } else {
                        safeClick(item.clickable || item.input);
                    }
                    highlightElement(item.clickable || item.input);
                    count++;
                    await new Promise(r => setTimeout(r, 140));
                }
            }
            return count > 0;
        }

        // 4. Открытый текст
        if (parsed.type === 'text') {
            return handleTextInput(parsed.raw, answerScope);
        }

        // 5. Одиночный выбор (Single choice с перекрёстной проверкой текста и буквы)
        // Модель ответила 2+ буквами — это множественный выбор даже без чекбоксов на странице
        if (parsed.letters && parsed.letters.length > 1) {
            return applyAutoAnswer({ ...parsed, type: 'multiple' });
        }
        const options = findOptionElements(answerScope);
        let targetIdx = -1;
        let textMatchIdx = -1;
        let isExactTextMatch = false;

        if (options.length > 0) {
            const ansTextFull = parsed.raw.trim().toLowerCase();
            const ansTextNoPrefix = parsed.raw.replace(/^[А-Яа-яЄєІіЇїA-Za-z0-9][\)\.\:\-–]\s*/, '').trim().toLowerCase();
            const norm = s => s.replace(/^[А-Яа-яЄєІіЇїA-Za-z0-9][\)\.\:\-–]\s*/, '').replace(/\s+/g, ' ').trim().toLowerCase();

            // Сначала ищем точное совпадение текста варианта
            for (let i = 0; i < options.length; i++) {
                const optClean = norm(options[i].text);
                if (!optClean) continue;
                if (optClean === ansTextNoPrefix || optClean === ansTextFull) {
                    textMatchIdx = i;
                    isExactTextMatch = true;
                    break;
                }
            }

            // Затем ищем частичное включение (если текст длиннее 3 символов)
            if (textMatchIdx === -1 && ansTextNoPrefix.length >= 3) {
                for (let i = 0; i < options.length; i++) {
                    const optClean = norm(options[i].text);
                    if (optClean.length >= 3 && (optClean.includes(ansTextNoPrefix) || ansTextNoPrefix.includes(optClean))) {
                        textMatchIdx = i;
                        break;
                    }
                }
            }
        }

        const letterIdx = parsed.letter ? findOptionIndexByLetter(parsed.letter, options) : -1;

        if (parsed.hasStrongPrefix && letterIdx !== -1) {
            targetIdx = letterIdx;
        } else if (isExactTextMatch) {
            targetIdx = textMatchIdx;
        } else if (textMatchIdx !== -1) {
            targetIdx = textMatchIdx;
        } else if (letterIdx !== -1) {
            targetIdx = letterIdx;
        }

        if (targetIdx >= 0 && targetIdx < options.length) {
            const item = options[targetIdx];
            if (item.input) {
                safeClick(isVisibleElement(item.input) ? item.input : item.clickable);
                try {
                    if (!item.input.checked) {
                        item.input.checked = true;
                        item.input.dispatchEvent(new Event('change', { bubbles: true }));
                    }
                } catch (e) {}
            } else if (isNaurokHost() && item.clickable) {
                item.clickable.click();
            } else if (item.clickable) {
                safeClick(item.clickable);
            }
            highlightElement(item.clickable || item.input);
            return true;
        }

        // Если вариантов не найдено — пробуем вставить в текстовое поле
        return handleTextInput(parsed.raw, answerScope);
    }


    // ==================== ПОИСК И НАЖАТИЕ КНОПКИ «ЗБЕРЕГТИ І ДАЛІ» ====================
    function findNextButton() {
        const hudEl = uiById('gemini-direct-hud');
        const isOutsideHUD = el => !hudEl || !hudEl.contains(el);

        const available = el => el.getClientRects().length && isVisibleElement(el) && isOutsideHUD(el)
            && !el.closest('[hidden], [inert], [aria-hidden=true], [aria-disabled=true]') && !el.matches(':disabled, .disabled, .is-disabled');
        if (isNaurokHost()) {
            const actions = [...document.querySelectorAll('button, [role=button], input[type=button], input[type=submit], a.tb-btn, .tb-answers-submit, [data-action=submit]')]
                .filter(el => available(el) && !el.closest('.tb-answer, .answer-option, [role=radio], [role=checkbox], .modal-backdrop'));
            const names = el => [el.innerText, el.value, el.getAttribute('aria-label'), el.title]
                .filter(Boolean).map(name => name.trim().toLowerCase().replace(/\s+/g, ' '));
            const answer = /^(відповісти|ответить|підтвердити|зберегти|submit|answer)(?:$|\s|[!→(])/;
            const next = /^(далі|далее|наступне запитання|next)(?:$|\s|[!→(])/;
            return actions.find(el => names(el).some(t => answer.test(t)))
                || actions.find(el => el.matches('.tb-answers-submit, .tb-submit, #tb-app [data-action=submit]'))
                || actions.find(el => names(el).some(t => next.test(t))) || null;
        }

        function isMatchText(txt) {
            if (!txt) return false;
            const t = txt.trim().toLowerCase().replace(/\s+/g, ' ');
            if (t.includes('зберегти') || t.includes('завершити') || (t.includes('перейти') && t.includes('далі')) || t === 'далі') {
                return t.length < 50;
            }
            return false;
        }

        const vseosvitaSelectors = [
            '.v-test-go-body-test-button .v-blue-button-test',
            '.v-blue-button-test',
            '.v-test-go-body-test-button button',
            '.v-test-go-body-test-button a',
            '.v-test-go-body-test-button_row button',
            '.v-test-go-body-test-button_row a',
            '.v-hello-button',
            '.btn-go-col-body'
        ];

        for (const sel of vseosvitaSelectors) {
            const els = Array.from(document.querySelectorAll(sel)).filter(available);
            for (const el of els) {
                if (isMatchText(el.innerText || el.value)) return el;
            }
        }

        const interactive = Array.from(document.querySelectorAll('button, a, [role="button"], input[type="button"], input[type="submit"]')).filter(available);
        for (const el of interactive) {
            const cls = typeof el.className === 'string' ? el.className : '';
            if (cls.includes('body-test-button') && !cls.includes('v-blue-button-test')) continue;
            if (isMatchText(el.innerText || el.value)) return el;
        }

        return null;
    }

    let waitingForSubmit = false;
    async function advanceWhenReady(stillCurrent = () => true) {
        if (waitingForSubmit || isAdvancing) return false;
        waitingForSubmit = true;
        try {
            for (let i = 0; i < 16; i++) {
                if (!stillCurrent()) return false;
                if (clickNextQuestion()) return true;
                await new Promise(resolve => setTimeout(resolve, 100));
            }
            showToast(isNaurokHost() ? 'Кнопка «Відповісти» пока недоступна' : 'Кнопка «Далі» пока недоступна', 'error');
            return false;
        } finally { waitingForSubmit = false; }
    }

    function clickNextQuestion() {
        if (isAdvancing) return false;
        const target = findNextButton();
        if (!target) return false;
        isAdvancing = true;
        safeClick(target);
        setTimeout(() => { isAdvancing = false; }, 1500);
        return true;
    }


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
root.innerHTML = "<style>\n:host{color-scheme:dark}\n*{box-sizing:border-box;font:inherit}\nsection{font:15px/1.35 -apple-system,BlinkMacSystemFont,system-ui,sans-serif;letter-spacing:0;color:#fafafa;background:#191a20;padding:9px;border-radius:22px;border:1px solid #ffffff21;box-shadow:0 6px 26px #0003;text-align:left;overflow:auto;max-height:var(--max,80vh);overscroll-behavior:contain}\nbutton,select,input{color:inherit;background:#2a2b32;border:0;border-radius:14px;min-height:43px;padding:9px;font-weight:600;touch-action:manipulation}\nbutton{cursor:pointer;-webkit-touch-callout:none;user-select:none;min-width:0}\nbutton:active{filter:brightness(.85)}\nbutton:disabled{opacity:.48}\ninput[type=text],input[type=password],#model,select{width:100%;font-size:16px;font-weight:400;padding:11px}\ninput[type=checkbox],input[type=radio]{width:21px;height:21px;min-height:0;accent-color:#bcf482}\n.row{display:flex;gap:6px;align-items:stretch}\n.row>*{flex:1}\n.row+.row{margin-top:6px}\n.row>.icon{flex:0 0 43px;font-size:20px}\n#out{flex:1;padding:7px 9px;min-width:0;text-align:left;overflow-wrap:anywhere;white-space:pre-wrap;max-height:108px;overflow:auto;color:#c5fa95;background:transparent;user-select:text}\n#out.error,#note{color:#ffc5a7}\n#solve,#save,#expand{background:#bff58a;color:#16191a}\n#auto{background:#40354e}\n#bar #auto{flex:.74}\n#bar #next{flex:1.08}\n#bar button{font-size:clamp(13px,4vw,17px);padding-inline:3px}\n#out,#note{font-size:14px}\nlabel{display:flex;gap:8px;align-items:center;justify-content:space-between;min-height:40px}\na,small{color:#c5fa95;font-size:13px}\nh2{font-size:21px;font-weight:750;margin:0;align-self:center}\n#prefs,#sample{padding:5px 6px}\n#prefs>*+*,#practice>*+*{margin-top:7px}\n#prefs>button{width:100%}\np{font-size:13px;color:#c4c4cf;margin:6px 0}\n#practice label{background:#30313b;padding:8px 12px;border-radius:10px;margin-top:5px}\n#practice input{accent-color:#bff58a}\n#practice h3{margin:10px 0;font-size:17px;font-weight:600}\n#practice button{width:100%}\n[hidden]{display:none!important}\n</style>\n<button id=\"expand\" hidden>Nota</button>\n<section>\n<div id=\"prefs\" hidden>\n<div class=\"row\"><h2>Настройки</h2><button id=\"close\" class=\"icon\" aria-label=\"Закрыть\">×</button></div>\n<small>NOTA · SAFARI 10.9.3</small>\n<input id=\"key\" type=\"password\" placeholder=\"Ключ Gemini API\" autocomplete=\"off\" autocorrect=\"off\" autocapitalize=\"off\" spellcheck=\"false\">\n<label>Запомнить ключ<input id=\"persist\" type=\"checkbox\"></label>\n<p>Сохранённый ключ остаётся в хранилище Userscripts. При решении вопрос и картинки отправляются Google Gemini.</p>\n<a href=\"https://aistudio.google.com/app/apikey\" target=\"_blank\" rel=\"noopener noreferrer\">Получить ключ в Google AI Studio ↗</a>\n<div class=\"row\"><button id=\"check\">Проверить ключ</button><button id=\"demo\">Пробный тест</button></div>\n<select id=\"models\" aria-label=\"Модели Gemini\" hidden></select>\n<input id=\"model\" placeholder=\"Автовыбор модели\" autocapitalize=\"off\" spellcheck=\"false\">\n<label>Выбирать ответ<input type=\"checkbox\" id=\"fill\"></label>\n<label>Переходить дальше<input type=\"checkbox\" id=\"advance\"></label>\n<label>Пауза перед заполнением<input type=\"checkbox\" id=\"delay\"></label>\n<label>Увеличить лимит ответа<input type=\"checkbox\" id=\"deep\"></label>\n<label>Сохранять ответы<input type=\"checkbox\" id=\"remember\"></label>\n<small id=\"count\"></small>\n<div class=\"row\"><button id=\"export\">Экспорт</button><button id=\"import\">Импорт</button><button id=\"clear\">Очистить</button></div>\n<input hidden type=\"file\" id=\"file\" accept=\".json,application/json\">\n<div id=\"note\" role=\"status\"></div>\n<button id=\"save\">Сохранить</button>\n</div>\n<div id=\"main\">\n<div id=\"sample\" hidden><div class=\"row\"><small>Пробный тест</small><button id=\"exit\">Закрыть</button></div><div id=\"practice\"></div></div>\n<div class=\"row\"><button id=\"out\" aria-live=\"polite\">Nota · Safari</button><button class=\"icon\" id=\"settings\" aria-label=\"Настройки\">⚙</button><button class=\"icon\" id=\"mini\" aria-label=\"Свернуть\">−</button></div>\n<div class=\"row\" id=\"bar\"><button id=\"solve\">Решить</button><button id=\"next\">Далее</button><button id=\"auto\">Авто</button></div>\n</div>\n</section>";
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
