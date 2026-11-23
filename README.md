# freecad-ts

A TypeScript library for writing `.FCStd` files that [FreeCAD](https://www.freecad.org/) can open
natively — not just a neutral-format exporter (STEP/IGES), but a writer of FreeCAD's own
zip+XML project format.

**Status**: pre-implementation. The file format has been researched (see [`docs/`](./docs)) and
the project scaffold is in place; no document-writing functionality exists yet. See
[`docs/implementation-strategy.md`](./docs/implementation-strategy.md) for the plan.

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
