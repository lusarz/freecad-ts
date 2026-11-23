# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project

`freecad-ts` is a TypeScript library for writing `.FCStd` files that FreeCAD can open natively —
i.e. generating FreeCAD's own zip+XML project format directly, not exporting through a neutral
format like STEP. **Current scope: `Part::Box` only** (`FreeCADDocument.addBox()`) — its BRep
geometry is verified byte-for-byte against real FreeCAD output (`tests/brep/box.test.ts`), but no
other object type, no `GuiDocument.xml`, and — importantly — nobody has yet opened a
library-written file in an actual FreeCAD (see `docs/implementation-strategy.md`'s "Open risks").
Read `docs/README.md` and `docs/implementation-strategy.md` ("Implementation status") before
writing more library code; the `docs/` research contains load-bearing findings (e.g. FreeCAD does
not recompute geometry on file open, and a `Placement` is applied via a single shared BRep
`Location` rather than baked into geometry) that should drive the design, not be rediscovered.

## Commands

```sh
npm test            # run the test suite once (vitest run)
npm run dev          # vitest in watch mode
npm run typecheck    # tsc --noEmit (uses tsconfig.json, includes src + tests)
npm run lint         # eslint . (flat config, type-aware for **/*.ts)
npm run format       # prettier --write . (scoped to code; docs/ is prettier-ignored, see below)
npm run format:check
npm run build        # tsc -p tsconfig.build.json -> dist/ (ESM + .d.ts, excludes tests)
```

Run a single test file: `npx vitest run tests/brep/box.test.ts`. Run tests matching a name:
`npx vitest run -t "pattern"`.

## Architecture

The format research (`docs/`) frames this as two distinct problems, and the source layout keeps
them separate:

1. **The FreeCAD document container** (`Document.xml`, the zip itself, the property/object XML
   serialization model) — `src/document/` (the `FreeCADDocument` public class in `document.ts`,
   the `Document.xml` renderer in `xml-writer.ts`, shared types in `types.ts`), `src/xml/`
   (`property.ts` renders each supported `PropertyValue` variant to its exact XML shape,
   `escape.ts` for attribute escaping), `src/container/zip.ts` (zip assembly via `fflate`). This is
   the part genuinely owned by this library. `docs/document-xml-schema.md` and
   `docs/property-serialization.md` document the exact XML shape for every property type and
   object structure, sourced from reading FreeCAD's own C++ directly — treat them as close to
   ground truth, and extend `PropertyValue`/`renderProperty` by looking a new type up there (or in
   a real sample file) rather than guessing its shape. `GuiDocument.xml` isn't implemented at all
   yet (Phase 3 — see `docs/implementation-strategy.md`); FreeCAD builds default view providers
   for every object when it's absent, so this isn't currently needed for a file to open.
2. **Geometry** (the `.brp` BRep file every shape-bearing object needs) — `src/brep/` (`box.ts`
   generates a `Part::Box`'s BRep text; `box-template.ts` holds the real-FreeCAD-file-derived
   template it fills in — see its doc comment and `docs/geometry-and-brep.md` before touching
   either; `format.ts` has the two numeric-precision formatters BRep text needs) and `src/math/`
   (`Vector3`/`Quaternion`/`Placement`, including the quaternion→rotation-matrix conversion BRep
   `Locations` entries need). `docs/geometry-and-brep.md` establishes, by tracing FreeCAD's actual
   restore path in `src/App/Document.cpp` (the FreeCAD source, not this repo), that **FreeCAD never
   recomputes a shape on file load** — so a correct `.brp` file must be written for every
   `Part::PropertyPartShape` property at save time. Only `Part::Box` is implemented; adding another
   analytic primitive (`Part::Cylinder`/`Sphere`/`Cone`) means repeating `box-template.ts`'s
   approach (template a real FreeCAD-written file for that type, verify the round-trip, test
   against a second independent real sample) — do not hand-derive BRep topology from the format
   spec from scratch, the orientation-sign bookkeeping is exactly where that goes wrong silently.
   Beyond simple primitives (booleans, fillets, sketches, NURBS), the recommended approach (see
   `docs/implementation-strategy.md`) is to delegate to a WASM OpenCascade binding
   (`opencascade.js` / `occt-wasm` / `libcascade`) rather than extending the hand-rolled approach.

`docs/implementation-strategy.md`'s "Implementation status" section is the source of truth for
what's actually done vs. planned — check it (and "Open risks" below it) before assuming something
"should just work," especially: **no one has yet opened a file this library wrote in a real
FreeCAD** (no local install was available during development).

`docs/samples/` holds real `.FCStd` files (one third-party, two official FreeCAD examples) used as
ground truth during research — and, now, as test fixtures (`tests/brep/box.test.ts` unzips
`EngineBlock.FCStd` directly and compares against it) — plus one pre-extracted
(`Test-extracted/`) for easy reading without unzipping.

## Toolchain notes specific to this repo

- ESM-only package (`"type": "module"` in package.json) — no CJS build or dual-package concerns.
- `tsconfig.json` is the editor/typecheck/test config (includes `src` + `tests`); `tsconfig.build.json`
  extends it, sets `rootDir: "src"`, and excludes tests — that split exists because `rootDir`
  can't simultaneously be `src` while `tests/` is also included for typechecking.
- ESLint's type-aware rules (`tseslint.configs.recommendedTypeChecked`) are scoped to `files:
['**/*.ts']` only, specifically so `eslint.config.js` itself (a `.js` file, not part of any
  tsconfig project) doesn't fail `projectService` resolution.
- `docs/**` is excluded from Prettier (`.prettierignore`) — the markdown there is research prose
  with deliberately structured tables/examples, not code; don't reformat it as a side effect of
  running `npm run format` on the whole repo.
