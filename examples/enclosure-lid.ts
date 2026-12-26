import { FreeCADDocument } from 'freecad-ts';

/**
 * A lid for an 80 x 50 mm electronics enclosure: a rounded plate with four corner screw holes, a
 * window for a display, a hole for a push button, a shallow recess for a label, and a locating
 * lip (a ring-shaped boss) that keeps the lid centred on the box.
 */
export function build(): FreeCADDocument {
  const doc = new FreeCADDocument({ label: 'Enclosure lid' });
  const body = doc.addBody();

  const plate = body.newSketch('XY_Plane');
  plate.addRoundedRectangle(0, 0, 80, 50, 4);
  const platePad = body.pad(plate, { length: 3 });

  // Through the plate, sketched on its top face: M3 screw holes, display window, button.
  const cutouts = body.newSketch('XY_Plane', { onTopOf: platePad });
  for (const [x, y] of [
    [5, 5],
    [75, 5],
    [5, 45],
    [75, 45],
  ] as const) {
    cutouts.addCircle({ x, y }, 1.6);
  }
  cutouts.addRectangle(16, 18, 36, 20);
  cutouts.addCircle({ x: 62, y: 28 }, 3.5);
  body.pocket(cutouts, { throughAll: true });

  // A 0.6 mm deep recess for a label, below the display window.
  const label = body.newSketch('XY_Plane', { onTopOf: platePad });
  label.addRoundedRectangle(16, 11, 36, 5, 1);
  body.pocket(label, { length: 0.6 });

  // The locating lip: a 1.6 mm wall, 3 mm tall, inset 8 mm from the edge. Two nested loops
  // make a ring.
  const lip = body.newSketch('XY_Plane', { onTopOf: platePad });
  lip.addRoundedRectangle(8, 8, 64, 34, 3).addRoundedRectangle(9.6, 9.6, 60.8, 30.8, 1.4);
  body.pad(lip, { length: 3 });

  return doc;
}
