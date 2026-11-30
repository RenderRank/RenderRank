import { copyFileSync, cpSync, mkdirSync } from 'node:fs';

// Use explicit paths: macOS cp treats a trailing source slash differently from Linux.
cpSync(new URL('../scenes/', import.meta.url), new URL('../dist/scenes/', import.meta.url), {
    recursive: true,
});

// Preserve the new viewer dependency's MIT notice in the deployed build as well as the source tree.
mkdirSync(new URL('../dist/licenses/', import.meta.url), { recursive: true });
copyFileSync(new URL('../doc/third-party/three-LICENSE.txt', import.meta.url), new URL('../dist/licenses/three-LICENSE.txt', import.meta.url));
