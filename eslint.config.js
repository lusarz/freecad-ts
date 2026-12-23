// @ts-check
import lusarzConfig from '@lusarz/eslint-config';
import tseslint from 'typescript-eslint';
import eslintConfigPrettier from 'eslint-config-prettier';

export default tseslint.config(
  // playground/ is a standalone project (its own package.json and tsconfig) that installs
  // freecad-ts from npm; tests/playground.test.ts and the typecheck cover its part.ts.
  { ignores: ['dist/**', 'coverage/**', 'node_modules/**', 'playground/**'] },
  ...lusarzConfig,
  {
    files: ['**/*.ts'],
    extends: [...tseslint.configs.recommendedTypeChecked],
    languageOptions: {
      parserOptions: {
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
      },
    },
    rules: {
      '@typescript-eslint/no-unused-vars': ['warn', { argsIgnorePattern: '^_', varsIgnorePattern: '^_' }],
    },
  },
  {
    // Repo-specific overrides of @lusarz/eslint-config:
    // - `../` imports: the shared tsconfig's `@/*` alias isn't rewritten by tsc, so it would
    //   break the published dist/; relative imports stay until a build-safe alias exists.
    // - fs / sync APIs: tests read fixture files and run freecadcmd synchronously, and fflate's
    //   zipSync/unzipSync is the intended in-memory zip API, not blocking I/O.
    rules: {
      'no-restricted-imports': 'off',
      'local/no-fs-import': 'off',
      'n/no-sync': 'off',
    },
  },
  {
    // Size limits, so functions stay small enough to read and test. Functions already over them
    // carry an eslint-disable comment: that list is the refactoring backlog, and new code can't
    // add to it unnoticed.
    files: ['src/**/*.ts'],
    rules: {
      complexity: ['error', 15],
      'max-lines-per-function': ['error', { max: 80, skipBlankLines: true, skipComments: true }],
    },
  },
  eslintConfigPrettier,
);
