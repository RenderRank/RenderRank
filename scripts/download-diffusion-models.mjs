import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, readFile, rename, unlink } from 'node:fs/promises';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';

const manifest = JSON.parse(await readFile(new URL('../src/diffusion/model-manifest.json', import.meta.url)));
const root = new URL(`../public/models/${manifest.directory}/`, import.meta.url);
const files = process.argv.includes('--include-text-encoder') ? manifest.files
    : manifest.files.filter(file => !file.id.startsWith('text_encoder'));
for (const file of files) {
    const destination = new URL(file.path, root);
    await mkdir(new URL('.', destination), { recursive: true });
    try {
        const hash = createHash('sha256');
        for await (const chunk of createReadStream(destination)) hash.update(chunk);
        if (hash.digest('hex') === file.sha256) { console.log(`${file.id}: verified cached model`); continue; }
    } catch { /* download below */ }
    const partial = new URL(destination.href + '.partial');
    console.log(`${file.id}: downloading ${(file.bytes / 1e6).toFixed(0)} MB`);
    try {
        const response = await fetch(new URL(file.path, manifest.baseUrl));
        if (!response.ok || !response.body) throw new Error(`HTTP ${response.status}`);
        const hash = createHash('sha256');
        let bytes = 0;
        const check = new Transform({ transform(chunk, _encoding, callback) { bytes += chunk.length; hash.update(chunk); callback(null, chunk); } });
        await pipeline(Readable.fromWeb(response.body), check, createWriteStream(partial));
        if (bytes !== file.bytes || hash.digest('hex') !== file.sha256) throw new Error('Model checksum mismatch');
        await rename(partial, destination);
        console.log(`${file.id}: verified SHA-256`);
    } catch (error) {
        await unlink(partial).catch(() => {});
        throw error;
    }
}
console.log(`Models ready. Set VITE_DIFFUSION_MODEL_BASE=/models/${manifest.directory}/ to serve these local copies.`);
