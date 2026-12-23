import { defineConfig, mergeConfig } from 'vitest/config';
import base from './vitest.config.js';

/** The normal suite, recording geometry outputs (see tests/golden/record.setup.ts). */
export default mergeConfig(
  base,
  defineConfig({ test: { setupFiles: ['./tests/golden/record.setup.ts'], coverage: { enabled: false } } }),
);
