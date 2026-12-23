import { readdirSync } from 'node:fs';
import { strFromU8, unzipSync } from 'fflate';
import { describe, expect, it } from 'vitest';
import { EXAMPLES } from './examples.js';

describe('examples/', () => {
  it('lists every example file', () => {
    const files = readdirSync(new URL('../examples/', import.meta.url))
      .filter((file) => file.endsWith('.ts') && file !== 'generate.ts')
      .sort();
    expect(EXAMPLES.map(([name]) => name)).toEqual(files);
  });

  it.each(EXAMPLES)('%s builds a document with a Body', (_name, build) => {
    const files = unzipSync(build().toArchive());
    const documentXml = strFromU8(files['Document.xml']!);
    expect(documentXml).toContain('type="PartDesign::Body"');
    expect(Object.keys(files).some((file) => file.endsWith('.brp'))).toBe(true);
  });
});
