import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';

const root = new URL('../', import.meta.url);
const json = async path => JSON.parse(await readFile(new URL(path, root)));
const [prepared, prompts, model, pkg, bytes] = await Promise.all([
    json('src/diffusion/conditioning/manifest.json'), json('src/diffusion/prompts.json'),
    json('src/diffusion/model-manifest.json'), json('package.json'),
    readFile(new URL('src/diffusion/conditioning/prompts.f16.bin', root)),
]);
const hash = value => createHash('sha256').update(value).digest('hex');
const source = { repository: model.repository, revision: model.revision,
    runtime: `onnxruntime-web@${pkg.dependencies['onnxruntime-web']}`, backend: 'webgpu',
    textEncoderFiles: model.files.filter(file => file.id.startsWith('text_encoder')).map(({ path, sha256 }) => ({ path, sha256 })) };
if (prepared.version !== 1 || prepared.format !== 'float16-le'
    || prepared.shape.join(',') !== `${prompts.length},77,768`
    || prepared.bytes !== prompts.length * 77 * 768 * 2 || bytes.length !== prepared.bytes
    || prepared.sha256 !== hash(bytes)
    || prepared.promptSetSha256 !== hash(JSON.stringify(prompts.map(prompt => [prompt.id, prompt.text, prompt.tokenIds])))
    || JSON.stringify(prepared.source) !== JSON.stringify(source)) {
    throw new Error('Prompt conditioning is stale or corrupted. Run node scripts/precompute-diffusion-prompts.mjs.');
}
for (let i = 0; i < bytes.length; i += 2) {
    if ((bytes.readUInt16LE(i) & 0x7c00) === 0x7c00) throw new Error('Non-finite prompt conditioning.');
}
console.log(`Verified ${prompts.length} prepared prompts (${(bytes.length / 1e6).toFixed(2)} MB).`);
