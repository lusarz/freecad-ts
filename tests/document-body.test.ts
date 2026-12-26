import { unzipSync, strFromU8 } from 'fflate';
import { describe, expect, it } from 'vitest';
import { FreeCADDocument } from '../src/document/document.js';
import { StandardPlane } from '../src/document/origin.js';
import { loopArea } from '../src/math/profile.js';
import { rotationFromAxisAngle } from '../src/math/quaternion.js';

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

  it('rejects a second pad that adds nothing (same footprint and height as the first)', () => {
    const doc = new FreeCADDocument();
    const body = doc.addBody();
    const sketch1 = body.newSketch('XY_Plane');
    sketch1.addRectangle(0, 0, 10, 10);
    body.pad(sketch1, { length: 5 });

    const sketch2 = body.newSketch('XY_Plane');
    sketch2.addRectangle(0, 0, 10, 10);
    expect(() => body.pad(sketch2, { length: 5 })).toThrow(/adds nothing/);
  });

  it('throws when padding a sketch that is not a closed loop', () => {
    const doc = new FreeCADDocument();
    const body = doc.addBody();
    const sketch = body.newSketch('XY_Plane');
    sketch.addLine({ x: 0, y: 0 }, { x: 10, y: 0 }); // open — doesn't close back to (0,0)
    expect(() => body.pad(sketch, { length: 5 })).toThrow(/not made of closed loops/);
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

/** The XML of one `<Object name="...">` block in Document.xml's ObjectData section. */
function objectXml(xml: string, name: string): string {
  const start = xml.indexOf(`<Object name="${name}">`);
  return xml.slice(start, xml.indexOf('</Object>', start));
}
function propertyXml(object: string, property: string): string {
  const start = object.indexOf(`<Property name="${property}"`);
  return start < 0 ? '' : object.slice(start, object.indexOf('</Property>', start));
}

describe('Body.pocket (pad, then pockets on the same Body)', () => {
  function plate() {
    const doc = new FreeCADDocument();
    const body = doc.addBody();
    const base = body.newSketch('XY_Plane');
    base.addRectangle(0, 0, 20, 10);
    const pad = body.pad(base, { length: 5 });
    return { doc, body, pad };
  }

  it('chains Pad -> Pocket -> Pocket: BaseFeature, Tip, Group order, only the Tip visible', () => {
    const { doc, body, pad } = plate();
    const top = body.newSketch('XY_Plane', { offset: 5 });
    top.addRectangle(2, 2, 4, 4);
    const recess = body.pocket(top, { length: 2 });
    const through = body.newSketch('XY_Plane', { offset: 5 });
    through.addRectangle(10, 2, 4, 4);
    const hole = body.pocket(through, { throughAll: true });

    const xml = doc.toFiles().get('Document.xml')!;
    const bodyXml = objectXml(xml, body.name);
    expect(propertyXml(bodyXml, 'Tip')).toContain(`<Link value="${hole}"/>`);
    expect(propertyXml(bodyXml, 'Group')).toMatch(
      new RegExp(['Sketch', pad, top.name, recess, through.name, hole].map((n) => `"${n}"`).join('[^]*')),
    );

    expect(propertyXml(objectXml(xml, recess), 'BaseFeature')).toContain(`<Link value="${pad}"/>`);
    expect(propertyXml(objectXml(xml, hole), 'BaseFeature')).toContain(`<Link value="${recess}"/>`);
    expect(propertyXml(objectXml(xml, recess), 'Type')).toMatch(
      /type="App::PropertyEnumeration"[^]*<Integer value="0"\/>/,
    );
    expect(propertyXml(objectXml(xml, recess), 'Length')).toContain('<Float value="2.');
    expect(propertyXml(objectXml(xml, hole), 'Type')).toContain('<Integer value="1"/>'); // ThroughAll
    expect(propertyXml(objectXml(xml, hole), 'Length')).toBe('');

    for (const [name, visible] of [
      [pad, false],
      [recess, false],
      [hole, true],
    ] as const) {
      expect(propertyXml(objectXml(xml, name), 'Visibility'), name).toContain(`<Bool value="${visible}"/>`);
    }
  });

  it('writes the sketch offset as AttachmentOffset and into the sketch Placement', () => {
    const { doc, body } = plate();
    const sketch = body.newSketch('XZ_Plane', { offset: 3 });
    sketch.addRectangle(0, 0, 1, 1);
    // XZ_Plane's normal is -Y (its rotation maps local +Z to global -Y).
    expect(sketch.placement.position.x).toBeCloseTo(0, 12);
    expect(sketch.placement.position.y).toBeCloseTo(-3, 12);
    expect(sketch.placement.position.z).toBeCloseTo(0, 12);
    const sketchXml = objectXml(doc.toFiles().get('Document.xml')!, sketch.name);
    expect(propertyXml(sketchXml, 'AttachmentOffset')).toContain('Pz="3.');
  });

  it('puts a sketch on top of a pad with an expression that follows the pad', () => {
    const { doc, body, pad } = plate();
    const boss = body.newSketch('XY_Plane', { onTopOf: pad }).addRectangle(2, 2, 4, 4);
    const bossPad = body.pad(boss, { length: 3 });
    const top = body.newSketch('XY_Plane', { onTopOf: bossPad }).addCircle({ x: 4, y: 4 }, 1);
    expect([boss.offset, top.offset]).toEqual([5, 8]);
    const xml = doc.toFiles().get('Document.xml')!;
    expect(propertyXml(objectXml(xml, top.name), 'AttachmentOffset')).toContain('Pz="8.');
    expect(propertyXml(objectXml(xml, top.name), 'ExpressionEngine')).toContain(
      `<Expression path=".AttachmentOffset.Base.z" expression="${boss.name}.AttachmentOffset.Base.z + ${bossPad}.Length"/>`,
    );
    expect(propertyXml(objectXml(xml, 'Sketch'), 'ExpressionEngine')).toBe('');
  });

  it('rejects onTopOf it cannot express', () => {
    const { doc, body, pad } = plate();
    expect(() => body.newSketch('XY_Plane', { onTopOf: pad, offset: 5 })).toThrow(/at most one of/);
    expect(() => body.newSketch('XZ_Plane', { onTopOf: pad })).toThrow(/that pad is on XY_Plane/);
    expect(() => body.newSketch('XY_Plane', { onTopOf: 'Sketch' })).toThrow(/has no pad "Sketch"/);
    expect(() => doc.addBody().newSketch('XY_Plane', { onTopOf: pad })).toThrow(/has no pad/);
    const boss = body.newSketch('XY_Plane', { offset: 5 }).addRectangle(2, 2, 4, 4);
    const odd = body.pad(boss, { length: 1, name: 'My pad' });
    expect(() => body.newSketch('XY_Plane', { onTopOf: odd })).toThrow(/only letters, digits and _/);
    // FreeCAD reads these as a unit and a constant, and would silently drop the expression.
    for (const name of ['mm', 'pi']) {
      const other = doc.addBody();
      const reserved = other.pad(other.newSketch('XY_Plane').addRectangle(0, 0, 4, 4), { length: 1, name });
      expect(() => other.newSketch('XY_Plane', { onTopOf: reserved })).toThrow(/not a unit or constant/);
    }
  });

  it("stores the Body's shape as the Tip's (the pocketed solid)", () => {
    const { doc, body } = plate();
    const top = body.newSketch('XY_Plane', { offset: 5 });
    top.addRectangle(2, 2, 4, 4).addRectangle(10, 2, 4, 4);
    const pocket = body.pocket(top, { length: 2 });
    const files = doc.toFiles();
    expect(files.get(`${body.name}.Shape.brp`)).toBe(files.get(`${pocket}.Shape.brp`));
    // A sketch with two loops is stored as a compound of two wires.
    expect(files.get(`${top.name}.Shape.brp`)).toMatch(/\nCo\n\n1100000\n\+\d+ 0 \+\d+ 0 \*/);
  });

  it('pads a sketch with inner loops as an outline with through-holes', () => {
    const doc = new FreeCADDocument();
    const body = doc.addBody();
    const sketch = body.newSketch('XY_Plane');
    sketch.addRectangle(0, 0, 20, 10).addRectangle(2, 2, 4, 4);
    const pad = body.pad(sketch, { length: 5 });
    // 8 side walls, top and bottom (each with 2 wires).
    expect(doc.toFiles().get(`${pad}.Shape.brp`)).toContain('Surfaces 10');
  });

  it('rejects pockets it cannot build, without changing the Body', () => {
    const { doc, body } = plate();
    const pocketWith = (plane: 'XY_Plane' | 'XZ_Plane', offset: number, x: number, w: number) => {
      const sketch = body.newSketch(plane, { offset });
      sketch.addRectangle(x, 2, w, 4);
      return sketch;
    };
    expect(() => body.pocket(pocketWith('XY_Plane', 3, 2, 4), { length: 1 })).toThrow(/enclosed void/);
    // Sideways (XZ: y = -offset, cutting towards +y): buried inside, or slicing the plate in two.
    const buried = body.newSketch('XZ_Plane', { offset: -3 });
    buried.addRectangle(2, 1, 1, 2);
    expect(() => body.pocket(buried, { length: 4 })).toThrow(/enclosed void/);
    const slice = body.newSketch('XZ_Plane', { offset: 1 });
    slice.addRectangle(8, -1, 2, 7);
    expect(() => body.pocket(slice, { throughAll: true })).toThrow(/separate pieces/);
    const crossing = body.newSketch('XY_Plane', { offset: 5 });
    crossing.addRectangle(2, 2, 4, 4).addRectangle(4, 4, 4, 4);
    expect(() => body.pocket(crossing, { length: 1 })).toThrow(/loops 0 and 1 touch or cross/);
    const ok = pocketWith('XY_Plane', 5, 2, 4);
    expect(() => body.pocket(ok, {})).toThrow(/exactly one of/);
    expect(() => body.pocket(ok, { length: 1, throughAll: true })).toThrow(/exactly one of/);
    expect(() => body.pocket(ok, { length: 0 })).toThrow(/must be positive/);
    body.pocket(ok, { length: 1 });
    // The same pocket again changes nothing.
    expect(() => body.pocket(pocketWith('XY_Plane', 5, 2, 4), { length: 1 })).toThrow(/misses the solid/);

    const other = doc.addBody().newSketch('XY_Plane', { offset: 5 });
    other.addRectangle(12, 2, 2, 2);
    expect(() => body.pocket(other, { length: 1 })).toThrow(/doesn't belong to Body/);
  });

  it('throws when pocketing before padding', () => {
    const body = new FreeCADDocument().addBody();
    const sketch = body.newSketch('XY_Plane');
    sketch.addRectangle(0, 0, 1, 1);
    expect(() => body.pocket(sketch, { length: 1 })).toThrow(/pad\(\) a sketch first/);
  });
});

describe('Sketch.addCircle (round holes, round pads)', () => {
  it('writes a Part::GeomCircle and a closed circle edge in the sketch shape', () => {
    const doc = new FreeCADDocument();
    const body = doc.addBody();
    const sketch = body.newSketch('XY_Plane');
    sketch.addRectangle(0, 0, 20, 10).addCircle({ x: 5, y: 5 }, 2);
    const pad = body.pad(sketch, { length: 5 });
    const files = doc.toFiles();
    const geometry = propertyXml(objectXml(files.get('Document.xml')!, sketch.name), 'Geometry');
    expect(geometry).toContain('<GeometryList count="5">');
    expect(geometry).toMatch(
      /<Geometry type="Part::GeomCircle" id="5"[^]*<Circle CenterX="5\.0+" CenterY="5\.0+" CenterZ="0\.0+" NormalX="0\.0+" NormalY="0\.0+" NormalZ="1\.0+" AngleXU="0\.0+" Radius="2\.0+"\/>/,
    );
    const sketchShape = files.get(`${sketch.name}.Shape.brp`)!;
    expect(sketchShape).toMatch(/\nCurves 5\n/);
    expect(sketchShape).toMatch(/\n2 5\.0+ 5\.0+ 0\.0+ 0\.0+ 0\.0+ 1\.0+ 1\.0+ 0\.0+ 0\.0+ 0\.0+ 1\.0+ 0\.0+ 2\.0+\n/);
    // The pad: 4 outer walls + 1 cylinder + top + bottom; the round hole's wall is a cylinder.
    const padShape = files.get(`${pad}.Shape.brp`)!;
    expect(padShape).toContain('Surfaces 7');
    expect(padShape.match(/^2 -?\d+\.\d{15}/gm)).toHaveLength(3); // 2 circle curves + 1 cylinder surface
  });

  it('pads a single circle into a cylinder and pockets a round hole into it', () => {
    const doc = new FreeCADDocument();
    const body = doc.addBody();
    const sketch = body.newSketch('XY_Plane');
    sketch.addCircle({ x: 0, y: 0 }, 4);
    body.pad(sketch, { length: 3 });
    const top = body.newSketch('XY_Plane', { offset: 3 });
    top.addCircle({ x: 0, y: 0 }, 1.5);
    expect(() => body.pocket(top, { throughAll: true })).not.toThrow();
  });

  it('rejects a circle inside an unfinished line loop, and non-positive radii', () => {
    const body = new FreeCADDocument().addBody();
    const sketch = body.newSketch('XY_Plane');
    sketch.addLine({ x: 0, y: 0 }, { x: 10, y: 0 }).addCircle({ x: 5, y: 5 }, 1);
    expect(() => sketch.getLoops()).toThrow(/not made of closed loops/);
    expect(() => sketch.addCircle({ x: 0, y: 0 }, 0)).toThrow(/must be positive/);
    expect(() => sketch.addCircle({ x: 0, y: 0 }, -1)).toThrow(/must be positive/);
  });

  it('rejects round pockets tangent to the outline or to each other', () => {
    const doc = new FreeCADDocument();
    const body = doc.addBody();
    const base = body.newSketch('XY_Plane');
    base.addRectangle(0, 0, 20, 10);
    body.pad(base, { length: 5 });
    const tangent = body.newSketch('XY_Plane', { offset: 5 });
    tangent.addCircle({ x: 3, y: 5 }, 3);
    expect(() => body.pocket(tangent, { length: 1 })).toThrow(/tangentially/);
    const two = body.newSketch('XY_Plane', { offset: 5 });
    two.addCircle({ x: 6, y: 5 }, 2).addCircle({ x: 10, y: 5 }, 2);
    expect(() => body.pocket(two, { length: 1 })).toThrow(/touch or cross/);
    const one = body.newSketch('XY_Plane', { offset: 5 });
    one.addCircle({ x: 6, y: 5 }, 2);
    body.pocket(one, { length: 1 });
    const other = body.newSketch('XY_Plane', { offset: 5 });
    other.addCircle({ x: 10, y: 5 }, 2);
    expect(() => body.pocket(other, { length: 1 })).toThrow(/tangentially/);
  });
});

describe('nested pockets', () => {
  it('accepts a seat with an axle hole through its floor, in either order, and rejects voids', () => {
    for (const seatFirst of [true, false]) {
      const body = new FreeCADDocument().addBody();
      const base = body.newSketch('XY_Plane');
      base.addRectangle(0, 0, 30, 20);
      body.pad(base, { length: 8 });
      const seat = body.newSketch('XY_Plane', { offset: 8 });
      seat.addCircle({ x: 8, y: 10 }, 5);
      const axle = body.newSketch('XY_Plane', { offset: 8 });
      axle.addCircle({ x: 8, y: 10 }, 1.5);
      const steps = [() => body.pocket(seat, { length: 4 }), () => body.pocket(axle, { throughAll: true })];
      for (const step of seatFirst ? steps : steps.reverse()) expect(step).not.toThrow();
    }

    const body = new FreeCADDocument().addBody();
    const base = body.newSketch('XY_Plane');
    base.addRectangle(0, 0, 30, 20);
    body.pad(base, { length: 8 });
    const seat = body.newSketch('XY_Plane', { offset: 8 });
    seat.addCircle({ x: 8, y: 10 }, 5);
    body.pocket(seat, { length: 4 });
    const buried = body.newSketch('XY_Plane', { offset: 3 }); // cuts z 1..3 under the seat floor
    buried.addCircle({ x: 8, y: 10 }, 1.5);
    expect(() => body.pocket(buried, { length: 2 })).toThrow(/enclosed void/);
  });
});

describe('Body placement', () => {
  const placement = {
    position: { x: 100, y: 50, z: 10 },
    rotation: rotationFromAxisAngle({ x: 0, y: 0, z: 1 }, 90),
  };

  it('rotationFromAxisAngle matches what FreeCAD writes for Rotation(Z, 90)', () => {
    const q = placement.rotation;
    expect(q.x).toBeCloseTo(0, 15);
    expect(q.y).toBeCloseTo(0, 15);
    expect(q.z).toBeCloseTo(0.7071067811865475, 15);
    expect(q.w).toBeCloseTo(0.7071067811865476, 15);
  });

  it("writes the Body's Placement and its Shape's root location; everything inside stays local", () => {
    const doc = new FreeCADDocument();
    const body = doc.addBody({ placement });
    const sketch = body.newSketch('XY_Plane');
    sketch.addRectangle(0, 0, 20, 10);
    const pad = body.pad(sketch, { length: 5 });
    const files = doc.toFiles();
    const xml = files.get('Document.xml')!;

    expect(propertyXml(objectXml(xml, body.name), 'Placement')).toContain(
      'Px="100.0000000000000000" Py="50.0000000000000000" Pz="10.0000000000000000"',
    );
    for (const name of [sketch.name, pad]) {
      expect(propertyXml(objectXml(xml, name), 'Placement'), name).toContain(
        'Px="0.0000000000000000" Py="0.0000000000000000" Pz="0.0000000000000000"',
      );
    }
    // Same rows as the real FreeCAD 1.1.4 Body.Shape.brp for this placement.
    expect(files.get(`${body.name}.Shape.brp`)).toContain(
      'Locations 1\n1\n' +
        '0.000000000000000 -1.000000000000000 0.000000000000000 100.000000000000000 \n' +
        '1.000000000000000 0.000000000000000 0.000000000000000 50.000000000000000 \n' +
        '0.000000000000000 0.000000000000000 1.000000000000000 10.000000000000000 \n',
    );
    // The feature's shape is local, and the Body's is that shape plus the location.
    const padBrep = files.get(`${pad}.Shape.brp`)!;
    expect(padBrep).toContain(
      'Locations 1\n1\n1.000000000000000 0.000000000000000 0.000000000000000 0.000000000000000 \n',
    );
    const afterLocations = (s: string) => s.slice(s.indexOf('Curve2ds'));
    expect(afterLocations(files.get(`${body.name}.Shape.brp`)!)).toBe(afterLocations(padBrep));
  });

  it('rejects a non-unit rotation', () => {
    expect(() =>
      new FreeCADDocument().addBody({
        placement: { position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 1, w: 1 } },
      }),
    ).toThrow(/unit quaternion/);
  });
});

describe('later pads (bosses)', () => {
  it('chains Pad -> Pad -> Pocket with BaseFeature links; ring sketches and bosses on other planes', () => {
    const doc = new FreeCADDocument();
    const body = doc.addBody();
    const base = body.newSketch('XY_Plane');
    base.addRectangle(0, 0, 30, 20);
    const plate = body.pad(base, { length: 3 });
    const top = body.newSketch('XY_Plane', { offset: 3 });
    top.addCircle({ x: 10, y: 10 }, 4);
    const boss = body.pad(top, { length: 5 });
    const bore = body.newSketch('XY_Plane', { offset: 8 });
    bore.addCircle({ x: 10, y: 10 }, 1.5);
    const hole = body.pocket(bore, { throughAll: true });

    const xml = doc.toFiles().get('Document.xml')!;
    expect(propertyXml(objectXml(xml, plate), 'BaseFeature')).toContain('<Link value=""/>');
    expect(propertyXml(objectXml(xml, boss), 'BaseFeature')).toContain(`<Link value="${plate}"/>`);
    expect(propertyXml(objectXml(xml, hole), 'BaseFeature')).toContain(`<Link value="${boss}"/>`);
    expect(propertyXml(objectXml(xml, body.name), 'Tip')).toContain(`<Link value="${hole}"/>`);

    const ring = body.newSketch('XY_Plane', { offset: 3 });
    ring.addCircle({ x: 22, y: 10 }, 4).addCircle({ x: 22, y: 10 }, 2);
    expect(() => body.pad(ring, { length: 2 })).not.toThrow();
    // XZ: a peg sticking out of the front face (y = 0) towards -y.
    const elsewhere = body.newSketch('XZ_Plane');
    elsewhere.addCircle({ x: 5, y: 1.5 }, 1);
    expect(() => body.pad(elsewhere, { length: 2 })).not.toThrow();
    const floating = body.newSketch('XY_Plane', { offset: 10 });
    floating.addCircle({ x: 22, y: 10 }, 2);
    expect(() => body.pad(floating, { length: 2 })).toThrow(/float off the solid/);
  });
});

describe('arcs in sketches', () => {
  it('writes arcs as counter-clockwise Part::GeomArcOfCircle, clockwise ones with ends swapped', () => {
    const doc = new FreeCADDocument();
    const body = doc.addBody();
    const sketch = body.newSketch('XY_Plane');
    sketch.addRoundedRectangle(0, 0, 30, 20, 3);
    body.pad(sketch, { length: 5 });
    const cut = body.newSketch('XY_Plane', { offset: 5 });
    // A D-shape drawn clockwise: line down the flat side, then a clockwise arc back up.
    cut.addLine({ x: 10, y: 14 }, { x: 10, y: 6 }).addArc({ x: 10, y: 10 }, 4, -90, -270);
    body.pocket(cut, { length: 2 });

    const xml = doc.toFiles().get('Document.xml')!;
    const geometry = propertyXml(objectXml(xml, sketch.name), 'Geometry');
    expect(geometry.match(/Part::GeomArcOfCircle/g)).toHaveLength(4);
    expect(geometry).toContain(
      'Radius="3.0000000000000000" StartAngle="-1.5707963267948966" EndAngle="0.0000000000000000"',
    );
    // Clockwise -90 -> -270 is stored counter-clockwise as -270 -> -90.
    expect(propertyXml(objectXml(xml, cut.name), 'Geometry')).toContain(
      'StartAngle="-4.7123889803846897" EndAngle="-1.5707963267948966"',
    );
  });

  it('addSlot draws a closed stadium at any angle', () => {
    const body = new FreeCADDocument().addBody();
    const sketch = body.newSketch('XY_Plane');
    sketch.addSlot({ x: 0, y: 0 }, { x: 6, y: 8 }, 2);
    const [loop] = sketch.getLoops();
    expect(loop!.kind).toBe('path');
    expect(loopArea(loop!)).toBeCloseTo(2 * 2 * 10 + Math.PI * 4, 9);
  });

  it('rejects arcs that do not chain, bad sweeps and bad rounded rectangles', () => {
    const body = new FreeCADDocument().addBody();
    const sketch = body.newSketch('XY_Plane');
    sketch.addLine({ x: 0, y: 0 }, { x: 4, y: 0 }).addArc({ x: 0, y: 0 }, 4, 90, 180);
    expect(() => sketch.getLoops()).toThrow(/not made of closed loops/);
    expect(() => sketch.addArc({ x: 0, y: 0 }, 1, 0, 360)).toThrow(/less than 360/);
    expect(() => sketch.addArc({ x: 0, y: 0 }, 1, 10, 10)).toThrow(/more than 0/);
    expect(() => sketch.addRoundedRectangle(0, 0, 4, 10, 2)).toThrow(/under half/);
  });
});
