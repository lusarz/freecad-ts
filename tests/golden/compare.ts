/**
 * Compares two geometry recordings (see record.setup.ts): exits 1, listing the first
 * differences, unless they are identical. Usage: node tests/golden/compare.ts <baseline> <current>
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const [baseline, current] = process.argv.slice(2);
if (!baseline || !current) throw new Error('usage: compare.ts <baseline folder> <current folder>');
if (!existsSync(baseline)) {
  throw new Error(`No baseline in ${baseline}: run \`npm run golden:record\` before changing the code.`);
}

const files = [...new Set([...readdirSync(baseline), ...readdirSync(current)])].sort();
const differences: string[] = [];
let calls = 0;
for (const file of files) {
  const read = (dir: string): string[] =>
    existsSync(join(dir, file)) ? readFileSync(join(dir, file), 'utf8').split('\n') : [];
  const [before, after] = [read(baseline), read(current)];
  calls += before.filter(Boolean).length;
  for (let i = 0; i < Math.max(before.length, after.length); i++) {
    if (before[i] !== after[i])
      differences.push(`${file}:${i + 1}\n  - ${before[i] ?? '(none)'}\n  + ${after[i] ?? '(none)'}`);
  }
}
if (differences.length > 0) {
  console.error(`Geometry output changed in ${differences.length} place(s):\n${differences.slice(0, 20).join('\n')}`);
  process.exitCode = 1;
} else {
  console.log(`Geometry output identical (${calls} recorded calls).`);
}
