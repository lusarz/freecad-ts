import type { Vector2 } from '../math/vector2.js';

/** A straight-line sketch element (`Part::GeomLineSegment`). Coordinates are in the sketch's own
 * local 2D frame. */
export interface SketchLineSegment {
  readonly start: Vector2;
  readonly end: Vector2;
}

/** A full circle sketch element (`Part::GeomCircle`, normal +Z in the sketch frame). Arcs aren't
 * supported. */
export interface SketchCircle {
  readonly center: Vector2;
  readonly radius: number;
}

/** A circular arc sketch element (`Part::GeomArcOfCircle`, normal +Z in the sketch frame), drawn
 * from angle `from` to angle `to` (radians from +X): counter-clockwise when `to > from`, clockwise
 * when `to < from`, less than a full turn. FreeCAD stores every arc counter-clockwise, so a
 * clockwise one is written with its ends swapped; the drawing direction matters only for chaining
 * it into a loop. */
export interface SketchArc {
  readonly center: Vector2;
  readonly radius: number;
  readonly from: number;
  readonly to: number;
}

/** One piece of sketch geometry, in the order it was added. */
export type SketchGeometry = SketchLineSegment | SketchCircle | SketchArc;

export function isSketchCircle(geometry: SketchGeometry): geometry is SketchCircle {
  return 'radius' in geometry && !('from' in geometry);
}

export function isSketchArc(geometry: SketchGeometry): geometry is SketchArc {
  return 'from' in geometry;
}

/** A reference to a point (or, with `pos: 0`, a whole edge) on a piece of sketch geometry, for
 * use in a constraint. `geometry` is a 0-based index into the sketch's `Geometry` list, except
 * for the two negative sentinels every sketch has built in (confirmed against a real file's
 * `ExternalGeo` entries — see docs/geometry-and-brep.md and `SKETCH_ORIGIN_REF` below):
 * `-1` is the sketch's own H-axis (through the origin), `-2` its V-axis. `pos` matches FreeCAD's
 * own convention: `0` = the edge itself (no specific point), `1` = start point, `2` = end point. */
export interface SketchPointRef {
  readonly geometry: number;
  readonly pos: 0 | 1 | 2;
}

/** The sketch's own origin point — the start point of its built-in H-axis. Constraining a point
 * `Coincident` to this pins it to (0,0) in the sketch's local frame. */
export const SKETCH_ORIGIN_REF: SketchPointRef = { geometry: -1, pos: 1 };

/**
 * A sketch constraint, in the subset this library can both emit geometry for and write as a
 * real, FreeCAD-recognized `Sketcher::Constraint` record (see docs/property-serialization.md —
 * actually documented in docs/geometry-and-brep.md's Sketcher research). Numeric `Type` codes
 * follow FreeCAD's `Sketcher::ConstraintType` enum: `Coincident`=1, `Horizontal`=2,
 * `Vertical`=3, `DistanceX`=7, `DistanceY`=8. 1-3 and 7 were read off a real sketch; 8 was
 * confirmed by FreeCAD 1.1.4 reading a generated file back (tests/freecad-open.test.ts).
 *
 * `DistanceX`/`DistanceY` are *signed* horizontal/vertical distances from `first` to `second`
 * (`second.x - first.x`, `second.y - first.y`). Code 7 was once taken for a plain `Distance`
 * (that's 6): the real sample used it on a horizontal edge, where the two agree. On a vertical
 * edge they don't, and FreeCAD reported the rectangle's height constraint as conflicting with
 * its `Vertical` constraint.
 */
export type SketchConstraint =
  | { readonly kind: 'Coincident'; readonly first: SketchPointRef; readonly second: SketchPointRef }
  | { readonly kind: 'Horizontal'; readonly geometry: number }
  | { readonly kind: 'Vertical'; readonly geometry: number }
  | {
      readonly kind: 'DistanceX' | 'DistanceY';
      readonly first: SketchPointRef;
      readonly second: SketchPointRef;
      readonly value: number;
    };
