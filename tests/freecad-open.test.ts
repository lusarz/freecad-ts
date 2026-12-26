import { execFileSync } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { FreeCADDocument } from '../src/document/document.js';
import { rotationFromAxisAngle } from '../src/math/quaternion.js';
import { saveFCStd } from '../src/save.js';
import { build as playgroundPart } from '../playground/src/part.js';
import { EXAMPLES } from './examples.js';

/**
 * Opens a library-written file in a real FreeCAD (`freecadcmd`) — the check the rest of the
 * suite can't do. Skipped when `freecadcmd` isn't on PATH (e.g. CI). Set FREECADCMD to use a
 * different binary. First run against FreeCAD 1.1.4 found two bugs no other test caught: a
 * missing `<StringHasher2>` (FreeCAD loaded no objects) and wrong sub-shape references in the
 * prism/wire BRep writers (OCCT: `NCollection_IndexedMap::FindKey`). A later GUI open found shape
 * objects loading as `Touched` (recompute prompt) from an empty `ElementMap` version.
 */
const FREECADCMD = process.env.FREECADCMD ?? 'freecadcmd';
const hasFreecad = (() => {
  try {
    execFileSync(FREECADCMD, ['--version'], { stdio: 'ignore', timeout: 60_000 });
    return true;
  } catch {
    return false;
  }
})();

// Prints one JSON line per object with a shape: as loaded from the file, then after FreeCAD
// recomputes the whole document (rebuilding each Pad/Pocket from its sketch).
const PROBE = `
import FreeCAD, json, sys
doc = FreeCAD.openDocument(sys.argv[-1])
def info(o):
    s = o.Shape
    return {"null": s.isNull(), "valid": (not s.isNull()) and s.isValid(), "volume": 0 if s.isNull() else s.Volume,
            "solids": 0 if s.isNull() else len(s.Solids), "type": None if s.isNull() else s.ShapeType,
            "bbox": None if s.isNull() else [s.BoundBox.XMin, s.BoundBox.YMin, s.BoundBox.ZMin,
                                             s.BoundBox.XMax, s.BoundBox.YMax, s.BoundBox.ZMax]}
loaded = {o.Name: dict(info(o), typeId=o.TypeId) for o in doc.Objects if hasattr(o, "Shape")}
stored = {o.Name: o.Shape.copy() for o in doc.Objects if hasattr(o, "Shape")}
# Before recompute: "Touched" here is what makes the GUI ask to recompute on open
touched = [o.Name for o in doc.Objects if "Touched" in o.State]
# Nothing is Touched in a good file, so recompute() alone would rebuild nothing: force it
for o in doc.Objects:
    o.touch()
rebuilt = doc.recompute()
# A failed rebuild keeps the old shape, which would make "rebuilt = stored" pass vacuously
failed = {o.Name: o.State for o in doc.Objects if o.State != ["Up-to-date"]}
for o in doc.Objects:
    if o.Name in loaded:
        loaded[o.Name]["recomputed"] = info(o)
        a, b = stored[o.Name], o.Shape
        if a.Solids and b.Solids:
            # Stored vs rebuilt solid: volume of their symmetric difference (0 when identical)
            loaded[o.Name]["recomputed"]["difference"] = a.cut(b).Volume + b.cut(a).Volume
    if o.TypeId == "Sketcher::SketchObject":
        # solve(): 0 = solved; negative = conflicting/redundant/failed (FreeCAD only prints those)
        loaded[o.Name]["solve"] = o.solve()
        loaded[o.Name]["constraints"] = [c.Type for c in o.Constraints]
print("RESULT " + json.dumps({"count": len(doc.Objects), "touched": touched, "rebuilt": rebuilt, "failed": failed, "objects": loaded}), flush=True)
`;

// Sets the first Pad's length to 5, recomputes, and prints each object's state, volume and offset.
const EDIT_PROBE = `
import FreeCAD, json, sys
doc = FreeCAD.openDocument(sys.argv[-1])
touched = [o.Name for o in doc.Objects if "Touched" in o.State]
doc.getObject("Pad").Length = 5
doc.recompute()
print("RESULT " + json.dumps({
    "touched": touched,
    "failed": {o.Name: o.State for o in doc.Objects if o.State != ["Up-to-date"]},
    "volumes": {o.Name: o.Shape.Volume for o in doc.Objects if o.TypeId.startswith("PartDesign::")},
    "offsets": {o.Name: o.AttachmentOffset.Base.z for o in doc.Objects if o.TypeId == "Sketcher::SketchObject"},
}), flush=True)
`;

interface EditProbe {
  touched: string[];
  failed: Record<string, string[]>;
  volumes: Record<string, number>;
  offsets: Record<string, number>;
}

interface ShapeInfo {
  difference?: number;
  null: boolean;
  valid: boolean;
  volume: number;
  solids: number;
  type: string | null;
  bbox: number[] | null;
}
interface Probe {
  count: number;
  touched: string[];
  rebuilt: number;
  failed: Record<string, string[]>;
  objects: Record<
    string,
    ShapeInfo & { typeId: string; recomputed: ShapeInfo; solve?: number; constraints?: string[] }
  >;
}

describe.skipIf(!hasFreecad)('real FreeCAD opens library-written files', () => {
  let dir: string | undefined;
  afterAll(async () => {
    if (dir) await rm(dir, { recursive: true });
  });

  async function runInFreecad(doc: FreeCADDocument, probe: string): Promise<unknown> {
    dir ??= await mkdtemp(join(tmpdir(), 'freecad-ts-open-'));
    const file = join(dir, `doc-${Math.random().toString(36).slice(2)}.FCStd`);
    const script = join(dir, 'probe.py');
    await saveFCStd(doc, file);
    await writeFile(script, probe);
    const out = execFileSync(FREECADCMD, [script, file], { encoding: 'utf8', timeout: 120_000 });
    const line = out.split('\n').find((l) => l.startsWith('RESULT '));
    if (!line) throw new Error(`No RESULT from FreeCAD:\n${out}`);
    return JSON.parse(line.slice('RESULT '.length));
  }

  const openInFreecad = async (doc: FreeCADDocument): Promise<Probe> => (await runInFreecad(doc, PROBE)) as Probe;

  it('loads a box, a concave pad on XY and a pad on XZ with valid stored shapes', async () => {
    const doc = new FreeCADDocument({ label: 'Open test' });
    doc.addBox({ length: 10, width: 20, height: 30 });

    const u = doc.addBody();
    const uSketch = u.newSketch('XY_Plane');
    const pts = [
      [0, 0],
      [2, 0],
      [2, 8],
      [10, 8],
      [10, 0],
      [12, 0],
      [12, 10],
      [0, 10],
    ] as const;
    pts.forEach(([x, y], i) => {
      const [nx, ny] = pts[(i + 1) % pts.length]!;
      uSketch.addLine({ x, y }, { x: nx, y: ny });
    });
    u.pad(uSketch, { length: 5 });

    const r = doc.addBody();
    const rSketch = r.newSketch('XZ_Plane');
    rSketch.addRectangle(0, 0, 4, 6);
    r.pad(rSketch, { length: 3 });

    const result = await openInFreecad(doc);
    const shape = (name: string) => result.objects[name]!;
    expect(result.count).toBeGreaterThan(0);
    // An outdated shape ElementMap version marks objects Touched on load, and the GUI then asks
    // to "recompute for migration purposes" (see ELEMENT_MAP_VERSION in src/xml/property.ts).
    expect(result.touched).toEqual([]);
    expect(result.failed).toEqual({});

    const uArea = 12 * 10 - 8 * 8;
    for (const [name, volume] of [
      ['Box', 6000],
      ['Pad', uArea * 5],
      ['Pad001', 4 * 6 * 3],
    ] as const) {
      expect(shape(name), name).toMatchObject({
        null: false,
        valid: true,
        solids: 1,
        type: 'Solid',
      });
      expect(shape(name).volume, name).toBeCloseTo(volume, 6);
      expect(shape(name).recomputed.volume, `${name} recomputed`).toBeCloseTo(volume, 6);
    }
    for (const name of ['Sketch', 'Sketch001']) {
      expect(shape(name), name).toMatchObject({ null: false, valid: true, type: 'Wire', solve: 0 });
    }
    // addRectangle's constraints must read back as written, and solve without conflicts (the
    // height used to be written as DistanceX, which conflicts with its edge's Vertical).
    expect(shape('Sketch001').constraints).toEqual([
      ...Array<string>(5).fill('Coincident'),
      'Horizontal',
      'Horizontal',
      'Vertical',
      'Vertical',
      'DistanceX',
      'DistanceY',
    ]);
  }, 180_000);

  it('loads Pad -> Pocket chains whose stored solids match what FreeCAD rebuilds', async () => {
    const doc = new FreeCADDocument({ label: 'Pocket test' });
    const poly = (sketch: ReturnType<typeof body.newSketch>, pts: readonly (readonly [number, number])[]) =>
      pts.forEach(([x, y], i) => {
        const [nx, ny] = pts[(i + 1) % pts.length]!;
        sketch.addLine({ x, y }, { x: nx, y: ny });
      });

    // XY: 30x20x6 plate with a through-hole from the pad sketch's inner loop...
    const body = doc.addBody();
    const base = body.newSketch('XY_Plane');
    base.addRectangle(0, 0, 30, 20).addRectangle(2, 2, 4, 4);
    body.pad(base, { length: 6 });
    // ...two 6x6 recesses 3 deep from the top, one loop drawn clockwise...
    const top = body.newSketch('XY_Plane', { offset: 6 });
    top.addRectangle(10, 4, 6, 6);
    poly(top, [
      [20, 4],
      [20, 10],
      [26, 10],
      [26, 4],
    ]);
    body.pocket(top, { length: 3 });
    // ...a pocket sketched inside the solid (z = 2) cutting down past the bottom: a bottom recess...
    const inside = body.newSketch('XY_Plane', { offset: 2 });
    inside.addRectangle(2, 12, 6, 5);
    body.pocket(inside, { length: 10 });
    // ...and a through-all hole from the top.
    const through = body.newSketch('XY_Plane', { offset: 6 });
    through.addRectangle(20, 13, 5, 4);
    body.pocket(through, { throughAll: true });

    // XZ (rotated frame): 10x8x4 block with a 3x3 recess 1.5 deep from its far face.
    const side = doc.addBody();
    const sideBase = side.newSketch('XZ_Plane');
    sideBase.addRectangle(0, 0, 10, 8);
    side.pad(sideBase, { length: 4 });
    const sideTop = side.newSketch('XZ_Plane', { offset: 4 });
    sideTop.addRectangle(2, 2, 3, 3);
    side.pocket(sideTop, { length: 1.5 });

    const result = await openInFreecad(doc);
    expect(result.touched).toEqual([]);
    expect(result.failed).toEqual({});
    // At least the 6 sketches and 6 features were rebuilt (datum objects may not count).
    expect(result.rebuilt).toBeGreaterThanOrEqual(12);
    const expected = [
      ['Pad', 3600 - 16 * 6],
      ['Pocket', 3600 - 16 * 6 - 2 * 36 * 3],
      ['Pocket001', 3600 - 16 * 6 - 2 * 36 * 3 - 30 * 2],
      ['Pocket002', 3600 - 16 * 6 - 2 * 36 * 3 - 30 * 2 - 20 * 6],
      ['Body', 3600 - 16 * 6 - 2 * 36 * 3 - 30 * 2 - 20 * 6],
      ['Pad001', 320],
      ['Pocket003', 320 - 9 * 1.5],
      ['Body001', 320 - 9 * 1.5],
    ] as const;
    for (const [name, volume] of expected) {
      const shape = result.objects[name]!;
      expect(shape, name).toMatchObject({ null: false, valid: true, solids: 1, type: 'Solid' });
      expect(shape.volume, name).toBeCloseTo(volume, 6);
      expect(shape.recomputed.volume, `${name} recomputed`).toBeCloseTo(volume, 6);
    }
    for (const name of ['Sketch', 'Sketch001', 'Sketch002', 'Sketch003', 'Sketch004', 'Sketch005']) {
      expect(result.objects[name], name).toMatchObject({ null: false, valid: true, solve: 0 });
    }
  }, 180_000);

  it('loads round holes, round pockets and round pads that match what FreeCAD rebuilds', async () => {
    const doc = new FreeCADDocument({ label: 'Circle test' });
    const PI = Math.PI;

    // XY: 30x20x6 plate with a round through-hole in the pad sketch...
    const plate = doc.addBody();
    const base = plate.newSketch('XY_Plane');
    base.addRectangle(0, 0, 30, 20).addCircle({ x: 5, y: 5 }, 2);
    plate.pad(base, { length: 6 });
    // ...a round blind pocket (bearing-seat style) and a square one from the top...
    const top = plate.newSketch('XY_Plane', { offset: 6 });
    top.addCircle({ x: 15, y: 10 }, 5).addRectangle(24, 2, 4, 4);
    plate.pocket(top, { length: 2 });
    // ...a round through-all hole...
    const through = plate.newSketch('XY_Plane', { offset: 6 });
    through.addCircle({ x: 5, y: 15 }, 1.5);
    plate.pocket(through, { throughAll: true });
    // ...and a round recess from the bottom.
    const under = plate.newSketch('XY_Plane', { offset: 1 });
    under.addCircle({ x: 26, y: 15 }, 2.5);
    plate.pocket(under, { length: 5 });

    // XZ: a tube (round pad, round through pocket).
    const tube = doc.addBody();
    const tubeBase = tube.newSketch('XZ_Plane');
    tubeBase.addCircle({ x: 0, y: 0 }, 4);
    tube.pad(tubeBase, { length: 10 });
    const bore = tube.newSketch('XZ_Plane', { offset: 10 });
    bore.addCircle({ x: 0, y: 0 }, 1.5);
    tube.pocket(bore, { throughAll: true });

    // YZ: a round pad with a square blind pocket.
    const puck = doc.addBody();
    const puckBase = puck.newSketch('YZ_Plane');
    puckBase.addCircle({ x: 1, y: 2 }, 5);
    puck.pad(puckBase, { length: 4 });
    const slot = puck.newSketch('YZ_Plane', { offset: 4 });
    slot.addRectangle(-1, 0, 4, 4);
    puck.pocket(slot, { length: 1 });

    const result = await openInFreecad(doc);
    expect(result.touched).toEqual([]);
    expect(result.failed).toEqual({});
    const platePad = 3600 - 4 * PI * 6;
    const seat = platePad - 25 * PI * 2 - 16 * 2;
    const expected = [
      ['Pad', platePad],
      ['Pocket', seat],
      ['Pocket001', seat - 2.25 * PI * 6],
      ['Pocket002', seat - 2.25 * PI * 6 - 6.25 * PI * 1],
      ['Body', seat - 2.25 * PI * 6 - 6.25 * PI * 1],
      ['Pad001', 16 * PI * 10],
      ['Pocket003', (16 - 2.25) * PI * 10],
      ['Pad002', 25 * PI * 4],
      ['Pocket004', 25 * PI * 4 - 16],
    ] as const;
    for (const [name, volume] of expected) {
      const shape = result.objects[name]!;
      expect(shape, name).toMatchObject({ null: false, valid: true, solids: 1, type: 'Solid' });
      expect(shape.volume, name).toBeCloseTo(volume, 6);
      expect(shape.recomputed.volume, `${name} recomputed`).toBeCloseTo(volume, 6);
    }
    for (const name of [
      'Sketch',
      'Sketch001',
      'Sketch002',
      'Sketch003',
      'Sketch004',
      'Sketch005',
      'Sketch006',
      'Sketch007',
    ]) {
      expect(result.objects[name], name).toMatchObject({ null: false, valid: true, solve: 0 });
    }
  }, 180_000);

  it('loads nested cuts (seat + axle hole, counterbore, membrane) that FreeCAD rebuilds the same', async () => {
    const doc = new FreeCADDocument({ label: 'Nested test' });
    const PI = Math.PI;

    // XY knuckle-like block, 30x20x8: a 623ZZ seat (d10, 4 deep) with a 3 mm axle hole through
    // its floor, the axle pocketed first...
    const block = doc.addBody();
    const base = block.newSketch('XY_Plane');
    base.addRectangle(0, 0, 30, 20);
    block.pad(base, { length: 8 });
    const axle = block.newSketch('XY_Plane', { offset: 8 });
    axle.addCircle({ x: 8, y: 10 }, 1.5);
    block.pocket(axle, { throughAll: true });
    const seat = block.newSketch('XY_Plane', { offset: 8 });
    seat.addCircle({ x: 8, y: 10 }, 5);
    block.pocket(seat, { length: 4 });
    // ...a counterbore (square 2 deep, round 5 deep inside), both in one sketch...
    const bore = block.newSketch('XY_Plane', { offset: 8 });
    bore.addRectangle(18, 4, 8, 8);
    block.pocket(bore, { length: 2 });
    const boreHole = block.newSketch('XY_Plane', { offset: 8 });
    boreHole.addCircle({ x: 22, y: 8 }, 1.5);
    block.pocket(boreHole, { length: 5 });
    // ...and a recess from the bottom under the counterbore, leaving a 1 mm membrane.
    const under = block.newSketch('XY_Plane', { offset: 2 });
    under.addCircle({ x: 22, y: 8 }, 3.5);
    block.pocket(under, { length: 10 });

    // XZ: a round boss-less hub: cylinder with a seat and an axle hole, seat pocketed first.
    const hub = doc.addBody();
    const hubBase = hub.newSketch('XZ_Plane');
    hubBase.addCircle({ x: 0, y: 0 }, 8);
    hub.pad(hubBase, { length: 6 });
    const hubSeat = hub.newSketch('XZ_Plane', { offset: 6 });
    hubSeat.addCircle({ x: 0, y: 0 }, 5);
    hub.pocket(hubSeat, { length: 3 });
    const hubAxle = hub.newSketch('XZ_Plane', { offset: 6 });
    hubAxle.addCircle({ x: 0, y: 0 }, 1.5);
    hub.pocket(hubAxle, { throughAll: true });

    const result = await openInFreecad(doc);
    expect(result.touched).toEqual([]);
    expect(result.failed).toEqual({});
    const v0 = 30 * 20 * 8;
    const afterAxle = v0 - 2.25 * PI * 8;
    const afterSeat = afterAxle - (25 - 2.25) * PI * 4;
    const afterBore = afterSeat - 64 * 2;
    const afterBoreHole = afterBore - 2.25 * PI * 3; // from z = 6 down to z = 3
    // The recess (r 3.5, z 0..2) lies under the counterbore; inside the bore hole's footprint the
    // material was z 0..3, now z 2..3.
    const afterUnder = afterBoreHole - 12.25 * PI * 2;
    const hubPad = 64 * PI * 6;
    const expected = [
      ['Pad', v0],
      ['Pocket', afterAxle],
      ['Pocket001', afterSeat],
      ['Pocket002', afterBore],
      ['Pocket003', afterBoreHole],
      ['Pocket004', afterUnder],
      ['Body', afterUnder],
      ['Pad001', hubPad],
      ['Pocket005', hubPad - 25 * PI * 3],
      ['Pocket006', hubPad - 25 * PI * 3 - 2.25 * PI * 3],
    ] as const;
    for (const [name, volume] of expected) {
      const shape = result.objects[name]!;
      expect(shape, name).toMatchObject({ null: false, valid: true, solids: 1, type: 'Solid' });
      expect(shape.volume, name).toBeCloseTo(volume, 6);
      expect(shape.recomputed.volume, `${name} recomputed`).toBeCloseTo(volume, 6);
    }
  }, 180_000);

  it('loads placed Bodies at their placement, matching what FreeCAD rebuilds', async () => {
    const doc = new FreeCADDocument({ label: 'Placement test' });

    // The real-file case: Body at (100, 50, 10), turned 90 degrees about Z.
    const turned = doc.addBody({
      placement: {
        position: { x: 100, y: 50, z: 10 },
        rotation: rotationFromAxisAngle({ x: 0, y: 0, z: 1 }, 90),
      },
    });
    const base = turned.newSketch('XY_Plane');
    base.addRectangle(0, 0, 20, 10);
    turned.pad(base, { length: 5 });
    const hole = turned.newSketch('XY_Plane', { offset: 5 });
    hole.addCircle({ x: 10, y: 5 }, 2);
    turned.pocket(hole, { throughAll: true });

    // A skewed one: 30 degrees about (1, 1, 0), sketched on XZ.
    const skewed = doc.addBody({
      placement: {
        position: { x: -20, y: 5, z: 7 },
        rotation: rotationFromAxisAngle({ x: 1, y: 1, z: 0 }, 30),
      },
    });
    const side = skewed.newSketch('XZ_Plane');
    side.addCircle({ x: 0, y: 0 }, 6);
    skewed.pad(side, { length: 4 });
    const seat = skewed.newSketch('XZ_Plane', { offset: 4 });
    seat.addRectangle(-2, -2, 4, 4);
    skewed.pocket(seat, { length: 1 });

    const result = await openInFreecad(doc);
    expect(result.touched).toEqual([]);
    expect(result.failed).toEqual({});
    const shape = (name: string) => result.objects[name]!;
    const close = (actual: number[] | null, expected: readonly number[], what: string) =>
      expected.forEach((v, k) => expect(actual![k], `${what}[${k}]`).toBeCloseTo(v, 6));

    // Features stay local; the Body carries the placement.
    close(shape('Pad').bbox, [0, 0, 0, 20, 10, 5], 'Pad');
    close(shape('Body').bbox, [90, 50, 10, 100, 70, 15], 'Body');
    expect(shape('Body').volume).toBeCloseTo(1000 - 4 * Math.PI * 5, 6);
    expect(shape('Body001').volume).toBeCloseTo(36 * Math.PI * 4 - 16, 6);
    for (const name of ['Body', 'Pocket', 'Body001', 'Pocket001']) {
      expect(shape(name), name).toMatchObject({ null: false, valid: true, solids: 1 });
      expect(shape(name).recomputed.volume, `${name} recomputed`).toBeCloseTo(shape(name).volume, 6);
      close(shape(name).recomputed.bbox, shape(name).bbox!, `${name} recomputed bbox`);
    }
  }, 180_000);

  it('loads bosses (later pads) that FreeCAD rebuilds the same', async () => {
    const doc = new FreeCADDocument({ label: 'Boss test' });
    const PI = Math.PI;

    // XY: 40x30x3 plate...
    const plate = doc.addBody();
    const base = plate.newSketch('XY_Plane');
    base.addRectangle(0, 0, 40, 30);
    plate.pad(base, { length: 3 });
    // ...a round standoff boss with an M3 hole through it and the plate...
    const standoff = plate.newSketch('XY_Plane', { offset: 3 });
    standoff.addCircle({ x: 8, y: 8 }, 3.5);
    plate.pad(standoff, { length: 6 });
    const hole = plate.newSketch('XY_Plane', { offset: 9 });
    hole.addCircle({ x: 8, y: 8 }, 1.6);
    plate.pocket(hole, { throughAll: true });
    // ...a square rib under the plate (negative offset)...
    const rib = plate.newSketch('XY_Plane', { offset: -2 });
    rib.addRectangle(15, 2, 20, 4);
    plate.pad(rib, { length: 2 });
    // ...a seat with a boss rising from its floor (a locating pin)...
    const seat = plate.newSketch('XY_Plane', { offset: 3 });
    seat.addRectangle(20, 14, 12, 12);
    plate.pocket(seat, { length: 2 });
    const pin = plate.newSketch('XY_Plane', { offset: 1 });
    pin.addCircle({ x: 26, y: 20 }, 1);
    plate.pad(pin, { length: 5 });
    // ...and stacked bosses.
    const step1 = plate.newSketch('XY_Plane', { offset: 3 });
    step1.addCircle({ x: 8, y: 22 }, 4);
    plate.pad(step1, { length: 2 });
    const step2 = plate.newSketch('XY_Plane', { offset: 5 });
    step2.addCircle({ x: 8, y: 22 }, 2);
    plate.pad(step2, { length: 2 });

    // XZ: a round flange with a square boss on its face.
    const flange = doc.addBody();
    const flangeBase = flange.newSketch('XZ_Plane');
    flangeBase.addCircle({ x: 0, y: 0 }, 10);
    flange.pad(flangeBase, { length: 2 });
    const lug = flange.newSketch('XZ_Plane', { offset: 2 });
    lug.addRectangle(-3, -3, 6, 6);
    flange.pad(lug, { length: 4 });

    const result = await openInFreecad(doc);
    expect(result.touched).toEqual([]);
    expect(result.failed).toEqual({});
    const v = [40 * 30 * 3];
    v.push(v.at(-1)! + 12.25 * PI * 6); // standoff
    v.push(v.at(-1)! - 2.56 * PI * 9); // hole through standoff and plate
    v.push(v.at(-1)! + 80 * 2); // rib below
    v.push(v.at(-1)! - 144 * 2); // seat
    v.push(v.at(-1)! + PI * (6 - 1)); // pin: z 1..6, the seat region had material z 0..1
    v.push(v.at(-1)! + 16 * PI * 2); // step 1
    v.push(v.at(-1)! + 4 * PI * 2); // step 2
    const expected = [
      ['Pad', v[0]!],
      ['Pad001', v[1]!],
      ['Pocket', v[2]!],
      ['Pad002', v[3]!],
      ['Pocket001', v[4]!],
      ['Pad003', v[5]!],
      ['Pad004', v[6]!],
      ['Pad005', v[7]!],
      ['Body', v[7]!],
      ['Pad006', 100 * PI * 2],
      ['Pad007', 100 * PI * 2 + 36 * 4],
    ] as const;
    for (const [name, volume] of expected) {
      const shape = result.objects[name]!;
      expect(shape, name).toMatchObject({ null: false, valid: true, solids: 1, type: 'Solid' });
      expect(shape.volume, name).toBeCloseTo(volume, 6);
      expect(shape.recomputed.volume, `${name} recomputed`).toBeCloseTo(volume, 6);
      shape.bbox!.forEach((b, k) => expect(shape.recomputed.bbox![k], `${name} bbox[${k}]`).toBeCloseTo(b, 6));
    }
  }, 180_000);

  it('loads arcs (rounded outlines, slots, concave fillets) that FreeCAD rebuilds the same', async () => {
    const doc = new FreeCADDocument({ label: 'Arc test' });
    const PI = Math.PI;
    const rounded = (w: number, h: number, r: number) => w * h - (4 - PI) * r * r;
    const slot = (len: number, r: number) => 2 * r * len + PI * r * r;

    // XY: rounded 40x30 plate, 4 thick...
    const plate = doc.addBody();
    const base = plate.newSketch('XY_Plane');
    base.addRoundedRectangle(0, 0, 40, 30, 4);
    plate.pad(base, { length: 4 });
    // ...two angled adjustment slots through it...
    const slots = plate.newSketch('XY_Plane', { offset: 4 });
    slots.addSlot({ x: 6, y: 6 }, { x: 14, y: 12 }, 1.6).addSlot({ x: 26, y: 6 }, { x: 34, y: 6 }, 1.6);
    plate.pocket(slots, { throughAll: true });
    // ...a rounded seat with a slot through its floor...
    const seat = plate.newSketch('XY_Plane', { offset: 4 });
    seat.addRoundedRectangle(14, 16, 16, 10, 3);
    plate.pocket(seat, { length: 2 });
    const inner = plate.newSketch('XY_Plane', { offset: 4 });
    inner.addSlot({ x: 18, y: 21 }, { x: 26, y: 21 }, 1.5);
    plate.pocket(inner, { throughAll: true });
    // ...and a D-shaped boss drawn clockwise.
    const d = plate.newSketch('XY_Plane', { offset: 4 });
    d.addLine({ x: 7, y: 26 }, { x: 7, y: 18 }).addArc({ x: 7, y: 22 }, 4, -90, -270);
    plate.pad(d, { length: 3 });

    // XZ: an L bracket with a concave fillet in its inner corner, and a slot boss.
    const bracket = doc.addBody();
    const l = bracket.newSketch('XZ_Plane');
    l.addLine({ x: 0, y: 0 }, { x: 20, y: 0 })
      .addLine({ x: 20, y: 0 }, { x: 20, y: 4 })
      .addLine({ x: 20, y: 4 }, { x: 6, y: 4 })
      .addArc({ x: 6, y: 6 }, 2, -90, -180)
      .addLine({ x: 4, y: 6 }, { x: 4, y: 10 })
      .addLine({ x: 4, y: 10 }, { x: 0, y: 10 })
      .addLine({ x: 0, y: 10 }, { x: 0, y: 0 });
    bracket.pad(l, { length: 6 });

    const result = await openInFreecad(doc);
    expect(result.touched).toEqual([]);
    expect(result.failed).toEqual({});
    const v = [rounded(40, 30, 4) * 4];
    v.push(v.at(-1)! - (slot(10, 1.6) + slot(8, 1.6)) * 4); // slots 10 (6-8-10 triangle) and 8 long
    v.push(v.at(-1)! - rounded(16, 10, 3) * 2);
    v.push(v.at(-1)! - slot(8, 1.5) * 2);
    v.push(v.at(-1)! + ((PI * 16) / 2) * 3);
    const expected = [
      ['Pad', v[0]!],
      ['Pocket', v[1]!],
      ['Pocket001', v[2]!],
      ['Pocket002', v[3]!],
      ['Pad001', v[4]!],
      ['Body', v[4]!],
      ['Pad002', (104 + 4 - PI) * 6],
    ] as const;
    for (const [name, volume] of expected) {
      const shape = result.objects[name]!;
      expect(shape, name).toMatchObject({ null: false, valid: true, solids: 1, type: 'Solid' });
      expect(shape.volume, name).toBeCloseTo(volume, 6);
      expect(shape.recomputed.volume, `${name} recomputed`).toBeCloseTo(volume, 6);
      shape.bbox!.forEach((b, k) => expect(shape.recomputed.bbox![k], `${name} bbox[${k}]`).toBeCloseTo(b, 6));
    }
    for (const name of ['Sketch', 'Sketch001', 'Sketch002', 'Sketch003', 'Sketch004', 'Sketch005']) {
      expect(result.objects[name], name).toMatchObject({ null: false, valid: true, solve: 0 });
    }
  }, 180_000);

  it('loads the same seat pocketed into both faces that FreeCAD rebuilds the same', async () => {
    const doc = new FreeCADDocument({ label: 'Two-sided seat test' });
    const PI = Math.PI;

    // XY: a 10 mm bearing housing with a d10.1 x 4 seat from the top and the same seat from the
    // bottom (2 mm wall between), then an axle hole through the wall.
    const housing = doc.addBody();
    const base = housing.newSketch('XY_Plane');
    base.addRectangle(0, 0, 20, 20);
    housing.pad(base, { length: 10 });
    const top = housing.newSketch('XY_Plane', { offset: 10 });
    top.addCircle({ x: 10, y: 10 }, 5.05);
    housing.pocket(top, { length: 4 });
    const bottom = housing.newSketch('XY_Plane', { offset: 4 });
    bottom.addCircle({ x: 10, y: 10 }, 5.05);
    housing.pocket(bottom, { length: 4 });
    const axle = housing.newSketch('XY_Plane', { offset: 10 });
    axle.addCircle({ x: 10, y: 10 }, 1.5);
    housing.pocket(axle, { throughAll: true });

    // YZ: a square recess into each face of a round plate.
    const disc = doc.addBody();
    const discBase = disc.newSketch('YZ_Plane');
    discBase.addCircle({ x: 0, y: 0 }, 10);
    disc.pad(discBase, { length: 6 });
    const front = disc.newSketch('YZ_Plane', { offset: 6 });
    front.addRectangle(-3, -3, 6, 6);
    disc.pocket(front, { length: 2 });
    const back = disc.newSketch('YZ_Plane', { offset: 2 });
    back.addRectangle(-3, -3, 6, 6);
    disc.pocket(back, { length: 2 });

    const result = await openInFreecad(doc);
    expect(result.touched).toEqual([]);
    expect(result.failed).toEqual({});
    const seat = 5.05 * 5.05 * PI * 4;
    const v = [4000, 4000 - seat, 4000 - 2 * seat, 4000 - 2 * seat - 2.25 * PI * 2];
    const discPad = 100 * PI * 6;
    const expected = [
      ['Pad', v[0]!],
      ['Pocket', v[1]!],
      ['Pocket001', v[2]!],
      ['Pocket002', v[3]!],
      ['Body', v[3]!],
      ['Pad001', discPad],
      ['Pocket003', discPad - 36 * 2],
      ['Pocket004', discPad - 36 * 4],
    ] as const;
    for (const [name, volume] of expected) {
      const shape = result.objects[name]!;
      expect(shape, name).toMatchObject({ null: false, valid: true, solids: 1, type: 'Solid' });
      expect(shape.volume, name).toBeCloseTo(volume, 6);
      expect(shape.recomputed.volume, `${name} recomputed`).toBeCloseTo(volume, 6);
      shape.bbox!.forEach((b, k) => expect(shape.recomputed.bbox![k], `${name} bbox[${k}]`).toBeCloseTo(b, 6));
    }
  }, 180_000);

  it('loads features on other planes and cuts through the outline that FreeCAD rebuilds the same', async () => {
    const doc = new FreeCADDocument({ label: 'Cross-plane test' });
    const PI = Math.PI;
    const expected: [string, number][] = [];

    // rc-car front axle block merged into the chassis plate: a 36 x 17 x 17 boss under a 3 mm
    // XY plate, a d10.1 x 4 bearing seat into each end face along X and a d6 hole between them.
    const plate = doc.addBody();
    const plateBase = plate.newSketch('XY_Plane');
    plateBase.addRectangle(-30, -20, 60, 40);
    expected.push([plate.pad(plateBase, { length: 3 }), 7200]);
    const block = plate.newSketch('XY_Plane', { offset: -17 });
    block.addRectangle(-18, -8.5, 36, 17);
    expected.push([plate.pad(block, { length: 17 }), 7200 + 36 * 17 * 17]);
    const seat = 5.05 * 5.05 * PI * 4;
    const seatA = plate.newSketch('YZ_Plane', { offset: 18 });
    seatA.addCircle({ x: 0, y: -8.5 }, 5.05);
    expected.push([plate.pocket(seatA, { length: 4 }), expected.at(-1)![1] - seat]);
    const seatB = plate.newSketch('YZ_Plane', { offset: -14 });
    seatB.addCircle({ x: 0, y: -8.5 }, 5.05);
    expected.push([plate.pocket(seatB, { length: 4 }), expected.at(-1)![1] - seat]);
    const axle = plate.newSketch('YZ_Plane', { offset: 14 });
    axle.addCircle({ x: 0, y: -8.5 }, 3);
    expected.push([plate.pocket(axle, { length: 28 }), expected.at(-1)![1] - 9 * PI * 28]);

    // Motor cradle: a boss under a plate with a channel along X open at the bottom (snap lips:
    // 12 wide inside, 10 at the opening) and a d3.2 shaft hole through both end walls.
    const cradle = doc.addBody();
    const cradleBase = cradle.newSketch('XY_Plane');
    cradleBase.addRectangle(-30, -15, 60, 30);
    expected.push([cradle.pad(cradleBase, { length: 3 }), 5400]);
    const cradleBoss = cradle.newSketch('XY_Plane', { offset: -14 });
    cradleBoss.addRectangle(-25, -9, 50, 18);
    expected.push([cradle.pad(cradleBoss, { length: 14 }), 5400 + 50 * 18 * 14]);
    const channel = cradle.newSketch('YZ_Plane', { offset: 22 });
    const lips = [
      [-5, -15],
      [5, -15],
      [5, -12],
      [6, -12],
      [6, -2],
      [-6, -2],
      [-6, -12],
      [-5, -12],
    ] as const;
    lips.forEach(([y, z], i) => {
      const [ny, nz] = lips[(i + 1) % lips.length]!;
      channel.addLine({ x: y, y: z }, { x: ny, y: nz });
    });
    expected.push([cradle.pocket(channel, { length: 44 }), expected.at(-1)![1] - 140 * 44]);
    const shaft = cradle.newSketch('YZ_Plane', { offset: 25 });
    shaft.addCircle({ x: 0, y: -7 }, 1.6);
    expected.push([cradle.pocket(shaft, { throughAll: true }), expected.at(-1)![1] - 2 * 2.56 * PI * 3]);

    // One-piece steering knuckle: a 3 mm arm with a vertical M3 pivot hole, a 17 x 17 x 10 housing
    // on it and the axle bore along X (seats reaching down into the arm, d6 hole between).
    const knuckle = doc.addBody();
    const arm = knuckle.newSketch('XY_Plane');
    arm.addRectangle(-8.5, -8.5, 17, 35);
    expected.push([knuckle.pad(arm, { length: 3 }), 17 * 35 * 3]);
    const pivot = knuckle.newSketch('XY_Plane', { offset: 3 });
    pivot.addCircle({ x: 0, y: 20 }, 1.6);
    expected.push([knuckle.pocket(pivot, { throughAll: true }), expected.at(-1)![1] - 2.56 * PI * 3]);
    const housing = knuckle.newSketch('XY_Plane', { offset: 3 });
    housing.addRectangle(-8.5, -8.5, 17, 17);
    expected.push([knuckle.pad(housing, { length: 10 }), expected.at(-1)![1] + 17 * 17 * 10]);
    const kSeatA = knuckle.newSketch('YZ_Plane', { offset: 8.5 });
    kSeatA.addCircle({ x: 0, y: 7 }, 5.05);
    expected.push([knuckle.pocket(kSeatA, { length: 4 }), expected.at(-1)![1] - seat]);
    const kSeatB = knuckle.newSketch('YZ_Plane', { offset: -4.5 });
    kSeatB.addCircle({ x: 0, y: 7 }, 5.05);
    expected.push([knuckle.pocket(kSeatB, { length: 4 }), expected.at(-1)![1] - seat]);
    const kAxle = knuckle.newSketch('YZ_Plane', { offset: 4.5 });
    kAxle.addCircle({ x: 0, y: 7 }, 3);
    expected.push([knuckle.pocket(kAxle, { length: 9 }), expected.at(-1)![1] - 9 * PI * 9]);

    // Battery tray: walls from a pocket, a snap notch cut sideways (XZ) through a wall from its top
    // edge, a lip (YZ pad) on the inside of the wall, and a wire notch (XY) through the outline.
    const tray = doc.addBody();
    const trayBase = tray.newSketch('XY_Plane');
    trayBase.addRectangle(0, 0, 70, 30);
    expected.push([tray.pad(trayBase, { length: 15 }), 31500]);
    const cavity = tray.newSketch('XY_Plane', { offset: 15 });
    cavity.addRectangle(2, 2, 66, 26);
    expected.push([tray.pocket(cavity, { length: 13 }), 31500 - 66 * 26 * 13]);
    const snap = tray.newSketch('XZ_Plane', { offset: 1 }); // at y = -1, cutting towards +y
    snap.addRectangle(30, 10, 10, 6);
    expected.push([tray.pocket(snap, { length: 4 }), expected.at(-1)![1] - 10 * 2 * 5]);
    const lip = tray.newSketch('YZ_Plane', { offset: 10 });
    lip.addRectangle(2, 12, 1, 1);
    expected.push([tray.pad(lip, { length: 15 }), expected.at(-1)![1] + 15]);
    const wires = tray.newSketch('XY_Plane', { offset: 15 });
    wires.addRectangle(60, -1, 6, 4);
    expected.push([tray.pocket(wires, { length: 8 }), expected.at(-1)![1] - 6 * 2 * 8]);

    const result = await openInFreecad(doc);
    expect(result.touched).toEqual([]);
    expect(result.failed).toEqual({});
    for (const [name, volume] of expected) {
      const shape = result.objects[name]!;
      expect(shape, name).toMatchObject({ null: false, valid: true, solids: 1, type: 'Solid' });
      expect(shape.volume, name).toBeCloseTo(volume, 6);
      expect(shape.recomputed.volume, `${name} recomputed`).toBeCloseTo(volume, 6);
      expect(shape.recomputed.difference, `${name} stored vs rebuilt`).toBeLessThan(1e-6);
    }
  }, 180_000);

  it('loads notches, overlapping cuts, overhangs, windows and sideways cuts that FreeCAD rebuilds the same', async () => {
    const doc = new FreeCADDocument({ label: 'Through-outline test' });
    const PI = Math.PI;
    const segment = (r: number, d: number) => r * r * Math.acos(d / r) - d * Math.sqrt(r * r - d * d);
    const strip = (r: number, a: number) => a * Math.sqrt(r * r - a * a) + r * r * Math.asin(a / r);
    const expected: [string, number][] = [];

    // XY plate: a square notch, an open-ended slot, a round pocket over a corner, two overlapping
    // round pockets, an overhanging boss and a tube boss (nested loops in one sketch).
    const plate = doc.addBody();
    const base = plate.newSketch('XY_Plane');
    base.addRectangle(0, 0, 40, 20);
    expected.push([plate.pad(base, { length: 5 }), 4000]);
    const notch = plate.newSketch('XY_Plane', { offset: 5 });
    notch.addRectangle(-5, 8, 10, 4);
    expected.push([plate.pocket(notch, { throughAll: true }), expected.at(-1)![1] - 100]);
    const slot = plate.newSketch('XY_Plane', { offset: 5 });
    slot.addSlot({ x: 35, y: 10 }, { x: 45, y: 10 }, 3);
    expected.push([plate.pocket(slot, { throughAll: true }), expected.at(-1)![1] - (30 + 4.5 * PI) * 5]);
    const corner = plate.newSketch('XY_Plane', { offset: 5 });
    corner.addCircle({ x: 40, y: 20 }, 4);
    expected.push([plate.pocket(corner, { length: 2 }), expected.at(-1)![1] - 8 * PI]);
    const first = plate.newSketch('XY_Plane', { offset: 5 });
    first.addCircle({ x: 15, y: 6 }, 3);
    expected.push([plate.pocket(first, { length: 2 }), expected.at(-1)![1] - 18 * PI]);
    const second = plate.newSketch('XY_Plane', { offset: 5 });
    second.addCircle({ x: 19, y: 6 }, 3);
    expected.push([plate.pocket(second, { length: 3 }), expected.at(-1)![1] - 27 * PI + 2 * segment(3, 2) * 2]);
    const overhang = plate.newSketch('XY_Plane', { offset: 5 });
    overhang.addRectangle(30, -6, 6, 10);
    expected.push([plate.pad(overhang, { length: 3 }), expected.at(-1)![1] + 180]);
    const tube = plate.newSketch('XY_Plane', { offset: 5 });
    tube.addCircle({ x: 25, y: 14 }, 4).addCircle({ x: 25, y: 14 }, 2);
    expected.push([plate.pad(tube, { length: 4 }), expected.at(-1)![1] + 48 * PI]);

    // A tube with a window through both walls (XZ, through all).
    const pipe = doc.addBody();
    const pipeBase = pipe.newSketch('XY_Plane');
    pipeBase.addCircle({ x: 0, y: 0 }, 10).addCircle({ x: 0, y: 0 }, 8);
    expected.push([pipe.pad(pipeBase, { length: 20 }), 36 * PI * 20]);
    const window = pipe.newSketch('XZ_Plane', { offset: 20 });
    window.addRectangle(-3, 8, 6, 4);
    expected.push([pipe.pocket(window, { throughAll: true }), expected.at(-1)![1] - 8 * (strip(10, 3) - strip(8, 3))]);

    // A rounded plate with a groove cut sideways through its rounded corners.
    const rounded = doc.addBody();
    const roundedBase = rounded.newSketch('XY_Plane');
    roundedBase.addRoundedRectangle(0, 0, 40, 20, 5);
    expected.push([rounded.pad(roundedBase, { length: 10 }), (800 - 25 * (4 - PI)) * 10]);
    const groove = rounded.newSketch('XZ_Plane', { offset: 1 });
    groove.addRectangle(-2, 4, 8, 2);
    expected.push([rounded.pocket(groove, { throughAll: true }), expected.at(-1)![1] - 2 * (70 + 12.5 * PI)]);

    // Wheel hub: a D bore, a flat milled on the flange and an M2 set screw hole from the flat onto
    // the D's flat (along X: a set screw into the round part would need a kernel).
    const hub = doc.addBody();
    const hubBase = hub.newSketch('XY_Plane');
    hubBase.addCircle({ x: 0, y: 0 }, 5);
    expected.push([hub.pad(hubBase, { length: 9 }), 225 * PI]);
    const d = hub.newSketch('XY_Plane', { offset: 9 });
    const a0 = (Math.acos(1 / 1.5) * 180) / PI;
    const h = Math.sqrt(1.5 ** 2 - 1);
    d.addLine({ x: 1, y: -h }, { x: 1, y: h }).addArc({ x: 0, y: 0 }, 1.5, a0, 360 - a0);
    expected.push([hub.pocket(d, { throughAll: true }), expected.at(-1)![1] - (2.25 * PI - segment(1.5, 1)) * 9]);
    const flat = hub.newSketch('XY_Plane', { offset: 9 });
    flat.addRectangle(4, -4, 3, 8);
    expected.push([hub.pocket(flat, { length: 9 }), expected.at(-1)![1] - segment(5, 4) * 9]);
    const screw = hub.newSketch('YZ_Plane', { offset: 4 });
    screw.addCircle({ x: 0, y: 4.5 }, 0.8);
    expected.push([hub.pocket(screw, { length: 3 }), expected.at(-1)![1] - 0.64 * PI * 3]);

    const result = await openInFreecad(doc);
    expect(result.touched).toEqual([]);
    expect(result.failed).toEqual({});
    for (const [name, volume] of expected) {
      const shape = result.objects[name]!;
      expect(shape, name).toMatchObject({ null: false, valid: true, solids: 1, type: 'Solid' });
      expect(shape.volume, name).toBeCloseTo(volume, 6);
      expect(shape.recomputed.volume, `${name} recomputed`).toBeCloseTo(volume, 6);
      expect(shape.recomputed.difference, `${name} stored vs rebuilt`).toBeLessThan(1e-6);
    }
  }, 180_000);

  it.each(['XY_Plane', 'XZ_Plane', 'YZ_Plane'] as const)(
    'moves sketches put onTopOf a pad on %s when its length is edited',
    async (plane) => {
      const doc = new FreeCADDocument({ label: 'Edit test' });
      const body = doc.addBody();
      const pad = body.pad(body.newSketch(plane).addRectangle(0, 0, 60, 40), { length: 3 });
      const holes = body.newSketch(plane, { onTopOf: pad }).addCircle({ x: 6, y: 6 }, 2);
      body.pocket(holes, { throughAll: true });
      const boss = body.newSketch(plane, { onTopOf: pad }).addCircle({ x: 30, y: 20 }, 5);
      const bossPad = body.pad(boss, { length: 6 });
      const bore = body.newSketch(plane, { onTopOf: bossPad }).addCircle({ x: 30, y: 20 }, 2);
      const last = body.pocket(bore, { throughAll: true });

      const result = (await runInFreecad(doc, EDIT_PROBE)) as EditProbe;
      expect(result.touched).toEqual([]);
      expect(result.failed).toEqual({});
      expect(result.offsets).toEqual({ Sketch: 0, [holes.name]: 5, [boss.name]: 5, [bore.name]: 11 });
      // 5 mm plate, a hole all the way through it, a 6 mm boss on top, a bore through both.
      const volume = 60 * 40 * 5 - Math.PI * 4 * 5 + Math.PI * 25 * 6 - Math.PI * 4 * 11;
      expect(result.volumes[last]).toBeCloseTo(volume, 5);
    },
    180_000,
  );

  it.each([...EXAMPLES, ['../playground/src/part.ts', playgroundPart] as const])(
    'opens examples/%s with every stored solid matching its rebuild',
    async (_name, build) => {
      const result = await openInFreecad(build());
      expect(result.touched).toEqual([]);
      expect(result.failed).toEqual({});
      const features = Object.entries(result.objects).filter(([, o]) => /^PartDesign::(Pad|Pocket)$/.test(o.typeId));
      expect(features.length).toBeGreaterThan(0);
      for (const [name, shape] of features) {
        expect(shape, name).toMatchObject({ null: false, valid: true, solids: 1, type: 'Solid' });
        expect(shape.recomputed.difference, `${name} stored vs rebuilt`).toBeLessThan(1e-6);
      }
    },
    180_000,
  );
});
