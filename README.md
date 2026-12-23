# freecad-ts

[![npm](https://img.shields.io/npm/v/freecad-ts)](https://www.npmjs.com/package/freecad-ts)
[![license](https://img.shields.io/npm/l/freecad-ts)](./LICENSE)

A TypeScript library for writing `.FCStd` files that [FreeCAD](https://www.freecad.org/) can open
natively — not just a neutral-format exporter (STEP/IGES), but a writer of FreeCAD's own
zip+XML project format.

**Status**: early. `Part::Box` works end to end, and so does a FreeCAD-like sketch-then-pad
workflow (lines, arcs and circles; a first pad per body, then pockets and further pads on any
standard plane — X, Y or Z — that may cross the outline and each other) — both have
geometry verified
against real FreeCAD output, byte-for-byte where a real file exists to check against
(`Part::Box`) and numerically where it doesn't (the general prism/wire writers the sketch/pad
workflow needs). Generated files open in a real FreeCAD 1.1.4 (headless `freecadcmd`): valid
solids, expected volumes, and FreeCAD's recompute agrees with the stored geometry
(`tests/freecad-open.test.ts`, which runs when `freecadcmd` is installed). No other object type
exists yet, there's no `GuiDocument.xml`/view-state support, and the FreeCAD GUI has only been
checked by hand — see [`docs/implementation-strategy.md`](./docs/implementation-strategy.md).

## Installation

```sh
npm install freecad-ts
```

Requires Node.js 20 or newer. The package is ESM-only and ships its own TypeScript types.

## Usage

```ts
import { FreeCADDocument, rotationFromAxisAngle, saveFCStd } from 'freecad-ts';

const doc = new FreeCADDocument({ label: 'My Part' });

// Part::Box, directly:
doc.addBox({ length: 10, width: 20, height: 30 });

// ...or build a Body the way you would in FreeCAD: sketch, then pad. A Body can be placed
// anywhere (rotationFromAxisAngle builds the rotation); sketches stay body-local.
const body = doc.addBody({
  placement: {
    position: { x: 50, y: 0, z: 0 },
    rotation: rotationFromAxisAngle({ x: 0, y: 0, z: 1 }, 90),
  },
});
const sketch = body.newSketch('XY_Plane');
sketch.addRectangle(0, 0, 40, 20);
body.pad(sketch, { length: 10 });

// Pockets: sketch on the same plane (here on top of the pad), then cut.
const top = body.newSketch('XY_Plane', { offset: 10 });
top.addRectangle(5, 5, 10, 10).addRectangle(25, 5, 10, 10); // two loops, two cuts
body.pocket(top, { length: 4 }); // or { throughAll: true }

// Circles: round holes, round pockets, round pads.
const holes = body.newSketch('XY_Plane', { offset: 10 });
holes.addCircle({ x: 3, y: 3 }, 1.6).addCircle({ x: 37, y: 3 }, 1.6);
body.pocket(holes, { throughAll: true });

// More pads add bosses (here a standoff on top of the 10 mm pad); pocket a hole through it after.
const standoff = body.newSketch('XY_Plane', { offset: 10 });
standoff.addCircle({ x: 35, y: 15 }, 3.5);
body.pad(standoff, { length: 6 });

// Arcs: slots, rounded rectangles, or addArc() inside a loop of lines.
const slots = body.newSketch('XY_Plane', { offset: 10 });
slots.addSlot({ x: 5, y: 15 }, { x: 12, y: 15 }, 1.6);
body.pocket(slots, { throughAll: true });

// Nested cuts: a bearing seat with an axle hole through its floor.
const seat = body.newSketch('XY_Plane', { offset: 10 });
seat.addCircle({ x: 20, y: 10 }, 4);
body.pocket(seat, { length: 4 });
const axle = body.newSketch('XY_Plane', { offset: 10 });
axle.addCircle({ x: 20, y: 10 }, 1.5);
body.pocket(axle, { throughAll: true });

// Other planes: a bore along X through the block, from a sketch on YZ_Plane at x = 40.
const bore = body.newSketch('YZ_Plane', { offset: 40 });
bore.addCircle({ x: 10, y: 3 }, 1.5);
body.pocket(bore, { length: 12 });

// Loops may cross the outline: an open notch in the edge.
const notch = body.newSketch('XY_Plane', { offset: 10 });
notch.addRectangle(18, -1, 4, 4);
body.pocket(notch, { length: 3 });

await saveFCStd(doc, 'my-part.FCStd');
```

## Development

The dev tooling (ESLint, Prettier and TypeScript configs) comes from private `@lusarz/*` packages
on GitHub Packages, so `npm install` in a fresh clone fails without access to them. Outside
contributions aren't set up yet — bug reports and feature requests are welcome as
[issues](https://github.com/lusarz/freecad-ts/issues).

```sh
npm install
npm test          # run the test suite once (vitest)
npm run dev        # run tests in watch mode
npm run typecheck  # tsc --noEmit
npm run lint       # eslint .
npm run format     # prettier --write .
npm run build      # emit dist/ (ESM + .d.ts)
```

## Documentation

Start with [`docs/README.md`](./docs/README.md) — it indexes the format research
(container structure, `Document.xml`/`GuiDocument.xml` schema, property serialization, the BRep
geometry format) and links to real sample `.FCStd` files under [`docs/samples/`](./docs/samples)
used as ground truth.

## License

[Apache-2.0](./LICENSE) © 2026 Lukasz Usarz — see also [`NOTICE`](./NOTICE).
