import { describe, expect, it } from 'vitest';
import { buildWireBrep } from '../../src/brep/wire.js';
import { IDENTITY_PLACEMENT } from '../../src/math/placement.js';
import type { Vector3 } from '../../src/math/vector3.js';

describe('buildWireBrep', () => {
  const square: Vector3[] = [
    { x: 0, y: 0, z: 0 },
    { x: 10, y: 0, z: 0 },
    { x: 10, y: 10, z: 0 },
    { x: 0, y: 10, z: 0 },
  ];

  it('matches the real Sketch.Shape.brp record-count pattern (no faces/surfaces, N verts + N edges + 1 wire)', () => {
    const brep = buildWireBrep(square, IDENTITY_PLACEMENT);
    expect(brep).toContain('Surfaces 0');
    expect(brep).toContain('Curve2ds 0');
    expect(brep).toContain(`Curves ${square.length}`);
    expect(brep).toContain(`TShapes ${2 * square.length + 1}`); // 4 vertices + 4 edges + 1 wire
    expect(brep.trimEnd().endsWith('+1 1')).toBe(true);
  });

  it('places exactly the given points as vertices', () => {
    const brep = buildWireBrep(square, IDENTITY_PLACEMENT);
    const coordinateLines = brep
      .split('\n')
      .filter((line) => /^-?\d+\.\d+ -?\d+\.\d+ -?\d+\.\d+$/.test(line.trim()));
    expect(coordinateLines).toHaveLength(square.length);
    for (const p of square) {
      const expected = `${p.x.toFixed(15)} ${p.y.toFixed(15)} ${p.z.toFixed(15)}`;
      expect(coordinateLines).toContain(expected);
    }
  });

  it('rejects a wire with fewer than 2 points', () => {
    expect(() => buildWireBrep([square[0]!], IDENTITY_PLACEMENT)).toThrow(RangeError);
  });
});
