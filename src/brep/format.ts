import { quaternionToRotationMatrix } from '../math/quaternion.js';
import { IDENTITY_PLACEMENT, type Placement } from '../math/placement.js';

/**
 * Number formatting for OCCT's ASCII BRep format.
 *
 * Confirmed by inspecting real FreeCAD-written `.brp` files byte-for-byte
 * (docs/samples/, see docs/geometry-and-brep.md): most numeric fields (the `Locations` block,
 * the `Curves`/`Surfaces`/`Triangulations` geometry sections, vertex coordinates/tolerances, and
 * edge parameter ranges) are printed with 15 fixed decimal places; the one exception is the
 * `Curve2ds` (2D pcurve) section, which uses 17. FreeCAD's reader doesn't actually require either
 * exact width — these just match real output closely enough that a byte-diff against a real file
 * only turns up negative-zero-sign cosmetics, never numeric differences.
 */

/** 15-decimal fixed-point formatting — used everywhere in a `.brp` file except `Curve2ds`. */
export function real15(value: number): string {
  return fixed(value, 15);
}

/** 17-decimal fixed-point formatting — used only inside the `Curve2ds` section. */
export function real17(value: number): string {
  return fixed(value, 17);
}

function fixed(value: number, decimals: number): string {
  // Normalize -0 to 0 — OCCT's own writer is inconsistent about the sign of zero and FreeCAD's
  // reader doesn't care either way; there's no behavior to preserve by keeping it.
  const normalized = value === 0 ? 0 : value;
  return normalized.toFixed(decimals);
}

/**
 * Renders a single `Locations` *entry* (a 3x4 affine matrix, row-major: rotation columns +
 * translation) from a `Placement` — the "`Locations 1`" header line is NOT included, just the
 * `1\n<row>\n<row>\n<row>\n` body, so callers can prefix it with whatever `Locations <count>`
 * header they need. Shared between `box.ts` and `wire.ts`, which both apply a `Placement` this
 * way rather than baking it into geometry — see docs/geometry-and-brep.md.
 */
export function formatLocationEntry(placement: Placement): string {
  const r = quaternionToRotationMatrix(placement.rotation);
  const { x: tx, y: ty, z: tz } = placement.position;
  const rows = [
    [...r[0], tx],
    [...r[1], ty],
    [...r[2], tz],
  ];
  return `1\n${rows.map((row) => `${row.map(real15).join(' ')} \n`).join('')}`;
}

/**
 * The `TShapes` section of a `.brp` file, with sub-shape references resolved only once the final
 * record count is known.
 *
 * OCCT numbers TShapes *backwards from the end of the section*: the record written at 1-based
 * position `p` (in write order) is referenced as `N - p + 1`, where `N` is the TOTAL number of
 * TShapes in the file (`TopTools_ShapeSet` writes its map in reverse). So the last-written record
 * (the root solid/wire) is `1`, and in `box-template.ts`'s real FreeCAD file the first edge refers
 * to its two vertices (positions 1 and 2) as `-34 0 +33 0`. Because `N` isn't known until every
 * record has been added, records are stored as callbacks and rendered in `render()`.
 *
 * (An earlier version computed `N` as the count *so far* at the time each record was added, which
 * yields "distance back from the current record" numbers. They look plausible, and every
 * record-count test still passed, but OCCT can't resolve them: FreeCAD fails with
 * `NCollection_IndexedMap::FindKey`.)
 */
export class TShapeTable {
  private readonly records: ((ref: (position: number) => number) => string)[] = [];

  /** Adds one record. `render` receives `ref(position)`, which turns the write-order position
   * returned by an earlier `add()` into the number to print. Returns this record's position. */
  add(render: (ref: (position: number) => number) => string): number {
    this.records.push(render);
    return this.records.length;
  }

  get count(): number {
    return this.records.length;
  }

  /** The printed number of the record at `position`. Valid only after the last `add()`. */
  ref(position: number): number {
    if (!Number.isInteger(position) || position < 1 || position > this.records.length) {
      throw new RangeError(`No TShape at position ${position} (have ${this.records.length})`);
    }
    return this.records.length - position + 1;
  }

  /** The records' text, in write order. A record may only reference records written before it
   * (OCCT reads sub-shapes before the shapes built from them). */
  render(): string[] {
    return this.records.map((record, index) =>
      record((position) => {
        if (!Number.isInteger(position) || position < 1 || position > index) {
          throw new RangeError(
            `TShape ${index + 1} references position ${position}, which is not written before it`,
          );
        }
        return this.ref(position);
      }),
    );
  }
}

/**
 * Returns `brep` (as written by this library's solid writers: one identity `Locations` entry,
 * referenced only by the root shape) with that entry replaced by `placement` — moving the whole
 * shape without touching its geometry. This is how a real FreeCAD 1.1.4 file stores a placed
 * `PartDesign::Body`'s `Shape`: its Tip's shape, with the body's placement as the root's location
 * (docs/geometry-and-brep.md, "Body placement").
 */
export function placeBrepRoot(brep: string, placement: Placement): string {
  const identity = `Locations 1\n${formatLocationEntry(IDENTITY_PLACEMENT)}`;
  const at = brep.indexOf(identity);
  if (at < 0 || brep.indexOf(identity, at + 1) >= 0) {
    throw new Error('Expected a BRep with a single identity Locations entry');
  }
  return brep.replace(identity, `Locations 1\n${formatLocationEntry(placement)}`);
}
