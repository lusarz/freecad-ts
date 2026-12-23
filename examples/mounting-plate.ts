import { FreeCADDocument } from 'freecad-ts';

/**
 * A base plate for mounting a circuit board: four standoffs (bosses padded on top of the plate)
 * with holes for self-tapping screws, plus ventilation slots next to the board.
 */
export function build(): FreeCADDocument {
  const doc = new FreeCADDocument({ label: 'Mounting plate' });
  const body = doc.addBody();

  const plate = body.newSketch('XY_Plane');
  plate.addRoundedRectangle(0, 0, 100, 70, 5);
  body.pad(plate, { length: 3 });

  // The board's mounting holes are 58 x 49 mm apart.
  const holes = [
    { x: 12, y: 10.5 },
    { x: 70, y: 10.5 },
    { x: 12, y: 59.5 },
    { x: 70, y: 59.5 },
  ];

  // Standoffs: 7 mm wide and 6 mm tall, on the plate's top face (z = 3).
  const standoffs = body.newSketch('XY_Plane', { offset: 3 });
  for (const center of holes) standoffs.addCircle(center, 3.5);
  body.pad(standoffs, { length: 6 });

  // Screw holes from the top of the standoffs (z = 9) through the plate.
  const screwHoles = body.newSketch('XY_Plane', { offset: 9 });
  for (const center of holes) screwHoles.addCircle(center, 1.25);
  body.pocket(screwHoles, { throughAll: true });

  // Ventilation slots beside the board.
  const vents = body.newSketch('XY_Plane', { offset: 3 });
  for (const x of [82, 88, 94]) vents.addSlot({ x, y: 15 }, { x, y: 55 }, 1.5);
  body.pocket(vents, { throughAll: true });

  return doc;
}
