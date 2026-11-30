import { expect, test } from '@playwright/test';
import { readFileSync, writeFileSync } from 'node:fs';

if (process.env.TEST_BROWSER === 'firefox') {
    // A separate test profile: no changes to the visitor's Firefox preferences.
    test.use({ browserName: 'firefox', launchOptions: { args: [], headless: false,
        firefoxUserPrefs: { 'gfx.webgpu.ignore-blocklist': true } } });
}

// Explicit opt-in: real ~333 MB runtime data, not a mocked inference response.
test('real NanoDiffuser pipeline generates the native preset', async ({ page }, testInfo) => {
    test.skip(process.env.RUN_DIFFUSION_REAL !== '1', 'Set RUN_DIFFUSION_REAL=1 after downloading the pinned model files.');
    test.setTimeout(15 * 60_000);
    page.on('console', message => console.log(`[browser ${message.type()}] ${message.text()}`));
    page.on('pageerror', error => console.log(`[page error] ${error.message}`));
    const encoderRequests: string[] = [];
    page.on('request', request => { if (request.url().includes('text_encoder')) encoderRequests.push(request.url()); });
    let uploaded: unknown;
    await page.route('**/api/results', async route => {
        uploaded = route.request().postDataJSON();
        await route.fulfill({ status: 201, contentType: 'application/json', body: JSON.stringify({ id: 'diffusion-validation' }) });
    });
    await page.goto('/');
    for (const preset of ['standard']) {
        await page.goto('/#/scene/diffusion');
        await expect(page.getByLabel('Image preset')).toHaveValue(preset);
        await page.getByRole('button', { name: 'Run benchmark' }).click();
        const liveGrid = page.locator('#diffusion-live-grid');
        await expect(page.locator('#loading')).toBeVisible();
        await expect(liveGrid).toBeHidden();
        await expect(liveGrid.locator('.diffusion-tile')).toHaveCount(25);
        await expect(liveGrid.locator('.diffusion-pending-prompt')).toHaveCount(25);
        await expect(liveGrid.locator('[data-state="generating"] .spinner')).toBeVisible({ timeout: 8 * 60_000 });
        await expect(liveGrid.locator('img').first()).toBeVisible({ timeout: 30_000 });
        await expect(page.locator('#viewer')).toBeVisible();
        await expect(page.locator('#view-results')).toBeHidden();
        await expect(page.locator('#loading')).toBeHidden();
        await expect(liveGrid.locator('[data-state="generating"] .spinner')).toHaveCount(1);
        await expect(liveGrid.locator('.diffusion-tile').last().locator('.diffusion-pending-prompt')).toBeVisible();
        const firstImageCount = await liveGrid.locator('img').count();
        await expect.poll(() => liveGrid.locator('img').count()).toBeGreaterThan(firstImageCount);
        expect(await page.locator('#viewer .canvas-wrap').evaluate(pane => pane.scrollWidth <= pane.clientWidth && pane.scrollHeight <= pane.clientHeight)).toBe(true);
        const liveGridWidth = (await liveGrid.boundingBox())!.width;
        await page.locator('#viewer').screenshot({ path: testInfo.outputPath('live-generation.png') });
        await page.waitForFunction(() => !document.getElementById('view-results')!.hidden || !document.getElementById('compatibility')!.hidden, undefined, { timeout: 8 * 60_000 });
        if (await page.locator('#compatibility').isVisible()) throw new Error(await page.locator('#compatibility').innerText());
        await expect(page.locator('#view-results')).toBeVisible();
        await expect(page.locator('#diffusion-results img')).toHaveCount(25);
        await expect(page.locator('#diffusion-results img').first()).toBeVisible();
        await expect(page.locator('#graphics-results')).toBeHidden();
        await expect(page.locator('#diffusion-results tbody tr')).toHaveCount(5);
        expect((await page.locator('#diffusion-results .diffusion-grid').boundingBox())!.width).toBeGreaterThan(liveGridWidth);
        const printed = await page.locator('#report-json').textContent() ?? '';
        const report = JSON.parse(printed);
        const result = report.diffusion;
        expect(report.schemaVersion).toBe(4);
        expect(result.runs).toHaveLength(25);
        expect(result.images).toHaveLength(25);
        expect(new Set(result.images.map((image: { prompt: string }) => image.prompt)).size).toBe(25);
        expect(new Set(result.images.map((image: { image: string }) => image.image)).size).toBe(25);
        expect(Buffer.byteLength(printed)).toBeLessThan(512 * 1024);
        for (const [index, image] of result.images.entries()) {
            await expect(page.locator('#diffusion-results .diffusion-tile').nth(index)).toHaveAttribute('title', image.prompt);
        }
        expect(await page.locator('#diffusion-results .diffusion-grid img').evaluateAll(images => images.every(image => (image as HTMLImageElement).complete && (image as HTMLImageElement).naturalWidth > 0))).toBe(true);
        const rows = await page.locator('#diffusion-results .diffusion-tile').evaluateAll(tiles => tiles.map(tile => tile.getBoundingClientRect().top));
        expect(new Set(rows).size).toBe(5);
        // Firefox can pause animation frames when the headed test window is
        // occluded. Visibility is checked above; don't wait on rAF stability.
        await page.locator('#diffusion-results .diffusion-tile').first().hover({ force: true, timeout: 15_000 });
        await expect(page.locator('#diffusion-results .diffusion-tile').first().getByRole('tooltip')).toBeVisible();
        await page.locator('#diffusion-results .diffusion-tile').nth(1).focus();
        await expect(page.locator('#diffusion-results .diffusion-tile').nth(1).getByRole('tooltip')).toBeVisible();
        expect(result.protocol.seed).toBe(42);
        expect(result.protocol.steps).toBe(1);
        expect(result.protocol.decoderClipNode).toBe('/Clip');
        expect(result.protocol.decoderOutput).toBe('CPU clamp to [0, 1]');
        expect(result.protocol.id).toBe('nanodiffuser-sdxs-deis-v5');
        expect(result.promptEncodingMs).toBeUndefined();
        expect(result.conditioningLoadMs).toBeGreaterThan(0);
        expect(result.conditioning.shape).toEqual([25, 77, 768]);
        expect(result.conditioning.sha256).toMatch(/^[a-f0-9]{64}$/);
        expect(result.model.files.some((file: { id: string }) => file.id.startsWith('text_encoder'))).toBe(false);
        expect(encoderRequests).toEqual([]);
        expect(result.runs.every((run: { textEncoderMs: number }) => run.textEncoderMs === 0)).toBe(true);
        const measuredSeconds = result.runs.reduce((sum: number, run: { totalMs: number }) => sum + run.totalMs, 0) / 1000;
        expect(measuredSeconds).toBeGreaterThan(0);
        expect(result.imagesPerMinute).toBeGreaterThan(0);
        expect(result.valid).toBe(true);
        expect(result.image).toMatch(/^data:image\/webp;base64,/);
        writeFileSync(testInfo.outputPath(`${preset}.json`), JSON.stringify(result, null, 2));
        writeFileSync(testInfo.outputPath(`${preset}.webp`), Buffer.from(result.image.split(',')[1], 'base64'));
        writeFileSync(testInfo.outputPath(`${preset}-report.json`), printed);
        await page.screenshot({ path: testInfo.outputPath(`${preset}-results.png`), fullPage: true });
        await page.locator('#diffusion-results .diffusion-grid').screenshot({ path: testInfo.outputPath('image-grid.png') });
        await page.setViewportSize({ width: 390, height: 844 });
        await page.locator('#diffusion-results .diffusion-tile').nth(2).focus();
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
        await page.screenshot({ path: testInfo.outputPath('grid-mobile.png'), fullPage: true });
        await page.setViewportSize({ width: 1440, height: 1000 });
        const download = page.waitForEvent('download');
        await page.getByRole('button', { name: 'Export JSON' }).click();
        const saved = await download;
        const savedText = readFileSync(await saved.path(), 'utf8');
        expect(savedText).toBe(printed);
        await page.getByRole('button', { name: 'Upload score' }).click();
        expect(uploaded).toEqual(report);
        await page.goto('/#/');
        await page.locator('#report-file').setInputFiles({ name: `${preset}.json`, mimeType: 'application/json', buffer: Buffer.from(savedText) });
        await expect(page.locator('#diffusion-results img')).toHaveCount(25);
        await expect(page.locator('#diffusion-results img').first()).toHaveAttribute('src', result.image);
        expect(await page.locator('#report-json').textContent()).toBe(printed);
        await expect(page.getByRole('button', { name: 'Upload score' })).toBeHidden();
        // A report cannot cause the viewer to fetch an arbitrary remote image.
        await page.goto('/#/');
        const malformed = { ...report, diffusion: { ...result, image: 'https://example.invalid/image.png' } };
        await page.locator('#report-file').setInputFiles({ name: 'bad-image.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(malformed)) });
        await expect(page.locator('#open-report-status')).toContainText('diffusion.image');
        const badGrid = { ...report, diffusion: { ...result, images: result.images.map((image: object, index: number) => index === 1 ? { ...image, image: 'https://example.invalid/image.png' } : image) } };
        await page.locator('#report-file').setInputFiles({ name: 'bad-grid.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(badGrid)) });
        await expect(page.locator('#open-report-status')).toContainText('diffusion.images');
        const badConditioning = { ...report, diffusion: { ...result, conditioning: { ...result.conditioning, sha256: 'invalid' } } };
        await page.locator('#report-file').setInputFiles({ name: 'bad-conditioning.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(badConditioning)) });
        await expect(page.locator('#open-report-status')).toContainText('diffusion.conditioning');
        // Background results remain inspectable, clearly marked as diagnostic.
        const invalid = { ...report, diffusion: { ...result, valid: false, note: 'Not valid: the tab was hidden during measured images.' } };
        await page.locator('#report-file').setInputFiles({ name: 'hidden.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(invalid)) });
        await expect(page.locator('#diffusion-results')).toContainText('Images / minute (not valid)');
        await expect(page.locator('#diffusion-results .report-card').first()).toContainText(result.imagesPerMinute.toFixed(2));
        await expect(page.locator('#diffusion-results img')).toHaveCount(25);
        console.log(`${preset}: ${result.medianMs.toFixed(1)} ms/image; ${result.imagesPerMinute.toFixed(2)} images/min; ${measuredSeconds.toFixed(1)} s measured`);
    }
    await page.goto('/#/scene/sponza');
    await page.getByRole('button', { name: 'Preview scene' }).click();
    await expect(page.locator('#live-metrics')).toContainText('FPS');
    await page.keyboard.press('Escape');
});
