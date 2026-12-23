import { transformDirection, transformPoint, type Placement } from '../../math/placement.js';
import { add, cross, dot, normalize, scale, subtract, type Vector3 } from '../../math/vector3.js';

/** A placement as an origin and three unit axes (snapped to exact 0 / +-1 where they nearly are). */
export interface Frame {
  readonly o: Vector3;
  readonly ex: Vector3;
  readonly ey: Vector3;
  readonly ez: Vector3;
}

function snap(v: Vector3): Vector3 {
  const s = (c: number): number => (Math.abs(c) < 1e-12 ? 0 : Math.abs(Math.abs(c) - 1) < 1e-12 ? Math.sign(c) : c);
  return { x: s(v.x), y: s(v.y), z: s(v.z) };
}

export function frameOf(p: Placement): Frame {
  return {
    o: transformPoint(p, { x: 0, y: 0, z: 0 }),
    ex: snap(transformDirection(p, { x: 1, y: 0, z: 0 })),
    ey: snap(transformDirection(p, { x: 0, y: 1, z: 0 })),
    ez: snap(transformDirection(p, { x: 0, y: 0, z: 1 })),
  };
}

export function toGlobal(f: Frame, x: number, y: number, z: number): Vector3 {
  return add(f.o, add(scale(f.ex, x), add(scale(f.ey, y), scale(f.ez, z))));
}

export function toLocal(f: Frame, p: Vector3): Vector3 {
  const r = subtract(p, f.o);
  return { x: dot(r, f.ex), y: dot(r, f.ey), z: dot(r, f.ez) };
}

/** The direction with its first significant component positive. */
export function canonical(v: Vector3): Vector3 {
  const first = [v.x, v.y, v.z].find((c) => Math.abs(c) > 1e-9) ?? 1;
  return first < 0 ? scale(v, -1) : v;
}

/** A unit vector perpendicular to `n`. */
export function perpendicular(n: Vector3): Vector3 {
  const helper = Math.abs(n.x) < 0.9 ? { x: 1, y: 0, z: 0 } : { x: 0, y: 1, z: 0 };
  return normalize(cross(helper, n));
}
