# Prepared prompt conditioning

`prompts.f16.bin` stores the fixed 25-prompt suite as contiguous `[25,77,768]` FP16 little-endian values (2,956,800 bytes). It is generated from NanoDiffuser's pinned Q4 CLIP encoder, then used unchanged on every visitor's device. `manifest.json` records the artifact and prompt-set digests and encoder provenance.

Regenerate from the repository root:

```sh
node scripts/download-diffusion-models.mjs --include-text-encoder
node scripts/precompute-diffusion-prompts.mjs
node scripts/verify-diffusion-conditioning.mjs
```

Generation needs Chromium with hardware WebGPU. This developer step is separate from benchmark execution. Visitors automatically load the artifact, cache verified bytes in OPFS when possible, and never load or run the text encoder. Regeneration on different hardware may change FP16 bits; changed artifact bytes require a new benchmark protocol version.

Source: [utkucoban/NanoDiffuser](https://huggingface.co/utkucoban/NanoDiffuser/tree/1ddd730293a25d47a4393a372c21c18f00c16dfa), derived from IDKiro/SDXS-512-DreamShaper. The artifact contains model outputs for RenderRank's original prompts. Model attribution, source model cards, CreativeML Open RAIL++-M terms and use restrictions are retained in `doc/third-party/` and distributed with the app.
