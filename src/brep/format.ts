import { quaternionToRotationMatrix } from '../math/quaternion.js';
import type { Placement } from '../math/placement.js';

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
