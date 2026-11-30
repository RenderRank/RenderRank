import * as ort from 'onnxruntime-web/webgpu';
import wasmUrl from 'onnxruntime-web/ort-wasm-simd-threaded.asyncify.wasm?url';
import {
    diffusionPresets, diffusionPrompt, diffusionPrompts, diffusionProtocol, makeNoise, modelManifest, promptTokenIds,
} from './config';
import type { DiffusionPreset, GenerationTiming, WorkerMessage } from './config';
import { loadModel } from './model-cache';
import { floatTensorValues, toFloat16 } from './float16';

const send = (message: WorkerMessage, transfer: Transferable[] = []) => self.postMessage(message, { transfer });
const progress = (message: string) => send({ type: 'progress', message });

async function run(preset: DiffusionPreset, preview: boolean) {
    const adapter = await navigator.gpu?.requestAdapter({ powerPreference: 'high-performance' });
    if (!adapter || !adapter.features.has('shader-f16')) throw new Error('This benchmark requires WebGPU with shader-f16 support.');
    if (adapter.info.isFallbackAdapter) throw new Error('This benchmark needs a hardware WebGPU adapter.');
    ort.env.wasm.numThreads = 1;
    ort.env.logLevel = 'error';
    ort.env.webgpu.powerPreference = 'high-performance';
    ort.env.wasm.wasmPaths = { wasm: wasmUrl };
    const sessions = new Map<string, ort.InferenceSession>();
    const tensors: ort.Tensor[] = [];
    let device: GPUDevice | undefined;
    let completed: Extract<WorkerMessage, { type: 'done' }> | undefined;
    try {
        const initStart = performance.now();
        for (const file of modelManifest.files.filter(file => !file.path.endsWith('.data'))) {
            const data = await loadModel(file, progress);
            const external = modelManifest.files.find(candidate => candidate.path === file.path + '.data');
            if (!external) throw new Error(`Missing weights for ${file.id}.`);
            const weights = await loadModel(external, progress);
            progress(`Initializing ${file.id}…`);
            const session = await ort.InferenceSession.create(data, {
                executionProviders: [{
                    name: 'webgpu',
                    forceCpuNodeNames: file.id === 'vae_decoder' ? [diffusionProtocol.decoderClipNode] : [],
                }],
                logSeverityLevel: 3,
                graphOptimizationLevel: 'all',
                externalData: [{ path: external.path, data: new Uint8Array(weights) }],
                preferredOutputLocation: 'cpu',
                extra: { session: { use_ort_model_bytes_directly: '1', use_ort_model_bytes_for_initializers: '1', use_device_allocator_for_initializers: '1' } },
            });
            sessions.set(file.id, session);
        }
        device = await ort.env.webgpu.device;
        const encoder = sessions.get('text_encoder')!;
        const unet = sessions.get('unet')!;
        const decoder = sessions.get('vae_decoder')!;
        const latent = preset.width / 8;
        const dims = [1, 4, latent, latent];
        const noise = makeNoise(4 * latent * latent);
        const scaled = Float32Array.from(noise, value => value * diffusionProtocol.modelInputScale);
        const inputType = encoder.inputMetadata[0];
        if (!inputType.isTensor) throw new Error('Unexpected text encoder input.');
        const input = new ort.Tensor('float16', toFloat16(scaled), dims);
        const timestepInfo = unet.inputMetadata.find(value => value.name === 'timestep');
        if (!timestepInfo?.isTensor) throw new Error('Missing timestep input.');
        const timestepDims = timestepInfo.shape.length === 0 ? [] : [1];
        const timestep = timestepInfo.type === 'int64'
            ? new ort.Tensor('int64', BigInt64Array.of(999n), timestepDims)
            : new ort.Tensor('float32', Float32Array.of(999), timestepDims);
        tensors.push(input, timestep);
        // Encode the fixed prompt suite outside timing to keep the benchmark
        // focused on diffusion. Every device uses the same prompts and order.
        const promptStart = performance.now();
        const prompts = preview ? diffusionPrompts.slice(0, 1) : diffusionPrompts;
        const contexts: ort.Tensor[] = [];
        for (const [index, prompt] of prompts.entries()) {
            progress(`Encoding prompt ${index + 1} of ${prompts.length}…`);
            const ids = inputType.type === 'int64'
                ? new ort.Tensor('int64', BigInt64Array.from(prompt.tokenIds, BigInt), [1, 77])
                : new ort.Tensor('int32', Int32Array.from(prompt.tokenIds), [1, 77]);
            let encoded: ort.InferenceSession.ReturnType | undefined;
            try {
                encoded = await encoder.run({ input_ids: ids });
                const embeddings = await encoded[encoder.outputNames[0]].getData() as Float32Array;
                const context = new ort.Tensor('float16', toFloat16(embeddings), [1, 77, 768]);
                contexts.push(context);
                tensors.push(context);
            } finally { ids.dispose(); if (encoded) Object.values(encoded).forEach(tensor => tensor.dispose()); }
        }
        await device.queue.onSubmittedWorkDone();
        const promptEncodingMs = performance.now() - promptStart;
        const initializationMs = performance.now() - initStart;
        let pixels: Uint8ClampedArray = new Uint8ClampedArray();

        async function generate(label: string, promptIndex: number): Promise<GenerationTiming> {
            const owned: ort.Tensor[] = [];
            const start = performance.now();
            try {
                progress(`${label} · denoiser`);
                const denoised = await unet.run({ sample: input, timestep, encoder_hidden_states: contexts[promptIndex] });
                owned.push(...Object.values(denoised));
                const predictedRaw = await denoised[unet.outputNames[0]].getData();
                const predicted = floatTensorValues(predictedRaw as ArrayLike<number>);
                const decodedInput = new Float32Array(noise.length);
                for (let i = 0; i < noise.length; i++) decodedInput[i] = diffusionProtocol.sampleCoefficient * noise[i] + diffusionProtocol.outputCoefficient * predicted[i];
                const next = new ort.Tensor('float16', toFloat16(decodedInput), dims);
                owned.push(next);
                const denoiseEnd = performance.now();
                progress(`${label} · image decoder`);
                const decoded = await decoder.run({ latent: next });
                owned.push(...Object.values(decoded));
                const output = decoded[decoder.outputNames[0]];
                const raw = await output.getData();
                await device!.queue.onSubmittedWorkDone();
                const end = performance.now();
                const data = floatTensorValues(raw as ArrayLike<number>);
                if (output.dims[2] !== preset.height || output.dims[3] !== preset.width) throw new Error('The model did not generate the selected image size.');
                const area = preset.width * preset.height;
                pixels = new Uint8ClampedArray(area * 4);
                let min = Infinity, max = -Infinity;
                for (let i = 0; i < area; i++) {
                    for (let c = 0; c < 3; c++) {
                        const value = data[c * area + i];
                        if (!Number.isFinite(value)) throw new Error('The model produced non-finite pixels.');
                        min = Math.min(min, value); max = Math.max(max, value);
                        pixels[4 * i + c] = Math.round(Math.max(0, Math.min(1, value)) * 255);
                    }
                    pixels[4 * i + 3] = 255;
                }
                if (max - min < 0.01) throw new Error('The model produced a blank image.');
                return { textEncoderMs: 0, denoiserMs: denoiseEnd - start, decoderMs: end - denoiseEnd, totalMs: end - start };
            } finally { owned.forEach(tensor => tensor.dispose()); }
        }
        const warmStart = performance.now();
        if (!preview) for (let i = 0; i < diffusionProtocol.warmupImages; i++) await generate(`Warmup ${i + 1} of ${diffusionProtocol.warmupImages}`, i % prompts.length);
        const warmupMs = performance.now() - warmStart;
        const runs: GenerationTiming[] = [];
        const count = prompts.length;
        send({ type: 'measurement', running: true, at: performance.timeOrigin + performance.now() });
        for (let i = 0; i < count; i++) {
            send({ type: 'image-start', promptIndex: i });
            runs.push(await generate(`Image ${i + 1} of ${count}`, i));
            send({ type: 'image', promptIndex: i, pixels }, [pixels.buffer]);
        }
        send({ type: 'measurement', running: false, at: performance.timeOrigin + performance.now() });
        const times = runs.map(run => run.totalMs);
        const sorted = [...times].sort((a, b) => a - b);
        const mean = times.reduce((sum, value) => sum + value, 0) / count;
        const result = {
            protocol: diffusionProtocol, model: modelManifest, prompt: diffusionPrompt, tokenIds: promptTokenIds,
            preset, backend: 'webgpu' as const, initializationMs, promptEncodingMs, warmupMs, runs,
            imagesPerMinute: 60000 / mean, medianMs: (sorted[Math.floor((count - 1) / 2)] + sorted[Math.floor(count / 2)]) / 2,
            variationPercent: 100 * Math.sqrt(times.reduce((sum, value) => sum + (value - mean) ** 2, 0) / count) / mean,
        };
        completed = { type: 'done', result };
    } finally {
        tensors.forEach(tensor => tensor.dispose());
        for (const session of sessions.values()) await session.release();
        device?.destroy();
    }
    if (completed) send(completed);
}

self.addEventListener('unhandledrejection', event => {
    event.preventDefault();
    send({ type: 'error', message: `Inference stopped: ${String(event.reason)}` });
});

self.onmessage = async event => {
    const preset = diffusionPresets.find(preset => preset.id === event.data.preset);
    try {
        if (!preset) throw new Error('Unknown diffusion preset.');
        await run(preset, event.data.preview === true);
    } catch (error) {
        send({ type: 'error', message: error instanceof Error ? error.message : `Inference failed (${String(error)}).` });
    }
};
