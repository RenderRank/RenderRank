import { expect, test } from '@playwright/test';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

const samplePath = resolve('scenes/avocado/Avocado.glb');

function staticTriangle() {
    // Deliberately non-indexed, with no material, normal, UV, texture or sampler.
    const positions = new Float32Array([-1, -1, 0, 1, -1, 0, 0, 1, 0]);
    return {
        asset: { version: '2.0' }, scene: 0, scenes: [{ nodes: [0] }],
        nodes: [{ mesh: 0, scale: [2, 1, 0.5] }],
        meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }],
        buffers: [{ uri: 'data:application/octet-stream;base64,' + Buffer.from(positions.buffer).toString('base64'), byteLength: positions.byteLength }],
        bufferViews: [{ buffer: 0, byteLength: positions.byteLength }],
        accessors: [{ bufferView: 0, componentType: 5126, count: 3, type: 'VEC3', min: [-1, -1, 0], max: [1, 1, 0] }],
    };
}

test('asset sample is lazy, renders, resets and reopens, then switches to Sponza', async ({ page }, testInfo) => {
    const errors: string[] = [];
    const requests: string[] = [];
    page.on('pageerror', error => errors.push(error.message));
    page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
    page.on('request', request => { if (/Avocado\.glb|assets\/session|three.*webgpu/.test(request.url())) requests.push(request.url()); });
    await page.goto('/');
    await page.locator('.scene-card[data-scene="avocado"]').click();
    await expect(page.locator('#asset-credit')).toContainText('CC0 1.0');
    await expect(page.locator('#run')).toBeHidden();
    await expect(page.locator('#light-settings')).toBeHidden();
    await expect(page.locator('#test-settings')).toBeHidden();
    expect(requests).toEqual([]);
    await page.getByRole('button', { name: 'Preview scene' }).click();
    await expect(page.locator('#loading')).toBeHidden({ timeout: 60_000 });
    await expect(page.locator('#live-metrics')).toContainText('FPS');
    await expect(page.locator('#benchmark-progress')).toContainText('triangles');
    await expect(page.locator('#mainCanvas')).toHaveAttribute('width', '1920');
    await page.getByRole('button', { name: 'Reset camera' }).click();
    await page.screenshot({ path: testInfo.outputPath('avocado.png') });
    await page.keyboard.press('Escape');
    await expect(page.locator('#viewer')).toBeHidden();
    await page.getByLabel('Render resolution').selectOption('1440p');
    await page.getByRole('button', { name: 'Preview scene' }).click();
    await expect(page.locator('#live-metrics')).toContainText('FPS', { timeout: 60_000 });
    await expect(page.locator('#mainCanvas')).toHaveAttribute('width', '2560');
    await page.keyboard.press('Escape');
    await page.getByRole('navigation', { name: 'Scenes' }).getByRole('link', { name: 'Sponza', exact: true }).click();
    await expect(page.locator('#run')).toBeVisible();
    await page.getByRole('button', { name: 'Preview scene' }).click();
    await expect(page.locator('#live-metrics')).toContainText('FPS', { timeout: 30_000 });
    await expect(page.locator('#reset-camera')).toBeHidden();
    await page.keyboard.press('Escape');
    expect(errors).toEqual([]);
});

test('local GLB renders without uploading files or fetching a scene', async ({ page }) => {
    const requests: string[] = [];
    page.on('request', request => { if (request.method() === 'POST' || request.url().includes('/scenes/')) requests.push(request.url()); });
    await page.goto('/');
    await page.locator('#asset-files').setInputFiles(samplePath);
    await expect(page).toHaveURL(/#\/scene\/local-asset$/);
    await expect(page.locator('#scene-heading')).toHaveText('Avocado.glb');
    await expect(page.locator('#scene-image')).toBeHidden();
    await page.getByRole('button', { name: 'Preview scene' }).click();
    await expect(page.locator('#live-metrics')).toContainText('FPS', { timeout: 60_000 });
    await page.keyboard.press('Escape');
    expect(requests).toEqual([]);
});

test('a minimal non-indexed asset gets normals, a material and a fitted camera', async ({ page }) => {
    await page.goto('/');
    await page.locator('#asset-files').setInputFiles({ name: 'triangle.gltf', mimeType: 'model/gltf+json', buffer: Buffer.from(JSON.stringify(staticTriangle())) });
    await page.getByRole('button', { name: 'Preview scene' }).click();
    await expect(page.locator('#live-metrics')).toContainText('FPS', { timeout: 60_000 });
    await expect(page.locator('#benchmark-progress')).toHaveText('1 mesh · 1 triangle');
    await page.keyboard.press('Escape');
});

test('bad imports explain missing files and unsupported features, then recover', async ({ page }) => {
    await page.goto('/');
    await page.locator('#asset-files').setInputFiles({ name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('not a model') });
    await expect(page.locator('#asset-import-status')).toContainText('exactly one');
    await page.locator('#asset-files').setInputFiles({ name: 'broken.glb', mimeType: 'model/gltf-binary', buffer: Buffer.from('broken') });
    await page.getByRole('button', { name: 'Preview scene' }).click();
    await expect(page.locator('#compatibility')).toContainText('Unable to start');
    await expect(page.locator('#viewer')).toBeHidden();
    await page.getByRole('link', { name: 'All simulations' }).first().click();
    const missing = staticTriangle();
    missing.buffers[0].uri = 'Textures/missing.bin';
    await page.locator('#asset-files').setInputFiles({ name: 'missing.gltf', mimeType: 'model/gltf+json', buffer: Buffer.from(JSON.stringify(missing)) });
    await page.getByRole('button', { name: 'Preview scene' }).click();
    await expect(page.locator('#compatibility')).toContainText('Missing asset file: Textures/missing.bin');
    await page.getByRole('link', { name: 'All simulations' }).first().click();
    const unsupported = { ...staticTriangle(), extensionsRequired: ['KHR_draco_mesh_compression'] };
    await page.locator('#asset-files').setInputFiles({ name: 'compressed.gltf', mimeType: 'model/gltf+json', buffer: Buffer.from(JSON.stringify(unsupported)) });
    await page.getByRole('button', { name: 'Preview scene' }).click();
    await expect(page.locator('#compatibility')).toContainText('Required extension KHR_draco_mesh_compression');
    await page.getByRole('link', { name: 'All simulations' }).first().click();
    await page.locator('#asset-files').setInputFiles({ name: 'fixed.glb', mimeType: 'model/gltf-binary', buffer: readFileSync(samplePath) });
    await page.getByRole('button', { name: 'Preview scene' }).click();
    await expect(page.locator('#live-metrics')).toContainText('FPS', { timeout: 60_000 });
    await page.keyboard.press('Escape');
});

test('folder import resolves nested buffers and textures with case and spaces, and interleaved attributes', async ({ page }, testInfo) => {
    const directory = testInfo.outputPath('Local Model');
    mkdirSync(resolve(directory, 'Buffers'), { recursive: true });
    mkdirSync(resolve(directory, 'Textures'), { recursive: true });
    const vertices = new Float32Array([-1, -1, 0, 0, 0, 1, -1, 0, 1, 0, 0, 1, 0, 0.5, 1]);
    const document = {
        ...staticTriangle(),
        nodes: [{ translation: [20, 4, 0], children: [1] }, { mesh: 0, scale: [2, 1, 0.5] }],
        meshes: [{ primitives: [{ attributes: { POSITION: 0, TEXCOORD_0: 1 }, material: 0 }] }],
        buffers: [{ uri: 'Buffers/Geometry%20Data.bin', byteLength: vertices.byteLength }],
        bufferViews: [{ buffer: 0, byteLength: vertices.byteLength, byteStride: 20 }],
        accessors: [
            { bufferView: 0, byteOffset: 0, componentType: 5126, count: 3, type: 'VEC3', min: [-1, -1, 0], max: [1, 1, 0] },
            { bufferView: 0, byteOffset: 12, componentType: 5126, count: 3, type: 'VEC2' },
        ],
        images: [{ uri: 'Textures/Color%20Map.jpg' }],
        textures: [{ source: 0 }],
        materials: [{ pbrMetallicRoughness: { baseColorTexture: { index: 0 }, metallicFactor: 0 } }],
    };
    writeFileSync(resolve(directory, 'Model.gltf'), JSON.stringify(document));
    writeFileSync(resolve(directory, 'Buffers/Geometry Data.bin'), Buffer.from(vertices.buffer));
    writeFileSync(resolve(directory, 'Textures/Color Map.jpg'), readFileSync('img/avocado-preview.jpg'));
    const network: string[] = [];
    const errors: string[] = [];
    page.on('request', request => { if (/local-asset\.invalid|\/Buffers\/|\/Textures\//.test(request.url())) network.push(request.url()); });
    page.on('pageerror', error => errors.push(error.message));
    page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
    await page.goto('/');
    await page.locator('#asset-folder').setInputFiles(directory);
    await expect(page.locator('#scene-heading')).toHaveText('Model.gltf');
    await page.getByRole('button', { name: 'Preview scene' }).click();
    await expect(page.locator('#live-metrics')).toContainText('FPS', { timeout: 60_000 });
    await page.screenshot({ path: testInfo.outputPath('folder-model.png') });
    await page.keyboard.press('Escape');
    expect(network).toEqual([]);
    expect(errors).toEqual([]);
});

test('sparse accessors render, and tiny geometry still fits the camera', async ({ page }) => {
    const data = new Uint8Array(52);
    new Float32Array(data.buffer, 0, 9).set([-1, -1, 0, 1, -1, 0, 0, 0, 0]);
    data[36] = 2;
    new Float32Array(data.buffer, 40, 3).set([0, 1, 0]);
    const document = {
        ...staticTriangle(),
        nodes: [{ mesh: 0, scale: [0.00001, 0.00001, 0.00001] }],
        buffers: [{ uri: 'data:application/octet-stream;base64,' + Buffer.from(data).toString('base64'), byteLength: 52 }],
        bufferViews: [{ buffer: 0, byteLength: 36 }, { buffer: 0, byteOffset: 36, byteLength: 1 }, { buffer: 0, byteOffset: 40, byteLength: 12 }],
        accessors: [{ bufferView: 0, componentType: 5126, count: 3, type: 'VEC3', min: [-1, -1, 0], max: [1, 1, 0], sparse: { count: 1, indices: { bufferView: 1, componentType: 5121 }, values: { bufferView: 2 } } }],
    };
    await page.goto('/');
    await page.locator('#asset-files').setInputFiles({ name: 'sparse.gltf', mimeType: 'model/gltf+json', buffer: Buffer.from(JSON.stringify(document)) });
    await page.getByRole('button', { name: 'Preview scene' }).click();
    await expect(page.locator('#live-metrics')).toContainText('FPS', { timeout: 60_000 });
    await page.keyboard.press('Escape');
});

test('cancelling an asset download cleans up and allows reopening', async ({ page }) => {
    let started!: () => void;
    const downloadStarted = new Promise<void>(resolve => { started = resolve; });
    let release!: () => void;
    const held = new Promise<void>(resolve => { release = resolve; });
    await page.route('**/scenes/avocado/Avocado.glb', async route => {
        started();
        await held;
        await route.fulfill({ contentType: 'model/gltf-binary', body: readFileSync(samplePath) }).catch(() => {});
    });
    await page.goto('/#/scene/avocado');
    await page.getByRole('button', { name: 'Preview scene' }).click();
    await downloadStarted;
    await page.getByRole('button', { name: 'Back', exact: true }).click();
    release();
    await expect(page.locator('#viewer')).toBeHidden();
    await page.getByRole('button', { name: 'Preview scene' }).click();
    await expect(page.locator('#live-metrics')).toContainText('FPS', { timeout: 60_000 });
    await page.keyboard.press('Escape');
    await expect(page.locator('#compatibility')).toBeHidden();
});

test('mobile asset setup and viewer fit the viewport', async ({ page }, testInfo) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/#/scene/avocado');
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await page.getByRole('button', { name: 'Preview scene' }).click();
    await expect(page.locator('#live-metrics')).toContainText('FPS', { timeout: 60_000 });
    await expect(page.getByRole('button', { name: 'Reset camera' })).toBeVisible();
    expect(await page.locator('#viewer').evaluate(view => view.scrollWidth <= innerWidth)).toBe(true);
    await page.screenshot({ path: testInfo.outputPath('asset-mobile.png') });
    await page.keyboard.press('Escape');
});
