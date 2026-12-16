// ==UserScript==
// @name         Vseosvita + Naurok.ua AI Assistant Pro Luxe
// @name:ru      Nota — Всеосвіта и На Урок
// @name:uk      Nota — Всеосвіта й На Урок
// @name:en      Nota — Vseosvita & Naurok
// @namespace    https://vseosvita.ua/
// @version      10.9.4
// @description  Nota — помощник для тренировочных тестов на Всеосвіті и На Урок с Google Gemini.
// @author       Antigravity
// @updateURL    https://raw.githubusercontent.com/Ayrannnnn/vseosvita-auto-assistant/main/gemini-quiz-assistant.user.js
// @downloadURL  https://raw.githubusercontent.com/Ayrannnnn/vseosvita-auto-assistant/main/gemini-quiz-assistant.user.js
// @match        *://*.vseosvita.ua/*
// @match        *://vseosvita.ua/*
// @match        *://*.naurok.ua/*
// @match        *://naurok.ua/*
// @match        *://*.naurok.com.ua/*
// @match        *://naurok.com.ua/*
// @match        *://aistudio.google.com/*
// @grant        GM_setValue
// @grant        GM_getValue
// @grant        GM_xmlhttpRequest
// @grant        GM_registerMenuCommand
// @connect      generativelanguage.googleapis.com
// @run-at       document-end
// ==/UserScript==

(function () {
    'use strict';

    // Не запускаемся в мелких рекламных/сервисных iframe
    if (window.self !== window.top && (window.innerWidth < 320 || window.innerHeight < 250)) {
        return;
    }

    // Универсальные полифиллы: работают и в Tampermonkey, и без расширений
    const _getValue = (typeof GM_getValue !== 'undefined') ? GM_getValue : function (k, d) {
        try { const v = localStorage.getItem(k); return v !== null ? JSON.parse(v) : d; } catch (e) { return d; }
    };
    const _setValue = (typeof GM_setValue !== 'undefined') ? GM_setValue : function (k, v) {
        try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) {}
    };
    const _httpRequest = (typeof GM_xmlhttpRequest !== 'undefined') ? GM_xmlhttpRequest : function (opts) {
        const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
        let timerId = null;
        if (controller && opts.timeout) {
            timerId = setTimeout(() => controller.abort(), opts.timeout);
        }
        fetch(opts.url, {
            method: opts.method || 'GET',
            headers: opts.headers || {},
            body: opts.data,
            signal: controller ? controller.signal : undefined
        }).then(async function (r) {
            if (timerId) clearTimeout(timerId);
            const txt = opts.responseType === 'arraybuffer' ? null : await r.text();
            const buf = opts.responseType === 'arraybuffer' ? await r.arrayBuffer() : null;
            if (opts.onload) opts.onload({ status: r.status, responseText: txt, response: buf });
        }).catch(function (err) {
            if (timerId) clearTimeout(timerId);
            if (err && err.name === 'AbortError') {
                if (opts.ontimeout) opts.ontimeout(err);
            } else {
                if (opts.onerror) opts.onerror(err);
            }
        });
    };

    // Актуальные ультрабюджетные модели Gemini 3.x и 4 с каскадным переключением при сбоях и лимитах (от $0.25/1M токенов).
    const DEFAULT_MODELS = [
        "gemini-3.1-flash-lite",
        "gemini-3.5-flash-lite",
        "gemini-3.8-flash",
        "gemini-4-hydrogen"
    ];

    function getModelCascade() {
        const pref = _getValue("PREFERRED_MODEL", "auto");
        if (!pref || pref === "auto" || !DEFAULT_MODELS.includes(pref)) {
            return [...DEFAULT_MODELS];
        }
        return [pref, ...DEFAULT_MODELS.filter(m => m !== pref)];
    }

    function shouldRetryGeminiRequest(status, retryAttempt) {
        if (retryAttempt >= 1 || status === 'timeout') return false;
        return status === 'network' || status === 429 || (typeof status === 'number' && status >= 500);
    }

    function answerSchema(plan) {
        const array = (items, minItems, maxItems = minItems) => ({type:'ARRAY', items, minItems, maxItems});
        const indices = {type:'INTEGER'};
        if (plan.type === 'groups') {
            const groups = plan.parts;
            const limit = Math.max(...groups.map(g => g.multiple ? g.nodes.length : 1));
            const choices = array(indices, 1, limit);
            return groups.length === 1 ? choices : array(choices, groups.length);
        }
        if (plan.type === 'multiple') return array(indices, 1, plan.nodes.length);
        if (['single','boolean'].includes(plan.type)) return array(indices, 1);
        if (['text','multiText','gaps','free'].includes(plan.type)) return array({type:'STRING'}, plan.count);
        return array(plan.type === 'range' ? {type:'NUMBER'} : indices, plan.count);
    }

    // Запрос к Google Gemini API.
    function buildGeminiRequest(model, promptText, images, keyOverride, plan) {
        const useKey = (keyOverride || apiKey).trim();
        return {
            url: `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`,
            headers: {
                "Content-Type": "application/json",
                "x-goog-api-key": useKey
            },
            data: JSON.stringify(Object.assign({
                contents: [{ parts: [{ text: promptText }, ...images] }],
                generationConfig: Object.assign({
                    temperature: 0.1,
                    maxOutputTokens: cotModeEnabled ? 8192 : plan ? 4096 : 1024,
                    ...(plan && {responseMimeType:'application/json', responseSchema:answerSchema(plan)})
                }, cotModeEnabled ? { thinkingConfig: { thinkingBudget: 4096, includeThoughts: false } } : {})
            }))
        };
    }

    // Устойчивый разбор ответа Gemini, включая Markdown-обёртки и мусор вокруг JSON.
    function extractAnswerFromResponse(responseText) {
        let data = null;
        try {
            data = JSON.parse(responseText);
        } catch (e) {
            // Фоллбэк 1: снимаем Markdown-обёртку
            const fence = String(responseText).match(/```(?:json)?\s*([\s\S]*?)```/i);
            const candidate = fence && fence[1] ? fence[1] : String(responseText);
            // Фоллбэк 2: вырезаем первый сбалансированный {...} или [...]
            const brace = candidate.match(/(\{[\s\S]*\}|\[[\s\S]*\])/);
            if (brace) {
                try { data = JSON.parse(brace[1]); } catch (e2) {}
            }
        if (!data) throw Error('Не удалось прочитать ответ сервера Gemini. Повторите запрос.');
        }

        const candidate = data?.candidates?.[0];
        const reason = candidate?.finishReason;
        if (reason === 'MAX_TOKENS') throw Error('Gemini исчерпал лимит ответа. Повторите запрос.');
        if (data?.promptFeedback?.blockReason || ['SAFETY','BLOCKLIST','PROHIBITED_CONTENT','RECITATION'].includes(reason)) {
            throw Error('Gemini заблокировал ответ. Проверьте задание вручную.');
        }
        if (reason && reason !== 'STOP') throw Error('Gemini не завершил ответ. Повторите запрос.');
        const parts = candidate?.content?.parts;
        const answer = Array.isArray(parts)
            ? parts.filter(p => !p?.thought && typeof p?.text === 'string').map(p => p.text).join('')
            : candidate?.text;
        return typeof answer === 'string' ? answer.trim() : '';
    }

    // Приводим только однозначные ответы к формату плана. Проверка количества,
    // диапазона и уникальности остаётся общей для всех вариантов записи.
    function decodeDesktopAnswer(raw, plan) {
        const stripPrefix = s => String(s).trim().replace(/^(?:відповідь|ответ|answer)\s*:\s*/i,'');
        const text = stripPrefix(raw).replace(/^\x60{3}(?:json)?\s*([\s\S]*?)\s*\x60{3}$/i,'$1');
        const choice = plan.type === 'groups' || ['single','multiple','boolean'].includes(plan.type);
        let data;
        try { data = JSON.parse(text); }
        catch {
            if (!choice || !text || /^[\[{"\x60]/.test(text)) throw Error('Неполный ответ');
            data = text;
        }
        if (data && typeof data === 'object' && !Array.isArray(data)) {
            const fields = ['answer','answers'].filter(k => Object.hasOwn(data,k));
            if (fields.length !== 1) throw Error('Неоднозначный ответ');
            data = data[fields[0]];
        }
        if (typeof data === 'string' && choice && data.trim().startsWith('[')) data = JSON.parse(data);
        const list = v => Array.isArray(v) ? v : [v];
        const clean = v => String(v).trim().replace(/\s+/g,' ').replace(/(\d),(?=\d)/g,'$1.').toLowerCase();
        function index(value, group) {
            if (Number.isInteger(value)) return value;
            if (!['number','string'].includes(typeof value)) return 0;
            const key = clean(value);
            const matches = new Set();
            if (/^[1-9]\d*$/.test(key)) matches.add(Number(key));
            group.labels.forEach((label,i) => {
                const split = plan.type === 'groups' && label.match(/^([^)]*)\)\s*(.*)$/s);
                const names = split ? [label,split[1],split[2]] : [label];
                if (key && names.some(n => clean(n) === key)) matches.add(i+1);
            });
            return matches.size === 1 ? [...matches][0] : 0;
        }
        if (choice) {
            const groups = plan.parts || [plan];
            let rows = list(data);
            if (groups.length === 1) rows = [rows.length === 1 ? rows[0] : rows];
            if (rows.length !== groups.length) throw Error('Неполный ответ');
            const indices = rows.map((row,i) => list(row).map(v => index(v,groups[i])));
            data = plan.parts ? indices : indices[0];
        }
        return decodePlan(JSON.stringify(data),plan);
    }

    // Проверка работоспособности ключа Gemini:
    // 1. Сначала лёгкий запрос к /v1beta/models (без расхода токенов и без очередей генерации).
    // 2. Если /v1beta/models успешен (200) — ключ 100% валиден и активен.
    // 3. Если перегрузка (503 / 429) на отдельной модели — каскадно проверяем остальные модели.
    // 4. Ошибка high demand (503) означает, что ключ правильный, но модель временно загружена у Google.
    function testGeminiKey(keyToTest, callback, preferredModelOverride) {
        if (!keyToTest || keyToTest.trim().length < 20) {
            callback(false, "Введите действительный ключ Google Gemini (AIza...).");
            return;
        }
        const cleanKey = keyToTest.trim();
        if (/^sk-or-/i.test(cleanKey)) {
            callback(false, "Поддерживается только ключ Google Gemini (AIza...).");
            return;
        }

        // 1-й этап: быстрая проверка метаданных без инференса (не бывает ошибок high demand)
        _httpRequest({
            url: `https://generativelanguage.googleapis.com/v1beta/models?key=${cleanKey}`,
            method: "GET",
            headers: {
                "x-goog-api-key": cleanKey
            },
            timeout: 7000,
            onload: function (res) {
                if (res.status >= 200 && res.status < 300) {
                    callback(true, "Ключ активен и подтверждён Google");
                    return;
                }

                // Если 400 или 403 с явной ошибкой ключа — сразу сообщаем пользователю
                if (res.status === 400 || res.status === 403) {
                    let msg = "Неверный или отозванный ключ Google API (код " + res.status + ")";
                    try {
                        const parsed = JSON.parse(res.responseText);
                        if (parsed.error && parsed.error.message) msg = parsed.error.message;
                    } catch (e) {}
                    const low = msg.toLowerCase();
                    if (low.includes('key') || low.includes('permission') || low.includes('credential') || low.includes('invalid')) {
                        callback(false, msg);
                        return;
                    }
                }

                // Если метаданные не ответили (или блокировка endpoint) — проверяем каскадом через генерацию
                fallbackModelCheck();
            },
            onerror: function () {
                fallbackModelCheck();
            },
            ontimeout: function () {
                fallbackModelCheck();
            }
        });

        function fallbackModelCheck() {
            const pref = preferredModelOverride || _getValue("PREFERRED_MODEL", "auto");
            const modelsToCheck = [];
            if (pref && pref !== 'auto' && DEFAULT_MODELS.includes(pref)) {
                modelsToCheck.push(pref);
            }
            for (const m of DEFAULT_MODELS) {
                if (!modelsToCheck.includes(m)) modelsToCheck.push(m);
            }

            function tryCheck(idx, hadHighDemand) {
                if (idx >= modelsToCheck.length) {
                    if (hadHighDemand) {
                        callback(true, "Ключ авторизован (серверы Google временно испытывают пиковую нагрузку, каскад активен)");
                        return;
                    }
                    callback(false, "Ключ не принят или модели временно недоступны.");
                    return;
                }
                const m = modelsToCheck[idx];
                _httpRequest(Object.assign(
                    buildGeminiRequest(m, "ping", [], cleanKey),
                    {
                        method: "POST",
                        timeout: 7000,
                        onload: function (res) {
                            if (res.status >= 200 && res.status < 300) {
                                callback(true, `OK (${m})`);
                                return;
                            }
                            if (res.status === 400 || res.status === 403) {
                                let msg = "Код ошибки " + res.status;
                                try {
                                    const parsed = JSON.parse(res.responseText);
                                    if (parsed.error && parsed.error.message) msg = parsed.error.message;
                                } catch (e) {}
                                const low = msg.toLowerCase();
                                if (low.includes('key') || low.includes('permission') || low.includes('credential') || low.includes('invalid')) {
                                    callback(false, msg);
                                    return;
                                }
                            }
                            const isHighDemand = res.status === 503 || res.status === 429 ||
                                (typeof res.responseText === 'string' && res.responseText.includes('high demand'));
                            tryCheck(idx + 1, hadHighDemand || isHighDemand);
                        },
                        onerror: function () {
                            tryCheck(idx + 1, hadHighDemand);
                        },
                        ontimeout: function () {
                            tryCheck(idx + 1, hadHighDemand);
                        }
                    }
                ));
            }
            tryCheck(0, false);
        }
    }

    // ==================== ПОМОЩНИК НА GOOGLE AI STUDIO ====================
    function initAIStudioHelper() {
        function inject() {
            if (document.getElementById('vseosvita-aistudio-helper')) return;
            const target = document.body || document.documentElement;
            if (!target) return;

            const card = document.createElement('div');
            card.id = 'vseosvita-aistudio-helper';
            card.style.cssText = 'position:fixed;right:16px;bottom:16px;width:min(376px,calc(100vw - 32px));box-sizing:border-box;padding:20px;color:#f5f5f0;background:#1c1d21;border-radius:18px;box-shadow:0 12px 36px #0003;font:14px/1.5 Segoe UI,sans-serif;z-index:2147483647';
            card.innerHTML = `
                <style>
                    #vseosvita-aistudio-helper button,#vseosvita-aistudio-helper input { border:0;border-radius:9px;padding:9px;background:#303136;color:white;font:inherit;cursor:pointer; }
                    #vseosvita-aistudio-helper #vse-studio-save-btn { background:#c3f580;color:#182111;font-weight:600;width:100%;margin-top:10px; }
                </style>
                <button id="vse-studio-close" style="float:right" aria-label="Закрыть">✕</button>
                <strong style="font-size:19px">Nota · Gemini</strong>
                <p>Создайте ключ API и вставьте его в поле ниже.</p>
                <div style="display:flex;gap:6px">
                    <input id="vse-studio-input" type="password" placeholder="AIza…" style="min-width:0;flex:1;cursor:text">
                    <button id="vse-studio-toggle-eye">Показать</button>
                    <button id="vse-studio-paste">Вставить</button>
                </div>
                <button id="vse-studio-save-btn">Привязать ключ</button>
                <div id="vse-studio-status" role="status"></div>
            `;
            target.appendChild(card);

            card.querySelector('#vse-studio-close').onclick = () => card.remove();
            const inp = card.querySelector('#vse-studio-input');
            const eye = card.querySelector('#vse-studio-toggle-eye');
            const pasteBtn = card.querySelector('#vse-studio-paste');
            const saveBtn = card.querySelector('#vse-studio-save-btn');
            const status = card.querySelector('#vse-studio-status');

            eye.onclick = () => {
                inp.type = inp.type === 'password' ? 'text' : 'password';
                eye.textContent = inp.type === 'password' ? 'Показать' : 'Скрыть';
            };

            pasteBtn.onclick = async () => {
                try {
                    const text = await navigator.clipboard.readText();
                    if (text) {
                        inp.value = text.trim();
                        status.style.color = '#38bdf8';
                        status.innerText = 'Вставлено из буфера обмена!';
                    }
                } catch (e) {
                    status.style.color = '#f87171';
                    status.innerText = 'Нажмите Ctrl+V в поле ввода';
                }
            };

            const observer = new MutationObserver(() => {
                const text = document.body ? document.body.innerText : '';
                const m = text.match(/AIzaSy[A-Za-z0-9_-]{30,}/);
                if (m && m[0] && inp.value !== m[0]) {
                    inp.value = m[0];
                    status.style.color = '#4ade80';
                    status.innerText = '✨ Ключ найден на странице! Нажмите «Привязать»';
                }
            });
            observer.observe(target, { childList: true, subtree: true });

            saveBtn.onclick = () => {
                const key = inp.value.trim();
                if (!key || key.length < 20) {
                    status.style.color = '#f87171';
                    status.innerText = '⚠️ Вставьте валидный ключ Google API!';
                    return;
                }
                // Сразу сохраняем ключ в хранилище
                _setValue("GEMINI_API_KEY", key);

                status.style.color = '#38bdf8';
                status.innerText = '⏳ Проверка ключа в Google Gemini...';

                testGeminiKey(key, (success, msg) => {
                    if (success) {
                        status.style.color = '#4ade80';
                        status.innerText = '🎉 Ключ успешно сохранён и подтверждён!';
                        setTimeout(() => card.remove(), 2500);
                    } else {
                        status.style.color = '#f59e0b';
                        status.innerText = '⚠️ Ключ сохранён! (' + msg + ')';
                        setTimeout(() => card.remove(), 3500);
                    }
                });
            };
        }

        if (document.readyState === 'loading') {
            document.addEventListener('DOMContentLoaded', inject);
        } else {
            inject();
        }
    }

    if (window.location.hostname.includes("aistudio.google.com")) {
        initAIStudioHelper();
        return;
    }

    // ==================== СОСТОЯНИЕ И НАСТРОЙКИ ====================
    const HARDCODED_KEY = "";
    let apiKey = _getValue("GEMINI_API_KEY", HARDCODED_KEY);

    let autoClickOption = _getValue("AUTO_CLICK_OPTION", true);
    let autoAdvanceNext = _getValue("AUTO_ADVANCE_NEXT", true);
    let smartDelayEnabled = _getValue("SMART_DELAY_ENABLED", true);
    let delayProfile = _getValue("DELAY_PROFILE", "smart"); // 'smart' | 'fast' | 'none'
    let localCacheEnabled = _getValue("LOCAL_CACHE_ENABLED", true);
    let cotModeEnabled = _getValue("COT_MODE_ENABLED", false); // Chain-of-Thought режим
    let preferredModel = _getValue("PREFERRED_MODEL", "auto");
    let stealthShieldEnabled = _getValue("STEALTH_SHIELD_ENABLED", true); // Стелс-щит античита
    let hudMinimized = _getValue("HUD_MINIMIZED", false);
    let hudPos = _getValue("HUD_POS", null);
    let hudHiddenByUser = false;
    let autopilotEnabled = false;

    let answerCache = _getValue("ANSWER_CACHE_V10", {});
    if (typeof answerCache !== 'object' || answerCache === null || Array.isArray(answerCache)) {
        answerCache = {};
    }

    let lastSolvedSignature = "";
    let isProcessing = false;
    let flowRevision = 0;
    let processingStartedAt = 0;
    let isAdvancing = false;
    let cancelActiveDelay = null;
    let detectedQuizTopic = "";
    let hasAutoShownKeyModal = false;
    let savedSelectedText = "";
    let progressTimer = null;
    let watchdogTimer = null;

    let antiCheatInitialized = false;
    let uiHost = null;
    let selectionListenersInstalled = false;
    let uiShadow = null;
    let uiSelectionStyleInjected = false;

    function uiById(id) {
        return (uiShadow && uiShadow.getElementById(id)) || document.getElementById(id);
    }

    function isInsideUi(node) {
        if (!node) return false;
        const root = node.getRootNode ? node.getRootNode() : null;
        if (uiShadow && root === uiShadow) return true;
        if (uiHost && uiHost.contains(node)) return true;
        return false;
    }

    function refreshPopoverTopLayer(forceReopen = false) {
        if (!uiHost || typeof uiHost.showPopover !== 'function') return;
        try {
            const isOpen = typeof uiHost.matches === 'function' && uiHost.matches(':popover-open');
            if (forceReopen && isOpen) {
                uiHost.hidePopover();
                uiHost.showPopover();
            } else if (!isOpen) {
                uiHost.showPopover();
            }
        } catch (e) {}
    }

    // ==================== АНТИЧИТ СТЕЛС-ЩИТ (ACADEMIC INTEGRITY SHIELD) ====================
    function initAntiCheatShield() {
        if (!stealthShieldEnabled || antiCheatInitialized) return;
        antiCheatInitialized = true;
        try {
            // 1. Спуфинг на уровне прототипа Document (на На Урок оставляем нативные дескрипторы, чтобы не триггерить проверку расширений)
            if (!isNaurokHost()) {
                const spoofProtoGetter = (proto, prop, val) => {
                    try {
                        if (!proto) return;
                        const desc = Object.getOwnPropertyDescriptor(proto, prop);
                        if (desc && !desc.configurable) return;
                        const getter = function () { return val; };
                        try {
                            Object.defineProperty(getter, 'toString', {
                                value: () => `function get ${prop}() { [native code] }`,
                                configurable: true
                            });
                        } catch (e) {}
                        Object.defineProperty(proto, prop, { get: getter, configurable: true });
                    } catch (e) {}
                };

                const docProto = typeof Document !== 'undefined' ? Document.prototype : Object.getPrototypeOf(document);
                spoofProtoGetter(docProto, 'hidden', false);
                spoofProtoGetter(docProto, 'visibilityState', 'visible');
                spoofProtoGetter(docProto, 'webkitHidden', false);
                spoofProtoGetter(docProto, 'webkitVisibilityState', 'visible');
            }

            // 2. Блокировка только реальных (isTrusted) событий потери фокуса; синтетические проверки сайта пропускаются
            const blockedEvents = ['visibilitychange', 'webkitvisibilitychange', 'blur', 'focusout', 'mouseleave', 'pagehide'];
            blockedEvents.forEach(evtName => {
                window.addEventListener(evtName, (e) => {
                    if (!stealthShieldEnabled || !e.isTrusted) return;
                    if (isInsideUi(e.target)) return;
                    e.stopImmediatePropagation();
                    e.stopPropagation();
                }, true);
                document.addEventListener(evtName, (e) => {
                    if (!stealthShieldEnabled || !e.isTrusted) return;
                    if (isInsideUi(e.target)) return;
                    e.stopImmediatePropagation();
                    e.stopPropagation();
                }, true);
            });
        } catch (err) {
            console.warn('[Quiz Assistant] Stealth shield init warning:', err);
        }
    }

    // Изолированный закрытый Shadow DOM слой (невидим для скриптов и сканеров оверлеев сайта)
    function ensureUiLayer(forceTopLayer = false) {
        const fs = document.fullscreenElement || document.mozFullScreenElement || document.webkitFullscreenElement;
        const supportsPopover = typeof HTMLElement !== 'undefined' && 'showPopover' in HTMLElement.prototype;
        // Popover controls paint order, but content outside the fullscreen subtree
        // can still be inert. Keep the host inside the interactive container.
        let target = fs || (supportsPopover ? document.documentElement : document.body) || document.documentElement;
        if (fs && fs.querySelector('dialog[open]')) {
            try { target = fs.querySelector('dialog:modal') || fs; } catch (e) {}
        }
        if (!target) return null;

        if (!uiHost || !uiShadow) {
            uiHost = document.createElement('div');
            uiHost.setAttribute('data-ui-layer', '1');
            if (supportsPopover) {
                try { uiHost.setAttribute('popover', 'manual'); } catch (e) {}
            }
            uiHost.style.cssText = 'position:fixed!important;inset:0!important;width:0!important;height:0!important;margin:0!important;padding:0!important;border:none!important;background:transparent!important;overflow:visible!important;pointer-events:none!important;z-index:999999!important;';
            uiShadow = uiHost.attachShadow({ mode: 'closed' });
            target.appendChild(uiHost);
            refreshPopoverTopLayer(true);
        } else {
            if (uiHost.parentElement !== target) {
                target.appendChild(uiHost);
                refreshPopoverTopLayer(true);
            } else if (forceTopLayer) {
                refreshPopoverTopLayer(true);
            } else {
                refreshPopoverTopLayer(false);
            }
        }
        return uiShadow;
    }

    // Всплывающие уведомления (Toast)
    function showToast(msg, type = 'info') {
        const layer = ensureUiLayer();
        const existing = uiById('gemini-nota-toast');
        if (existing) existing.remove();
        const toast = document.createElement('div');
        toast.id = 'gemini-nota-toast';
        toast.style.cssText = 'position:fixed;bottom:16px;right:16px;max-width:90vw;background:#1c1d21;color:#fafafa;padding:12px 16px;border-radius:12px;font:14px Segoe UI,sans-serif;box-shadow:0 6px 22px #0003;z-index:3;pointer-events:none';
        toast.style.borderLeft = '4px solid ' + (type === 'error' ? '#ffaba6' : '#c3f580');
        toast.textContent = msg;
        layer.appendChild(toast);
        setTimeout(() => toast.remove(), 2800);
    }

    // Сохранение выделенного текста мышкой
    function updateSelection() {
        const sel = window.getSelection();
        if (sel && sel.rangeCount > 0) {
            if (isInsideUi(sel.anchorNode)) return;
            const s = sel.toString().trim();
            if (s.length > 3) savedSelectedText = s;
        }
    }
    document.addEventListener('selectionchange', updateSelection);
    document.addEventListener('mouseup', updateSelection);

    // Очистка ответа от лишних вводных фраз и форматирования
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

    // Разблокировка выделения, копирования и внедрение стилей nota HUD 3.0 внутрь Shadow DOM
    function unlockSelection(layer) {
        if (layer && !layer.getElementById('gemini-style-v10')) {
            const shadowStyle = document.createElement('style');
            shadowStyle.id = 'gemini-style-v10';
            shadowStyle.textContent = `
            :host { color-scheme: dark; }
            * { box-sizing:border-box; }
            .nota {
                --ink:#f5f5f0; --muted:#a6a8ae; --line:#37383d; --accent:#c3f580;
                position:fixed; pointer-events:auto; color:var(--ink); background:linear-gradient(145deg,#25262c,#191a1e 52%);
                border:1px solid #45464f; border-radius:24px; padding:16px;
                font: 14px/1.45 "Segoe UI",system-ui,sans-serif; text-align:left;
                box-shadow:0 16px 44px #11131c33,0 3px 9px #11131c1c;
                max-height:calc(100dvh - 24px); overflow:auto; overscroll-behavior:contain;
                scrollbar-width:thin; scrollbar-color:#53555b transparent;
            }
            #gemini-direct-hud { width:min(372px,calc(100vw - 24px)); z-index:1; }
            .row, .nota header, .nota label { display:flex; align-items:center; gap:8px; }
            .nota header { margin-bottom:16px; }
            .nota strong { font-size:19px; letter-spacing:-.6px; }
            .mark { color:var(--accent); width:25px; height:25px; }
            #gemini-drag-handle { cursor:move; user-select:none; touch-action:none; gap:4px; }
            #gemini-drag-handle strong { margin:0 auto 0 4px; }
            .nota button, .nota select, .nota input { font:inherit; color:inherit; margin:0; }
            .nota button, .nota select, .nota input[type=password], .nota input[type=text] {
                background:#303136; border:1px solid transparent; border-radius:10px; padding:9px 12px;
                min-width:0; cursor:pointer; font-weight:600;
            }
            .nota button:hover { background:#414248; color:#fff; }
            .nota button:active { transform:translateY(1px); }
            .nota :focus-visible { outline:2px solid var(--accent); outline-offset:2px; }
            .nota button.icon { display:grid; place-items:center; padding:0; width:30px; height:30px; color:#b9bbc4; background:transparent; flex:none; }
            .nota button.icon:hover { background:#ffffff14; color:white; }
            .icon svg { width:18px; height:18px; }
            .nota button.primary { background:var(--accent); color:#1b2712; }
            .nota button.primary:hover { background:#d4ffa0; }
            .answer { position:relative; isolation:isolate; overflow:hidden; background:linear-gradient(110deg,#d7ffac,#bcf584 64%,#a3e96c);
                color:#192812; padding:12px 16px 17px; border-radius:17px; min-height:106px;
                box-shadow:inset 0 1px 0 #fff8; }
            .contours { position:absolute; pointer-events:none; right:0; bottom:0; width:195px; height:108px;
                color:#376632; opacity:.56; z-index:-1; mask-image:linear-gradient(90deg,transparent,#000 78%); }
            .answer.long .contours { opacity:.1; }
            .answer[data-phase=error] { background:linear-gradient(120deg,#ffdbca,#ffbda7); color:#461c17; }
            .answer[data-phase=busy] { background:linear-gradient(120deg,#e2d8ff,#c5b2ff); color:#251940; }
            @media(prefers-reduced-motion:no-preference) {
                .answer[data-phase=busy] .contours { animation:drift 2s ease-in-out alternate infinite; }
                @keyframes drift { to { transform:scale(1.3) translateX(-7%); } }
                .nota button, .nota input[type=checkbox] { transition:background-color .15s, color .15s; }
            }
            .caption { font-size:10px; font-weight:750; letter-spacing:1.35px; gap:7px; }
            .gemini-status-led { background:currentColor; width:7px; height:7px; border-radius:50%; flex:none; }
            .caption .gemini-status-led { box-shadow:0 0 0 3px #1c291515; }
            #gemini-model-badge { margin-right:auto; font-size:11px; letter-spacing:0; font-weight:500; }
            .caption button.icon { color:inherit; background:#ffffff65; width:29px; height:29px; border-radius:50%; }
            .caption button.icon:hover { background:#ffffffbc; }
            .caption svg { width:16px; height:16px; }
            #gemini-out { display:block; background:none; color:inherit; padding:0; border:none; width:100%; text-align:left;
                font-size:24px; font-weight:650; line-height:1.28; letter-spacing:-.75px; margin-top:13px; overflow-wrap:anywhere;
                max-height:30vh; overflow:auto; white-space:pre-wrap; user-select:text; }
            .answer.long #gemini-out { font-size:17px; letter-spacing:-.2px; line-height:1.42; }
            .answer :focus-visible { outline-color:#213c11; }
            .nota label { justify-content:space-between; min-height:38px; cursor:pointer; }
            .nota input[type=checkbox] { appearance:none; width:33px; height:19px; flex:none; border-radius:16px;
                padding:3px; background:#4b4c53; cursor:pointer; box-shadow:inset 0 1px 2px #0002; }
            .nota input[type=checkbox]:before { content:""; display:block; width:13px; height:13px;
                border-radius:50%; background:#eee; transition:transform .15s; }
            .nota input:checked { background:var(--accent); }
            .nota input:checked:before { transform:translateX(14px); background:#243118; }
            .options { margin:12px 0; }
            .options label { padding:0 6px; border-radius:10px; gap:11px; }
            .options label:hover { background:#ffffff08; }
            .options input { margin-left:auto; }
            .glyph { width:18px; height:18px; color:#afb2bd; flex:none; vertical-align:middle; }
            .options > label:last-child { margin-top:7px; padding:12px; background:#2b2a35; color:#eeeaff; font-weight:600; }
            .options > label:last-child .glyph { color:#c5acff; }
            .options > label:last-child:has(:checked) { background:#393049; }
            .options > label:last-child input:checked { background:#cbb5ff; }
            .options > label:last-child small { display:block; font-weight:400; font-size:11.5px; color:#bdb8cc; }
            .actions button { flex:1; padding:11px 4px; white-space:nowrap; }
            .actions kbd { font:600 11px "Segoe UI",sans-serif; margin-left:6px; padding:2px 5px; border:1px solid #ffffff35; border-radius:5px; }
            .primary kbd { border-color:#1727123d; }
            .actions .glyph { margin-right:6px; color:inherit; }
            .actions .primary { flex:1.05; }
            #gemini-hud-mini-body .mark { width:21px; height:21px; margin-left:5px; }
            #gemini-mini-status-led { color:var(--accent); }
            .grip { width:28px; height:11px; margin-right:auto; background:radial-gradient(circle,#65666d 1px,transparent 1.3px) 0 0/6px 6px; }
            .nota details { margin-bottom:8px; }
            .nota details:not([open]) > label { display:none; }
            .nota summary:hover { color:var(--ink); }
            .nota summary { display:flex; list-style:none; align-items:center; padding:2px 6px; font-size:12px; color:#bfc0c7; font-weight:600; cursor:pointer; }
            .nota summary:after { content:""; width:6px; height:6px; transform:rotate(45deg); border:solid currentColor; border-width:0 1.5px 1.5px 0; margin:0 3px 3px 10px; }
            .nota details[open] summary:after { transform:rotate(225deg); margin-top:6px; }
            .nota summary span { margin-left:auto; font-weight:400; color:#a3a5ae; }
            .nota details[open] summary { margin-bottom:6px; }
            #gemini-stop-btn { display:none; background:#ffaba6; color:#471416; }
            #gemini-hud-mini-body { display:none; }
            #gemini-direct-hud.small { padding:8px 10px; border-radius:15px; }
            .small header,.small #gemini-hud-full-body { display:none; }
            .small #gemini-hud-mini-body { display:flex; }
            #gemini-mini-out { flex:1; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; text-align:left; background:none; padding:5px; }
            #gemini-mini-go-btn { padding:6px 12px; }
            #gemini-key-modal { top:50%; left:50%; transform:translate(-50%,-50%); width:min(444px,calc(100vw - 24px)); padding:20px; z-index:2; box-shadow:0 0 0 100vmax #14151c55,0 18px 60px #0004; }
            .nota small { color:var(--muted); font-size:12px; margin-right:auto; }
            .nota nav .glyph { display:block; margin:0 auto 5px; color:inherit; }
            .nota nav { display:flex; padding:4px; border-radius:13px; background:#121316; gap:3px; }
            .nota nav button { flex:1; background:none; border-radius:10px; padding:9px 0; font-size:13px; color:var(--muted); }
            .nota nav .active { color:var(--accent); background:#303235; box-shadow:0 1px 4px #0003; }
            .gemini-modal-tab-content { min-height:208px; padding:18px 0; }
            .nota p { color:var(--muted); font-size:13px; margin:8px 0 16px; }
            .nota select,.nota input[type=password],.nota input[type=text] { width:100%; background:#131417; border-color:var(--line); font-weight:400; }
            .nota select { margin:7px 0 12px; }
            .nota input[type=password],.nota input[type=text] { cursor:text; }
            .nota a { color:var(--accent); font-size:13px; }
            #gemini-modal-status:not(:empty) { margin-top:12px; font-size:13px; }
            #gemini-modal-clear-cache { color:#ffaba6; }
            .nota footer { border-top:1px solid var(--line); padding-top:16px; }
            .nota footer .primary { flex:1; }
            @media(max-width:390px) { .nota kbd, .grip, .nota nav .glyph { display:none; } #gemini-key-modal { padding:12px; } }
        `;
            layer.appendChild(shadowStyle);
        }

        if (!uiSelectionStyleInjected) {
            uiSelectionStyleInjected = true;
            const head = document.head || document.documentElement;
            if (head) {
                const selStyle = document.createElement('style');
                selStyle.textContent = '* { -webkit-user-select: text !important; -moz-user-select: text !important; user-select: text !important; }';
                head.appendChild(selStyle);
            }
        }

        if (selectionListenersInstalled) return;
        selectionListenersInstalled = true;
        ['copy', 'cut', 'selectstart', 'contextmenu'].forEach(evt => {
            document.addEventListener(evt, e => e.stopImmediatePropagation(), true);
        });
    }

    // ==================== ИНТЕРФЕЙС HUD 3.0 nota ====================
    let hud = null;

    function getCacheCount() {
        return Object.keys(answerCache).length;
    }

    const notaMark = '<svg class="mark" viewBox="0 0 28 28" aria-hidden="true"><path fill="currentColor" d="M2 25V8l6-5 12 13V3h6v17l-6 5L8 12v13Z"/></svg>';

    function iconButton(id, title, path) {
        return `<button class="icon" id="gemini-${id}" title="${title}" aria-label="${title}">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${path}"/></svg></button>`;
    }

    const symbols = {
        'opt-click': 'M4 3l16 9-7 1 4 6-3 2-4-6-4 5z',
        'opt-advance': 'M5 5l7 7-7 7m9-14 7 7-7 7',
        'opt-smart-delay': 'M9 2h6m-3 4a8 8 0 1 0 .01 0M12 9v5l3-2M18 7l2-2',
        'opt-stealth': 'M12 3 4 6v6q0 5 8 9 8-4 8-9V6Z M9 12l2 2 4-5',
        'opt-autopilot': 'M12 2q1 9 10 10-9 1-10 10Q11 13 2 12q9-1 10-10ZM4 2v4M2 4h4',
        api: 'M14 14a6 6 0 1 0-4-4l-7 7v4h4v-3h3v-3zM15 8h.1',
        cache: 'M4 6a8 3 0 1 0 16 0 8 3 0 1 0-16 0v12a8 3 0 0 0 16 0V6M4 12a8 3 0 0 0 16 0',
        next: 'M4 12h15m-6-6 6 6-6 6',
        solve: 'M14 2 4 14h7l-1 8 10-12h-7Z'
    };

    function glyph(name) {
        if (!symbols[name]) return '';
        return `<svg class="glyph" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${symbols[name]}"/></svg>`;
    }

    function contours() {
        const lines = Array.from({ length: 27 }, (_, i) =>
            `<path d="M-5 ${94+i}C58 ${125-i*3.9} 88 ${8+i*4.5} 135 ${52+i*2.2}S177 ${-24+i*3.6} 215 ${10+i*3.4}"/>`);
        return `<svg class="contours" viewBox="0 0 195 108" fill="none" stroke="currentColor" stroke-width=".8" aria-hidden="true">${lines.join('')}</svg>`;
    }

    function optionRow(id, label, enabled) {
        return `<label>${glyph(id)}<span>${label}</span><input type="checkbox" id="gemini-${id}" ${enabled ? 'checked' : ''}></label>`;
    }

    function updateOptionCount() {
        const options = hud.querySelector('details');
        hud.querySelector('#gemini-active-count').textContent =
            options.querySelectorAll('input:checked').length + ' из ' + options.querySelectorAll('input').length;
    }

    function applyHudModeUI() {
        hud.classList.toggle('small', hudMinimized);
    }

    function setOutput(text, color = '#4ade80', fontSize = '15px') {
        const out = uiById('gemini-out');
        const mini = uiById('gemini-mini-out');
        const message = text.replace(/^[\p{Extended_Pictographic}\uFE0F\s]+/u, '') || text;
        if (out) {
            const card = out.closest('.answer');
            const phase = color === '#f87171' ? 'error' : message.startsWith('Поиск ответа') ? 'busy' : 'ready';
            card.dataset.phase = phase;
            card.classList.toggle('long', message.length > 20);
            card.querySelector('.phase').textContent = phase === 'error' ? 'ОШИБКА' : phase === 'busy' ? 'ПОИСК' : message.startsWith('Готово') ? 'GEMINI' : 'ОТВЕТ';
            out.style.fontSize = message.length > 50 ? fontSize : '';
            out.innerText = message;
        }
        if (mini) mini.innerText = message;
        const led = uiById('gemini-mini-status-led');
        if (led) led.style.background = color === '#4ade80' ? '' : color;
    }

    function ensureHUD(forceTopLayer = false) {
        const target = ensureUiLayer(forceTopLayer);
        if (!target) return;
        unlockSelection(target);

        // Горячая подгрузка ключа, если пользователь привязал его в соседней вкладке AI Studio
        const storedKey = _getValue("GEMINI_API_KEY", HARDCODED_KEY);
        if (storedKey && storedKey !== apiKey) {
            apiKey = storedKey;
            const dot = uiById('gemini-status-dot');
            if (dot && !autopilotEnabled) dot.style.background = '#22c55e';
            const out = uiById('gemini-out');
            if (out && out.innerText.includes('API')) {
                setOutput('Готово к работе', '#4ade80', '15px');
            }
        }

        let existing = uiById('gemini-direct-hud');
        if (existing) {
            if (existing.parentNode !== target) target.appendChild(existing);
            if (!hudHiddenByUser) {
                existing.style.display = 'block';
            }
            return;
        }

        hud = document.createElement('div');
        hud.id = 'gemini-direct-hud';

        let posStyle = 'top: 12px !important; right: 12px !important;';
        if (hudPos && typeof hudPos.left === 'number' && typeof hudPos.top === 'number') {
            const clampedLeft = Math.max(8, Math.min(hudPos.left, Math.max(8, window.innerWidth - 380)));
            const clampedTop = Math.max(8, Math.min(hudPos.top, Math.max(8, window.innerHeight - 60)));
            posStyle = `top: ${clampedTop}px !important; left: ${clampedLeft}px !important; right: auto !important;`;
        }

        hud.className = 'nota';
        hud.style.cssText = posStyle;
        hud.innerHTML = `
            <header id="gemini-drag-handle">
                ${notaMark}<strong>Nota</strong><span class="grip" aria-hidden="true"></span>
                ${iconButton('stealth-quick-btn', 'Стелс-режим · Alt+S', 'M12 3 4 6v6q0 5 8 9 8-4 8-9V6Z M9 12l2 2 4-5')}
                ${iconButton('key-btn', 'Настройки', 'M3 7h4m4 0h10M3 17h10m4 0h4M7 7a2 2 0 1 0 4 0 2 2 0 1 0-4 0M13 17a2 2 0 1 0 4 0 2 2 0 1 0-4 0')}
                ${iconButton('min-btn', 'Свернуть', 'M5 12h14')}
                ${iconButton('close-btn', 'Скрыть · Alt+H', 'M6 6l12 12M18 6 6 18')}
            </header>
            <div id="gemini-hud-mini-body" class="row">
                ${notaMark}<span id="gemini-mini-status-led" class="gemini-status-led"></span>
                <button id="gemini-mini-out" title="Развернуть">Готово к работе</button>
                <button id="gemini-mini-go-btn" class="primary">Решить</button>
                ${iconButton('mini-expand-btn', 'Развернуть', 'M4 10V4h6m4 16h6v-6M4 4l6 6m10 10-6-6')}
            </div>
            <div id="gemini-hud-full-body">
                <div class="answer">
                    ${contours()}
                    <div class="row caption">
                        <span id="gemini-status-dot" class="gemini-status-led"></span><span class="phase">GEMINI</span>
                        <span id="gemini-model-badge"></span>
                        ${iconButton('reask-btn', 'Запросить заново · Alt+Shift+Q', 'M20 10a8 8 0 1 0-1 7M20 4v6h-6')}
                    </div>
                    <button id="gemini-out" aria-live="polite" title="Скопировать ответ или пропустить паузу">Готово к работе</button>
                </div>
                <div class="options">
                    <details open>
                        <summary>Параметры <span id="gemini-active-count"></span></summary>
                        ${optionRow('opt-click', 'Выбирать ответ', autoClickOption)}
                        ${optionRow('opt-advance', 'Переходить дальше', autoAdvanceNext)}
                        ${optionRow('opt-smart-delay', 'Умная пауза', smartDelayEnabled)}
                        ${optionRow('opt-stealth', 'Стелс-режим', stealthShieldEnabled)}
                    </details>
                    ${optionRow('opt-autopilot', 'Автопилот<small>Решать вопросы по очереди</small>', autopilotEnabled)}
                </div>
                <div class="row actions">
                    <button id="gemini-go-btn" class="primary">${glyph("solve")}Решить <kbd>Alt Q</kbd></button>
                    <button id="gemini-stop-btn">Стоп <kbd>Esc</kbd></button>
                    <button id="gemini-next-btn">${glyph("next")}${isNaurokHost() ? 'Відповісти' : 'Далее'} <kbd>Alt W</kbd></button>
                </div>
            </div>
        `;

        const options = hud.querySelector('details');
        options.open = _getValue('NOTA_OPTIONS_OPEN', true);
        options.ontoggle = () => _setValue('NOTA_OPTIONS_OPEN', options.open);
        options.addEventListener('change', updateOptionCount);
        updateOptionCount();
        target.appendChild(hud);
        applyHudModeUI();

        const hasKey = apiKey && apiKey.trim().length >= 20;
        const dot = hud.querySelector('#gemini-status-dot');
        if (!hasKey) {
            if (dot) dot.style.background = '#eab308';
            setOutput('🔑 Нажмите для настройки API', '#facc15', '14px');
            if (!hasAutoShownKeyModal) {
                hasAutoShownKeyModal = true;
                setTimeout(openSettingsModal, 600);
            }
        }

        hud.querySelectorAll('button').forEach(btn => {
            btn.addEventListener('mousedown', e => e.stopPropagation());
        });

        // Перетаскивание HUD 3.0 nota с сохранением позиции
        const header = hud.querySelector('#gemini-drag-handle');
        let isDown = false, sx, sy, il, it;
        header.addEventListener('mousedown', e => {
            if (e.target.closest('button, input, label, select, a')) return;
            isDown = true;
            const r = hud.getBoundingClientRect();
            sx = e.clientX; sy = e.clientY; il = r.left; it = r.top;

            const move = me => {
                if (!isDown) return;
                const nl = Math.max(0, Math.min(il + (me.clientX - sx), window.innerWidth - r.width));
                const nt = Math.max(0, Math.min(it + (me.clientY - sy), window.innerHeight - r.height));
                hud.style.left = nl + 'px';
                hud.style.top = nt + 'px';
                hud.style.right = 'auto';
            };
            const up = () => {
                if (!isDown) return;
                isDown = false;
                window.removeEventListener('mousemove', move);
                window.removeEventListener('mouseup', up);
                const rEnd = hud.getBoundingClientRect();
                hudPos = { left: Math.round(rEnd.left), top: Math.round(rEnd.top) };
                _setValue("HUD_POS", hudPos);
            };
            window.addEventListener('mousemove', move);
            window.addEventListener('mouseup', up);
        });

        // Чекбоксы настроек
        hud.querySelector('#gemini-opt-click').onchange = (e) => {
            autoClickOption = e.target.checked;
            _setValue("AUTO_CLICK_OPTION", autoClickOption);
        };
        hud.querySelector('#gemini-opt-advance').onchange = (e) => {
            autoAdvanceNext = e.target.checked;
            _setValue("AUTO_ADVANCE_NEXT", autoAdvanceNext);
        };
        hud.querySelector('#gemini-opt-smart-delay').onchange = (e) => {
            smartDelayEnabled = e.target.checked;
            _setValue("SMART_DELAY_ENABLED", smartDelayEnabled);
        };
        hud.querySelector('#gemini-opt-stealth').onchange = (e) => {
            stealthShieldEnabled = e.target.checked;
            _setValue("STEALTH_SHIELD_ENABLED", stealthShieldEnabled);
            if (stealthShieldEnabled) {
                initAntiCheatShield();
                showToast('🛡️ Стелс-щит активирован', 'success');
            } else {
                showToast('Стелс-щит отключён', 'info');
            }
        };
        hud.querySelector('#gemini-opt-autopilot').onchange = (e) => {
            autopilotEnabled = e.target.checked;
            updateAutopilotUI();
            if (autopilotEnabled && !isProcessing) {
                triggerSearch(false);
            }
        };

        const stealthQuickBtn = hud.querySelector('#gemini-stealth-quick-btn');
        if (stealthQuickBtn) {
            stealthQuickBtn.onclick = () => {
                stealthShieldEnabled = !stealthShieldEnabled;
                _setValue("STEALTH_SHIELD_ENABLED", stealthShieldEnabled);
                const chk = hud.querySelector('#gemini-opt-stealth');
                if (chk) chk.checked = stealthShieldEnabled;
                updateOptionCount();
                if (stealthShieldEnabled) {
                    initAntiCheatShield();
                    stealthQuickBtn.style.color = '#38bdf8';
                    showToast('🛡️ Стелс-щит включён', 'success');
                } else {
                    stealthQuickBtn.style.color = '#64748b';
                    showToast('Стелс-щит выключен', 'info');
                }
            };
        }

        // Главные кнопки управления
        const handleGoClick = (e) => {
            e.preventDefault();
            e.stopPropagation();
            if (cancelActiveDelay) {
                cancelActiveDelay();
            } else {
                triggerSearch(Boolean(e.shiftKey));
            }
        };

        const goBtn = hud.querySelector('#gemini-go-btn');
        const miniGoBtn = hud.querySelector('#gemini-mini-go-btn');
        if (goBtn) goBtn.onclick = handleGoClick;
        if (miniGoBtn) miniGoBtn.onclick = handleGoClick;

        const nextBtn = hud.querySelector('#gemini-next-btn');
        if (nextBtn) {
            nextBtn.onclick = (e) => {
                e.preventDefault();
                e.stopPropagation();
                if (cancelActiveDelay) return cancelActiveDelay();
                advanceWhenReady();
            };
        }

        const stopBtn = hud.querySelector('#gemini-stop-btn');
        if (stopBtn) {
            stopBtn.onclick = (e) => {
                e.preventDefault();
                stopAutopilot();
            };
        }

        const reaskBtn = hud.querySelector('#gemini-reask-btn');
        if (reaskBtn) {
            reaskBtn.onclick = (e) => {
                e.preventDefault();
                triggerSearch(true); // обход кэша
            };
        }

        const outBox = hud.querySelector('#gemini-out');
        if (outBox) {
            outBox.onclick = async () => {
                if ((!apiKey || apiKey.trim().length < 20) && outBox.innerText.includes('API')) {
                    openSettingsModal();
                    return;
                }
                if (cancelActiveDelay) {
                    cancelActiveDelay();
                    return;
                }
                const text = outBox.innerText.trim();
                if (text && !text.includes('Готов') && !text.includes('Поиск')) {
                    try {
                        await navigator.clipboard.writeText(text);
                        showToast('Ответ скопирован в буфер!', 'success');
                    } catch (e) {}
                }
            };
        }

        hud.querySelector('#gemini-key-btn').onclick = openSettingsModal;

        const minBtn = hud.querySelector('#gemini-min-btn');
        if (minBtn) {
            minBtn.onclick = () => {
                hudMinimized = !hudMinimized;
                _setValue("HUD_MINIMIZED", hudMinimized);
                applyHudModeUI();
            };
        }

        const miniExpandBtn = hud.querySelector('#gemini-mini-expand-btn');
        if (miniExpandBtn) {
            miniExpandBtn.onclick = () => {
                hudMinimized = false;
                _setValue("HUD_MINIMIZED", false);
                applyHudModeUI();
            };
        }

        hud.querySelector('#gemini-mini-out').onclick = () => miniExpandBtn.click();

        const closeBtn = hud.querySelector('#gemini-close-btn');
        if (closeBtn) {
            closeBtn.onclick = () => {
                hudHiddenByUser = true;
                hud.style.display = 'none';
                showToast('Панель скрыта. Нажмите Alt+H чтобы вернуть.', 'info');
            };
        }
    }

    function updateAutopilotUI() {
        if (!hud) return;
        const stopBtn = hud.querySelector('#gemini-stop-btn');
        const goBtn = hud.querySelector('#gemini-go-btn');
        const chk = hud.querySelector('#gemini-opt-autopilot');
        const dot = hud.querySelector('#gemini-status-dot');

        if (chk) chk.checked = autopilotEnabled;
        if (autopilotEnabled) {
            if (stopBtn) stopBtn.style.display = 'block';
            if (goBtn) goBtn.style.display = 'none';
            if (dot) dot.style.background = '#38bdf8';
        } else {
            if (stopBtn) stopBtn.style.display = 'none';
            if (goBtn) goBtn.style.display = 'block';
            if (dot) dot.style.background = '#22c55e';
        }
    }

    function stopAutopilot() {
        flowRevision++;
        autopilotEnabled = false;
        updateAutopilotUI();
        if (cancelActiveDelay) cancelActiveDelay(true);
        setOutput('Автопилот остановлен', '#cbd5e1', '14px');
        showToast('Автопилот остановлен', 'info');
    }

    // ==================== МОДАЛЬНОЕ ОКНО НАСТРОЕК (nota STUDIO) ====================
    function openSettingsModal() {
        const storedKey = _getValue("GEMINI_API_KEY", HARDCODED_KEY);
        if (storedKey && storedKey !== apiKey) apiKey = storedKey;

        const target = ensureUiLayer(true);
        if (!target) return;

        let modal = uiById('gemini-key-modal');
        if (modal) {
            modal.querySelector('#gemini-modal-stealth-chk').checked = stealthShieldEnabled;
            const countSpan = modal.querySelector('#gemini-cache-count');
            if (countSpan) countSpan.innerText = getCacheCount();
            const modalInp = modal.querySelector('#gemini-modal-input');
            if (modalInp && apiKey) modalInp.value = apiKey;
            modal.style.display = 'block';
            if (modal.parentNode !== target) target.appendChild(modal);
            return;
        }

        modal = document.createElement('div');
        modal.id = 'gemini-key-modal';
        modal.className = 'nota';
        modal.setAttribute('role', 'dialog');
        modal.setAttribute('aria-label', 'Настройки Nota');
        modal.innerHTML = `
            <header>${notaMark}<strong>Настройки</strong><small>Nota 10.9.4</small>
                ${iconButton('modal-close-btn', 'Закрыть', 'M6 6l12 12M18 6 6 18')}
            </header>
            <nav>
                <button class="gemini-modal-tab-btn active" data-tab="tab-api">${glyph('api')}Gemini</button>
                <button class="gemini-modal-tab-btn" data-tab="tab-logic">${glyph('opt-smart-delay')}Решение</button>
                <button class="gemini-modal-tab-btn" data-tab="tab-stealth">${glyph('opt-stealth')}Стелс</button>
                <button class="gemini-modal-tab-btn" data-tab="tab-cache">${glyph('cache')}Кэш</button>
            </nav>
            <div id="tab-api" class="gemini-modal-tab-content">
                <label for="gemini-modal-input">Ключ API</label>
                <div class="row">
                    <input id="gemini-modal-input" type="password" placeholder="AIza…" autocomplete="off">
                    ${iconButton('modal-toggle-eye', 'Показать или скрыть ключ', 'M2 12Q12-3 22 12 12 27 2 12ZM9 12a3 3 0 1 0 6 0 3 3 0 1 0-6 0')}
                    ${iconButton('modal-paste-btn', 'Вставить из буфера', 'M8 5H5v16h14V5h-3M8 3h8v4H8zM9 12h6m-6 4h4')}
                </div>
                <p><a href="https://aistudio.google.com/app/apikey" target="_blank" rel="noopener noreferrer">Получить ключ в Google AI Studio ↗</a></p>
                <label for="gemini-modal-model">Модель</label>
                <select id="gemini-modal-model">
                    <option value="auto">Автоматический выбор</option>
                    ${DEFAULT_MODELS.map(model => `<option value="${model}">${model}</option>`).join('')}
                </select>
            </div>
            <div id="tab-logic" class="gemini-modal-tab-content" style="display:none">
                <label for="gemini-modal-delay-profile">Пауза перед ответом</label>
                <select id="gemini-modal-delay-profile">
                    <option value="smart">По таймеру теста</option>
                    <option value="fast">Короткая</option>
                    <option value="none">Минимальная</option>
                </select>
                ${optionRow('modal-cot-chk', 'Подробный анализ', cotModeEnabled)}
                <p>Модель получает больше времени на сложные задачи. Ответ может прийти позже.</p>
            </div>
            <div id="tab-stealth" class="gemini-modal-tab-content" style="display:none">
                ${optionRow('modal-stealth-chk', 'Стелс-режим', stealthShieldEnabled)}
                <p>Меняет обработку событий потери фокуса на странице. Чтобы применить отключение полностью, перезагрузите вкладку.</p>
            </div>
            <div id="tab-cache" class="gemini-modal-tab-content" style="display:none">
                ${optionRow('modal-cache-chk', 'Сохранять ответы', localCacheEnabled)}
                <p>Ответов в этом браузере — <span id="gemini-cache-count">${getCacheCount()}</span> из 300.</p>
                <div class="row actions">
                    <button id="gemini-modal-export-btn">Экспорт</button>
                    <button id="gemini-modal-import-btn">Импорт</button>
                    <button id="gemini-modal-clear-cache">Очистить</button>
                </div>
            </div>
            <footer class="row">
                <button id="gemini-modal-cancel-btn">Закрыть</button>
                <button id="gemini-modal-save-btn" class="primary">Сохранить</button>
            </footer>
            <div id="gemini-modal-status" role="status"></div>
        `;
        modal.querySelector('#gemini-modal-input').value = apiKey || '';
        modal.querySelector('#gemini-modal-model').value = preferredModel;
        modal.querySelector('#gemini-modal-delay-profile').value = delayProfile;
        target.appendChild(modal);

        const close = () => {
            modal.style.display = 'none';
            modal.querySelector('#gemini-modal-input').type = 'password';
            uiById('gemini-key-btn')?.focus({ preventScroll: true });
        };
        modal.querySelector('#gemini-modal-close-btn').onclick = close;
        modal.querySelector('#gemini-modal-cancel-btn').onclick = close;

        // Переключение вкладок
        const tabBtns = modal.querySelectorAll('.gemini-modal-tab-btn');
        const tabContents = modal.querySelectorAll('.gemini-modal-tab-content');
        tabBtns.forEach(btn => {
            btn.onclick = () => {
                tabBtns.forEach(b => b.classList.remove('active'));
                tabContents.forEach(c => c.style.display = 'none');
                btn.classList.add('active');
                const targetId = btn.getAttribute('data-tab');
                const targetEl = modal.querySelector('#' + targetId);
                if (targetEl) targetEl.style.display = 'block';
            };
        });

        const inp = modal.querySelector('#gemini-modal-input');
        const eyeBtn = modal.querySelector('#gemini-modal-toggle-eye');
        const pasteBtn = modal.querySelector('#gemini-modal-paste-btn');
        const saveBtn = modal.querySelector('#gemini-modal-save-btn');
        const status = modal.querySelector('#gemini-modal-status');
        const modelSel = modal.querySelector('#gemini-modal-model');
        const delaySel = modal.querySelector('#gemini-modal-delay-profile');
        const cacheChk = modal.querySelector('#gemini-modal-cache-chk');
        const clearCacheBtn = modal.querySelector('#gemini-modal-clear-cache');
        const cotChk = modal.querySelector('#gemini-modal-cot-chk');
        const stealthChk = modal.querySelector('#gemini-modal-stealth-chk');
        const exportBtn = modal.querySelector('#gemini-modal-export-btn');
        const importBtn = modal.querySelector('#gemini-modal-import-btn');

        eyeBtn.onclick = () => { inp.type = inp.type === 'password' ? 'text' : 'password'; };

        pasteBtn.onclick = async () => {
            try {
                const text = await navigator.clipboard.readText();
                if (text) {
                    inp.value = text.trim();
                    status.style.color = '#38bdf8';
                    status.innerText = 'Вставлено из буфера обмена!';
                }
            } catch (e) {
                status.style.color = '#f87171';
                status.innerText = 'Нажмите Ctrl+V в строке ввода';
            }
        };

        clearCacheBtn.onclick = () => {
            answerCache = {};
            _setValue("ANSWER_CACHE_V10", {});
            modal.querySelector('#gemini-cache-count').innerText = '0';
            status.style.color = '#4ade80';
            status.innerText = '🗑 Локальный кэш очищен!';
        };

        cotChk.onchange = () => {
            cotModeEnabled = cotChk.checked;
            _setValue("COT_MODE_ENABLED", cotModeEnabled);
            status.style.color = '#4ade80';
            status.innerText = cotModeEnabled ? '🧠 CoT включён' : 'CoT выключен';
        };

        if (stealthChk) {
            stealthChk.onchange = () => {
                stealthShieldEnabled = stealthChk.checked;
                uiById('gemini-opt-stealth').checked = stealthShieldEnabled;
                updateOptionCount();
                _setValue("STEALTH_SHIELD_ENABLED", stealthShieldEnabled);
                if (stealthShieldEnabled) initAntiCheatShield();
            };
        }

        exportBtn.onclick = () => {
            if (exportHistory()) {
                status.style.color = '#4ade80';
                status.innerText = `📤 Экспортировано ${getCacheCount()} ответов`;
            }
        };
        importBtn.onclick = () => pickImportFile();

        saveBtn.onclick = () => {
            preferredModel = modelSel.value;
            _setValue("PREFERRED_MODEL", preferredModel);
            delayProfile = delaySel.value;
            _setValue("DELAY_PROFILE", delayProfile);
            localCacheEnabled = cacheChk.checked;
            _setValue("LOCAL_CACHE_ENABLED", localCacheEnabled);
            if (stealthChk) {
                stealthShieldEnabled = stealthChk.checked;
                _setValue("STEALTH_SHIELD_ENABLED", stealthShieldEnabled);
                if (stealthShieldEnabled) initAntiCheatShield();
            }

            const val = inp.value.trim();
            if (!val) {
                apiKey = "";
                setOutput('Нажмите для настройки API', '#facc15');
                _setValue("GEMINI_API_KEY", "");
                status.style.color = '#4ade80';
                status.innerText = '✅ Настройки сохранены (ключ очищен)';
                setTimeout(close, 900);
                return;
            }
            if (val.length < 20) {
                status.style.color = '#f87171';
                status.innerText = '⚠️ Ключ слишком короткий (нужно AIzaSy...)';
                return;
            }

            // ВСЕГДА сразу сохраняем ключ в память и хранилище, чтобы не сбрасывать настройки
            apiKey = val;
            _setValue("GEMINI_API_KEY", apiKey);

            const dot = uiById('gemini-status-dot');
            if (dot) dot.style.background = '#22c55e';
            const out = uiById('gemini-out');
            if (out && (out.innerText.includes('API') || out.innerText.includes('Готов'))) {
                setOutput('Готово к работе', '#4ade80', '15px');
            }

            status.style.color = '#38bdf8';
            status.innerText = '⏳ Проверка ключа в Google Gemini...';

            testGeminiKey(val, (success, msg) => {
                if (success) {
                    status.style.color = '#4ade80';
                    status.innerText = '✅ ' + msg;
                    setTimeout(close, 1100);
                } else {
                    status.style.color = '#f59e0b';
                    status.innerText = '⚠️ Ключ сохранён, но: ' + msg;
                    setTimeout(close, 2500);
                }
            }, preferredModel);
        };
    }

    // ==================== ПОИСК ОПЦИЙ И ЗАХВАТ ВОПРОСА ====================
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

    // ==================== ПОИСК ОТВЕТА ЧЕРЕЗ GEMINI API + КЭШ ====================
    async function triggerSearch(bypassCache = false) {
        const storedKey = _getValue("GEMINI_API_KEY", HARDCODED_KEY);
        if (storedKey && storedKey !== apiKey) apiKey = storedKey;

        if (!apiKey || !apiKey.trim()) {
            openSettingsModal();
            return;
        }
        if (isProcessing) {
            // Защита от вечного зависания флага обработки (> 25 секунд)
            if (Date.now() - processingStartedAt < 25000) return;
            isProcessing = false;
        }

        const qData = captureQuestionData(true);
        if (!qData || !qData.formattedBody || qData.formattedBody.length < 4) {
            if (!autopilotEnabled) {
                setOutput('Выделите вопрос мышкой и нажмите РЕШИТЬ!', '#f87171', '13px');
            }
            return;
        }

        qData.revision = ++flowRevision;
        const q = qData.formattedBody;
        const cacheKey = qData.signature;
        savedSelectedText = ""; // очищаем старое выделение

        if (q.includes('Захар Беркут') || q.includes('Захарові Беркуту') || q.includes('тухольськ')) {
            detectedQuizTopic = 'Іван Франко "Захар Беркут"';
        }

        lastSolvedSignature = cacheKey;

        // Проверка локального кэша
        const cachedAns = localCacheEnabled && !bypassCache && answerCache[cacheKey];
        let cachedSolution;
        if (cachedAns && qData.plan) {
            try { cachedSolution = decodeDesktopAnswer(cachedAns, qData.plan); }
            catch {
                delete answerCache[cacheKey];
                _setValue("ANSWER_CACHE_V10", answerCache);
            }
        }
        if (cachedAns && (!qData.plan || cachedSolution)) {
            const modelBadge = uiById('gemini-model-badge');
            if (modelBadge) modelBadge.innerText = '• Кэш';
            isProcessing = true;
            processingStartedAt = Date.now();
            handleSolvedAnswer(cachedAns, qData, true, cachedSolution);
            return;
        }

        isProcessing = true;
        processingStartedAt = Date.now();
        if (watchdogTimer) clearTimeout(watchdogTimer);
        watchdogTimer = setTimeout(() => {
            if (isProcessing) {
                console.warn("[Quiz Assistant] Watchdog timeout, resetting processing state");
                isProcessing = false;
                if (progressTimer) clearInterval(progressTimer);
                            if (watchdogTimer) clearTimeout(watchdogTimer);
                setOutput("⚠️ Время ожидания истекло", "#f87171", "13px");
            }
        }, 35000);
        let seconds = 0;
        const imgLabel = qData.imageUrls.length > 0 ? ` + 🖼(${qData.imageUrls.length})` : '';
        setOutput(`⏳ Поиск ответа${imgLabel}...`, '#38bdf8', '15px');

        if (progressTimer) clearInterval(progressTimer);
        progressTimer = setInterval(() => {
            seconds++;
            const out = uiById('gemini-out');
            if (out && out.innerText.includes('Поиск ответа')) {
                setOutput(`⏳ Поиск ответа${imgLabel} (${seconds}с)...`, '#38bdf8', '15px');
            } else {
                clearInterval(progressTimer);
            }
        }, 1000);

        // Загружаем картинки в base64 (если есть) безопасно
        let imageParts = [];
        if (qData.imageUrls.length > 0) {
            try {
                const results = await Promise.all(qData.imageUrls.map(fetchImageAsBase64));
                for (const item of results) {
                    if (item) {
                        imageParts.push({ inlineData: { mimeType: item.mimeType, data: item.data } });
                    }
                }
            } catch (e) {}
        }

        const topicContext = getQuizTopic();
        let typeRule = `ФОРМАТ ВІДПОВІДІ (строго 1 рядок, БЕЗ пояснень і вступних слів):
1. Якщо один варіант: напиши ТІЛЬКИ букву варіанта, без тексту відповіді. Наприклад: "Б".
2. Якщо кілька правильних варіантів: напиши ТІЛЬКИ букви через кому. Наприклад: "А, В" або "Б, Г".
3. Якщо встановлення відповідності (1, 2, 3... та А, Б, В...): напиши ТІЛЬКИ пари цифра-буква через кому. Наприклад: "1-А, 2-Б, 3-В, 4-Г".
4. Якщо послідовність: напиши ТІЛЬКИ порядок букв через кому. Наприклад: "В, А, Г, Б".
5. Якщо вписати слово або число: напиши ТІЛЬКИ це слово або число.`;

        if (qData.qType === 'single') {
            const visibleLabels = Array.isArray(qData.answerOptions)
                ? qData.answerOptions.map(option => option.key).join(', ')
                : '';
            typeRule = `ЦЕ ПИТАННЯ З ОДНІЄЮ ПРАВИЛЬНОЮ ВІДПОВІДДЮ.
Напиши ТІЛЬКИ точну видиму літеру правильного варіанта. Не додавай текст відповіді чи пояснення!${visibleLabels ? ` Доступні позначки: ${visibleLabels}. Не підміняй латинські літери схожими кириличними.` : ''}`;
        } else if (qData.qType === 'multiple') {
            typeRule = `ЦЕ ПИТАННЯ З КІЛЬКОМА ПРАВИЛЬНИМИ ВІДПОВІДЯМИ (чекбокси).
Обери ВСІ правильні варіанти і напиши ТІЛЬКИ їхні букви через кому, наприклад: "А, В, Г". Без пояснень!`;
        } else if (qData.qType === 'matching') {
            typeRule = `ЦЕ ВСТАНОВЛЕННЯ ВІДПОВІДНОСТІ (пари цифра-буква).
Напиши ТІЛЬКИ точні пари через кому, наприклад: "1-А, 2-Б, 3-В, 4-Г". Без пояснень!`;
        } else if (qData.qType === 'ordering') {
            typeRule = `ЦЕ ЗАВДАННЯ НА ВСТАНОВЛЕННЯ ПРАВИЛЬНОЇ ПОСЛІДОВНОСТІ.
Напиши ТІЛЬКИ послідовність букв у правильному порядку через кому (або пари позиція-буква, якщо є нумерація позицій), наприклад: "В, А, Г, Б". Без пояснень!`;
        } else if (qData.qType === 'text') {
            typeRule = `ЦЕ ВІДКРИТЕ ПИТАННЯ (ВВЕДЕННЯ КОРОТКОГО ТЕКСТУ АБО ЧИСЛА).
Напиши ТІЛЬКИ точну відповідь (одне слово, словосполучення або число), БЕЗ крапки в кінці та без лапок і пояснень.`;
        }

        if (qData.plan) typeRule = qData.rule + ' Використовуй числа для номерів, текстові значення бери у подвійні лапки.';

        const cotPrefix = cotModeEnabled
            ? `РЕЖИМ ГЛИБОКОГО МІРКУВАННЯ: спочатку проаналізуй завдання покроково (внутрішньо, без виводу міркувань у відповідь), визнач тип питання, відкинь неправильні варіанти, і лише потім дай фінальну відповідь СТРОГО у форматі нижче.\n\n`
            : '';

        const promptText = `${cotPrefix}ТИ ВИСОКОТОЧНИЙ ЕКСПЕРТ З ТЕСТІВ ШКІЛЬНОЇ ТА УНІВЕРСИТЕТСЬКОЇ ПРОГРАМИ УКРАЇНИ.
ТВОЄ ЗАВДАННЯ — ДАТИ НАЙТОЧНІШУ ПРАВИЛЬНУ ВІДПОВІДЬ. Уважно проаналізуй текст${imageParts.length > 0 ? ' та прикріплені зображення' : ''}.
${typeRule}

${topicContext ? `КОНТЕКСТ ТЕСТУ / ПРЕДМЕТ: ${topicContext}\n` : ''}ЗАВДАННЯ:
${q}`;

        const modelsCascade = getModelCascade();

        function rejectAnswer(message, color = '#f87171') {
            isProcessing = false;
            if (autopilotEnabled) stopAutopilot();
            setOutput(message, color, '13px');
        }

        function doRequest(modelIndex = 0, retryAttempt = 0) {
            if (modelIndex >= modelsCascade.length) {
                if (progressTimer) clearInterval(progressTimer);
                            if (watchdogTimer) clearTimeout(watchdogTimer);
                isProcessing = false;
                setOutput('❌ Все модели перегружены / нет ответа', '#f87171', '13px');
                return;
            }

            const currentModel = modelsCascade[modelIndex];

            try {
                _httpRequest(Object.assign(
                    buildGeminiRequest(currentModel, promptText, imageParts, undefined, qData.plan),
                    {
                    method: "POST",
                    timeout: cotModeEnabled ? 30000 : 15000,
                    onload: function (res) {
                        if (res.status >= 200 && res.status < 300) {
                            if (progressTimer) clearInterval(progressTimer);
                            if (watchdogTimer) clearTimeout(watchdogTimer);

                            let raw, solution;
                            try {
                                raw = extractAnswerFromResponse(res.responseText);
                            } catch (parseErr) {
                                return rejectAnswer(parseErr.message);
                            }

                            let cleanAns = qData.plan ? raw : sanitizeAnswer(raw);
                            if (!cleanAns) {
                                if (modelIndex + 1 < modelsCascade.length) return doRequest(modelIndex + 1, 0);
                                return rejectAnswer('Пустой ответ от Gemini');
                            }
                            if (qData.plan) {
                                try {
                                    solution = decodeDesktopAnswer(raw, qData.plan);
                                    cleanAns = JSON.stringify(solution.values);
                                } catch {
                                    return rejectAnswer('Проверьте вручную · ' + raw.slice(0, 500), '#facc15');
                                }
                            }

                            // Сохраняем в локальный кэш (до 300 записей)
                            if (localCacheEnabled) {
                                const keys = Object.keys(answerCache);
                                if (keys.length >= 300) {
                                    delete answerCache[keys[0]];
                                }
                                answerCache[cacheKey] = cleanAns;
                                _setValue("ANSWER_CACHE_V10", answerCache);
                            }

                            const modelBadge = uiById('gemini-model-badge');
                            if (modelBadge) {
                                modelBadge.innerText = '• ' + currentModel.replace('gemini-', '').replace('-preview', '');
                            }

                            handleSolvedAnswer(cleanAns, qData, false, solution);
                        } else {
                            if (res.status === 400 || res.status === 403 || res.status === 401) {
                                let errMsg = `Ошибка API (${res.status})`;
                                try {
                                    const errObj = JSON.parse(res.responseText);
                                    if (errObj.error?.message) errMsg = errObj.error.message;
                                } catch (e) {}
                                const lowMsg = errMsg.toLowerCase();
                                if (lowMsg.includes('api key') || lowMsg.includes('authorization') || lowMsg.includes('invalid key') || lowMsg.includes('no auth')) {
                                    if (progressTimer) clearInterval(progressTimer);
                            if (watchdogTimer) clearTimeout(watchdogTimer);
                                    isProcessing = false;
                                    setOutput('🔑 Неверный API ключ', '#f87171', '13px');
                                    return;
                                }
                            }

                            const isHighDemand = (res.status === 503) || (typeof res.responseText === 'string' && res.responseText.includes('high demand'));
                            if (isHighDemand && modelIndex + 1 < modelsCascade.length) {
                                console.warn(`[Quiz Assistant] Модель ${currentModel} перегружена (high demand), мгновенный переход к ${modelsCascade[modelIndex + 1]}...`);
                                doRequest(modelIndex + 1, 0);
                                return;
                            }

                            if (shouldRetryGeminiRequest(res.status, retryAttempt)) {
                                retryAttempt++;
                                setTimeout(() => doRequest(modelIndex, retryAttempt), 2000);
                                return;
                            }
                            console.warn(`[Nota] Model ${currentModel} returned ${res.status}, failover...`);
                            doRequest(modelIndex + 1, 0);
                        }
                    },
                    onerror: function () {
                        if (shouldRetryGeminiRequest('network', retryAttempt)) {
                            retryAttempt++;
                            setTimeout(() => doRequest(modelIndex, retryAttempt), 1500);
                            return;
                        }
                        doRequest(modelIndex + 1, 0);
                    },
                    ontimeout: function () {
                        console.warn(`[Quiz Assistant v10.5.1] Request timed out on ${currentModel}; trying next model.`);
                        doRequest(modelIndex + 1, 0);
                    }
                    }
                ));
            } catch (reqErr) {
                console.warn(`[Quiz Assistant v10.5.1] Request exception on ${currentModel}:`, reqErr);
                doRequest(modelIndex + 1, 0);
            }
        }

        doRequest(0, 0);
    }

    function handleSolvedAnswer(cleanAns, qData, fromCache, solution) {
        if (qData.revision !== flowRevision) {
            isProcessing = false;
            return;
        }
        const remSec = getRemainingTestTimeSeconds();
        let delaySec = qData.plan?.preview ? 0 : fromCache ? (delayProfile === 'none' || !smartDelayEnabled ? 0 : 1) : calculateSmartDelay(qData.formattedBody, remSec);

        async function finishQuestionFlow() {
            cancelActiveDelay = null;
            const prefix = fromCache ? '💾 ' : '';
            const displayAnswer = solution?.display || formatChoiceAnswer(cleanAns, qData);
            setOutput(prefix + displayAnswer, '#4ade80', displayAnswer.length > 25 ? '14px' : '17px');

            const stillCurrent = () => {
                if (qData.revision !== flowRevision) return false;
                if (!qData.plan) return true;
                const current = captureQuestionData();
                if (current?.plan?.root !== qData.plan.root) return false;
                if (qData.qType === 'words' || (qData.qType === 'ordering' && !qData.plan.ranks)) {
                    return current.questionText === qData.questionText && qData.plan.nodes.every(el => current.plan.root.contains(el));
                }
                return current.signature === qData.signature;
            };
            try {
                if (!stillCurrent()) {
                    setOutput('Вопрос изменился. Запросите новый ответ.', '#facc15');
                    return;
                }
                if (!autoClickOption || qData.plan?.preview || qData.qType === 'auto') return;
                const applied = solution ? await applyPlan(qData.plan, solution.values)
                    : await applyAutoAnswer(parseAnswer(cleanAns, qData.qType));
                if (!applied || !stillCurrent()) {
                    if (autopilotEnabled && !stillCurrent()) scheduleNextAutopilotStep();
                    else if (!applied && stillCurrent()) showToast('Проверьте ответ вручную. Переход остановлен.');
                    return;
                }
                if (!autoAdvanceNext) return;
                await new Promise(resolve => setTimeout(resolve, autopilotEnabled ? 750 : 1000));
                const ready = () => autoAdvanceNext && stillCurrent() && (!solution || qData.plan.confirmed());
                if (ready()) await advanceWhenReady(ready);
                if (autopilotEnabled) scheduleNextAutopilotStep();
            } catch (err) {
                console.warn('[Nota] Не удалось применить ответ', err);
                showToast('Проверьте ответ вручную. Переход остановлен.', 'error');
            } finally {
                isProcessing = false;
            }
        }

        if (delaySec > 0) {
            let countdown = delaySec;
            const isPanic = remSec !== null && remSec < 180;
            const prefix = fromCache ? "💾 Кэш" : (isPanic ? "⚡ Ускорение" : "🤔 Думаю");

            setOutput(`${prefix} (${countdown}с): ${solution?.display || cleanAns}`, '#facc15', '14px');

            let delayTimer = setInterval(() => {
                countdown--;
                if (countdown <= 0) {
                    clearInterval(delayTimer);
                    finishQuestionFlow();
                } else {
                    setOutput(`${prefix} (${countdown}с): ${solution?.display || cleanAns}`, '#facc15', '14px');
                }
            }, 1000);

            cancelActiveDelay = (stop = false) => {
                clearInterval(delayTimer);
                if (stop) {
                    cancelActiveDelay = null;
                    isProcessing = false;
                    return;
                }
                finishQuestionFlow();
            };
        } else {
            finishQuestionFlow();
        }
    }

    // Планирование следующего шага для Автопилота
    function scheduleNextAutopilotStep() {
        if (!autopilotEnabled) return;

        let checks = 0;
        const interval = setInterval(() => {
            if (!autopilotEnabled) {
                clearInterval(interval);
                return;
            }

            checks++;
            const currentData = captureQuestionData(false);
            if (currentData && currentData.signature && currentData.signature !== lastSolvedSignature && currentData.formattedBody.length > 6) {
                clearInterval(interval);
                isAdvancing = false;
                setTimeout(() => {
                    if (autopilotEnabled && !isProcessing) {
                        triggerSearch(false);
                    }
                }, 900);
            } else if (checks > 40) {
                clearInterval(interval);
                const bodyText = document.body ? document.body.innerText : '';
                if (bodyText.includes('Тест завершено') || bodyText.includes('Результат') || bodyText.includes('Ваша оцінка')) {
                    stopAutopilot();
                    setOutput('🎉 Тест успешно завершён!', '#4ade80', '16px');
                }
            }
        }, 300);
    }

    // ==================== ЭКСПОРТ / ИМПОРТ ИСТОРИИ И КЭША ====================
    const CACHE_SCHEMA_VERSION = 'vseosvita_qa_cache_v2';

    function exportHistory() {
        try {
            const payload = {
                schemaVersion: CACHE_SCHEMA_VERSION,
                exportedAt: new Date().toISOString(),
                count: getCacheCount(),
                cache: answerCache
            };
            const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
            const url = URL.createObjectURL(blob);
            const a = document.createElement('a');
            a.href = url;
            a.download = `vseosvita_history_${new Date().toISOString().slice(0, 10)}.json`;
            (document.body || document.documentElement).appendChild(a);
            a.click();
            a.remove();
            setTimeout(() => URL.revokeObjectURL(url), 2000);
            setOutput(`📤 Экспортировано ${getCacheCount()} ответов`, '#38bdf8', '14px');
            return true;
        } catch (e) {
            console.warn('[Vseosvita] exportHistory failed:', e);
            setOutput('Ошибка экспорта', '#f87171', '13px');
            return false;
        }
    }

    function importHistory(file) {
        const reader = new FileReader();
        reader.onload = () => {
            try {
                const parsed = JSON.parse(String(reader.result || ''));
                // Валидация схемы: версия + объект-словарь ответов
                let imported = null;
                if (parsed && parsed.schemaVersion === CACHE_SCHEMA_VERSION && typeof parsed.cache === 'object' && !Array.isArray(parsed.cache)) {
                    imported = parsed.cache;
                } else if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
                    imported = parsed; // устаревший/сырой формат ANSWER_CACHE_V10
                }
                if (!imported) throw new Error('bad schema');
                const validEntries = Object.entries(imported).filter(([k, v]) =>
                    typeof k === 'string' && k.length >= 8 && typeof v === 'string' && v.length > 0);
                if (validEntries.length === 0) throw new Error('no entries');

                for (const [k, v] of validEntries) answerCache[k] = v;
                // Ограничение 300 записей
                const keys = Object.keys(answerCache);
                while (keys.length > 300) delete answerCache[keys.shift()];
                _setValue("ANSWER_CACHE_V10", answerCache);

                const countEl = uiById('gemini-cache-count');
                if (countEl) countEl.innerText = getCacheCount();
                setOutput(`📥 Импортировано ${validEntries.length} ответов`, '#4ade80', '14px');
            } catch (e) {
                console.warn('[Vseosvita] importHistory failed:', e);
                setOutput('Неверный файл импорта', '#f87171', '13px');
            }
        };
        reader.readAsText(file);
    }

    function pickImportFile() {
        const input = document.createElement('input');
        input.type = 'file';
        input.accept = '.json,application/json';
        input.style.display = 'none';
        input.onchange = () => { if (input.files && input.files[0]) importHistory(input.files[0]); input.remove(); };
        (document.body || document.documentElement).appendChild(input);
        input.click();
    }

    // Меню Tampermonkey
    if (typeof GM_registerMenuCommand !== 'undefined') {
        GM_registerMenuCommand("⚙ Настройки, API ключ и Кэш", openSettingsModal);
        GM_registerMenuCommand("👁 Показать / скрыть панель", () => {
            hudHiddenByUser = !hudHiddenByUser;
            ensureHUD();
            const cur = uiById('gemini-direct-hud');
            if (cur) cur.style.display = hudHiddenByUser ? 'none' : 'block';
        });
        GM_registerMenuCommand("🗑 Очистить кэш ответов", () => {
            answerCache = {};
            _setValue("ANSWER_CACHE_V10", {});
            setOutput('🗑 Кэш очищен!', '#38bdf8', '14px');
        });
        GM_registerMenuCommand("📤 Экспорт истории и кэша (JSON)", exportHistory);
        GM_registerMenuCommand("📥 Импорт истории и кэша (JSON)", pickImportFile);
    }

    // Сохранение оверлея при полноэкранном режиме
    document.addEventListener('fullscreenchange', () => ensureHUD(true));
    document.addEventListener('mozfullscreenchange', () => ensureHUD(true));
    document.addEventListener('webkitfullscreenchange', () => ensureHUD(true));

    // Горячие клавиши: Alt+Q (решить), Alt+W (далее), Alt+H (скрыть/показать), Esc (стоп)
    window.addEventListener('keydown', e => {
        if (e.key === 'Escape') {
            if (autopilotEnabled) stopAutopilot();
            else if (cancelActiveDelay) cancelActiveDelay();
            return;
        }

        const isQ = (e.code === 'KeyQ' || e.key === 'q' || e.key === 'Q' || e.key === 'й' || e.key === 'Й');
        if ((e.altKey || e.ctrlKey) && isQ) {
            e.preventDefault();
            hudHiddenByUser = false;
            ensureHUD();
            if (cancelActiveDelay) {
                cancelActiveDelay();
            } else {
                triggerSearch(Boolean(e.shiftKey));
            }
        }

        const isW = (e.code === 'KeyW' || e.key === 'w' || e.key === 'W' || e.key === 'ц' || e.key === 'Ц');
        if ((e.altKey || e.ctrlKey) && isW) {
            e.preventDefault();
            if (cancelActiveDelay) return cancelActiveDelay();
            advanceWhenReady();
        }

                const isS = (e.code === 'KeyS' || e.key === 's' || e.key === 'S' || e.key === 'ы' || e.key === 'Ы' || e.key === 'і' || e.key === 'І');
        if (e.altKey && isS) {
            e.preventDefault();
            stealthShieldEnabled = !stealthShieldEnabled;
            _setValue("STEALTH_SHIELD_ENABLED", stealthShieldEnabled);
            if (stealthShieldEnabled) initAntiCheatShield();
            hudHiddenByUser = !hudHiddenByUser;
            ensureHUD();
            hud.querySelector('#gemini-opt-stealth').checked = stealthShieldEnabled;
            updateOptionCount();
            const cur = uiById('gemini-direct-hud');
            if (cur) cur.style.display = hudHiddenByUser ? 'none' : 'block';
            showToast(hudHiddenByUser ? '🛡️ Стелс-режим: панель скрыта' : 'Панель восстановлена', 'info');
        }

        const isH = (e.code === 'KeyH' || e.key === 'h' || e.key === 'H' || e.key === 'р' || e.key === 'Р');
        if (e.altKey && isH) {
            e.preventDefault();
            hudHiddenByUser = !hudHiddenByUser;
            ensureHUD();
            const cur = uiById('gemini-direct-hud');
            if (cur) cur.style.display = hudHiddenByUser ? 'none' : 'block';
        }
    });

    initAntiCheatShield();
    ensureHUD();
    setInterval(ensureHUD, 700);
})();
