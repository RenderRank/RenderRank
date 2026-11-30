import type { DiffusionResult } from './config';

function node<K extends keyof HTMLElementTagNameMap>(tag: K, text?: string, className?: string): HTMLElementTagNameMap[K] {
    const element = document.createElement(tag);
    if (text !== undefined) element.textContent = text;
    if (className) element.className = className;
    return element;
}

export function renderDiffusionResults(container: HTMLElement, result: DiffusionResult) {
    const metrics = node('div', undefined, 'diffusion-metrics');
    for (const [label, value] of [
        [result.valid ? 'Images / minute' : 'Images / minute (not valid)', result.imagesPerMinute.toFixed(2)],
        ['Median / image', `${(result.medianMs / 1000).toFixed(2)} s`],
        ['Variation (CV)', `${result.variationPercent.toFixed(1)}%`],
    ]) {
        const metric = node('div', undefined, 'report-card');
        metric.append(node('span', label), node('strong', value));
        metrics.append(metric);
    }
    const output = node('div', undefined, result.images ? 'diffusion-grid' : 'diffusion-output');
    output.setAttribute('aria-label', 'Generated images');
    const images = result.images ?? [{ prompt: result.prompt, image: result.image, previewWidth: result.preset.width, previewHeight: result.preset.height }];
    images.forEach((generated, index) => {
        const figure = node('figure', undefined, 'diffusion-tile');
        figure.tabIndex = 0;
        figure.title = generated.prompt;
        const caption = node('figcaption', generated.prompt);
        caption.id = `diffusion-prompt-${index}`;
        caption.setAttribute('role', 'tooltip');
        figure.setAttribute('aria-describedby', caption.id);
        const image = node('img');
        image.src = generated.image;
        image.alt = `Image ${index + 1}: ${generated.prompt}`;
        image.width = generated.previewWidth;
        image.height = generated.previewHeight;
        figure.append(image, caption);
        figure.addEventListener('click', () => figure.focus());
        output.append(figure);
    });
    const caption = node('p', `${result.preset.width} × ${result.preset.height} · Seed ${result.protocol.seed} · ${result.protocol.steps} denoising step · Batch ${result.protocol.batchSize}${result.images ? ' · Hover or focus an image for its prompt' : ''}`, 'run-note');
    const note = node('p', result.note, 'run-note');
    const table = node('table');
    const head = node('thead');
    const headings = node('tr');
    const columns: [string, keyof DiffusionResult['runs'][number]][] = [
        ...(!result.protocol.promptEncoding ? [['Text encoder', 'textEncoderMs'] as [string, 'textEncoderMs']] : []),
        ['Denoiser + scheduler', 'denoiserMs'], ['Decoder + readback', 'decoderMs'], ['Total / image', 'totalMs'],
    ];
    for (const label of ['Images', ...columns.map(([label]) => label)]) headings.append(node('th', label));
    head.append(headings);
    const body = node('tbody');
    // Keep a long benchmark readable; the report still retains every individual timing.
    const groupSize = Math.ceil(result.runs.length / 5);
    for (let i = 0; i < result.runs.length; i += groupSize) {
        const group = result.runs.slice(i, i + groupSize);
        const row = node('tr');
        row.append(node('td', group.length === 1 ? String(i + 1) : `${i + 1}–${i + group.length}`));
        for (const [, key] of columns) {
            const duration = group.reduce((sum, run) => sum + run[key], 0) / group.length;
            row.append(node('td', `${(duration / 1000).toFixed(3)} s`));
        }
        body.append(row);
    }
    table.append(head, body);
    const scroll = node('div', undefined, 'table-scroll');
    scroll.append(table);
    const encoding = result.promptEncodingMs === undefined ? '' : ` Prompt encoding was completed during setup (${(result.promptEncodingMs / 1000).toFixed(2)} s, included in initialization).`;
    const prepared = result.conditioningLoadMs === undefined ? '' : ` Precomputed prompts loaded in ${(result.conditioningLoadMs / 1000).toFixed(2)} s (included in initialization); no text encoding ran on this device.`;
    const setup = node('p', `Model download / initialization: ${(result.initializationMs / 1000).toFixed(1)} s · Warmup: ${(result.warmupMs / 1000).toFixed(1)} s. Both are excluded from the measured runs.${encoding}${prepared} Timings include CPU scheduler and runtime shape operations, GPU execution, and output readback; display and image encoding are excluded.`, 'run-note');
    container.replaceChildren(metrics, note, output, caption, node('h2', 'Average time per image, grouped by run order', 'section-title'), scroll, setup);
}
