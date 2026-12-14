const assert = require('node:assert/strict');
const path = require('node:path');
const { chromium, firefox } = require('playwright-core');

async function run(browser, mode) {
    const page = await browser.newPage();
    page.setDefaultTimeout(3000);
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    try {
        await page.setContent('<main><button id="start">Start</button><dialog>Test</dialog><button id="outside">Question</button></main>');
        await page.evaluate(mode => {
            if (mode === 'fallback') delete HTMLElement.prototype.showPopover;
            window.GM_getValue = (key, def) => key === 'GEMINI_API_KEY' ? 'local-fixture-for-hud-only' : def;
            // Keep the actual closed shadow tree, exposing a reference only in this fixture.
            const attach = Element.prototype.attachShadow;
            Element.prototype.attachShadow = function (options) {
                const root = attach.call(this, options);
                if (this.hasAttribute('data-ui-layer')) window.panel = root;
                return root;
            };
            document.querySelector('#start').onclick = async () => {
                await document.querySelector('main').requestFullscreen();
                if (mode === 'dialog') document.querySelector('dialog').showModal();
            };
        }, mode);
        await page.addScriptTag({ path: path.resolve(__dirname, '../gemini-quiz-assistant.user.js') });
        const point = id => page.evaluate(id => {
            const box = window.panel.getElementById('gemini-' + id).getBoundingClientRect();
            return [box.x + box.width / 2, box.y + box.height / 2];
        }, id);
        const click = async id => page.mouse.click(...await point(id));
        const visible = id => page.evaluate(id => !!window.panel.getElementById('gemini-' + id)?.getClientRects().length, id);
        for (let i = 0; i < 2; i++) {
            await page.click('#start');
            await page.waitForFunction(() => document.fullscreenElement);
            // Allow the periodic HUD maintenance to run.
            await page.waitForTimeout(850);
            await click('min-btn');
            assert.ok(await visible('mini-out'));
            assert.ok(!await visible('hud-full-body'));
            await click('mini-out');
            assert.ok(await visible('hud-full-body'));
            await click('active-count');
            assert.ok(!await visible('opt-click'));
            assert.ok(await visible('go-btn'));
            await click('active-count');
            assert.ok(await visible('opt-click'));
            const count = () => page.evaluate(() => panel.getElementById('gemini-active-count').textContent);
            const before = await count();
            await click('opt-click');
            assert.notEqual(await count(), before);
            await click('opt-click');
            assert.equal(await count(), before);
            await click('key-btn');
            assert.ok(await visible('key-modal'), 'settings button must accept a physical click');
            await click('modal-input');
            await page.waitForTimeout(850);
            assert.equal(await page.evaluate(() => panel.activeElement?.id), 'gemini-modal-input');
            for (const tab of ['logic', 'stealth', 'cache', 'api']) {
                const center = await page.evaluate(name => {
                    const rect = panel.querySelector('[data-tab="tab-' + name + '"]').getBoundingClientRect();
                    return [rect.x + rect.width / 2, rect.y + rect.height / 2];
                }, tab);
                await page.mouse.click(...center);
                assert.ok(await page.evaluate(name => panel.getElementById('tab-' + name).offsetHeight > 0, tab));
            }
            await click('modal-close-btn');
            assert.ok(!await visible('key-modal'));
            const [x, y] = await point('drag-handle');
            await page.mouse.move(x - 80, y);
            await page.mouse.down();
            await page.mouse.move(x - 150, y + 40, { steps: 5 });
            await page.mouse.up();
            const [endX, endY] = await point('drag-handle');
            assert.ok(Math.abs(endX - x + 70) < 2 && Math.abs(endY - y - 40) < 2, 'drag');
            await click('close-btn');
            assert.ok(!await visible('direct-hud'));
            await page.keyboard.press('Alt+h');
            assert.ok(await visible('direct-hud'));
            await page.evaluate(async () => {
                document.querySelector('dialog').close();
                await document.exitFullscreen();
            });
            await page.waitForFunction(() => !document.fullscreenElement && !document.querySelector('main').contains(panel.host));
            await click('key-btn');
            assert.ok(await visible('key-modal'));
            await click('modal-close-btn');
        }
        assert.deepEqual(errors, []);
        console.log(mode, 'OK');
    } finally {
        await page.close();
    }
}

(async () => {
    const browser = process.argv[2] === 'firefox'
        ? await firefox.launch()
        : await chromium.launch({ channel: 'chrome' });
    console.log(browser.browserType().name(), browser.version());
    try {
        for (const mode of ['normal', 'dialog', 'fallback']) {
            try { await run(browser, mode); }
            catch (error) { console.error(mode, error); process.exitCode = 1; }
        }
    } finally { await browser.close(); }
})();
