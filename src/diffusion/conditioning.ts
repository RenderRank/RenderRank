import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import artifactUrl from './conditioning/prompts.f16.bin?url';
import manifest from './conditioning/manifest.json';
import source from './model-manifest.json';
import allPrompts from './prompts.json';
import { diffusionPrompts, diffusionProtocol } from './config';
import { loadModel } from './model-cache';

export function validateConditioning(prepared = manifest, prompts = allPrompts) {
    const fail = () => { throw new Error('Prepared prompts do not match this benchmark build.'); };
    const canonical = JSON.stringify(prompts.map(prompt => [prompt.id, prompt.text, prompt.tokenIds]));
    const promptHash = bytesToHex(sha256(new TextEncoder().encode(canonical)));
    const encoderFiles = source.files.filter(file => file.id.startsWith('text_encoder')).map(({ path, sha256 }) => ({ path, sha256 }));
    if (prepared.version !== 1 || prepared.format !== 'float16-le'
        || prepared.shape.join(',') !== `${prompts.length},77,768`
        || prepared.bytes !== prompts.length * 77 * 768 * 2 || prepared.promptSetSha256 !== promptHash
        || prepared.source.repository !== source.repository || prepared.source.revision !== source.revision
        || prepared.source.runtime !== diffusionProtocol.runtime || prepared.source.backend !== 'webgpu'
        || JSON.stringify(prepared.source.textEncoderFiles) !== JSON.stringify(encoderFiles)) fail();
}

export async function loadPreparedPrompts(progress: (message: string) => void) {
    const start = performance.now();
    validateConditioning();
    // Diagnostics may run a prefix of the suite, using the same frozen inputs.
    if (diffusionPrompts.length > allPrompts.length || diffusionPrompts.some((prompt, index) =>
        JSON.stringify(prompt) !== JSON.stringify(allPrompts[index]))) throw new Error('Prepared prompt order does not match this build.');
    progress('Loading prepared prompts…');
    const data = await loadModel({ id: 'prepared prompts', path: 'prompts.f16.bin', url: artifactUrl,
        bytes: manifest.bytes, sha256: manifest.sha256 }, progress);
    const view = new DataView(data);
    const stride = 77 * 768;
    const embeddings = Array.from({ length: allPrompts.length }, (_, index) => {
        const values = new Uint16Array(stride);
        for (let i = 0; i < stride; i++) {
            const bits = view.getUint16((index * stride + i) * 2, true);
            if ((bits & 0x7c00) === 0x7c00) throw new Error('Prepared prompts contain invalid values.');
            values[i] = bits;
        }
        return values;
    });
    return { embeddings, manifest, loadMs: performance.now() - start };
}
