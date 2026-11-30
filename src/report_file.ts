// Reads a run report back from a file, so the results screen can show it again. Accepts the report as Export JSON saves
// it, or a file the upload endpoint saved, which wraps the report as { id, receivedAt, result }.
import type { RunReport } from './report';

// Real reports are tens of kilobytes; the upload endpoint takes at most 512 KB
export const maxReportFileBytes = 4 * 1024 * 1024;

type JsonObject = Record<string, unknown>;

const isObject = (value: unknown): value is JsonObject => typeof value === 'object' && value !== null && !Array.isArray(value);
const isNumber = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);
const isNumberOrNull = (value: unknown) => value === null || isNumber(value);
const isString = (value: unknown): value is string => typeof value === 'string';
const isBoolean = (value: unknown): value is boolean => typeof value === 'boolean';
const optional = (value: unknown, test: (value: unknown) => boolean) => value === undefined || test(value);
const all = (value: unknown, test: (value: unknown) => boolean) => Array.isArray(value) && value.every(test);
const allValues = (value: unknown, test: (value: unknown) => boolean) => isObject(value) && Object.values(value).every(test);

// Checks every field the results screen reads, so a report that opens displays completely
function checkReport(data: JsonObject) {
    const problems: string[] = [];
    const need = (condition: boolean, field: string) => { if (!condition) problems.push(field); };

    need(isString(data.finishedAt) && !Number.isNaN(Date.parse(data.finishedAt)), 'finishedAt');
    need(isString(data.page), 'page');
    const scene = data.scene;
    need(isObject(scene) && isString(scene.id) && isString(scene.name) && isString(scene.renderer)
        && (scene.kind === 'gltf' || scene.kind === 'procedural' || ((data.schemaVersion === 2 || data.schemaVersion === 3 || data.schemaVersion === 4) && scene.kind === 'diffusion')), 'scene');
    const settings = data.settings;
    need(isObject(settings) && isString(settings.resolution) && isNumber(settings.width) && isNumber(settings.height), 'settings');
    need(allValues(data.workload, isNumber), 'workload');
    const score = data.score;
    need(score === null || (isObject(score) && isNumber(score.value) && isNumber(score.averageFps) && isBoolean(score.valid) && isString(score.note)), 'score');
    need(optional(data.stress, stress => isObject(stress) && isNumber(stress.loops) && all(stress.loopScores, isNumber) && (stress.loopScores as unknown[]).length > 0 && isNumber(stress.stability)
        && isNumber(stress.threshold) && isBoolean(stress.passed) && isBoolean(stress.valid) && isString(stress.note)), 'stress');
    need(all(data.rows, row => isObject(row) && isString(row.label) && isNumberOrNull(row.numLights) && isNumberOrNull(row.avgFrameTimeMs)
        && isNumberOrNull(row.minFrameTimeMs) && isNumberOrNull(row.maxFrameTimeMs) && isNumberOrNull(row.avgGpuTimeMs)), 'rows');
    need(all(data.segments, segment => isObject(segment) && isNumber(segment.tMs) && isString(segment.label)), 'segments');
    const frameTimes = data.frameTimes;
    need(isObject(frameTimes) && all(frameTimes.tMs, isNumber) && all(frameTimes.frameTimeMs, isNumber)
        && (frameTimes.tMs as unknown[]).length === (frameTimes.frameTimeMs as unknown[]).length, 'frameTimes');
    if (data.schemaVersion === 2 || data.schemaVersion === 3 || data.schemaVersion === 4) {
        const inference = data.diffusion;
        const nonnegative = (value: unknown) => isNumber(value) && value >= 0;
        const positive = (value: unknown) => isNumber(value) && value > 0;
        need(isObject(scene) && scene.kind === 'diffusion' && score === null, 'diffusion scene');
        if (!isObject(inference)) {
            problems.push('diffusion');
        } else {
            const { protocol, model, preset } = inference;
            need(isObject(protocol) && ['id', 'model', 'runtime', 'precision', 'scheduler'].every(key => isString(protocol[key]))
                && ['steps', 'timestep', 'guidanceScale', 'seed', 'batchSize', 'warmupImages', 'measuredImages', 'latentScale', 'sigma'].every(key => nonnegative(protocol[key])), 'diffusion.protocol');
            need(isObject(protocol) && optional(protocol.decoderClipNode, isString) && optional(protocol.decoderOutput, isString)
                && optional(protocol.promptEncoding, isString), 'diffusion.execution');
            need(isObject(model) && isString(model.repository) && isString(model.revision) && isString(model.baseUrl)
                && all(model.files, file => isObject(file) && isString(file.id) && isString(file.path) && positive(file.bytes)
                    && isString(file.sha256) && /^[a-f0-9]{64}$/.test(file.sha256)), 'diffusion.model');
            need(isObject(preset) && isString(preset.id) && isString(preset.name) && positive(preset.width) && positive(preset.height)
                && isObject(settings) && preset.width === settings.width && preset.height === settings.height && preset.id === settings.resolution, 'diffusion.preset');
            need(isString(inference.prompt) && all(inference.tokenIds, value => Number.isInteger(value) && isNumber(value) && value >= 0)
                && Array.isArray(inference.tokenIds) && inference.tokenIds.length === 77, 'diffusion.prompt');
            need(inference.backend === 'webgpu' && nonnegative(inference.initializationMs) && nonnegative(inference.warmupMs)
                && optional(inference.promptEncodingMs, nonnegative), 'diffusion.backend');
            need(Array.isArray(inference.runs) && inference.runs.length > 0 && inference.runs.length <= 512
                && all(inference.runs, run => isObject(run) && nonnegative(run.textEncoderMs) && nonnegative(run.denoiserMs)
                    && nonnegative(run.decoderMs) && positive(run.totalMs)), 'diffusion.runs');
            need(positive(inference.imagesPerMinute) && positive(inference.medianMs) && nonnegative(inference.variationPercent)
                && isBoolean(inference.valid) && isString(inference.note), 'diffusion.metrics');
            need(isString(inference.image) && inference.image.length < 1024 * 1024
                && /^data:image\/(webp|png);base64,[a-zA-Z0-9+/=]+$/.test(inference.image), 'diffusion.image');
            if (data.schemaVersion === 3 || data.schemaVersion === 4) {
                const images = inference.images;
                need(Array.isArray(images) && images.length > 0 && images.length <= 25
                    && Array.isArray(inference.runs) && images.length === inference.runs.length
                    && isObject(protocol) && images.length === protocol.measuredImages
                    && all(images, image => isObject(image) && isString(image.promptId) && image.promptId.length <= 64
                        && isString(image.prompt) && image.prompt.length > 0 && image.prompt.length <= 2000
                        && Array.isArray(image.tokenIds) && image.tokenIds.length === 77
                        && all(image.tokenIds, token => Number.isInteger(token) && nonnegative(token) && Number(token) <= 65535)
                        && isString(image.image) && image.image.length <= 14000
                        && /^data:image\/(webp|png);base64,[a-zA-Z0-9+/=]+$/.test(image.image)
                        && Number.isInteger(image.previewWidth) && positive(image.previewWidth) && Number(image.previewWidth) <= 256
                        && image.previewHeight === image.previewWidth), 'diffusion.images');
                if (Array.isArray(images) && images.every(isObject)) {
                    need(new Set(images.map(image => image.promptId)).size === images.length
                        && new Set(images.map(image => image.prompt)).size === images.length, 'diffusion.images prompts');
                }
            } else need(inference.images === undefined, 'diffusion.images');
            if (data.schemaVersion === 4) {
                const prepared = inference.conditioning;
                const digest = (value: unknown) => isString(value) && /^[a-f0-9]{64}$/.test(value);
                need(nonnegative(inference.conditioningLoadMs), 'diffusion.conditioningLoadMs');
                need(isObject(prepared) && prepared.version === 1 && prepared.format === 'float16-le'
                    && digest(prepared.sha256) && digest(prepared.promptSetSha256)
                    && Array.isArray(prepared.shape) && prepared.shape.length === 3
                    && Number.isInteger(prepared.shape[0]) && positive(prepared.shape[0]) && prepared.shape[0] <= 25
                    && Array.isArray(inference.images) && prepared.shape[0] >= inference.images.length
                    && prepared.shape[1] === 77 && prepared.shape[2] === 768
                    && prepared.bytes === prepared.shape[0] * 77 * 768 * 2
                    && isObject(prepared.source) && isObject(model) && isObject(protocol)
                    && prepared.source.repository === model.repository && prepared.source.revision === model.revision
                    && prepared.source.runtime === protocol.runtime && prepared.source.backend === 'webgpu'
                    && Array.isArray(prepared.source.textEncoderFiles) && prepared.source.textEncoderFiles.length === 2
                    && all(prepared.source.textEncoderFiles, file => isObject(file) && isString(file.path) && digest(file.sha256)), 'diffusion.conditioning');
            } else need(inference.conditioning === undefined && inference.conditioningLoadMs === undefined, 'diffusion.conditioning');
        }
    } else need(data.diffusion === undefined, 'schemaVersion');

    const device = data.device;
    if (!isObject(device)) {
        problems.push('device');
    } else {
        const { summary, screen, webgpu, webgl, battery } = device;
        need(isObject(summary) && isString(summary.gpu) && isString(summary.system) && isString(summary.browser) && isString(summary.cores), 'device.summary');
        need(isString(device.userAgent) && isString(device.platform) && isNumber(device.maxTouchPoints) && isBoolean(device.crossOriginIsolated)
            && optional(device.logicalCores, isNumber) && optional(device.deviceMemoryGiB, isNumber) && optional(device.clientHints, isObject), 'device');
        need(isObject(screen) && isNumber(screen.width) && isNumber(screen.height) && isNumber(screen.availableWidth) && isNumber(screen.availableHeight)
            && isNumber(screen.colorDepth) && isNumber(screen.devicePixelRatio) && isBoolean(screen.highDynamicRange), 'device.screen');
        need(webgpu === undefined || (isObject(webgpu) && isString(webgpu.vendor) && isString(webgpu.architecture) && isString(webgpu.device)
            && isString(webgpu.description) && isBoolean(webgpu.isFallbackAdapter) && isString(webgpu.preferredCanvasFormat)
            && optional(webgpu.subgroupMinSize, isNumber) && optional(webgpu.subgroupMaxSize, isNumber)
            && all(webgpu.features, isString) && allValues(webgpu.limits, isNumber)), 'device.webgpu');
        need(webgl === undefined || (isObject(webgl) && isString(webgl.vendor) && isString(webgl.renderer) && isString(webgl.version)), 'device.webgl');
        need(battery === undefined || (isObject(battery) && isBoolean(battery.charging) && isNumber(battery.level)), 'device.battery');
    }
    return problems;
}

export function parseRunReport(text: string): { report: RunReport; uploadedId?: string } {
    let data: unknown;
    try {
        data = JSON.parse(text);
    } catch {
        throw new Error('It isn’t valid JSON.');
    }
    let uploadedId: string | undefined;
    if (isObject(data) && isString(data.id) && isObject(data.result)) {
        uploadedId = data.id;
        data = data.result;
    }
    if (!isObject(data) || !('schemaVersion' in data)) throw new Error('It isn’t a RenderRank run report.');
    if (data.schemaVersion !== 1 && data.schemaVersion !== 2 && data.schemaVersion !== 3 && data.schemaVersion !== 4) throw new Error(`It uses report version ${String(data.schemaVersion)}, which this page can’t read.`);
    const problems = checkReport(data);
    if (problems.length > 0) throw new Error(`These parts of the report are missing or malformed: ${problems.join(', ')}.`);
    return { report: data as unknown as RunReport, uploadedId };
}

// Named after the run, so saving the same report twice gives the same name
export function reportFileName(report: RunReport): string {
    const safe = (text: string) => text.replace(/[^\w-]+/g, '-');
    const test = report.stress ? '-stress' : '';
    return `renderrank-${safe(report.scene.id)}-${safe(report.settings.resolution)}${test}-${safe(report.finishedAt.replace(/\.\d+Z$/, 'Z'))}.json`;
}
