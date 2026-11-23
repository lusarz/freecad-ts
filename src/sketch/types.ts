import type { Vector2 } from '../math/vector2.js';

/** A straight-line sketch element — the only `Part::Geometry` subtype this library supports
 * (see docs/implementation-strategy.md's sketch-shape scoping decision: straight edges only,
 * no circles/arcs yet). Coordinates are in the sketch's own local 2D frame. */
export interface SketchLineSegment {
  readonly start: Vector2;
  readonly end: Vector2;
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
 * actually documented in docs/geometry-and-brep.md's Sketcher research). Each variant's numeric
 * `Type` code (`Coincident`=1, `Horizontal`=2, `Vertical`=3, `Distance`=7) was read directly off
 * a real sketch's `Constraints` property, not guessed from FreeCAD's source enum — only codes
 * actually observed in a real file are used here.
 */
export type SketchConstraint =
  | { readonly kind: 'Coincident'; readonly first: SketchPointRef; readonly second: SketchPointRef }
  | { readonly kind: 'Horizontal'; readonly geometry: number }
  | { readonly kind: 'Vertical'; readonly geometry: number }
  | {
      readonly kind: 'Distance';
      readonly first: SketchPointRef;
      readonly second: SketchPointRef;
      readonly value: number;
    };
