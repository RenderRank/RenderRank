import { diffusionPrompts } from './config';
import type { DiffusionImage, DiffusionResult, WorkerMessage } from './config';
import { hiddenDuring } from './visibility';

// Bound every saved grid preview so 25 images plus metadata fit the existing
// 512 KB upload cap. Generation and the live canvas remain native 512 × 512.
function savePreview(canvas: HTMLCanvasElement): Pick<DiffusionImage, 'image' | 'previewWidth' | 'previewHeight'> {
    const preview = document.createElement('canvas');
    const context = preview.getContext('2d');
    if (!context) throw new Error('Could not save the generated image.');
    for (const size of [256, 192, 128, 96, 64, 48]) {
        preview.width = preview.height = size;
        context.drawImage(canvas, 0, 0, size, size);
        for (const quality of [0.8, 0.6, 0.4]) {
            const image = preview.toDataURL('image/webp', quality);
            if (image.length <= 14000) return { image, previewWidth: size, previewHeight: size };
        }
    }
    throw new Error('Could not save a compact preview of the generated image.');
}

export function runDiffusion(
    canvas: HTMLCanvasElement, preset: string, preview: boolean, signal: AbortSignal, progress: (message: string) => void,
    onImage?: (image: DiffusionImage, index: number, total: number) => void,
    onImageStart?: (index: number) => void,
): Promise<DiffusionResult> {
    return new Promise((resolve, reject) => {
        signal.throwIfAborted();
        const worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' });
        let watchdog: ReturnType<typeof setTimeout>;
        let measurementStart: number | undefined;
        let measurementEnd: number | undefined;
        const visibilitySamples = [{ at: performance.timeOrigin + performance.now(), hidden: document.hidden }];
        const images: DiffusionImage[] = [];
        const visibility = () => { visibilitySamples.push({ at: performance.timeOrigin + performance.now(), hidden: document.hidden }); };
        const cleanup = () => {
            clearTimeout(watchdog);
            signal.removeEventListener('abort', abort);
            document.removeEventListener('visibilitychange', visibility);
            worker.terminate();
        };
        const abort = () => { cleanup(); reject(new DOMException('Benchmark stopped', 'AbortError')); };
        const keepAlive = () => {
            clearTimeout(watchdog);
            watchdog = setTimeout(() => {
                cleanup();
                reject(new Error('Inference made no progress for five minutes. Check the connection or GPU and try again.'));
            }, 5 * 60_000);
        };
        keepAlive();
        signal.addEventListener('abort', abort, { once: true });
        document.addEventListener('visibilitychange', visibility);
        worker.onerror = event => { cleanup(); reject(new Error(event.message || 'The inference worker stopped unexpectedly.')); };
        worker.onmessage = (event: MessageEvent<WorkerMessage>) => {
            const message = event.data;
            keepAlive();
            if (message.type === 'progress') { progress(message.message); return; }
            if (message.type === 'error') { cleanup(); reject(new Error(message.message)); return; }
            if (message.type === 'measurement') {
                if (message.running) measurementStart = message.at;
                else measurementEnd = message.at;
                return;
            }
            try {
                if (message.type === 'image-start') { onImageStart?.(message.promptIndex); return; }
                if (message.type === 'image') {
                    const prompt = diffusionPrompts[message.promptIndex];
                    if (!prompt || message.promptIndex !== images.length) throw new Error('Unexpected generated image order.');
                    canvas.width = canvas.height = 512;
                    const context = canvas.getContext('2d');
                    if (!context) throw new Error('Could not display the generated image.');
                    context.putImageData(new ImageData(new Uint8ClampedArray(message.pixels), 512, 512), 0, 0);
                    const image = { promptId: prompt.id, prompt: prompt.text, tokenIds: prompt.tokenIds, ...savePreview(canvas) };
                    images.push(image);
                    onImage?.(image, message.promptIndex, preview ? 1 : diffusionPrompts.length);
                    return;
                }
                if (images.length !== message.result.runs.length) throw new Error('Some generated images were not received.');
                if (measurementStart === undefined || measurementEnd === undefined) throw new Error('Missing measurement interval.');
                const wasHidden = hiddenDuring(visibilitySamples, measurementStart, measurementEnd);
                const result: DiffusionResult = {
                    ...message.result, image: images[0].image, images, valid: !wasHidden,
                    note: wasHidden ? 'Not valid: the tab was hidden during measured images. Keep this tab visible and run again. Timings below are diagnostic only.'
                        : 'Completed local image generation. Compare only at the same preset and protocol version.',
                };
                cleanup();
                resolve(result);
            } catch (error) { cleanup(); reject(error); }
        };
        worker.postMessage({ preset, preview });
    });
}
