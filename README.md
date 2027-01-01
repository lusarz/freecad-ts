# freecad-ts

[![npm](https://img.shields.io/npm/v/freecad-ts)](https://www.npmjs.com/package/freecad-ts)
[![license](https://img.shields.io/npm/l/freecad-ts)](./LICENSE)
[![sponsor](https://img.shields.io/github/sponsors/lusarz?label=sponsor&logo=githubsponsors)](https://github.com/sponsors/lusarz)

Generate [FreeCAD](https://www.freecad.org/) parts from TypeScript, as native `.FCStd` files with a
real feature tree. Open the file and you get a Body with its sketches, Pads and Pockets, ready to
keep editing in FreeCAD, not a mesh or a STEP export.

**Website:** [freecad-ts.dev](https://freecad-ts.dev), with the
[docs](https://freecad-ts.dev/docs/) and [examples](https://freecad-ts.dev/examples/) to download.

**Try it in your browser:**
[![Open in StackBlitz](https://developer.stackblitz.com/img/open_in_stackblitz.svg)](https://stackblitz.com/github/lusarz/freecad-ts/tree/main/playground?file=src/part.ts)
Edit the part's code and download the `.FCStd` file, no install needed.

![examples/enclosure-lid.ts opened in FreeCAD: the model tree shows the Body with its Pads and Pockets](./docs/images/enclosure-lid.png)

## Why

- **Editable output.** Code-CAD tools such as OpenSCAD, JSCAD or CadQuery export finished
  geometry (STL, STEP). freecad-ts writes FreeCAD's own project format, so the result is a
  parametric model you can open, inspect and change by hand.
- **Plain TypeScript, no geometry kernel.** No WASM, no native code, one small runtime
  dependency, about 32 KB gzipped. Generate parts from scripts, build tools, tests or a web page.
- **Checked against FreeCAD itself.** The test suite opens generated files in FreeCAD 1.1.4, has
  FreeCAD rebuild every feature from its sketch, and requires the result to match the stored
  geometry exactly.

## Installation

```sh
npm install freecad-ts
```

Works in Node.js 20 or newer and in browsers (through any bundler). The package is ESM-only and
ships its own TypeScript types. `saveFCStd()` writes to disk, so it is Node-only; in a browser,
`doc.toArchive()` gives you the file's bytes:

```ts
const blob = new Blob([doc.toArchive()], { type: 'application/zip' });
```

## Quick start

```ts
import { FreeCADDocument, saveFCStd } from 'freecad-ts';

const doc = new FreeCADDocument({ label: 'Plate' });
const body = doc.addBody();

// Sketch a rounded rectangle on the XY plane and pad it 3 mm up.
const outline = body.newSketch('XY_Plane');
outline.addRoundedRectangle(0, 0, 60, 40, 4);
const plate = body.pad(outline, { length: 3 });

// Sketch four circles on the plate's top face and cut them through it. The sketch follows the
// Pad: change the Pad's length in FreeCAD and the holes still go all the way through.
const holes = body.newSketch('XY_Plane', { onTopOf: plate });
holes
  .addCircle({ x: 6, y: 6 }, 1.6)
  .addCircle({ x: 54, y: 6 }, 1.6)
  .addCircle({ x: 6, y: 34 }, 1.6)
  .addCircle({ x: 54, y: 34 }, 1.6);
body.pocket(holes, { throughAll: true });

await saveFCStd(doc, 'plate.FCStd');
```

Open `plate.FCStd` in FreeCAD and you'll find the Body, both sketches, the Pad and the Pocket.

## Examples

Complete parts in [`examples/`](./examples), each verified in FreeCAD by the test suite:

| Example                                             | What it shows                                                                            |
| --------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| [`l-bracket.ts`](./examples/l-bracket.ts)           | An L profile padded from `XZ_Plane`, holes cut from two other planes, an adjustment slot |
| [`enclosure-lid.ts`](./examples/enclosure-lid.ts)   | Screw holes, a display window, a label recess and a ring-shaped locating lip             |
| [`mounting-plate.ts`](./examples/mounting-plate.ts) | Standoffs padded on a plate, screw holes through them, ventilation slots                 |

In a clone of this repo, `npm run examples` writes them all to `examples/output/` (needs Node.js
22.18 or newer, which runs TypeScript directly).

## What's supported

- **Bodies** (`PartDesign::Body`), optionally placed anywhere in the document, and `Part::Box`.
- **Sketches** on `XY_Plane`, `XZ_Plane` or `YZ_Plane`, with an offset along the plane's normal
  or on top of a Pad (`onTopOf`, an expression that follows the Pad's length when you edit it):
  lines, polygons, circles, arcs, slots and rounded rectangles, several loops per sketch.
- **Pad** and **Pocket** (by length or through all), in any order: a first Pad, then any number
  of Pockets and further Pads (bosses), on any of the three planes. Loops may be nested, overlap
  each other or cross the part's outline.

Not yet: other object types (`Part::Cylinder`, fillets, chamfers, general booleans), Pad/Pocket
`Reversed`/`Midplane`/`TwoLengths`, sketches on faces or custom datum planes, holes that meet a
round wall at an angle, and colours or other view settings (files open with the whole part in view, in
FreeCAD's default colours). See
[`docs/implementation-strategy.md`](./docs/implementation-strategy.md) for the details.

## API tour

One Body that uses every feature, with comments:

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
const block = body.pad(sketch, { length: 10 });

// Pockets: sketch on top of the pad, then cut. With onTopOf the sketch follows the pad's length when
// you edit it in FreeCAD; { offset: 10 } would put it at a fixed height instead.
const top = body.newSketch('XY_Plane', { onTopOf: block });
top.addRectangle(5, 5, 10, 10).addRectangle(25, 5, 10, 10); // two loops, two cuts
body.pocket(top, { length: 4 }); // or { throughAll: true }

// Circles: round holes, round pockets, round pads.
const holes = body.newSketch('XY_Plane', { onTopOf: block });
holes.addCircle({ x: 3, y: 3 }, 1.6).addCircle({ x: 37, y: 3 }, 1.6);
body.pocket(holes, { throughAll: true });

// More pads add bosses (here a standoff on top of the 10 mm pad); pocket a hole through it after.
const standoff = body.newSketch('XY_Plane', { onTopOf: block });
standoff.addCircle({ x: 35, y: 15 }, 3.5);
body.pad(standoff, { length: 6 });

// Arcs: slots, rounded rectangles, or addArc() inside a loop of lines.
const slots = body.newSketch('XY_Plane', { onTopOf: block });
slots.addSlot({ x: 5, y: 15 }, { x: 12, y: 15 }, 1.6);
body.pocket(slots, { throughAll: true });

// Nested cuts: a bearing seat with an axle hole through its floor.
const seat = body.newSketch('XY_Plane', { onTopOf: block });
seat.addCircle({ x: 20, y: 10 }, 4);
body.pocket(seat, { length: 4 });
const axle = body.newSketch('XY_Plane', { onTopOf: block });
axle.addCircle({ x: 20, y: 10 }, 1.5);
body.pocket(axle, { throughAll: true });

// Other planes: a bore along X through the block, from a sketch on YZ_Plane at x = 40.
const bore = body.newSketch('YZ_Plane', { offset: 40 });
bore.addCircle({ x: 10, y: 3 }, 1.5);
body.pocket(bore, { length: 12 });

// Loops may cross the outline: an open notch in the edge.
const notch = body.newSketch('XY_Plane', { onTopOf: block });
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

## Support

If freecad-ts saves you time, consider [sponsoring its development](https://github.com/sponsors/lusarz).
Bug reports and feature requests in [issues](https://github.com/lusarz/freecad-ts/issues) help
too.

## License

[Apache-2.0](./LICENSE) © 2026 Lukasz Usarz — see also [`NOTICE`](./NOTICE).
