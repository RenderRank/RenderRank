// Reproducibly export FP16 conditioning from the pinned quantized CLIP encoder.
// Only this developer tool needs the text encoder; visitors load the artifact.
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { createServer } from 'vite';

const root = new URL('../', import.meta.url);
const source = JSON.parse(await readFile(new URL('src/diffusion/model-manifest.json', root)));
const prompts = JSON.parse(await readFile(new URL('src/diffusion/prompts.json', root)));
const previousBase = process.env.VITE_DIFFUSION_MODEL_BASE;
if (!previousBase && source.files.filter(file => file.id.startsWith('text_encoder'))
    .every(file => existsSync(new URL(`public/models/${source.directory}/${file.path}`, root)))) {
    process.env.VITE_DIFFUSION_MODEL_BASE = `/models/${source.directory}/`;
}
const server = await createServer({ root: fileURLToPath(root), server: { port: 5177, strictPort: true, open: false },
    plugins: [{ name: 'conditioning-export-page', configureServer(server) {
        server.middlewares.use('/__precompute', (_request, response) => {
            response.setHeader('Content-Type', 'text/html');
            response.end('<!doctype html><title>Prompt conditioning export</title><body>Preparing prompts</body>');
        });
    } }] });
let browser;
try {
    await server.listen();
    browser = await chromium.launch({ headless: true, args: ['--enable-unsafe-webgpu', ...(process.platform === 'darwin' ? ['--use-angle=metal'] : [])] });
    const page = await browser.newPage();
    page.on('console', message => { if (message.type() === 'log') console.log(message.text()); });
    await page.goto('http://127.0.0.1:5177/__precompute');
    const base64 = await page.evaluate(() => new Promise((resolve, reject) => {
        const worker = new Worker('/src/diffusion/precompute-worker.ts?worker_file&type=module', { type: 'module' });
        worker.onerror = event => { worker.terminate(); reject(new Error(event.message)); };
        worker.onmessage = ({ data }) => {
            if (data.type === 'progress') { console.log(data.message); return; }
            worker.terminate();
            if (data.type === 'error') { reject(new Error(data.message)); return; }
            let binary = '';
            for (let i = 0; i < data.bytes.length; i += 32768) binary += String.fromCharCode(...data.bytes.subarray(i, i + 32768));
            resolve(btoa(binary));
        };
        worker.postMessage({});
    }));
    const bytes = Buffer.from(base64, 'base64');
    if (bytes.length !== prompts.length * 77 * 768 * 2) throw new Error('Unexpected conditioning size.');
    const hash = value => createHash('sha256').update(value).digest('hex');
    const manifest = {
        version: 1, format: 'float16-le', shape: [prompts.length, 77, 768], bytes: bytes.length, sha256: hash(bytes),
        promptSetSha256: hash(JSON.stringify(prompts.map(prompt => [prompt.id, prompt.text, prompt.tokenIds]))),
        source: { repository: source.repository, revision: source.revision, runtime: 'onnxruntime-web@1.31.1', backend: 'webgpu',
            textEncoderFiles: source.files.filter(file => file.id.startsWith('text_encoder')).map(({ path, sha256 }) => ({ path, sha256 })) },
    };
    const output = new URL('src/diffusion/conditioning/', root);
    await mkdir(output, { recursive: true });
    await writeFile(new URL('prompts.f16.bin', output), bytes);
    await writeFile(new URL('manifest.json', output), JSON.stringify(manifest, null, 2) + '\n');
    console.log(`Saved ${bytes.length} bytes; SHA-256 ${manifest.sha256}`);
} finally {
    await browser?.close();
    await server.close();
    if (previousBase === undefined) delete process.env.VITE_DIFFUSION_MODEL_BASE;
    else process.env.VITE_DIFFUSION_MODEL_BASE = previousBase;
}
