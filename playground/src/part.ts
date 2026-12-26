import { FreeCADDocument } from 'freecad-ts';

/**
 * The part this playground builds: a lid for an 80 x 50 mm electronics enclosure. Change
 * anything below and save — the preview rebuilds it. Ideas: make the plate bigger, move the
 * display window, add another hole, or change the lip's height.
 */
export function build(): FreeCADDocument {
  const doc = new FreeCADDocument({ label: 'Enclosure lid' });
  const body = doc.addBody();

  // The plate: a rounded rectangle on the XY plane, padded 3 mm up.
  const plate = body.newSketch('XY_Plane');
  plate.addRoundedRectangle(0, 0, 80, 50, 4);
  const platePad = body.pad(plate, { length: 3 });

  // Cut through the plate from its top face: four M3 screw holes, a display window and a hole for
  // a push button. onTopOf keeps the sketch on that face when you change the plate's thickness,
  // here or in FreeCAD.
  const cutouts = body.newSketch('XY_Plane', { onTopOf: platePad });
  cutouts
    .addCircle({ x: 5, y: 5 }, 1.6)
    .addCircle({ x: 75, y: 5 }, 1.6)
    .addCircle({ x: 5, y: 45 }, 1.6)
    .addCircle({ x: 75, y: 45 }, 1.6);
  cutouts.addRectangle(16, 18, 36, 20);
  cutouts.addCircle({ x: 62, y: 28 }, 3.5);
  body.pocket(cutouts, { throughAll: true });

  // A 0.6 mm deep recess for a label, below the display window.
  const label = body.newSketch('XY_Plane', { onTopOf: platePad });
  label.addRoundedRectangle(16, 11, 36, 5, 1);
  body.pocket(label, { length: 0.6 });

  // A locating lip on top: two nested loops make a ring, padded 3 mm.
  const lip = body.newSketch('XY_Plane', { onTopOf: platePad });
  lip.addRoundedRectangle(8, 8, 64, 34, 3).addRoundedRectangle(9.6, 9.6, 60.8, 30.8, 1.4);
  body.pad(lip, { length: 3 });

  return doc;
}
