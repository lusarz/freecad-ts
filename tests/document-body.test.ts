import { unzipSync, strFromU8 } from 'fflate';
import { describe, expect, it } from 'vitest';
import { FreeCADDocument } from '../src/document/document.js';
import { StandardPlane } from '../src/document/origin.js';

describe('FreeCADDocument + Body/Sketch/Pad (sketch-then-pad workflow)', () => {
  it('builds a Body with its Origin/planes, a rectangular sketch, and a pad', () => {
    const doc = new FreeCADDocument({ label: 'Bracket' });
    const body = doc.addBody();
    const sketch = body.newSketch('XY_Plane');
    sketch.addRectangle(0, 0, 40, 20);
    const padName = body.pad(sketch, { length: 10 });

    const files = doc.toFiles();
    const xml = files.get('Document.xml')!;

    // The object graph includes the Body, its auto-created Origin + 6 datum objects, the
    // sketch, and the pad.
    for (const type of [
      'PartDesign::Body',
      'App::Origin',
      'App::Line',
      'App::Plane',
      'Sketcher::SketchObject',
      'PartDesign::Pad',
    ]) {
      expect(xml).toContain(`type="${type}"`);
    }

    // Body wiring: Group lists the sketch then the pad, Tip points at the pad.
    expect(xml).toContain(`<Link value="${sketch.name}"/>`);
    expect(xml).toContain(`<Link value="${padName}"/>`);
    const bodyObjectXml = xml.slice(xml.indexOf(`<Object name="${body.name}">`));
    expect(bodyObjectXml).toContain(`<Link value="${padName}"/>`); // Tip

    // Constraints: closing-loop coincidents (4) + origin anchor (1) + H/V (4) + DistanceX/DistanceY (2) = 11.
    expect(xml).toMatch(/<ConstraintList count="11">/);
    // Geometry: 4 line segments.
    expect(xml).toMatch(/<GeometryList count="4">/);

    // The pad's solid is a rectangular prism: 7*4+6 = 34 TShapes (see prism.ts).
    expect(files.get(`${padName}.Shape.brp`)).toContain('TShapes 34');

    // The whole thing round-trips through a real zip.
    const archive = unzipSync(doc.toArchive());
    for (const [path, content] of files) {
      expect(strFromU8(archive[path]!)).toBe(content);
    }
  });

  it('extrudes correctly for a sketch on a rotated plane (XZ_Plane, via StandardPlane.XZ)', () => {
    const doc = new FreeCADDocument();
    const body = doc.addBody();
    const sketch = body.newSketch(StandardPlane.XZ);
    sketch.addRectangle(0, 0, 5, 3);
    const padName = body.pad(sketch, { length: 2 });

    const brep = doc.toFiles().get(`${padName}.Shape.brp`)!;
    const coordinateLines = brep
      .split('\n')
      .filter((line) => /^-?\d+\.\d+ -?\d+\.\d+ -?\d+\.\d+$/.test(line.trim()))
      .map((line) => line.trim().split(' ').map(Number));

    // XZ_Plane maps local (x,y,0) -> global (x,0,y) (90 deg about X — see docs/geometry-and-brep.md
    // / quaternion.test.ts), and local +Z (the pad direction) -> global -Y. So the sketch-local
    // rectangle [0,5]x[0,3] padded by 2 should land at global x in [0,5], z in [0,3], y in [-2,0].
    const xs = coordinateLines.map((p) => p[0]!);
    const ys = coordinateLines.map((p) => p[1]!);
    const zs = coordinateLines.map((p) => p[2]!);
    expect(Math.min(...xs)).toBeCloseTo(0, 9);
    expect(Math.max(...xs)).toBeCloseTo(5, 9);
    expect(Math.min(...ys)).toBeCloseTo(-2, 9);
    expect(Math.max(...ys)).toBeCloseTo(0, 9);
    expect(Math.min(...zs)).toBeCloseTo(0, 9);
    expect(Math.max(...zs)).toBeCloseTo(3, 9);
  });

  it('throws when padding the same Body twice', () => {
    const doc = new FreeCADDocument();
    const body = doc.addBody();
    const sketch1 = body.newSketch('XY_Plane');
    sketch1.addRectangle(0, 0, 10, 10);
    body.pad(sketch1, { length: 5 });

    const sketch2 = body.newSketch('XY_Plane');
    sketch2.addRectangle(0, 0, 10, 10);
    expect(() => body.pad(sketch2, { length: 5 })).toThrow(/already has a Pad/);
  });

  it('throws when padding a sketch that is not a closed loop', () => {
    const doc = new FreeCADDocument();
    const body = doc.addBody();
    const sketch = body.newSketch('XY_Plane');
    sketch.addLine({ x: 0, y: 0 }, { x: 10, y: 0 }); // open — doesn't close back to (0,0)
    expect(() => body.pad(sketch, { length: 5 })).toThrow(/not a single closed loop/);
  });

  it("auto-suffixes a second Body's Origin and datum planes to avoid name collisions", () => {
    const doc = new FreeCADDocument();
    doc.addBody();
    doc.addBody();
    const xml = doc.toFiles().get('Document.xml')!;
    expect(xml).toContain('name="Origin001"');
    expect(xml).toContain('name="XY_Plane001"');
  });

  it('StandardPlane.XY/XZ/YZ are just the plain plane-name strings', () => {
    expect(StandardPlane.XY).toBe('XY_Plane');
    expect(StandardPlane.XZ).toBe('XZ_Plane');
    expect(StandardPlane.YZ).toBe('YZ_Plane');

    // Interchangeable with the bare string at a call site.
    const doc = new FreeCADDocument();
    const body = doc.addBody();
    const sketch = body.newSketch(StandardPlane.YZ);
    sketch.addRectangle(0, 0, 1, 1);
    expect(sketch.placement).toEqual(body.newSketch('YZ_Plane').placement);
  });
});
