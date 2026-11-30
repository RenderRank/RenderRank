// Diagnostic run against Vite: 2 warmups + 8 generations, GPU timestamps for
// the first 5 generations. Instrumentation overhead is not a benchmark score.
import { chromium, firefox } from 'playwright';
import { mkdir, writeFile } from 'node:fs/promises';

const isFirefox = process.env.TEST_BROWSER === 'firefox';
const browser = await (isFirefox ? firefox : chromium).launch(isFirefox
    ? { headless: false, firefoxUserPrefs: { 'gfx.webgpu.ignore-blocklist': true } }
    : { headless: true, args: ['--enable-unsafe-webgpu', '--use-angle=metal'] });
const page = await browser.newPage();
const samples = [];
const errors = [];
page.on('console', message => {
    const text = message.text();
    if (text.startsWith('GPU_PROFILE ')) samples.push(JSON.parse(text.slice(12)));
    else if (message.type() === 'error') errors.push(text);
});
page.on('pageerror', error => errors.push(error.message));
await page.route('**/src/diffusion/config.ts*', async route => {
    const response = await route.fetch();
    const source = await response.text();
    if (!source.includes('const diffusionPrompts = prompts;')) throw new Error('Profiling requires the Vite development server.');
    await route.fulfill({ response, body: source.replace('const diffusionPrompts = prompts;', 'const diffusionPrompts = prompts.slice(0, 8);').replace('measuredImages: prompts.length', 'measuredImages: 8')
        .replace('25 fixed prompts encoded during setup', '8 diagnostic prompts encoded during setup').replace('nanodiffuser-sdxs-deis-v4', 'nanodiffuser-sdxs-deis-v4-profile') });
});
page.on('worker', worker => worker.evaluate(() => {
    const requestDevice = GPUAdapter.prototype.requestDevice;
    GPUAdapter.prototype.requestDevice = function(descriptor = {}) {
        if (!this.features.has('timestamp-query')) throw new Error('GPU timestamp queries are unavailable.');
        return requestDevice.call(this, { ...descriptor,
            requiredFeatures: [...new Set([...(descriptor.requiredFeatures ?? []), 'timestamp-query'])] });
    };
    let device, stage, frame;
    const createEncoder = GPUDevice.prototype.createCommandEncoder;
    GPUDevice.prototype.createCommandEncoder = function(...args) { device = this; return createEncoder.apply(this, args); };
    const finishFrame = async current => {
        const bytes = current.slots.length * 8;
        if (!bytes) throw new Error('No GPU compute passes captured.');
        const resolve = device.createBuffer({ size: bytes, usage: GPUBufferUsage.QUERY_RESOLVE | GPUBufferUsage.COPY_SRC });
        const read = device.createBuffer({ size: bytes, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
        const encoder = device.createCommandEncoder();
        encoder.resolveQuerySet(current.query, 0, current.slots.length, resolve, 0);
        encoder.copyBufferToBuffer(resolve, 0, read, 0, bytes);
        device.queue.submit([encoder.finish()]);
        await read.mapAsync(GPUMapMode.READ);
        const times = new BigUint64Array(read.getMappedRange());
        const stages = {};
        for (let i = 0; i < current.slots.length; i += 2) {
            const label = current.slots[i];
            stages[label] ??= { gpuMs: 0, passes: 0 };
            stages[label].gpuMs += Number(times[i + 1] - times[i]) / 1e6;
            stages[label].passes++;
        }
        read.unmap(); read.destroy(); resolve.destroy(); current.query.destroy();
        console.log('GPU_PROFILE ' + JSON.stringify({ image: current.image, stages, dispatches: current.dispatches }));
    };
    const post = self.postMessage;
    self.postMessage = function(message, ...args) {
        if (message.type === 'progress') {
            const match = /^Image (\d+) of \d+ · (.+)$/.exec(message.message);
            if (match) {
                const image = Number(match[1]);
                if (frame && frame.image !== image) { void finishFrame(frame).catch(error => console.error(error)); frame = undefined; }
                if (!frame && image <= 5) frame = { image, query: device.createQuerySet({ type: 'timestamp', count: 4096 }), slots: [], dispatches: 0 };
                stage = match[2];
            }
        }
        return post.call(this, message, ...args);
    };
    const begin = GPUCommandEncoder.prototype.beginComputePass;
    GPUCommandEncoder.prototype.beginComputePass = function(descriptor = {}) {
        if (frame) {
            if (frame.slots.length + 2 > 4096) throw new Error('GPU profiling query capacity exceeded.');
            if (descriptor.timestampWrites) throw new Error('The runtime already enables GPU pass profiling.');
            const first = frame.slots.length;
            frame.slots.push(stage, stage);
            descriptor = { ...descriptor, timestampWrites: { querySet: frame.query, beginningOfPassWriteIndex: first, endOfPassWriteIndex: first + 1 } };
        }
        return begin.call(this, descriptor);
    };
    const dispatch = GPUComputePassEncoder.prototype.dispatchWorkgroups;
    GPUComputePassEncoder.prototype.dispatchWorkgroups = function(...args) { if (frame) frame.dispatches++; return dispatch.apply(this, args); };
}).catch(error => errors.push(error.message)));

try {
    await page.goto((process.env.PREVIEW_URL ?? 'http://127.0.0.1:5176') + '/#/scene/diffusion');
    await page.getByRole('button', { name: 'Run benchmark' }).click();
    await page.waitForFunction(() => !document.getElementById('view-results').hidden || !document.getElementById('compatibility').hidden,
        undefined, { timeout: 300000 });
    if (await page.locator('#compatibility').isVisible()) throw new Error(await page.locator('#compatibility').innerText());
    const report = JSON.parse(await page.locator('#report-json').textContent());
    if (samples.length !== 5) throw new Error(`Expected 5 GPU profiles, got ${samples.length}: ${errors.join('; ')}`);
    const stages = {};
    for (const sample of samples) for (const [label, value] of Object.entries(sample.stages)) {
        stages[label] ??= { gpuMs: 0, passes: 0 };
        stages[label].gpuMs += value.gpuMs / samples.length;
        stages[label].passes += value.passes / samples.length;
    }
    const runs = report.diffusion.runs.slice(0, 5);
    const average = key => runs.reduce((sum, run) => sum + run[key], 0) / runs.length;
    const result = {
        browser: await page.evaluate(() => navigator.userAgent), protocol: report.diffusion.protocol,
        note: 'Diagnostic profiling with timestamp-query overhead; sums of GPU compute pass durations exclude queue gaps, CPU dispatch and transfers. The remaining wall time is not a measurement of pure CPU compute.',
        gpuMs: Object.values(stages).reduce((sum, stage) => sum + stage.gpuMs, 0), stages,
        totalMs: average('totalMs'), textEncoderMs: average('textEncoderMs'), denoiserMs: average('denoiserMs'), decoderMs: average('decoderMs'),
        dispatches: samples.reduce((sum, sample) => sum + sample.dispatches, 0) / samples.length,
        samples, errors,
    };
    await mkdir('/private/tmp/renderrank-diffusion-profile', { recursive: true });
    await writeFile(`/private/tmp/renderrank-diffusion-profile/${isFirefox ? 'firefox' : 'chromium'}.json`, JSON.stringify(result, null, 2));
    console.log(JSON.stringify(result, null, 2));
} finally { await browser.close(); }
