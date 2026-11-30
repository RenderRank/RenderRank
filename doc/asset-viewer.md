# Generic 3D asset viewer

The library's **Open 3D asset** accepts one static glTF 2.0 model (`.glb` or `.gltf`). Choose all its files, or choose its folder to preserve nested buffer/texture paths. A folder must contain exactly one model entry point. Dragging a GLB or a set of files onto this section also works; use the folder picker for nested folders.

File selection opens the existing scene setup screen. **Preview scene** loads the renderer and asset; selection alone does neither. The viewer supports orbit/pan/zoom, touch controls, Reset camera, 1080p/1440p/2160p, and display-paced live frame metrics. Local models are never uploaded or fetched from a remote service. They remain available in this tab until replaced or reloaded.

## Separate loading and rendering path

- `src/assets/source.ts`: lightweight file selection and 128 MB aggregate input limit.
- `src/assets/loader.ts`: linked-resource resolution, GLB/glTF validation, Three.js GLTFLoader, and resource disposal.
- `src/assets/session.ts`: independent Three.js WebGPU renderer, orbit controls, bounds-based camera fitting, and studio environment lighting. An explicit WebGPU backend prevents silent WebGL fallback.
- `src/simulations.ts`: `kind: 'asset'` catalog entries and transient local asset metadata.

Sponza's loader, clustered renderer, lights, and benchmark timeline are unchanged. Orrery's procedural session is unchanged. Asset entries are preview-only; they do not inherit either benchmark or produce a score. The three existing URL screen types remain library, scene setup, and results. `#/scene/local-asset` requires files selected in the current tab; a reload returns to the library.

## Supported assets

The new path handles indexed/non-indexed triangles, interleaved and sparse accessors, hierarchy and instances, missing materials/normals/UVs, nonuniform transforms, core metallic-roughness materials, normal/emissive/occlusion maps, vertex colors, cutouts and alpha blending. Three.js supplies the format-to-GPU conversion rather than the Sponza-specific `Scene` classes. Transparency uses the renderer's normal sorting and can have the usual intersecting-surface sorting limitations.

The extension allow-list is in `loader.ts`. Unknown required extensions are rejected. Optional unsupported extensions are reported as warnings when their fallback can load. Draco/Meshopt compression and KTX2 textures need separately packaged decoders and are not supported yet. Animation and skinning are rejected with an explanation. FBX, OBJ, USD, URL entry, ZIP archives, persistence, and custom asset benchmarks are outside this first implementation.

The viewer fits the selected default glTF scene, normalizing its bounds through a parent transform without rewriting mesh data. A studio environment and key light make standalone assets visible. Authored cameras are not used. Closing, replacing, or cancelling an asset releases its viewer resources. Import errors leave the library and existing scene options usable.

## Bundled sample and licensing

**Avocado** is an unmodified Microsoft sample obtained from the Khronos glTF Sample Assets repository on 2026-11-29. The upstream model's legal declaration is **CC0 1.0 Universal**, suitable for copying, modification and redistribution in this project. The bundled preview is the model's upstream screenshot, covered by the repository's Avocado CC0 declaration. No generated or unlicensed stand-in is used.

- [Upstream source and legal declaration](https://github.com/KhronosGroup/glTF-Sample-Assets/tree/main/Models/Avocado)
- [Repository file license declarations](https://github.com/KhronosGroup/glTF-Sample-Assets/blob/main/REUSE.toml)
- `scenes/avocado/SOURCE.md`: upstream README with author/CC0 declaration.
- `scenes/avocado/LICENSE.txt`: complete upstream CC0 license text.
- `scenes/avocado/ATTRIBUTION.md`: download URLs and file hashes.
- `img/avocado-preview.jpg`: unmodified upstream screenshot.

The new Three.js runtime is MIT licensed; its copyright and permission notice are retained in `doc/third-party/three-LICENSE.txt` and copied to `dist/licenses/three-LICENSE.txt` for deployment. The bundled viewer only loads the files a user selects. Users retain responsibility for the rights to assets they bring themselves.

## Verification

`npm run build` checks TypeScript, builds lazy renderer chunks and copies the model and license files to `dist/scenes/avocado/`. `npm run test:browser` covers the real sample, local import, folder resolution, sparse/interleaved accessors, missing defaults, malformed/unsupported imports, cancellation/recovery, camera reset, resolution changes, mobile layout and switching back to the benchmark scenes.
