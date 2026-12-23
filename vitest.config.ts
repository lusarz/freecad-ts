import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  resolve: {
    // examples/ import the package by name, as a user would; point that at the source in tests.
    alias: { 'freecad-ts': fileURLToPath(new URL('./src/index.ts', import.meta.url)) },
  },
});
