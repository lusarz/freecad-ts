import { FreeCADDocument } from 'freecad-ts';

/**
 * An L-shaped mounting bracket: the L profile is sketched on XZ_Plane and padded 30 mm (FreeCAD
 * pads against the plane's normal, so the part runs along -Y), then screw holes are cut through
 * the base from XY_Plane and through the upright from YZ_Plane.
 */
export function build(): FreeCADDocument {
  const doc = new FreeCADDocument({ label: 'L bracket' });
  const body = doc.addBody();

  // The L profile, seen from the front: a 40 mm base and a 30 mm upright, both 4 mm thick.
  const profile = body.newSketch('XZ_Plane');
  const points = [
    { x: 0, y: 0 },
    { x: 40, y: 0 },
    { x: 40, y: 4 },
    { x: 4, y: 4 },
    { x: 4, y: 30 },
    { x: 0, y: 30 },
  ];
  points.forEach((point, i) => profile.addLine(point, points[(i + 1) % points.length]!));
  body.pad(profile, { length: 30 });

  // Two M4 clearance holes down through the base, sketched on its top face (z = 4).
  const baseHoles = body.newSketch('XY_Plane', { offset: 4 });
  baseHoles.addCircle({ x: 16, y: -8 }, 2.2).addCircle({ x: 16, y: -22 }, 2.2);
  baseHoles.addCircle({ x: 32, y: -15 }, 2.2);
  body.pocket(baseHoles, { throughAll: true });

  // A slot through the upright, so the bracket can be adjusted in height. YZ_Plane's sketch
  // axes are Y and Z; sketched on the upright's inner face (x = 4), cutting towards -X.
  const uprightSlot = body.newSketch('YZ_Plane', { offset: 4 });
  uprightSlot.addSlot({ x: -15, y: 12 }, { x: -15, y: 24 }, 2.2);
  body.pocket(uprightSlot, { throughAll: true });

  return doc;
}
