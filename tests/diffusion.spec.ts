import { expect, test } from '@playwright/test';
import { floatTensorValues, fromFloat16, toFloat16 } from '../src/diffusion/float16';
import { hiddenDuring } from '../src/diffusion/visibility';

test('visibility validity covers measured images rather than setup or result display', () => {
    const samples = [{ at: 0, hidden: true }, { at: 10, hidden: false }, { at: 30, hidden: true }];
    expect(hiddenDuring(samples, 10, 30)).toBe(false);
    expect(hiddenDuring(samples, 9, 30)).toBe(true);
    expect(hiddenDuring(samples, 10, 31)).toBe(true);
    // Delayed worker messages must not miss a hidden interval that already ended.
    expect(hiddenDuring([{ at: 0, hidden: false }, { at: 12, hidden: true }, { at: 15, hidden: false }], 10, 20)).toBe(true);
});

test('seeded noise is repeatable across generations', async ({ page }) => {
    await page.goto('/');
    const noise = await page.evaluate(async () => {
        const path = '/src/diffusion/config.ts';
        const { diffusionProtocol, makeNoise } = await import(path);
        const first = [...makeNoise(16)];
        makeNoise(32); // A warmup or prior run must not advance the next generation's seed.
        return { first, next: [...makeNoise(16)], other: [...makeNoise(16, 43)], seed: diffusionProtocol.seed };
    });
    expect(noise.next).toEqual(noise.first);
    expect(noise.other).not.toEqual(noise.first);
    expect(noise.seed).toBe(42);
    expect(noise.first.every(Number.isFinite)).toBe(true);
});

test('FP16 readback accepts bit storage and native floating values', () => {
    const values = Float32Array.of(0, -0, 1, -2, 0.5, 65504, 2 ** -24, Infinity, -Infinity);
    const bits = toFloat16(values);
    expect([...bits]).toEqual([0, 0x8000, 0x3c00, 0xc000, 0x3800, 0x7bff, 1, 0x7c00, 0xfc00]);
    expect(fromFloat16(bits)).toEqual(values);
    expect(floatTensorValues(bits)).toEqual(values);
    expect(floatTensorValues(values)).toEqual(values);
    // Values halfway between FP16 numbers round to the nearest even significand.
    expect([...toFloat16(Float32Array.of(1 + 2 ** -11, 1 + 3 * 2 ** -11))]).toEqual([0x3c00, 0x3c02]);
});

test('diffusion setup has 25 fixed prompts and one native size preset, without loading inference', async ({ page }, testInfo) => {
    const inference: string[] = [];
    page.on('request', request => { if (/\.onnx|asyncify.*wasm|diffusion\/worker/.test(request.url())) inference.push(request.url()); });
    await page.goto('/');
    await page.locator('.scene-card[data-scene="diffusion"]').click();
    await expect(page).toHaveURL(/#\/scene\/diffusion$/);
    await expect(page.locator('#diffusion-prompt')).toContainText('25 different prompts, in a fixed order');
    await page.getByText('View prompts', { exact: true }).click();
    await expect(page.locator('#diffusion-prompt-list li')).toHaveCount(25);
    expect(new Set(await page.locator('#diffusion-prompt-list li').allTextContents()).size).toBe(25);
    await expect(page.getByLabel('Image preset')).toHaveValue('standard');
    await expect(page.locator('#resolution option')).toHaveCount(1);
    await expect(page.locator('#preset-description')).toContainText('512 × 512');
    await expect(page.locator('#preset-description')).toContainText('1 DEIS step');
    await expect(page.locator('#preset-description')).toContainText('Seed 42');
    await expect(page.locator('#preset-description')).toContainText('25 measured images');
    await expect(page.locator('#preset-description')).toContainText('Precomputed prompts are loaded during setup');
    await expect(page.locator('#scene-description')).not.toContainText('calibration device');
    await expect(page.locator('#preset-description')).not.toContainText('calibration device');
    await expect(page.locator('#scene-description')).not.toContainText('The results show');
    await expect(page.locator('#run-note')).toContainText('333 MB');
    await expect(page.locator('#light-settings')).toBeHidden();
    await expect(page.locator('#test-settings')).toBeHidden();
    await expect(page.locator('#loop-settings')).toBeHidden();
    await expect(page.locator('#view-scene input:visible')).toHaveCount(0);
    expect(inference).toEqual([]);
    const license = await page.getByRole('link', { name: 'Model license and use restrictions' }).getAttribute('href');
    const terms = await page.request.get(license!);
    expect(terms.ok()).toBe(true);
    expect(await terms.text()).toContain('CreativeML Open RAIL++-M');
    await page.screenshot({ path: testInfo.outputPath('diffusion-setup.png'), fullPage: true });
    await page.getByRole('navigation', { name: 'Scenes' }).getByRole('link', { name: 'Sponza', exact: true }).click();
    await expect(page.getByLabel('Render resolution')).toHaveValue('1080p');
    await expect(page.locator('#diffusion-details')).toBeHidden();
});

test('FP16 capability failures explain why the preset cannot run', async ({ page }) => {
    await page.addInitScript(() => {
        const gpu = navigator.gpu;
        const request = gpu.requestAdapter.bind(gpu);
        gpu.requestAdapter = async options => {
            const adapter = await request(options);
            if (!adapter) return null;
            return new Proxy(adapter, { get(target, name) {
                if (name === 'features') return new Set([...target.features].filter(feature => feature !== 'shader-f16'));
                const value = Reflect.get(target, name, target);
                return typeof value === 'function' ? value.bind(target) : value;
            } });
        };
    });
    await page.goto('/#/scene/diffusion');
    await expect(page.locator('#gpu-status')).toContainText('WebGPU ready');
    await expect(page.locator('#diffusion-compatibility')).toContainText('shader-f16');
    await expect(page.getByRole('button', { name: 'Run benchmark' })).toBeDisabled();
    await expect(page.getByRole('button', { name: 'Generate preview' })).toBeDisabled();
});

test('diffusion download cancellation and errors leave the controls usable', async ({ page }) => {
    let requested!: () => void;
    const downloading = new Promise<void>(resolve => { requested = resolve; });
    let release!: () => void;
    const hold = new Promise<void>(resolve => { release = resolve; });
    let shouldHold = true;
    await page.route('**/unet_mixed_q4q8.onnx', async route => {
        requested();
        if (shouldHold) await hold;
        await route.fulfill({ status: 503, body: 'Unavailable' }).catch(() => {});
    });
    await page.goto('/#/scene/diffusion');
    await page.getByRole('button', { name: 'Run benchmark' }).click();
    await downloading;
    await expect(page.locator('#diffusion-live-grid [data-state="queued"]')).toHaveCount(25);
    await expect(page.locator('#diffusion-live-grid .diffusion-pending-prompt').first()).toContainText('A small red robot');
    await expect(page.locator('#diffusion-live-grid .diffusion-pending-prompt').last()).toContainText('A snowy wooden bridge');
    await expect(page.locator('#diffusion-live-grid img')).toHaveCount(0);
    await expect(page.locator('#loading')).toBeVisible();
    await expect(page.locator('#diffusion-live-grid')).toBeHidden();
    // The live grid fits inside the viewer on a narrow screen as well.
    await page.locator('#diffusion-live-grid').evaluate(grid => { grid.hidden = false; });
    await page.setViewportSize({ width: 390, height: 844 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    expect(await page.locator('#viewer .canvas-wrap').evaluate(pane => pane.scrollWidth <= pane.clientWidth && pane.scrollHeight <= pane.clientHeight)).toBe(true);
    await page.getByRole('button', { name: 'Back', exact: true }).click();
    shouldHold = false;
    release();
    await expect(page.locator('#viewer')).toBeHidden();
    await expect(page.getByRole('button', { name: 'Run benchmark' })).toBeEnabled();
    await page.getByRole('button', { name: 'Run benchmark' }).click();
    await expect(page.locator('#compatibility')).toContainText('HTTP 503', { timeout: 30_000 });
    await expect(page.locator('#viewer')).toBeHidden();
    await expect(page.getByRole('button', { name: 'Run benchmark' })).toBeEnabled();
    await expect(page.locator('#nav-results')).toBeHidden();
});

test('diffusion setup fits a mobile viewport', async ({ page }, testInfo) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/#/scene/diffusion');
    await expect(page.getByLabel('Image preset')).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await page.screenshot({ path: testInfo.outputPath('diffusion-mobile.png'), fullPage: true });
});
