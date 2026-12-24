import { unzipSync, strFromU8 } from 'fflate';
import { describe, expect, it } from 'vitest';
import { FreeCADDocument } from '../src/document/document.js';
import { rotationFromAxisAngle } from '../src/math/quaternion.js';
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
    expect(() => doc.addBox({ name: 'MyBox', length: 2, width: 2, height: 2 })).toThrow(/already used/);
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

  it("writes each object's visibility to GuiDocument.xml: Body and Tip shown, earlier features hidden", () => {
    const doc = new FreeCADDocument();
    doc.addBox({ name: 'A&B', length: 1, width: 1, height: 1 });
    const body = doc.addBody();
    body.pad(body.newSketch('XY_Plane').addRectangle(0, 0, 10, 10), { length: 2 });
    body.pad(body.newSketch('XY_Plane', { offset: 2 }).addRectangle(2, 2, 4, 4), { length: 2 });

    const xml = doc.toFiles().get('GuiDocument.xml')!;
    const visibility = new Map(
      [...xml.matchAll(/<ViewProvider name="([^"]+)"[\s\S]*?<Bool value="(\w+)"/g)].map((m) => [m[1]!, m[2]!]),
    );
    expect(Object.fromEntries(visibility)).toMatchObject({
      'A&amp;B': 'true',
      Body: 'true',
      Origin: 'false',
      Sketch: 'false',
      Pad: 'false',
      Pad001: 'true',
    });
    expect(xml).toContain(`<ViewProviderData Count="${visibility.size}">`);
  });

  it('puts GuiDocument.xml last in the archive: the FreeCAD GUI loses any shape file after it', () => {
    const doc = new FreeCADDocument();
    doc.addBox({ length: 1, width: 1, height: 1 });
    expect(Object.keys(unzipSync(doc.toArchive()))).toEqual(['Document.xml', 'Box.Shape.brp', 'GuiDocument.xml']);
  });

  describe('starting camera', () => {
    const camera = (doc: FreeCADDocument) => {
      const settings = /<Camera settings="([^"]+)"/.exec(doc.toFiles().get('GuiDocument.xml')!)?.[1];
      if (settings === undefined) return undefined;
      const numbers = (name: string) =>
        new RegExp(`${name}((?: [-+.e\\d]+)+)`).exec(settings)![1]!.trim().split(' ').map(Number);
      const [x, y, z] = numbers('position') as [number, number, number];
      const height = numbers('height')[0]!;
      // The camera is one height from the centre of what it shows, towards (1, -1, 1)
      const d = height / Math.sqrt(3);
      return { height, centre: [x - d, y + d, z - d] };
    };

    it('is left out when there is nothing to show', () => {
      const doc = new FreeCADDocument();
      doc.addBody();
      expect(camera(doc)).toBeUndefined();
    });

    it('frames every Box and Body, wherever they are placed', () => {
      const doc = new FreeCADDocument();
      doc.addBox({ length: 10, width: 10, height: 10 });
      // Turned 90 degrees about Z, the 20 x 6 pad spans x 94..100, y 0..20
      const body = doc.addBody({
        placement: { position: { x: 100, y: 0, z: 0 }, rotation: rotationFromAxisAngle({ x: 0, y: 0, z: 1 }, 90) },
      });
      body.pad(body.newSketch('XY_Plane').addRectangle(0, 0, 20, 6), { length: 4 });
      const { height, centre } = camera(doc)!;
      expect(height).toBeCloseTo(Math.hypot(100, 20, 10), 9);
      [50, 10, 5].forEach((value, i) => expect(centre[i]).toBeCloseTo(value, 9));
    });

    it('includes how far arcs bulge past their end points, in either direction', () => {
      for (const [from, to] of [
        [-90, 90],
        [90, -90],
      ] as const) {
        const doc = new FreeCADDocument();
        const body = doc.addBody();
        const half = body.newSketch('XY_Plane'); // a half disc reaching x = 5
        half
          .addArc({ x: 0, y: 0 }, 5, from, to)
          .addLine({ x: 0, y: -Math.sign(from) * 5 }, { x: 0, y: Math.sign(from) * 5 });
        body.pad(half, { length: 2 });
        const { height, centre } = camera(doc)!;
        expect(height).toBeCloseTo(Math.hypot(5, 10, 2), 9);
        [2.5, 0, 1].forEach((value, i) => expect(centre[i]).toBeCloseTo(value, 9));
      }
    });
  });
});
