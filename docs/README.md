# FreeCAD `.FCStd` File Format — Research

Research notes for building a TypeScript library that writes `.FCStd` files
FreeCAD can open natively (not just re-import via a neutral format like STEP).

**Method:** no FreeCAD installation was available in this environment, so findings
are grounded in three complementary sources, cross-checked against each other:

1. **Real sample files**, downloaded and unzipped byte-for-byte (see [`samples/`](./samples)):
   - `Test.FCStd` — PartDesign Body/Sketch/Pad + Part primitives + App::Link (27 KB, FreeCAD ~0.21, 2022/2023)
   - `EngineBlock.FCStd` — official FreeCAD example, Part primitives + booleans (87 KB, FreeCAD 26.3/2026)
   - `draft_test_objects.FCStd` — official FreeCAD example, Draft workbench objects (122 KB, FreeCAD 26.3/2026)
   - `Circles.FCStd` — written by FreeCAD 1.1.4 itself from `circles.py` (2026-11-27): a plate padded
     from a sketch with a round hole, a round blind pocket, and a padded circle (cylinder). Ground
     truth for circle/cylinder/seam BRep records
   - `Arcs.FCStd` — written by FreeCAD 1.1.4 from `arcs.py`: a rounded-rectangle pad with a slot
     through it. Ground truth for arc edges and partial cylinder faces
2. **FreeCAD C++ source** (`src/App/*.cpp`, `src/Mod/Part/App/PropertyTopoShape.cpp`), fetched from
   the `FreeCAD/FreeCAD` GitHub `main` branch and read directly — this is the actual read/write code,
   not a description of it.
3. **Official docs**: the OCCT BRep format specification, the FreeCAD wiki, and FreeCAD forum/DevTalk threads.

Two FreeCAD versions roughly four years apart (2022 vs. 2026) were deliberately compared; the core
`Document.xml`/`GuiDocument.xml` schema (`SchemaVersion="4"`) is stable across both, which is a good sign
for targeting it. The things that *did* change between versions are called out explicitly (e.g. `ShapeAppearance`
replacing `DiffuseColor`/`ShapeColor` as of FreeCAD ~1.0).

## Documents

| File | Covers |
|---|---|
| [`fcstd-container-format.md`](./fcstd-container-format.md) | The zip container: what files go in it, naming conventions, what's optional |
| [`document-xml-schema.md`](./document-xml-schema.md) | `Document.xml`: root element, document properties, object graph, object data, extensions |
| [`property-serialization.md`](./property-serialization.md) | How every property type (`App::Property*`, `Part::Property*`) maps to XML, with real examples |
| [`geometry-and-brep.md`](./geometry-and-brep.md) | How shape geometry (`.brp` files) works, the OCCT BRep ASCII format, and **why this is the hard part** |
| [`gui-document-xml.md`](./gui-document-xml.md) | `GuiDocument.xml`: ViewProviders, camera, colors/materials, and why visibility must be written |
| [`implementation-strategy.md`](./implementation-strategy.md) | **Start here for the "so what do we build" answer** — recommended architecture, phasing, open risks |

## The single most important finding

> **FreeCAD does not recompute geometry on load.** `Document::restore()` →
> `afterRestore()` never calls `recompute()`/`execute()` on an untouched object (verified by
> reading `src/App/Document.cpp` directly — see [`geometry-and-brep.md`](./geometry-and-brep.md)).
> So a `Part::Box` with correct `Length`/`Width`/`Height` properties but **no `Box.Shape.brp` file**
> opens with an **empty/missing shape**, not a recomputed one. Any object with a `Shape`
> property needs a real, valid BRep file written alongside it — we cannot shortcut geometry by
> only writing parametric properties and hoping FreeCAD fills in the blanks.

This single fact drives most of the architecture recommendation in `implementation-strategy.md`:
hand-rolling a general BRep/NURBS writer in TypeScript is a multi-year undertaking, but we don't have
to — a WASM OpenCascade binding (`opencascade.js` / `occt-wasm` / `libcascade`) can build real
geometry and emit real OCCT-native BRep text, which we can embed in the `.FCStd` we assemble.
