/**
 * Writes every example in this folder to examples/output/<name>.FCStd. Run with
 * `npm run examples` (builds the library first: the examples import `freecad-ts`, which Node
 * resolves to this package's own dist/).
 */
import { mkdir, readdir } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { saveFCStd, type FreeCADDocument } from 'freecad-ts';

const here = import.meta.dirname;
const outputDir = join(here, 'output');
await mkdir(outputDir, { recursive: true });

const files = (await readdir(here)).filter(
  (file) => file.endsWith('.ts') && !file.endsWith('.d.ts') && file !== 'generate.ts',
);
for (const file of files.sort()) {
  const example = (await import(pathToFileURL(join(here, file)).href)) as { build: () => FreeCADDocument };
  const target = join(outputDir, `${basename(file, '.ts')}.FCStd`);
  await saveFCStd(example.build(), target);
  console.log(`wrote ${target}`);
}
