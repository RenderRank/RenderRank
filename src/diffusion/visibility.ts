export interface VisibilitySample { at: number; hidden: boolean }

// Compare absolute monotonic timestamps across the main thread and worker.
// Message delivery may be delayed in a background tab, so receiving a start
// message is not itself the start of the measured interval.
export function hiddenDuring(samples: VisibilitySample[], start: number, end: number): boolean {
    return samples.some((sample, index) => sample.hidden && sample.at < end
        && (samples[index + 1]?.at ?? Infinity) > start);
}
