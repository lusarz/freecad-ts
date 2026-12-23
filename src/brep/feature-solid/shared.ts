import { MERGE_DISTANCE } from '../../math/arrangement.js';
import type { Vector3 } from '../../math/vector3.js';
import type { SolidFace } from '../solid.js';

/** Distances closer than this are the same point (the arrangement's merge distance). */
export const TOL = MERGE_DISTANCE;
export const TWO_PI = 2 * Math.PI;

/** A piece of curve in space: a line, or an arc running counter-clockwise about `axis` from p0
 * by `sweep` (a full circle when sweep = 2pi, p0 = p1). */
export type Curve3 =
  | { readonly kind: 'line'; readonly p0: Vector3; readonly p1: Vector3 }
  | {
      readonly kind: 'arc';
      readonly center: Vector3;
      readonly axis: Vector3;
      readonly radius: number;
      readonly p0: Vector3;
      readonly p1: Vector3;
      readonly sweep: number;
    };

/** A face of the result, before edges are shared: its surface and wires of curves in order. */
export interface ResultFace {
  readonly surface: SolidFace['surface'];
  readonly wires: Curve3[][];
  /** Its share of the volume integral (1/3) * integral of x . n dA. */
  readonly volume: number;
}
