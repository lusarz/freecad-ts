# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project

`freecad-ts` is a TypeScript library for writing `.FCStd` files that FreeCAD can open natively —
i.e. generating FreeCAD's own zip+XML project format directly, not exporting through a neutral
format like STEP. **Current scope**: `FreeCADDocument.addBox()` (`Part::Box`), and a FreeCAD-like
sketch-then-pad workflow — `addBody({ placement? })` → `body.newSketch(planeName)` → `sketch.addRectangle(...)`
→ `body.pad(sketch, { length })` → `body.pocket(sketch2, { length } | { throughAll })` —
sketch loops are polygons, full circles (`addCircle`) or paths of lines and arcs (`addArc`,
`addSlot`, `addRoundedRectangle`), several per sketch,
with an optional `offset` or `onTopOf` a pad (an expression, so the sketch follows the pad's length when edited in FreeCAD); a first Pad per Body
followed by any number of Pockets and further Pads (bosses) in any order, on any standard plane,
crossing the outline or each other. Two geometry paths: `src/brep/cut-prism.ts` (same plane, loops
nested or apart — used whenever it applies) and `src/brep/feature-solid.ts` (everything else, as
long as every intersection is a line or a circle; its doc comment has the rules). All
of it is tested, including geometry verified against real FreeCAD output where a real file exists
to check against (`Part::Box` — byte-for-byte, `tests/brep/box.test.ts`) and numerically where it
doesn't (the general prism/wire writers `Body`/`Sketch` use — `tests/brep/prism.test.ts`,
`wire.test.ts`, `cut-prism.test.ts`, `feature-solid.test.ts`). **Still missing**: any other object
type, view settings other than visibility and a starting camera, intersections that are neither lines nor circles (a hole meeting a round
wall at an angle), or anything else a real boolean would be needed for. The FreeCAD open test forces a
full rebuild and requires every object `Up-to-date` afterwards — a failed rebuild keeps the old
shape, which once hid a real bug. Generated files **do** open in a real FreeCAD 1.1.4 headless
(`tests/freecad-open.test.ts`, runs when `freecadcmd` is on PATH) and in its GUI
(`tests/freecad-gui.test.ts`, visibility and camera only, runs when `freecad` and `sway` are; the GUI was also
checked by hand, twice: the first found shapes loading `Touched` — see `ELEMENT_MAP_VERSION` in
`src/xml/property.ts` — and the second, `examples/enclosure-lid.ts` on 2026-12-23, found nothing). The first headless open found three bugs no unit test caught, so run it after touching any
writer. `tests/brep/topology.ts` checks BRep sub-shape references. Read `docs/README.md`
and `docs/implementation-strategy.md` ("Implementation status") before writing more library code;
the `docs/` research contains load-bearing findings (FreeCAD does not recompute geometry on file
open; a top-level object's `Placement` is applied via a single shared BRep `Location` rather than
baked into geometry, but a `PartDesign::Pad`'s _isn't_ — it bakes its sketch plane's placement
directly into geometry instead, since a Pad's own `Placement` property is always identity; a placed
Body's own shape is its Tip's with the body placement as the root `Location` — `placeBrepRoot`) that
should drive the design, not be rediscovered.

## Commands

```sh
npm test            # run the test suite once (vitest run)
npm run dev          # vitest in watch mode
npm run test:coverage # tests + coverage; fails below vitest.config.ts's thresholds (CI runs this)
npm run knip         # unused files, exports and dependencies (CI runs this)
npm run golden:record # before a refactor: record every geometry output of the suite (.golden/)
npm run golden:check  # after: fails unless every output is byte-identical (tests/golden/)
npm run typecheck    # tsc --noEmit (uses tsconfig.json, includes src + tests)
npm run lint         # eslint . (flat config, type-aware for **/*.ts); src/ also has complexity
                     # (15) and function-length (80) limits; split a function rather than
                     # disabling them (the one exception, renderProperty's switch, says why)
npm run lint:fix     # eslint . --fix
npm run format       # prettier --write . (scoped to code; docs/ is prettier-ignored, see below)
npm run format:check
npm run build        # tsc -p tsconfig.build.json -> dist/ (ESM + .d.ts, excludes tests)
npm run audit        # npm-project-kit's convention checks (also run in CI); tsconfig.json must stay
                     # plain JSON (no comments), or the kit can't parse it
```

Run a single test file: `npx vitest run tests/brep/box.test.ts` (or any other file under
`tests/`). Run tests matching a name: `npx vitest run -t "pattern"`.

## Architecture

The format research (`docs/`) frames this as two distinct problems, and the source layout keeps
them separate:

1. **The FreeCAD document container** (`Document.xml`, the zip itself, the property/object XML
   serialization model) — `src/document/` (`FreeCADDocument` in `document.ts` is the public entry
   point; `Body`/`Sketch` in `body.ts` implement the sketch-then-pad workflow; `origin.ts` has the
   fixed `App::Origin`/datum-plane placements and builds those objects; the `Document.xml`
   renderer is `xml-writer.ts`; shared types — including the `ObjectBuilder`/`DocumentContext`
   pattern that lets `Body` defer rendering its own object until `Group`/`Tip` are final, after
   sketches/pads are added to it — are in `types.ts`), `src/xml/` (`property.ts` renders each
   supported `PropertyValue` variant, including the sketch-specific `GeometryList`/
   `ConstraintList` ones, to its exact XML shape; `escape.ts` for attribute escaping),
   `src/sketch/types.ts` (the `SketchLineSegment`/`SketchConstraint`/`SketchPointRef` types
   `Sketch` and `property.ts` share), `src/container/zip.ts` (zip assembly via `fflate`). This is
   the part genuinely owned by this library. `docs/document-xml-schema.md` and
   `docs/property-serialization.md` document the exact XML shape for every property type and
   object structure, sourced from reading FreeCAD's own C++ directly — treat them as close to
   ground truth, and extend `PropertyValue`/`renderProperty` by looking a new type up there (or in
   a real sample file) rather than guessing its shape. `gui-xml-writer.ts`
   renders `GuiDocument.xml` with each object's visibility and a camera framing the document (`camera.ts`, from each
   object's `extent`): without that file the FreeCAD GUI
   opens every object hidden, and it must stay after every `.brp` in the archive or the GUI loads
   the shapes empty. Colours are still missing (Phase 3 — see
   `docs/implementation-strategy.md`).
2. **Geometry** (the `.brp` BRep file every shape-bearing object needs) — `src/brep/`: `box.ts`
   (a `Part::Box`'s BRep, filling in `box-template.ts`'s real-FreeCAD-file-derived template —
   read its doc comment and `docs/geometry-and-brep.md` before touching either), `solid.ts` (the
   general writer: closed solids bounded by planes and (partial) cylinders, line/circle/arc/seam
   edges, explicit topology — grammar read off `docs/samples/Circles.FCStd` and `Arcs.FCStd`, see
   `geometry-and-brep.md`'s "Circles" and "Arcs"; checks the shell is closed, consistently oriented and that
   edges lie on their faces), `polyhedron.ts` (planar faces given as vertex loops — orients them
   and derives edges, then calls `solid.ts`), `prism.ts` (N-sided right prism, a thin wrapper over
   `polyhedron.ts`), `cut-prism.ts` (what `Body.pad()`/`Body.pocket()` actually use: a prism minus
   straight cuts and bosses along its own axis, polygon, circle or line/arc loops,
   built directly since there's no boolean kernel — its doc comment lists the rules it enforces;
   see `geometry-and-brep.md`'s "Pad + Pocket without a boolean kernel"), `feature-solid.ts`
   (the general path `Body` falls back to when `CutPrism` can't build a feature: boundary
   evaluation of an ordered feature list — each carrier plane split by a 2D arrangement of lines
   and arcs, `src/math/arrangement.ts`, each cylinder by an angle × height grid, pieces kept where
   material is on one side only — see `geometry-and-brep.md`'s "Features on several planes";
   `feature-solid.ts` keeps the `Model` (surfaces, intersections, probing for material), and
   `src/brep/feature-solid/` its self-contained steps: `plane-faces.ts`/`cylinder-faces.ts` turn
   one surface's classified pieces into faces, `assemble.ts` shares edges, checks the shell and
   writes it, plus `clip.ts` (2D clipping), `frame.ts` and `shared.ts`),
   `wire.ts` (a sketch's
   loose-`Wire` shape (lines, arcs or one circle), or a `Compound` of wires for a multi-loop sketch — `Sketch.render()` uses
   this), `format.ts` (the two numeric-precision
   formatters BRep text needs, the shared `Locations`-entry writer `box.ts`/`wire.ts` both
   use, and `TShapeTable`, which `solid.ts`/`wire.ts` use to write `TShapes` records and resolve
   sub-shape references as `N - position + 1` once the total `N` is known — never number them
   while records are still being added). `src/math/` has `Vector3`/`Vector2`/`Quaternion`/`Placement`
   and `polygon.ts`/`path.ts`/`profile.ts` (strict 2D simple/inside/disjoint checks for polygon,
   circle and line/arc sketch loops), including the
   quaternion→rotation-matrix conversion and the `transformPoint`/`transformDirection` helpers
   that bake a placement directly into geometry (what `Body.pad()` needs — see below).
   `docs/geometry-and-brep.md` establishes, by tracing FreeCAD's actual restore path in
   `src/App/Document.cpp` (the FreeCAD source, not this repo), that **FreeCAD never recomputes a
   shape on file load** — so a correct `.brp` file must be written for every
   `Part::PropertyPartShape` property at save time. **Box vs. Pad apply `Placement` differently**:
   `box.ts` keeps geometry local and defers to a `Locations` entry (matching a real file); `Pad`'s
   own `Placement` property is always identity, so `Body.pad()` bakes the sketch plane's rotation
   straight into the extruded solid's coordinates instead — see `geometry-and-brep.md`'s
   "Generalizing beyond templating" section, this is easy to get backwards. Adding another
   analytic primitive (`Part::Cylinder`/`Sphere`/`Cone`) means repeating `box-template.ts`'s
   approach (template a real FreeCAD-written file for that type) — do not hand-derive _that_
   topology from the format spec from scratch, the orientation-sign bookkeeping is where it goes
   wrong silently; `prism.ts` is the exception precisely because no real file could substitute for
   deriving the general N-sided case directly. Full circles and arcs were added by hand the same
   way (grounded in a real FreeCAD file first, then checked against FreeCAD's rebuild). Beyond that
   (general booleans, 3D fillets, NURBS), the recommended approach (see
   `docs/implementation-strategy.md`) is still to delegate to a WASM OpenCascade binding
   (`opencascade.js` / `occt-wasm` / `libcascade`) rather than extending the hand-rolled approach
   further.

`docs/implementation-strategy.md`'s "Implementation status" section is the source of truth for
what's actually done vs. planned — check it (and "Open risks" below it) before assuming something
"should just work." Unit tests alone have proven insufficient: always also run
`npx vitest run tests/freecad-open.test.ts` with FreeCAD installed (it is skipped otherwise).

`examples/` holds complete example parts (each exports `build(): FreeCADDocument` and imports
`freecad-ts` by name — `tsconfig.json` `paths` and `vitest.config.ts` alias it to `src/index.ts`;
at runtime, `npm run examples`, Node self-references the built `dist/`). `tests/examples.ts` lists
them (a test checks the list matches the folder), and `tests/freecad-open.test.ts` opens every one
in FreeCAD — add a new example to that list, and keep the README's examples table in step.

`playground/` is the "Open in StackBlitz" demo: a standalone Vite project (own `package.json`,
`tsconfig.json`, `.stackblitzrc`) that installs `freecad-ts@latest` from npm — never the repo's
source — so it shows what users get. ESLint ignores it; its `src/part.ts` is in the root typecheck,
`tests/playground.test.ts` builds it and `tests/freecad-open.test.ts` opens it in FreeCAD. Its
`src/main.ts` (the preview page) is only checked by `npx tsc -p playground` after `npm install` there.

`docs/samples/` holds real `.FCStd` files (one third-party, two official FreeCAD examples, two written by FreeCAD 1.1.4 from `circles.py`/`arcs.py`) used as
ground truth during research — and, now, as test fixtures (`tests/brep/box.test.ts` unzips
`EngineBlock.FCStd` directly and compares against it) — plus one pre-extracted
(`Test-extracted/`) for easy reading without unzipping.

## Toolchain notes specific to this repo

- ESM-only package (`"type": "module"` in package.json) — no CJS build or dual-package concerns.
- `tsconfig.json` is the editor/typecheck/test config (includes `src`, `tests`, `examples` and
  `vitest.config.ts`); `tsconfig.build.json` extends it, sets `rootDir: "src"` and includes only
  `src` — that split exists because `rootDir` can't simultaneously be `src` while the rest is also
  included for typechecking.
- The library runs in browsers as well as Node: `src/` must not import Node built-ins (use web
  globals such as `crypto.randomUUID()`). The one exception, `saveFCStd`'s file write, goes
  through `#fs` — package.json `"imports"` maps it to `fs/promises` in Node and to
  `browser/fs.js` (a stub that throws) elsewhere; `browser/fs.d.ts` types it.
  `tests/browser.test.ts` bundles `src/index.ts` with esbuild for the browser to keep it that way.
- ESLint's type-aware rules (`tseslint.configs.recommendedTypeChecked`) are scoped to `files:
['**/*.ts']` only, specifically so `eslint.config.js` itself (a `.js` file, not part of any
  tsconfig project) doesn't fail `projectService` resolution.
- `docs/**` is excluded from Prettier (`.prettierignore`) — the markdown there is research prose
  with deliberately structured tables/examples, not code; don't reformat it as a side effect of
  running `npm run format` on the whole repo.
