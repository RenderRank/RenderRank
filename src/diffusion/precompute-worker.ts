// Developer-only entry point used by scripts/precompute-diffusion-prompts.mjs.
// The production worker loads its output, not this encoder session.
import * as ort from 'onnxruntime-web/webgpu';
import wasmUrl from 'onnxruntime-web/ort-wasm-simd-threaded.asyncify.wasm?url';
import source from './model-manifest.json';
import prompts from './prompts.json';
import { loadModel } from './model-cache';
import { toFloat16 } from './float16';

self.onmessage = async () => {
    let session: ort.InferenceSession | undefined;
    let device: GPUDevice | undefined;
    let bytes: Uint8Array<ArrayBuffer> | undefined;
    try {
        ort.env.wasm.numThreads = 1;
        ort.env.logLevel = 'error';
        ort.env.webgpu.powerPreference = 'high-performance';
        ort.env.wasm.wasmPaths = { wasm: wasmUrl };
        const progress = (message: string) => self.postMessage({ type: 'progress', message });
        const graph = source.files.find(file => file.id === 'text_encoder')!;
        const weights = source.files.find(file => file.id === 'text_encoder-data')!;
        session = await ort.InferenceSession.create(await loadModel(graph, progress), {
            executionProviders: ['webgpu'], graphOptimizationLevel: 'all', logSeverityLevel: 3,
            externalData: [{ path: weights.path, data: new Uint8Array(await loadModel(weights, progress)) }],
            preferredOutputLocation: 'cpu',
        });
        device = await ort.env.webgpu.device;
        bytes = new Uint8Array(prompts.length * 77 * 768 * 2);
        const output = new DataView(bytes.buffer);
        for (const [index, prompt] of prompts.entries()) {
            progress(`Encoding prompt ${index + 1} of ${prompts.length}`);
            const input = new ort.Tensor('int32', Int32Array.from(prompt.tokenIds), [1, 77]);
            let encoded: ort.InferenceSession.ReturnType | undefined;
            try {
                encoded = await session.run({ input_ids: input });
                const embedding = encoded[session.outputNames[0]];
                if (embedding.dims.join(',') !== '1,77,768') throw new Error('Unexpected embedding shape.');
                const values = await embedding.getData() as Float32Array;
                const bits = toFloat16(values);
                for (let i = 0; i < bits.length; i++) {
                    if ((bits[i] & 0x7c00) === 0x7c00) throw new Error('Non-finite prompt embedding.');
                    output.setUint16((index * 77 * 768 + i) * 2, bits[i], true);
                }
            } finally {
                input.dispose();
                if (encoded) Object.values(encoded).forEach(tensor => tensor.dispose());
            }
        }
    } catch (error) {
        self.postMessage({ type: 'error', message: String(error) });
        return;
    } finally {
        await session?.release();
        device?.destroy();
    }
    if (bytes) self.postMessage({ type: 'done', bytes }, { transfer: [bytes.buffer] });
};
