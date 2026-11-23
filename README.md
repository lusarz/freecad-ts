# freecad-ts

A TypeScript library for writing `.FCStd` files that [FreeCAD](https://www.freecad.org/) can open
natively — not just a neutral-format exporter (STEP/IGES), but a writer of FreeCAD's own
zip+XML project format.

**Status**: early. `Part::Box` works end to end — its BRep geometry is verified byte-for-byte
against real FreeCAD output (see `tests/brep/box.test.ts`) — but no other object type exists yet,
there's no `GuiDocument.xml`/view-state support, and nobody has yet opened a file this library
wrote in an actual FreeCAD (no local install was available during development — see
[`docs/implementation-strategy.md`](./docs/implementation-strategy.md)'s "Open risks" and "Phase
0"). Treat that as the next thing to do before relying on this for anything real.

```ts
import { FreeCADDocument, saveFCStd } from 'freecad-ts';

const doc = new FreeCADDocument({ label: 'My Part' });
doc.addBox({ length: 10, width: 20, height: 30 });
await saveFCStd(doc, 'my-part.FCStd');
```

## Development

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
