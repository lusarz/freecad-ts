# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project

`freecad-ts` is a TypeScript library for writing `.FCStd` files that FreeCAD can open natively —
i.e. generating FreeCAD's own zip+XML project format directly, not exporting through a neutral
format like STEP. **No document-writing functionality has been implemented yet** — the repo
currently holds format research (`docs/`) and a project scaffold (`src/index.ts` is a placeholder
export). Read `docs/README.md` and `docs/implementation-strategy.md` before writing library code;
they contain load-bearing findings (e.g. FreeCAD does not recompute geometry on file open) that
should drive the design, not be rediscovered.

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

Run a single test file: `npx vitest run tests/index.test.ts`. Run tests matching a name:
`npx vitest run -t "pattern"`.

## Architecture

The format research (`docs/`) frames this as two distinct problems, and the planned source layout
should keep them separate:

1. **The FreeCAD document container** (`Document.xml`, `GuiDocument.xml`, the zip itself, and the
   property/object XML serialization model) — this is the part genuinely owned by this library.
   `docs/document-xml-schema.md` and `docs/property-serialization.md` document the exact XML shape
   for every property type and object structure, sourced from reading FreeCAD's own C++
   (`src/App/PropertyStandard.cpp`, `src/App/PropertyLinks.cpp`, etc.) directly — treat these docs
   as close to ground truth, not as a rough guide.
2. **Geometry** (the `.brp` BRep file every shape-bearing object needs). `docs/geometry-and-brep.md`
   establishes, by tracing FreeCAD's actual restore path in `src/App/Document.cpp`, that **FreeCAD
   never recomputes a shape on file load** — so a correct `.brp` file must be written for every
   `Part::PropertyPartShape` property at save time; there is no shortcut where writing parametric
   properties alone produces correct geometry on open. The recommended approach (see
   `docs/implementation-strategy.md`) is to delegate geometry construction and BRep export to a
   WASM OpenCascade binding (`opencascade.js` / `occt-wasm` / `libcascade`) rather than
   hand-rolling a BRep/NURBS writer — hand-written BRep is only reasonable for simple analytic
   primitives (box/cylinder/sphere/cone/torus), which is where the research docs suggest starting.

`docs/implementation-strategy.md` lays out the intended phasing (Phase 0: hand-validate the
container format against a real FreeCAD before writing code; Phase 1: container + analytic
primitives; Phase 2: OCCT-WASM geometry kernel; Phase 3: `GuiDocument.xml`/view-state support) and
a list of open risks that were *not* resolved during research (no local FreeCAD install was
available to verify against) — check that list before assuming something "should just work."

`docs/samples/` holds real `.FCStd` files (one third-party, two official FreeCAD examples) used as
ground truth during research, plus one pre-extracted (`Test-extracted/`) for easy reading. These
are good candidates for round-trip test fixtures once a reader/writer exists.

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
