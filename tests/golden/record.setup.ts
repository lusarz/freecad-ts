/**
 * Records every call to the geometry entry points during a test run: per test, a hash of the
 * inputs and of the output (or the error message). `npm run golden:record` saves a baseline and
 * `npm run golden:check` compares a new run against it, so a refactor can prove it changes no
 * output byte — stricter than the tests, which check geometry numerically. See vitest.golden.config.ts.
 */
import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { afterAll, expect, vi } from 'vitest';

const out = process.env.GOLDEN_OUT;
if (!out) throw new Error('GOLDEN_OUT must name the folder to record into (use the golden:* npm scripts)');
const calls: string[] = [];

function hash(text: string): string {
  return createHash('sha256').update(text).digest('hex').slice(0, 16);
}

/** JSON with non-finite numbers (a through-all pocket's Infinity) kept distinct. */
function serialize(value: unknown): string {
  return (
    JSON.stringify(value, (_key, v: unknown) => (typeof v === 'number' && !Number.isFinite(v) ? String(v) : v)) ??
    'undefined'
  );
}

function record<A extends unknown[], R>(name: string, fn: (...args: A) => R): (...args: A) => R {
  return (...args: A): R => {
    const prefix = `${expect.getState().currentTestName ?? '<outside a test>'} | ${name} | ${hash(serialize(args))}`;
    try {
      const result = fn(...args);
      calls.push(`${prefix} | ok ${hash(serialize(result))}`);
      return result;
    } catch (error) {
      calls.push(`${prefix} | throws ${String(error)}`);
      throw error;
    }
  };
}

// vi.mock calls are hoisted above everything else, so their paths must be literals.
vi.mock('../../src/brep/solid.ts', async (original) => {
  const m = await original<typeof import('../../src/brep/solid.ts')>();
  return { ...m, buildSolidBrep: record('buildSolidBrep', m.buildSolidBrep) };
});
vi.mock('../../src/brep/polyhedron.ts', async (original) => {
  const m = await original<typeof import('../../src/brep/polyhedron.ts')>();
  return { ...m, buildPolyhedronBrep: record('buildPolyhedronBrep', m.buildPolyhedronBrep) };
});
vi.mock('../../src/brep/cut-prism.ts', async (original) => {
  const m = await original<typeof import('../../src/brep/cut-prism.ts')>();
  return {
    ...m,
    buildCutPrismBrep: record('buildCutPrismBrep', m.buildCutPrismBrep),
    cutPrismVolume: record('cutPrismVolume', m.cutPrismVolume),
  };
});
vi.mock('../../src/brep/feature-solid.ts', async (original) => {
  const m = await original<typeof import('../../src/brep/feature-solid.ts')>();
  return { ...m, buildFeatureSolid: record('buildFeatureSolid', m.buildFeatureSolid) };
});
vi.mock('../../src/math/arrangement.ts', async (original) => {
  const m = await original<typeof import('../../src/math/arrangement.ts')>();
  return { ...m, buildArrangement: record('buildArrangement', m.buildArrangement) };
});

afterAll(() => {
  const testFile = relative(process.cwd(), expect.getState().testPath ?? 'unknown');
  mkdirSync(out, { recursive: true });
  writeFileSync(join(out, `${testFile.replaceAll('/', '__')}.txt`), [...calls, ''].join('\n'));
});
