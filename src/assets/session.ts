import {
    ACESFilmicToneMapping, Box3, Color, DirectionalLight, Group, HemisphereLight,
    Mesh, PerspectiveCamera, PMREMGenerator, Renderer, Scene, StandardNodeLibrary,
    Vector3, WebGPUBackend,
} from 'three/webgpu';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { loadAsset } from './loader';
import type { AssetSource } from './source';
import type { SimulationSession } from '../simulation';
import { renderResolutions } from '../simulations';

// A separate renderer/session: no Sponza light volume, camera path or benchmark settings.
export async function createAssetSession(
    canvas: HTMLCanvasElement, source: AssetSource, onLost: (message: string) => void, signal: AbortSignal,
): Promise<SimulationSession> {
    const { gltf, warnings, dispose } = await loadAsset(source, signal);
    const scene = new Scene();
    scene.background = new Color('#16191e');
    const model = new Group();
    model.add(gltf.scene);
    scene.add(model);
    // Explicit WebGPU backend prevents a silent fallback to a different graphics API.
    const renderer = new Renderer(new WebGPUBackend({ canvas, powerPreference: 'high-performance' }), { antialias: true });
    renderer.library = new StandardNodeLibrary();
    renderer.toneMapping = ACESFilmicToneMapping;
    const camera = new PerspectiveCamera(45, 16 / 9, 0.01, 100);
    const controls = new OrbitControls(camera, canvas);
    controls.enableDamping = true;
    controls.minDistance = 0.05;
    controls.maxDistance = 20;
    controls.enabled = false;
    let environment: ReturnType<PMREMGenerator['fromScene']> | undefined;
    let disposed = false;
    let frame = 0;
    let previous = 0;
    let elapsed = 0;
    let frames = 0;
    let metrics: (fps: number, frameTime: number) => void = () => {};
    let sample: ((frameTime: number) => void) | null = null;

    const stop = () => { cancelAnimationFrame(frame); frame = 0; controls.enabled = false; };
    const destroy = async () => {
        if (disposed) return;
        disposed = true;
        stop();
        controls.dispose();
        dispose();
        environment?.dispose();
        await renderer.dispose();
    };
    try {
        signal.throwIfAborted();
        let triangles = 0;
        let meshes = 0;
        gltf.scene.traverse(object => {
            const mesh = object as Mesh;
            if (!mesh.isMesh) return;
            meshes++;
            if (!mesh.geometry.getAttribute('normal')) mesh.geometry.computeVertexNormals();
            const count = mesh.geometry.index?.count ?? mesh.geometry.getAttribute('position')?.count ?? 0;
            const instances = 'count' in mesh && typeof mesh.count === 'number' ? mesh.count : 1;
            triangles += Math.floor(count / 3) * instances;
        });
        const bounds = new Box3().setFromObject(gltf.scene);
        const center = bounds.getCenter(new Vector3());
        const radius = bounds.getSize(new Vector3()).length() / 2;
        if (!meshes || !Number.isFinite(radius) || radius <= 1e-12) throw new Error('The selected scene has no visible triangle geometry with valid bounds.');
        // Normalize through a parent transform; preserve the asset's own hierarchy and transforms.
        model.scale.setScalar(1 / radius);
        model.position.copy(center).multiplyScalar(-1 / radius);
        scene.add(new HemisphereLight(0xe8f2ff, 0x494238, 1));
        const key = new DirectionalLight(0xfff2df, 3);
        key.position.set(3, 4, 5);
        scene.add(key);

        renderer.onDeviceLost = info => { if (!disposed) { stop(); onLost(`The asset viewer's GPU connection was lost (${info.message}). Reopen Preview to try again.`); } };
        renderer.onError = error => { if (!disposed) { stop(); onLost(`The asset could not be rendered: ${error}`); } };
        await renderer.init();
        signal.throwIfAborted();
        const room = new RoomEnvironment();
        const pmrem = new PMREMGenerator(renderer);
        try { environment = pmrem.fromScene(room); scene.environment = environment.texture; }
        finally { room.dispose(); pmrem.dispose(); }

        const resetCamera = () => {
            const halfFov = Math.atan(Math.tan(camera.fov * Math.PI / 360) * Math.min(1, camera.aspect));
            const distance = 1.15 / Math.sin(halfFov);
            camera.position.copy(new Vector3(0.7, 0.35, 1).normalize().multiplyScalar(distance));
            controls.target.set(0, 0, 0);
            controls.update();
            controls.saveState();
        };
        const configure = (name: string) => {
            const resolution = renderResolutions[name];
            if (!resolution) throw new Error('Unknown render resolution.');
            renderer.setPixelRatio(1);
            renderer.setSize(resolution.width, resolution.height, false);
            camera.aspect = resolution.width / resolution.height;
            camera.updateProjectionMatrix();
            resetCamera();
        };
        configure('1080p');
        await renderer.compileAsync(scene, camera);
        signal.throwIfAborted();
        renderer.render(scene, camera);

        const tick = (time: number) => {
            if (disposed || !frame) return;
            try {
                controls.update();
                renderer.render(scene, camera);
                if (previous) {
                    const dt = time - previous;
                    sample?.(dt);
                    elapsed += dt;
                    frames++;
                    if (elapsed >= 500) { metrics(1000 * frames / elapsed, elapsed / frames); elapsed = frames = 0; }
                }
                previous = time;
                if (frame && !disposed) frame = requestAnimationFrame(tick);
            } catch (error) { stop(); onLost(`The asset could not be rendered: ${(error as Error).message}`); }
        };
        return {
            configure,
            start() { if (disposed) return; stop(); controls.enabled = true; previous = elapsed = frames = 0; frame = requestAnimationFrame(tick); },
            stop, destroy, resetCamera,
            getDescription: () => `${meshes.toLocaleString()} ${meshes === 1 ? 'mesh' : 'meshes'} · ${triangles.toLocaleString()} ${triangles === 1 ? 'triangle' : 'triangles'}` + (warnings.length ? ` · ${warnings.join(' ')}` : ''),
            setMetricsCallback(callback) { metrics = callback; },
            setSampleCallback(callback) { sample = callback; },
            async benchmark() { throw new Error('Imported assets currently support preview only.'); },
            isBenchmarkRunning: () => false,
        };
    } catch (error) {
        await destroy();
        throw error;
    }
}
