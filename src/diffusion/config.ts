import prompts from './prompts.json';
import manifest from './model-manifest.json';
import conditioning from './conditioning/manifest.json';

export const diffusionPrompts = prompts;
export const diffusionPrompt = prompts[0].text;
export const promptTokenIds = prompts[0].tokenIds;
export const modelManifest = { ...manifest, files: manifest.files.filter(file => !file.id.startsWith('text_encoder')) };
export const conditioningManifest = conditioning;
export const diffusionProtocol = {
    id: 'nanodiffuser-sdxs-deis-v5', model: 'NanoDiffuser · SDXS-512-DreamShaper', runtime: 'onnxruntime-web@1.31.1',
    precision: 'Precomputed FP16 CLIP / Q4+INT8 UNet / FP16 TAESD', scheduler: 'DEIS · exported one-step coefficients',
    steps: 1, timestep: 999, guidanceScale: 0, seed: 42, batchSize: 1,
    warmupImages: 2, measuredImages: prompts.length, latentScale: 1,
    // NanoDiffuser's pinned manifest: use the exported sampling contract directly.
    sigma: 1, modelInputScale: 1,
    sampleCoefficient: 14.642590522766113, outputCoefficient: -14.579278945922852,
    // ORT 1.31.1's FP16 Clip shader fails Firefox's WGSL validation. Keep this
    // final output operation on CPU on every browser so the workload is fixed.
    decoderClipNode: '/Clip', decoderOutput: 'CPU clamp to [0, 1]',
    promptEncoding: 'Precomputed FP16 embeddings loaded during setup; excluded from measured generations',
} as const;

export const diffusionPresets = [
    { id: 'standard', name: 'Native', width: 512, height: 512 },
] as const;
export type DiffusionPreset = typeof diffusionPresets[number];

export interface GenerationTiming { textEncoderMs: number; denoiserMs: number; decoderMs: number; totalMs: number }
export interface DiffusionImage {
    promptId: string;
    prompt: string;
    tokenIds: number[];
    image: string;
    previewWidth: number;
    previewHeight: number;
}
export interface DiffusionResult {
    protocol: typeof diffusionProtocol;
    model: typeof modelManifest;
    prompt: string;
    tokenIds: number[];
    preset: DiffusionPreset;
    backend: 'webgpu';
    initializationMs: number;
    promptEncodingMs?: number;
    conditioning?: typeof conditioning;
    conditioningLoadMs?: number;
    warmupMs: number;
    runs: GenerationTiming[];
    imagesPerMinute: number;
    medianMs: number;
    variationPercent: number;
    valid: boolean;
    note: string;
    image: string;
    // Schema 3 contains one result per measured prompt. Schema 2 has only `image`.
    images?: DiffusionImage[];
}

export type WorkerMessage =
    | { type: 'progress'; message: string }
    | { type: 'error'; message: string }
    | { type: 'measurement'; running: boolean; at: number }
    | { type: 'image-start'; promptIndex: number }
    | { type: 'image'; promptIndex: number; pixels: Uint8ClampedArray }
    | { type: 'done'; result: Omit<DiffusionResult, 'image' | 'images' | 'valid' | 'note'> };

// Seeded Gaussian noise. Every generation restarts from the same seed and noise;
// neither warmup order nor frame count changes the workload.
export function makeNoise(size: number, seed: number = diffusionProtocol.seed): Float32Array {
    let state: number = seed;
    const random = () => {
        state += 0x6d2b79f5;
        let value = Math.imul(state ^ state >>> 15, 1 | state);
        value ^= value + Math.imul(value ^ value >>> 7, 61 | value);
        return ((value ^ value >>> 14) >>> 0) / 4294967296;
    };
    const noise = new Float32Array(size);
    for (let i = 0; i < size; i += 2) {
        const radius = Math.sqrt(-2 * Math.log(Math.max(random(), 1e-10)));
        const angle = 2 * Math.PI * random();
        noise[i] = radius * Math.cos(angle) * diffusionProtocol.sigma;
        if (i + 1 < size) noise[i + 1] = radius * Math.sin(angle) * diffusionProtocol.sigma;
    }
    return noise;
}
