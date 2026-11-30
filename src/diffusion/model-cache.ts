import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import modelManifest from './model-manifest.json';

export interface VerifiedFile { id: string; path: string; bytes: number; sha256: string; url?: string }

export async function loadModel(file: VerifiedFile, progress: (message: string) => void, allowCache = true): Promise<ArrayBuffer> {
    const base = import.meta.env.VITE_DIFFUSION_MODEL_BASE || modelManifest.baseUrl;
    const url = file.url ? new URL(file.url, location.origin)
        : new URL(file.path, new URL(base.endsWith('/') ? base : base + '/', location.origin));
    let directory: FileSystemDirectoryHandle | undefined;
    try { if (allowCache) directory = await (await navigator.storage.getDirectory()).getDirectoryHandle('renderrank-diffusion-v1', { create: true }); }
    catch { /* Private/limited storage: use an uncached download. */ }
    const key = file.sha256 + '.onnx';
    if (directory) {
        try {
            const cached = await (await directory.getFileHandle(key)).getFile();
            if (cached.size === file.bytes) {
                progress(`Checking cached ${file.id}…`);
                const hash = sha256.create();
                for await (const chunk of streamChunks(cached.stream())) hash.update(chunk);
                if (bytesToHex(hash.digest()) === file.sha256) return cached.arrayBuffer();
            }
        } catch { /* Missing or evicted: fetch again. */ }
        const estimate = await navigator.storage.estimate();
        // Writable OPFS files can need space for a temporary copy as well as the final file.
        if ((estimate.quota ?? 0) - (estimate.usage ?? 0) < file.bytes * 2 + 128 * 1024 ** 2) directory = undefined;
    }
    progress(`Downloading ${file.id} · ${(file.bytes / 1e6).toFixed(0)} MB…`);
    const response = await fetch(url);
    if (!response.ok || !response.body) throw new Error(`Could not download ${file.id} (HTTP ${response.status}).`);
    let writer: FileSystemWritableFileStream | undefined;
    if (directory) {
        try { writer = await (await directory.getFileHandle(key, { create: true })).createWritable(); }
        catch { directory = undefined; }
    }
    const memory = writer ? undefined : new Uint8Array(file.bytes);
    const hash = sha256.create();
    let bytes = 0;
    let last = 0;
    try {
        for await (const chunk of streamChunks(response.body)) {
            bytes += chunk.byteLength;
            if (bytes > file.bytes) throw new Error(`Unexpected size for ${file.id}.`);
            hash.update(chunk);
            if (writer) await writer.write(chunk as Uint8Array<ArrayBuffer>); else memory!.set(chunk, bytes - chunk.byteLength);
            if (performance.now() - last > 500) {
                progress(`Downloading ${file.id} · ${Math.floor(bytes / file.bytes * 100)}%`);
                last = performance.now();
            }
        }
        if (bytes !== file.bytes || bytesToHex(hash.digest()) !== file.sha256) throw new Error(`Checksum mismatch for ${file.id}. The model was not loaded.`);
        if (writer && directory) {
            await writer.close();
            return (await (await directory.getFileHandle(key)).getFile()).arrayBuffer();
        }
        return memory!.buffer;
    } catch (error) {
        await writer?.abort().catch(() => {});
        if (directory) await directory.removeEntry(key).catch(() => {});
        if (error instanceof DOMException && error.name === 'QuotaExceededError') {
            progress(`Storage is full; loading ${file.id} without caching…`);
            return loadModel(file, progress, false);
        }
        throw error;
    }
}

async function* streamChunks(stream: ReadableStream<Uint8Array>) {
    const reader = stream.getReader();
    try { while (true) { const { value, done } = await reader.read(); if (done) break; yield value; } }
    finally { reader.releaseLock(); }
}
