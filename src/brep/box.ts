import { IDENTITY_PLACEMENT, type Placement } from '../math/placement.js';
import { quaternionToRotationMatrix } from '../math/quaternion.js';
import { real15, real17 } from './format.js';
import { BOX_BODY_TEMPLATE } from './box-template.js';

const HEADER = '\nCASCADE Topology V1, (c) Matra-Datavision\n';

/**
 * Builds the complete OCCT ASCII BRep text for an axis-aligned box of the given dimensions,
 * positioned by `placement`.
 *
 * Geometry (vertices/curves/surfaces) is always generated in the box's own LOCAL frame —
 * `[0,length] x [0,width] x [0,height]` — and `placement` is applied as a single `Location`
 * entry referenced by the root shape pointer, exactly matching what real FreeCAD writes (see
 * docs/geometry-and-brep.md and box-template.ts). `length`/`width`/`height` correspond to a
 * `Part::Box`'s X/Y/Z extents respectively (its `Length`/`Width`/`Height` properties).
 */
export function buildBoxBrep(
  length: number,
  width: number,
  height: number,
  placement: Placement = IDENTITY_PLACEMENT,
): string {
  if (!(length > 0) || !(width > 0) || !(height > 0)) {
    throw new RangeError(
      `Box dimensions must be positive finite numbers (got length=${length}, width=${width}, height=${height})`,
    );
  }

  const body = BOX_BODY_TEMPLATE.replaceAll('__L15__', real15(length))
    .replaceAll('__W15__', real15(width))
    .replaceAll('__H15__', real15(height))
    .replaceAll('__L17__', real17(length))
    .replaceAll('__W17__', real17(width))
    .replaceAll('__H17__', real17(height));

  return HEADER + `Locations 1\n${formatLocationRecord(placement)}` + body;
}

/** One `Locations` entry (a 3x4 affine matrix, row-major: rotation columns + translation). */
function formatLocationRecord(placement: Placement): string {
  const r = quaternionToRotationMatrix(placement.rotation);
  const { x: tx, y: ty, z: tz } = placement.position;
  const rows = [
    [...r[0], tx],
    [...r[1], ty],
    [...r[2], tz],
  ];
  return `1\n${rows.map((row) => `${row.map(real15).join(' ')} \n`).join('')}`;
}
