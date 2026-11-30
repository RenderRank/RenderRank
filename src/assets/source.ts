// This module is deliberately independent of the renderer, so selecting files stays cheap.
export type AssetSource =
    | { kind: 'url'; url: string }
    | { kind: 'files'; entry: File; files: readonly File[] };

export const maxAssetBytes = 128 * 1024 * 1024;

export function localAssetSource(files: readonly File[]): Extract<AssetSource, { kind: 'files' }> {
    const entries = files.filter(file => /\.(gltf|glb)$/i.test(file.name));
    if (entries.length !== 1) throw new Error('Choose exactly one .glb or .gltf model, together with its buffers and textures.');
    if (files.reduce((sum, file) => sum + file.size, 0) > maxAssetBytes) {
        throw new Error('Choose an asset smaller than 128 MB, including its buffers and textures.');
    }
    return { kind: 'files', entry: entries[0], files };
}
