import { unzipSync, strFromU8 } from 'fflate';
import { describe, expect, it } from 'vitest';
import { FreeCADDocument } from '../src/document/document.js';
import { buildBoxBrep } from '../src/brep/box.js';

describe('FreeCADDocument', () => {
  it('auto-generates FreeCAD-style suffixed names for duplicate object types', () => {
    const doc = new FreeCADDocument();
    const a = doc.addBox({ length: 1, width: 1, height: 1 });
    const b = doc.addBox({ length: 1, width: 1, height: 1 });
    const c = doc.addBox({ length: 1, width: 1, height: 1 });
    expect([a, b, c]).toEqual(['Box', 'Box001', 'Box002']);
  });

  it('rejects an explicit name that collides with an existing object', () => {
    const doc = new FreeCADDocument();
    doc.addBox({ name: 'MyBox', length: 1, width: 1, height: 1 });
    expect(() => doc.addBox({ name: 'MyBox', length: 2, width: 2, height: 2 })).toThrow(
      /already used/,
    );
  });

  it('produces a Document.xml referencing the box and a matching .brp file', () => {
    const doc = new FreeCADDocument({ label: 'Test Document' });
    const name = doc.addBox({ length: 10, width: 20, height: 30 });

    const files = doc.toFiles();
    expect(files.has('Document.xml')).toBe(true);
    expect(files.has(`${name}.Shape.brp`)).toBe(true);

    const xml = files.get('Document.xml')!;
    expect(xml).toContain('<Document SchemaVersion="4"');
    expect(xml).toContain(`<Object type="Part::Box" name="${name}" id="1" revision="0" />`);
    expect(xml).toContain(`<Part ElementMap="15.70200.5" file="${name}.Shape.brp"/>`);
    expect(xml).toContain('<Float value="10.0000000000000000"/>'); // Length
    expect(xml).toContain('<Float value="20.0000000000000000"/>'); // Width
    expect(xml).toContain('<Float value="30.0000000000000000"/>'); // Height

    expect(files.get(`${name}.Shape.brp`)).toBe(buildBoxBrep(10, 20, 30));
  });

  it('round-trips through a real zip archive without corrupting any entry', () => {
    const doc = new FreeCADDocument();
    doc.addBox({ length: 5, width: 6, height: 7 });
    const files = doc.toFiles();

    const archive = unzipSync(doc.toArchive());
    expect(Object.keys(archive).sort()).toEqual([...files.keys()].sort());
    for (const [path, expectedContent] of files) {
      expect(strFromU8(archive[path]!)).toBe(expectedContent);
    }
  });
});
