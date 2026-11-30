import { LoadingManager, Material, Mesh, Texture } from 'three/webgpu';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import type { GLTF } from 'three/addons/loaders/GLTFLoader.js';
import type { Object3D } from 'three/webgpu';
import { maxAssetBytes } from './source';
import type { AssetSource } from './source';

// Deliberately explicit: GLTFLoader warns and continues for unknown required extensions.
// Decoders for Draco, Meshopt and KTX2 are not bundled in this first version.
const supportedExtensions = new Set([
    'KHR_materials_unlit', 'KHR_texture_transform', 'KHR_mesh_quantization',
    'KHR_lights_punctual', 'KHR_materials_emissive_strength', 'KHR_materials_clearcoat',
    'KHR_materials_sheen', 'KHR_materials_ior', 'KHR_materials_specular',
    'KHR_materials_transmission', 'KHR_materials_volume', 'KHR_materials_iridescence',
    'KHR_materials_anisotropy', 'KHR_materials_dispersion', 'EXT_mesh_gpu_instancing',
    'EXT_texture_webp', 'EXT_texture_avif',
]);

interface Document {
    asset?: { version?: string };
    extensionsRequired?: string[];
    extensionsUsed?: string[];
    buffers?: { uri?: string }[];
    images?: { uri?: string }[];
    animations?: unknown[];
    skins?: unknown[];
}

function readDocument(data: ArrayBuffer): Document {
    const view = new DataView(data);
    if (data.byteLength >= 12 && view.getUint32(0, true) === 0x46546c67) {
        if (view.getUint32(4, true) !== 2 || view.getUint32(8, true) !== data.byteLength) {
            throw new Error('Invalid GLB 2.0 header.');
        }
        if (data.byteLength < 20 || view.getUint32(16, true) !== 0x4e4f534a) throw new Error('GLB has no JSON scene description.');
        const length = view.getUint32(12, true);
        if (length > data.byteLength - 20) throw new Error('Truncated GLB scene description.');
        return JSON.parse(new TextDecoder().decode(new Uint8Array(data, 20, length)));
    }
    return JSON.parse(new TextDecoder().decode(data));
}

// Dispose shared resources once, including ImageBitmaps, which need explicit closing.
function disposeObjects(roots: readonly Object3D[], extraResources: readonly (Material | Texture)[] = []) {
    const geometries = new Set<Mesh['geometry']>();
    const materials = new Set<Material>();
    const textures = new Set<Texture>();
    const images = new Set<ImageBitmap>();
    extraResources.forEach(resource => {
        if (resource instanceof Material) materials.add(resource);
        else textures.add(resource);
    });
    for (const root of roots) root.traverse(object => {
        const mesh = object as Mesh;
        if (!mesh.isMesh) return;
        geometries.add(mesh.geometry);
        for (const material of Array.isArray(mesh.material) ? mesh.material : [mesh.material]) {
            materials.add(material);
        }
    });
    materials.forEach(material => {
        for (const value of Object.values(material)) if (value instanceof Texture) textures.add(value);
    });
    textures.forEach(texture => {
        if (typeof ImageBitmap !== 'undefined' && texture.image instanceof ImageBitmap) images.add(texture.image);
    });
    geometries.forEach(geometry => geometry.dispose());
    materials.forEach(material => material.dispose());
    textures.forEach(texture => texture.dispose());
    images.forEach(bitmap => bitmap.close());
}

export async function loadAsset(source: AssetSource, signal: AbortSignal): Promise<{ gltf: GLTF; warnings: string[]; dispose: () => void }> {
    const manager = new LoadingManager();
    const abort = () => manager.abort();
    signal.addEventListener('abort', abort, { once: true });
    const urls: string[] = [];
    const resources = new Set<Material | Texture>();
    const pendingResources = new Set<Promise<void>>();
    let gltf: GLTF | undefined;
    try {
        signal.throwIfAborted();
        let data: ArrayBuffer;
        let base: string;
        let resolve: (uri: string) => string;
        if (source.kind === 'files') {
            const root = 'https://local-asset.invalid/';
            const files = new Map<string, File>();
            for (const file of source.files) {
                const path = file.webkitRelativePath || file.name;
                const url = new URL(path.split('/').map(encodeURIComponent).join('/'), root).href;
                if (files.has(url)) throw new Error(`Duplicate asset path: ${path}`);
                files.set(url, file);
            }
            const entry = source.entry.webkitRelativePath || source.entry.name;
            base = new URL('.', new URL(entry.split('/').map(encodeURIComponent).join('/'), root)).href;
            const blobs = new Map<string, string>();
            resolve = uri => {
                const url = new URL(uri, base).href;
                const file = files.get(url);
                if (!file) throw new Error(`Missing asset file: ${decodeURIComponent(new URL(url).pathname.slice(1))}. Choose the model's whole folder to preserve texture paths.`);
                let blob = blobs.get(url);
                if (!blob) { blob = URL.createObjectURL(file); blobs.set(url, blob); urls.push(blob); }
                return blob;
            };
            data = await source.entry.arrayBuffer();
        } else {
            const url = new URL(source.url, location.href);
            base = new URL('.', url).href;
            resolve = uri => {
                const resolved = new URL(uri, base);
                if (!resolved.href.startsWith(base)) throw new Error('Asset resources must be inside the model directory.');
                return resolved.href;
            };
            const response = await fetch(url, { signal });
            if (!response.ok) throw new Error(`Asset download failed (${response.status}).`);
            const length = Number(response.headers.get('content-length'));
            if (length > maxAssetBytes) throw new Error('The asset exceeds the 128 MB limit.');
            data = await response.arrayBuffer();
        }
        signal.throwIfAborted();
        if (data.byteLength > maxAssetBytes) throw new Error('The asset exceeds the 128 MB limit.');
        const document = readDocument(data);
        if (document.asset?.version !== '2.0') throw new Error('Choose a glTF 2.0 or GLB 2.0 asset.');
        if (document.animations?.length || document.skins?.length) {
            throw new Error('This viewer currently supports static assets. Export a static model without animation or skinning.');
        }
        for (const name of document.extensionsRequired ?? []) {
            if (!supportedExtensions.has(name)) throw new Error(`Required extension ${name} is not supported. Export an uncompressed core glTF 2.0 asset.`);
        }
        // Check external references before parsing, so local imports never fall through to the network.
        for (const resource of [...document.buffers ?? [], ...document.images ?? []]) {
            if (resource.uri && !resource.uri.startsWith('data:')) resolve(resource.uri);
        }
        manager.setURLModifier(url => {
            // These are embedded images/data created by GLTFLoader, not external resource references.
            if (url.startsWith('blob:') || url.startsWith('data:')) return url;
            return resolve(url);
        });
        let missing: string | undefined;
        manager.onError = url => { missing = url; };
        const loader = new GLTFLoader(manager);
        // Track resources even if a later mesh fails. The parser plugin sees dependency
        // promises before parsing starts, so cancellation can await and release partial loads.
        loader.register(parser => {
            const getDependency = parser.getDependency.bind(parser);
            parser.getDependency = (type, index) => {
                const dependency = getDependency(type, index);
                const settled = dependency.then(value => {
                    if (value instanceof Material || value instanceof Texture) resources.add(value);
                }, () => {});
                pendingResources.add(settled);
                void settled.then(() => pendingResources.delete(settled));
                return dependency;
            };
            return { name: 'RenderRankResourceOwnership' };
        });
        gltf = await loader.parseAsync(data, base);
        signal.throwIfAborted();
        if (missing) throw new Error(`Could not decode an asset resource: ${missing}`);
        const warnings = (document.extensionsUsed ?? []).filter(name => !supportedExtensions.has(name))
            .map(name => `Optional extension ${name} is not supported; using its fallback.`);
        const scenes = gltf.scenes;
        return { gltf, warnings, dispose: () => disposeObjects(scenes, [...resources]) };
    } catch (error) {
        manager.abort();
        while (pendingResources.size) await Promise.all([...pendingResources]);
        disposeObjects(gltf?.scenes ?? [], [...resources]);
        throw error;
    } finally {
        signal.removeEventListener('abort', abort);
        urls.forEach(url => URL.revokeObjectURL(url));
    }
}
