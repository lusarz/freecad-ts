import { readFile } from 'node:fs/promises';
import { unzipSync, strFromU8 } from 'fflate';
import { describe, expect, it } from 'vitest';
import { buildBoxBrep } from '../../src/brep/box.js';
import type { Placement } from '../../src/math/placement.js';

const ENGINE_BLOCK_SAMPLE = new URL('../../docs/samples/EngineBlock.FCStd', import.meta.url);

describe('buildBoxBrep', () => {
  it('matches the real Box.Shape.brp FreeCAD 26.3 wrote for a 140x80x110 box at (0,-40,0)', async () => {
    // docs/samples/EngineBlock.FCStd is an official FreeCAD example file (see
    // docs/samples/README.md). Its "Box" object is a Part::Box with Length=140, Width=80,
    // Height=110 and Placement position (0, -40, 0), identity rotation — confirmed by reading
    // its Document.xml directly (see docs/geometry-and-brep.md). Comparing our generator's
    // output against this *real, independently produced* file is the strongest correctness
    // check available without a local FreeCAD install (see docs/implementation-strategy.md,
    // "Open risks").
    const archive = unzipSync(await readFile(ENGINE_BLOCK_SAMPLE));
    const realBrep = strFromU8(archive['Box.Shape.brp']!);

    const placement: Placement = {
      position: { x: 0, y: -40, z: 0 },
      rotation: { x: 0, y: 0, z: 0, w: 1 },
    };
    const generated = buildBoxBrep(140, 80, 110, placement);

    // Our output always ends with a normalized trailing newline; the archived file's last byte
    // is the final token with no trailing newline (see box-template.ts's doc comment). Strip it
    // for the comparison — everything else should match exactly, byte for byte.
    expect(generated.replace(/\n$/, '')).toBe(realBrep);
  });

  it('rejects non-positive dimensions', () => {
    expect(() => buildBoxBrep(0, 1, 1)).toThrow(RangeError);
    expect(() => buildBoxBrep(1, -1, 1)).toThrow(RangeError);
  });

  it('produces geometry whose vertex coordinates span exactly [0,L]x[0,W]x[0,H] before placement', () => {
    const brep = buildBoxBrep(12, 7, 5);
    const coordinateLines = brep
      .split('\n')
      .filter((line) => /^-?\d+\.\d+ -?\d+\.\d+ -?\d+\.\d+$/.test(line.trim()));

    expect(coordinateLines).toHaveLength(8); // 8 vertices

    const xs = coordinateLines.map((line) => Number(line.trim().split(' ')[0]));
    const ys = coordinateLines.map((line) => Number(line.trim().split(' ')[1]));
    const zs = coordinateLines.map((line) => Number(line.trim().split(' ')[2]));
    expect(Math.min(...xs)).toBe(0);
    expect(Math.max(...xs)).toBe(12);
    expect(Math.min(...ys)).toBe(0);
    expect(Math.max(...ys)).toBe(7);
    expect(Math.min(...zs)).toBe(0);
    expect(Math.max(...zs)).toBe(5);
  });

  it('encodes a non-identity placement as a single Location entry, not baked into geometry', () => {
    const placement: Placement = {
      position: { x: 100, y: 0, z: 0 },
      rotation: { x: 0, y: 0, z: 0, w: 1 },
    };
    const placed = buildBoxBrep(10, 10, 10, placement);
    const unplaced = buildBoxBrep(10, 10, 10);

    // Everything after the Locations block (which encodes the placement) must be identical to
    // the unplaced box — see the "geometry stays local" finding in docs/geometry-and-brep.md.
    const bodyOf = (text: string): string => text.slice(text.indexOf('Curve2ds'));
    expect(bodyOf(placed)).toBe(bodyOf(unplaced));
    expect(placed).toContain('100.000000000000000');
  });
});
