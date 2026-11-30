import type { DiffusionResult } from './config';
import type { RunReport } from '../report';
import type { Simulation } from '../simulations';
import { collectDeviceReport } from '../device';

export async function buildDiffusionReport(scene: Simulation, result: DiffusionResult, adapter?: GPUAdapter): Promise<RunReport> {
    const { preset, protocol } = result;
    return {
        schemaVersion: 4,
        finishedAt: new Date().toISOString(),
        page: location.origin + location.pathname,
        scene: { id: scene.id, name: scene.name, kind: scene.kind, renderer: scene.renderer },
        settings: { resolution: preset.id, width: preset.width, height: preset.height },
        workload: {
            steps: protocol.steps, timestep: protocol.timestep, guidanceScale: protocol.guidanceScale,
            seed: protocol.seed, batchSize: protocol.batchSize, warmupImages: protocol.warmupImages,
            measuredImages: protocol.measuredImages, sigma: protocol.sigma, latentScale: protocol.latentScale,
            modelInputScale: protocol.modelInputScale, sampleCoefficient: protocol.sampleCoefficient, outputCoefficient: protocol.outputCoefficient,
        },
        score: null, rows: [], segments: [], frameTimes: { tMs: [], frameTimeMs: [] },
        diffusion: result,
        device: await collectDeviceReport(adapter),
    };
}
