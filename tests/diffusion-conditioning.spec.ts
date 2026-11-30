import { expect, test } from '@playwright/test';

test('prepared conditioning rejects changed prompts, tokens, model or runtime', async ({ page }) => {
    await page.goto('/');
    const rejected = await page.evaluate(async () => {
        const modulePath = '/src/diffusion/conditioning.ts';
        const configPath = '/src/diffusion/config.ts';
        const { validateConditioning } = await import(modulePath);
        const { conditioningManifest, diffusionPrompts } = await import(configPath);
        validateConditioning();
        const mutations = [
            (m: any, p: any) => { p[0].text += ' Changed.'; },
            (m: any, p: any) => { p.reverse(); },
            (m: any, p: any) => { p[0].tokenIds[1]++; },
            (m: any) => { m.source.revision = 'another-model'; },
            (m: any) => { m.source.runtime = 'another-runtime'; },
            (m: any) => { m.source.textEncoderFiles[0].sha256 = '0'.repeat(64); },
            (m: any) => { m.bytes--; },
        ];
        return mutations.map(mutate => {
            const metadata = structuredClone(conditioningManifest), prompts = structuredClone(diffusionPrompts);
            mutate(metadata, prompts);
            try { validateConditioning(metadata, prompts); return false; } catch { return true; }
        });
    });
    expect(rejected).toEqual(Array(7).fill(true));
});

test('prepared prompts reuse verified cache and recover from corrupt cached data', async ({ page }) => {
    const downloads: string[] = [];
    page.on('request', request => { if (request.resourceType() === 'fetch' && request.url().includes('prompts.f16.bin')) downloads.push(request.url()); });
    await page.goto('/');
    const load = () => page.evaluate(async () => {
        const path = '/src/diffusion/conditioning.ts';
        const { loadPreparedPrompts } = await import(path);
        const messages: string[] = [];
        const prepared = await loadPreparedPrompts((message: string) => messages.push(message));
        return { count: prepared.embeddings.length, length: prepared.embeddings[0].length,
            sample: [...prepared.embeddings[0].slice(0, 8)], messages };
    });
    const first = await load();
    expect(first.count).toBe(25);
    expect(first.length).toBe(77 * 768);
    expect(downloads).toHaveLength(1);
    const cached = await load();
    expect(cached.sample).toEqual(first.sample);
    expect(cached.messages.some(message => message.startsWith('Checking cached prepared prompts'))).toBe(true);
    expect(downloads).toHaveLength(1);
    await page.evaluate(async () => {
        const path = '/src/diffusion/config.ts';
        const { conditioningManifest: m } = await import(path);
        const directory = await (await navigator.storage.getDirectory()).getDirectoryHandle('renderrank-diffusion-v1');
        const file = await directory.getFileHandle(m.sha256 + '.onnx');
        const writer = await file.createWritable();
        await writer.write(new Uint8Array(m.bytes));
        await writer.close();
    });
    expect((await load()).sample).toEqual(first.sample);
    expect(downloads).toHaveLength(2);
});

test('corrupted conditioning download is rejected before inference', async ({ page }) => {
    await page.route('**/prompts.f16.bin', route => route.fulfill({ body: Buffer.alloc(2_956_800), contentType: 'application/octet-stream' }));
    await page.goto('/');
    const error = await page.evaluate(async () => {
        const path = '/src/diffusion/conditioning.ts';
        try { await (await import(path)).loadPreparedPrompts(() => {}); return ''; }
        catch (error) { return String(error); }
    });
    expect(error).toContain('Checksum mismatch for prepared prompts');
});
