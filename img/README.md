# Scene previews

`sponza-preview.jpg` is the Sponza reference screenshot from the Khronos glTF Sample Assets repository:

- Image: https://github.com/KhronosGroup/glTF-Sample-Assets/blob/main/Models/Sponza/screenshot/large.jpg
- Model credits and licensing notes: https://github.com/KhronosGroup/glTF-Sample-Assets/blob/main/Models/Sponza/README.md
- Copyright: Crytek. See the source repository's linked Cryengine Limited License Agreement.

`orrery-preview.jpg` is a frame of the Orrery rendered by RenderRank itself (timeline time 33.5 s, software WebGPU adapter). It has no third-party content.

The Sponza image is a static scene thumbnail. The interactive preview uses RenderRank's renderer and lighting.

`diffusion-preview.webp` is a real 512 × 512 output of RenderRank's NanoDiffuser pipeline with the fixed prompt “A small red robot reading a book in a sunlit library, detailed digital illustration.” and seed 42. NanoDiffuser is a quantized SDXS-512-DreamShaper derivative. OpenRAIL++ terms, model attribution and the tiny decoder's MIT license are retained in `doc/third-party/`; see `doc/diffusion-benchmark.md` for provenance. No external illustration was used.
