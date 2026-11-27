import { readFile } from 'node:fs/promises';
import { strFromU8, unzipSync } from 'fflate';
import { describe, expect, it } from 'vitest';
import { buildBoxBrep } from '../../src/brep/box.js';
import { buildPrismBrep } from '../../src/brep/prism.js';
import { buildWireBrep } from '../../src/brep/wire.js';
import { TShapeTable } from '../../src/brep/format.js';
import { IDENTITY_PLACEMENT } from '../../src/math/placement.js';
import { readTopology, rootType } from './topology.js';

const sample = async (file: string, entry: string) =>
  strFromU8(
    unzipSync(await readFile(new URL(`../../docs/samples/${file}`, import.meta.url)))[entry]!,
  );

describe('readTopology (checked against real FreeCAD files first)', () => {
  it.each([
    ['Test.FCStd', 'Sketch.Shape.brp', 'Wi'],
    ['Test.FCStd', 'Pad.Shape.brp', 'So'],
    ['Test.FCStd', 'Box.Shape.brp', 'So'],
    ['EngineBlock.FCStd', 'Box.Shape.brp', 'So'],
    ['Circles.FCStd', 'Pad001.Shape.brp', 'So'], // padded circle: cylinder, circles, seam
    ['Circles.FCStd', 'Pad.Shape.brp', 'So'], // plate with a round hole
    ['Circles.FCStd', 'Pocket.Shape.brp', 'Co'], // ...plus a round blind pocket (FreeCAD wraps it)
    ['Circles.FCStd', 'Sketch002.Shape.brp', 'Wi'], // a sketch circle
    ['Arcs.FCStd', 'Pad.Shape.brp', 'So'], // rounded rectangle: arcs, partial cylinders
    ['Arcs.FCStd', 'Sketch001.Shape.brp', 'Wi'], // a slot sketch
  ])('finds no problems in real %s/%s', async (file, entry, root) => {
    const topology = readTopology(await sample(file, entry));
    expect(topology.problems).toEqual([]);
    expect(rootType(topology)).toBe(root);
  });

  it('reports "distance back" references (the old prism.ts/wire.ts bug)', () => {
    // An edge between the first two of three vertices, numbered as current - target.
    const brep = [
      'Curves 1',
      '1 0 0 0 1 0 0 ',
      'TShapes 4',
      'Ve',
      '1e-7',
      '0 0 0',
      '0 0',
      '',
      '0101101',
      '*',
      'Ve',
      '1e-7',
      '1 0 0',
      '0 0',
      '',
      '0101101',
      '*',
      'Ve',
      '1e-7',
      '2 0 0',
      '0 0',
      '',
      '0101101',
      '*',
      'Ed',
      ' 1e-7 1 1 0',
      '1  1 0 0 1',
      '0',
      '',
      '0101000',
      '-2 0 +3 0 *',
      '',
      '+1 1',
    ].join('\n');
    expect(readTopology(brep).problems).not.toEqual([]);
  });
});

describe('generated BRep topology', () => {
  const square = [
    { x: 0, y: 0, z: 0 },
    { x: 10, y: 0, z: 0 },
    { x: 10, y: 5, z: 0 },
    { x: 0, y: 5, z: 0 },
  ];
  const uShape = [
    { x: 0, y: 0, z: 0 },
    { x: 2, y: 0, z: 0 },
    { x: 2, y: 8, z: 0 },
    { x: 10, y: 8, z: 0 },
    { x: 10, y: 0, z: 0 },
    { x: 12, y: 0, z: 0 },
    { x: 12, y: 10, z: 0 },
    { x: 0, y: 10, z: 0 },
  ];

  it.each([
    ['square', square],
    ['U-shape (concave, 8 sides)', uShape],
  ])('buildPrismBrep: %s solid has consistent references', (_, base) => {
    const topology = readTopology(buildPrismBrep(base, { x: 0, y: 0, z: 3 }));
    expect(topology.problems).toEqual([]);
    expect(rootType(topology)).toBe('So');
  });

  it('buildWireBrep: closed wire has consistent references', () => {
    const topology = readTopology(buildWireBrep(uShape, IDENTITY_PLACEMENT));
    expect(topology.problems).toEqual([]);
    expect(rootType(topology)).toBe('Wi');
  });

  it('buildBoxBrep: still consistent', () => {
    const topology = readTopology(buildBoxBrep(10, 20, 30, IDENTITY_PLACEMENT));
    expect(topology.problems).toEqual([]);
  });
});

describe('TShapeTable', () => {
  it('numbers references backwards from the final total, not the running count', () => {
    const table = new TShapeTable();
    const a = table.add(() => 'A');
    const b = table.add(() => 'B');
    table.add((ref) => `C ${ref(a)} ${ref(b)}`);
    table.add(() => 'D');
    expect(table.render()[2]).toBe('C 4 3');
    expect(table.ref(a)).toBe(4);
  });

  it('rejects a reference to a record not written before the referencing one', () => {
    const table = new TShapeTable();
    table.add((ref) => `A ${ref(2)}`);
    table.add(() => 'B');
    expect(() => table.render()).toThrow(RangeError);
  });
});
