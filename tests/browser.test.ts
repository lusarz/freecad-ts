import { build } from 'esbuild';
import { describe, expect, expectTypeOf, it } from 'vitest';
import { FreeCADDocument } from '../src/document/document.js';

/** The library must bundle for the browser: no Node built-ins outside the `#fs` mapping that
 * saveFCStd uses (see "imports" in package.json). */
describe('browser bundle', () => {
  const bundle = async () => {
    const result = await build({
      entryPoints: [new URL('../src/index.ts', import.meta.url).pathname],
      bundle: true,
      platform: 'browser',
      format: 'esm',
      write: false,
      logLevel: 'silent',
    });
    return result.outputFiles[0]!.text;
  };

  it('bundles src/index.ts for the browser without Node built-ins', async () => {
    const code = await bundle();
    expect(code).not.toMatch(/from\s*["'](node:)?(fs|crypto|path|os)\b/);
    expect(code).toContain('saveFCStd() needs Node.js');
  });

  it('builds a document from the browser bundle, and saveFCStd points to toArchive', async () => {
    const lib = (await import(
      `data:text/javascript;base64,${Buffer.from(await bundle()).toString('base64')}`
    )) as typeof import('../src/index.js');
    const doc = new lib.FreeCADDocument({ label: 'Browser' });
    doc.addBox({ length: 1, width: 2, height: 3 });
    const bytes = doc.toArchive();
    expect(bytes[0]).toBe(0x50); // a zip starts with "PK"
    expect(bytes[1]).toBe(0x4b);
    await expect(lib.saveFCStd(doc, 'x.FCStd')).rejects.toThrow('document.toArchive()');
  });

  it('types toArchive() so the bytes can go straight into a Blob', () => {
    // BlobPart rejects Uint8Array<ArrayBufferLike> (it might be a SharedArrayBuffer view).
    expectTypeOf(new FreeCADDocument().toArchive()).toEqualTypeOf<Uint8Array<ArrayBuffer>>();
  });
});
