import { defineConfig } from 'vite'
import { resultsApi } from './scripts/results-api'

export default defineConfig({
    optimizeDeps: { include: ['onnxruntime-web/webgpu', '@noble/hashes/sha2.js', '@noble/hashes/utils.js'] },
    worker: { format: 'es' },
    // Saves uploaded results to results/ on this machine. Static hosting (GitHub Pages) has no such endpoint.
    plugins: [resultsApi()],
    build: {
        target: 'esnext',
        // Optional local test weights must not become a multi-GB site deployment.
        copyPublicDir: false,
    },
    base: process.env.GITHUB_ACTIONS_BASE || '/',
    server: {
        host: '127.0.0.1',
        port: 5174,
        strictPort: true,
        allowedHosts: [
            'renderrank.tonyxtian.com',
            'localhost',
            '127.0.0.1'
        ],
        fs: {
            // Vite's defaults plus .claude/ and uploaded results, since this dev server is reachable from the internet
            deny: ['.env', '.env.*', '*.{crt,pem}', '**/.git/**', '**/.claude/**', '**/results/**']
        }
    }
})
