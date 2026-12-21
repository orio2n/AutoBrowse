import react from '@vitejs/plugin-react';
import { defineConfig } from 'electron-vite';

/** Internal packages export TypeScript sources, so they must be bundled, never externalized. */
const workspacePackages = [
  '@autobrowse/agent',
  '@autobrowse/browser',
  '@autobrowse/inference',
  '@autobrowse/marketplace',
  '@autobrowse/shared',
];

export default defineConfig({
  main: {
    build: { externalizeDeps: { exclude: workspacePackages } },
  },
  preload: {
    build: {
      externalizeDeps: { exclude: workspacePackages },
      // Sandboxed preload scripts must be CommonJS.
      rolldownOptions: { output: { format: 'cjs', entryFileNames: '[name].cjs' } },
    },
  },
  renderer: {
    plugins: [react()],
  },
});
