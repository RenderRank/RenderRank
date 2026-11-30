# NanoDiffuser benchmark

The Stable Diffusion library option runs NanoDiffuser locally through ONNX Runtime Web 1.31.1 and WebGPU. The fixed preset is **512 × 512**, with about **333 MB** of model and precomputed-prompt data plus the approximately 29 MB runtime WASM. Users click Run benchmark; downloads happen automatically in the browser. There is no user-managed download, inference server, or API key.

## Fixed workload

- Model: utkucoban/NanoDiffuser, pinned revision `1ddd730293a25d47a4393a372c21c18f00c16dfa`, derived from IDKiro/SDXS-512-DreamShaper.
- Prompts: 25 distinct, fixed texts in `src/diffusion/prompts.json`, in a stable order. Each measured image uses its own prompt; benchmark attempts reuse the same suite for comparison. Preview uses the first prompt.
- Tokenizer: the export's CLIP tokenizer, 77 INT32 IDs padded with EOS 49407. Checked-in token IDs make runtime tokenization setup work, outside the timer.
- Seed: **42**, deterministic Mulberry32 / Box–Muller Gaussian noise. Every generation restarts from the same noise. Noise preparation is excluded from timing. Cross-browser/GPU pixel identity is not promised.
- Native 512 × 512 output; latent shape `[1, 4, 64, 64]`; batch **1**.
- Quantization: asymmetric Q4 CLIP, Q4 matrix and INT8 convolution storage in the UNet, FP16 TAESD decoder. INT8 storage does not imply all arithmetic is INT8.
- Sampling: **one denoising step**, no classifier-free guidance. NanoDiffuser is distilled for this sampling contract, rather than a conventional 20–30-step schedule.
- DEIS export coefficients: timestep 999, initial sigma 1, input scale 1, sample coefficient 14.642590522766113, output coefficient -14.579278945922852. No extra VAE latent scaling; the decoder maps output into [0,1].
- Protocol: **2 warmup images, then 25 measured images**. Duration depends on the browser and device. Preview generates one image without a benchmark report.

The 25 prompt embeddings are precomputed once and shipped as a 2,956,800-byte FP16 little-endian artifact. Visitors load and checksum-verify the artifact, reusing its OPFS cache when available; the text encoder is neither downloaded nor run. Loading is recorded as `conditioningLoadMs` and included in initialization time. Timing each generation starts before denoising and ends after decoded output readback and GPU completion. It includes denoising, FP16 conversion, the CPU DEIS update, decoding and readback. Download/cache verification, initialization, warmup, pixel validation, display and WebP encoding are excluded. Runtime shape operations can execute on CPU: this is a browser inference pipeline benchmark, not isolated GPU-kernel timing.

Protocol v2 explicitly runs the decoder's final `/Clip` node on CPU, including its cost in decoder timing, on every browser. ONNX Runtime 1.31.1 generates an FP16 Clip shader that fails Firefox's WGSL validation (`Invalid access into expression`); the CPU operation produces the same final [0,1] clamp. The denoiser and other decoder operations remain on WebGPU, and model files are unchanged. The report records this execution choice. Version 1 used the GPU Clip shader. Protocol v3 moved fixed prompt encoding to setup. Protocol v4 introduced 25 distinct prompt-conditioned images. Current protocol `nanodiffuser-sdxs-deis-v5` uses frozen, precomputed conditioning for those prompts, so every device receives identical FP16 inputs. Compare results within the same protocol version; previous reports retain their original workload and timing meaning.

Results show all 25 images in a 5 × 5 grid. Hover, keyboard focus or tapping an image reveals its prompt. They also show seed/settings, observed images/minute (`60000 / mean latency`), median latency, population CV and stage timings averaged into five groups. Schema 4 retains all 25 prompts, token IDs, output previews and timings, plus the conditioning artifact, prompt-set digest, encoder provenance and load time. Schema 1 graphics, schema 2 single-image and schema 3 image-grid reports remain readable.

Visibility is checked only over the measured-image interval, using absolute monotonic timestamps so delayed worker messages cannot miss background time. Switching tabs during downloads, prompt preparation, warmup or after measurement does not invalidate the run. Hiding the tab during measured images still invalidates the run because browsers can throttle background work. Invalid runs show their observed throughput with a clear diagnostic label, as well as images and timings. Compare only identical model, runtime, precision, preset and protocol versions.

The grid uses compact WebP previews (up to 256 × 256) from the native 512 × 512 outputs. Each preview is bounded to 14,000 encoded characters, adapting quality/size when necessary, to keep the complete report under the existing 512 KB upload cap. Image resizing and encoding are outside inference timing. Preview mode displays the native output canvas. Images and prompt text are embedded in the report; reopening never needs remote image URLs.

## Loading and lifecycle

The library and setup screen load neither worker nor weights. Run benchmark or Generate preview starts a dedicated worker. Immutable Hugging Face graph/weight URLs and SHA-256 digests are in `src/diffusion/model-manifest.json`. Every file is verified before use. OPFS caches verified files when storage permits; full/restricted storage falls back to an uncached download. Cancellation terminates the worker and its requests. Success releases tensors, sessions and the worker's GPU device before reporting completion. Native Float16Array outputs and Uint16Array bit-pattern outputs are both supported.

WebGPU, a hardware adapter, FP16 support and sufficient browser/GPU memory are required. Failures are reported instead of silently changing model, precision or backend. An inactivity watchdog prevents an indefinitely busy screen.

## Development and verification

Developers may optionally download the same files for local testing:

```sh
node scripts/download-diffusion-models.mjs
VITE_DIFFUSION_MODEL_BASE=/models/nanodiffuser/ npm run dev -- --port 5174
```

Local weights are gitignored and excluded from production builds. Normal production use downloads directly from Hugging Face to the visitor's browser. Runtime JS/WASM and license notices are bundled locally.

```sh
npm run build
npm run test:browser
RUN_DIFFUSION_REAL=1 VITE_DIFFUSION_MODEL_BASE=/models/nanodiffuser/ npm run test:browser -- tests/diffusion-real.spec.ts
TEST_BROWSER=firefox RUN_DIFFUSION_REAL=1 VITE_DIFFUSION_MODEL_BASE=/models/nanodiffuser/ npm run test:browser -- tests/diffusion-real.spec.ts
```

The opt-in real-model test runs the complete UI flow, checks seed 42 and 25 distinct prompts and outputs, exports/reopens the exact report, mocks opt-in upload, rejects unsafe image URLs and switches back to Sponza. It saves images, reports and screenshots in `test-results/`. Ordinary checks cover lazy loading, fixed settings, FP16 compatibility, cancellation/errors, mobile layout, seeded noise and float16 handling.

Original protocol v1 calibration run (Apple M5 Pro, Chrome 156): 128 measured images took **42.68 seconds**, with **179.94 images/minute**, **330.6 ms** median latency and **2.18%** variation. The run remained visible and valid. This is a measured example, not a duration guarantee for other devices or protocol versions.

## Sources and licensing

- NanoDiffuser: https://huggingface.co/utkucoban/NanoDiffuser
- Base model: https://huggingface.co/IDKiro/sdxs-512-dreamshaper
- NanoDiffuser declares inherited OpenRAIL++ terms. Complete CreativeML Open RAIL++-M text, use restrictions, attribution, conversion changes and source model cards are retained in `doc/third-party/nanodiffuser-*` and `sdxs-MODEL-CARD.md`. TAESD's MIT license is retained too. The UI links terms and source. No third-party application code was copied.
- ONNX Runtime and @noble/hashes are MIT licensed. Notices are retained and copied with model terms into `dist/licenses/`. Runtime notices came from Microsoft's official 1.31.1 distribution.
- The thumbnail is an actual output of the fixed NanoDiffuser pipeline.

## GPU diagnostics

With a Vite server serving the local model files on port 5176:

```sh
node scripts/profile-diffusion.mjs
TEST_BROWSER=firefox node scripts/profile-diffusion.mjs
```

`PREVIEW_URL` can select a different Vite server. The diagnostic uses two warmups and eight generations, capturing GPU timestamp queries for the first five. It sums actual compute-pass durations per stage and records dispatch counts alongside wall time. Timestamp instrumentation adds overhead; these runs use a separate `-profile` protocol and are not ordinary benchmark scores. The difference between GPU pass time and wall time includes CPU/runtime work, GPU queue gaps and transfers; it is not a pure CPU compute measurement. Full diagnostic JSON is written to `/private/tmp/renderrank-diffusion-profile/`.

On the Apple M5 Pro, protocol v3's diagnostic averages were:

| Browser | GPU compute / image | Timed wall / image | GPU share |
| --- | ---: | ---: | ---: |
| Chrome 156 | 320.9 ms | 326.9 ms | 98.2% |
| Firefox 157 | 727.1 ms | 1033.8 ms | 70.3% |

Both dispatched 702 GPU kernels across 241 compute passes per image. The denoiser was the largest cost: 279.5 ms GPU in Chrome and 550.3 ms GPU in Firefox. Firefox retains meaningful runtime/readback overhead; the measurements do not support claiming every browser is entirely GPU-bound. Before caching fixed prompt conditioning, Firefox spent 1453.6 ms per generation in the text-encoding stage, with only 66.5 ms of GPU passes in that stage. Current measured generations exclude that repeated constant work.

The uninstrumented 32-image v3 benchmark completed in 33.1 measured seconds in Firefox (1035.0 ms median, 58.00 images/minute), and 9.8 measured seconds in Chrome (302.4 ms median, 196.87 images/minute). Both full UI tests displayed the output image, verified seed 42, exported and reopened the exact report, and switched back to a rendered Sponza preview.

Protocol v4's complete 25-prompt UI checks passed in Chrome and Firefox: all 25 outputs were distinct, the 5 × 5 grid revealed prompts on hover/focus, mobile stayed within the viewport, export/reopening preserved every preview and prompt, and invalid reports retained explicitly labeled diagnostic throughput. Measured generation took 8.3 seconds in Chrome and 25.7 seconds in Firefox; preparation/encoding of all 25 prompts is additional setup time. The Chrome report was approximately 322 KiB, below the unchanged 512 KiB upload cap.

The benchmark viewer keeps the full loading screen during model download, initialization, prepared-prompt loading and warmup, then opens a live 5 × 5 grid when the first measured image starts. Queued tiles display their full prompt text; the active tile keeps its prompt and shows an animated spinner, then is replaced by its actual image when complete. Finished tiles retain prompt tooltips on hover or focus. Preparation and generation progress remain in the footer. Only the live grid scales to the viewer's available width and height, with a 740 px maximum, so all 25 image tiles fit without scrolling. The completed-results grid retains its original size. Preview mode still shows a single native output. Display updates and preview encoding remain on the main thread, outside worker inference timing. The completed run opens the full results grid.

## Precomputed prompt conditioning

`src/diffusion/conditioning/prompts.f16.bin` contains 25 contiguous `[1,77,768]` FP16 tensors. `manifest.json` records its byte length, SHA-256, format, shape, canonical prompt/token digest, pinned source encoder files, model revision, and ONNX Runtime version. Both the runtime and `npm run build` reject stale prompt/model/runtime bindings; cached and downloaded bytes must pass SHA-256 verification before use. Changing a prompt, its token IDs, the encoder or runtime requires regeneration. An artifact change defines new benchmark inputs and requires a protocol version change.

To regenerate the artifact as a developer:

```sh
node scripts/download-diffusion-models.mjs --include-text-encoder
node scripts/precompute-diffusion-prompts.mjs
node scripts/verify-diffusion-conditioning.mjs
```

The generator starts an isolated local Vite server and Chromium worker, runs only the pinned quantized CLIP text encoder, converts its output to FP16 using the benchmark's conversion code, and writes the artifact and provenance. Exported bits can vary across hardware/backends; the checked-in artifact and its checksum are authoritative. Normal model downloads include only UNet and TAESD (330.37 MB), plus the bundled conditioning (2.96 MB), rather than the original additional 66.44 MB text encoder. Production builds fingerprint and copy the conditioning asset, while the large model weights remain excluded from Git and deployment artifacts. The library/setup screen does not fetch the conditioning file until Preview or Run.

Protocol v5 verification: 22 ordinary browser checks passed, plus real 25-image pipelines in Chrome and Firefox with no text-encoder network requests. Cache tests verified reuse, corrupt-cache recovery, corrupt-download rejection, and rejection of changed prompt/model/runtime bindings. The build verifier also rejected modified prompt text and binary bytes. A project-path production build produced a real 512 × 512 preview from the bundled conditioning asset and reopened actual schema 2, 3 and 4 reports.

In the same local-model Firefox check, initialization changed from 41.449 seconds in v4 (33.899 seconds prompt encoding) to 6.234 seconds in v5 (0.073 seconds loading conditioning). Measured generation remained approximately 25.9 seconds for 25 images. These figures exclude an initial remote model download and are examples for the test device, not duration guarantees.
