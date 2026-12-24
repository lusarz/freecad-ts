import { add, length, scale, subtract, type Vector3 } from '../math/vector3.js';

/** FreeCAD's isometric view as an axis and angle (what its own files store for that view)... */
const ISOMETRIC_ORIENTATION = '0.74290609 0.30772209 0.59447283 1.2171158';
/** ...which looks at the part from this direction: front, right and above. */
const TOWARDS_CAMERA: Vector3 = { x: 1 / Math.sqrt(3), y: -1 / Math.sqrt(3), z: 1 / Math.sqrt(3) };

/**
 * An isometric camera showing the whole bounding box of `points`, as FreeCAD's "Fit all" would:
 * the view is as tall as the box's diagonal. Returns the Open Inventor camera node that
 * `GuiDocument.xml` stores (see docs/gui-document-xml.md), or undefined if there's nothing to show.
 */
export function isometricCamera(points: readonly Vector3[]): string | undefined {
  if (points.length === 0) return undefined;
  const corner = (pick: (a: number, b: number) => number): Vector3 =>
    points.reduce((a, b) => ({ x: pick(a.x, b.x), y: pick(a.y, b.y), z: pick(a.z, b.z) }));
  const min = corner(Math.min);
  const max = corner(Math.max);
  const diagonal = length(subtract(max, min));
  const position = add(scale(add(min, max), 0.5), scale(TOWARDS_CAMERA, diagonal));

  return [
    'OrthographicCamera {',
    'viewportMapping ADJUST_CAMERA',
    `position ${position.x} ${position.y} ${position.z}`,
    `orientation ${ISOMETRIC_ORIENTATION}`,
    // The box fits in a sphere of radius diagonal / 2 around its centre, one diagonal away
    `nearDistance ${diagonal * 0.5}`,
    `farDistance ${diagonal * 1.5}`,
    'aspectRatio 1',
    `focalDistance ${diagonal}`,
    `height ${diagonal}`,
    '}',
  ].join(' ');
}
