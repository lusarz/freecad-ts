import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  resolve: {
    // examples/ import the package by name, as a user would; point that at the source in tests.
    alias: { 'freecad-ts': fileURLToPath(new URL('./src/index.ts', import.meta.url)) },
  },
  test: {
    coverage: {
      provider: 'v8',
      include: ['src/**'],
      // Today's levels with FreeCAD absent (as in CI), rounded down: coverage may rise, not drop.
      // Raise them when it rises.
      thresholds: { statements: 94, branches: 89, functions: 97, lines: 95 },
    },
  },
});
