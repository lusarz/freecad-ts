# Implementation Strategy

Synthesis of the other research docs into an actual plan. Read `README.md`'s "single most
important finding" first if you haven't.

## Implementation status

- **Done**: `Part::Box` end to end — `src/document/document.ts`'s `FreeCADDocument.addBox()`,
  `src/brep/box.ts`'s BRep writer, `src/document/xml-writer.ts`'s `Document.xml` writer, zip
  assembly (`src/container/zip.ts`). The BRep writer is tested against two independent real
  FreeCAD-written boxes from `docs/samples/EngineBlock.FCStd` (same object at a translation, a
  different rotated object) and matches byte-for-byte — see `tests/brep/box.test.ts` and the
  "Confirmed" section of `geometry-and-brep.md`.
- **Done**: a FreeCAD-like **sketch → pad** workflow — `FreeCADDocument.addBody()` (auto-creating
  its `App::Origin` + 6 standard datum objects, matching what FreeCAD itself does),
  `Body.newSketch(planeName)` returning a `Sketch` with `addLine`/`addRectangle`, and
  `Body.pad(sketch, { length })` (`src/document/body.ts`). Straight-edge profiles only. The general N-sided prism BRep writer (`src/brep/prism.ts`) and
  the sketch-as-loose-wire BRep writer (`src/brep/wire.ts`) are new, not templated off a single
  real file the way `box.ts` is — they're verified numerically instead (outward normals, exact
  vertex placement, record-count identities) in `tests/brep/prism.test.ts`/`wire.test.ts`, plus an
  end-to-end check against a *rotated* sketch plane in `tests/document-body.test.ts`. See
  `geometry-and-brep.md`'s "Generalizing beyond templating" and "Sketcher geometry and
  constraints" sections for what's grounded in real files vs. derived from first principles.
  Sketch constraints (`Coincident`/`Horizontal`/`Vertical`/`DistanceX`/`DistanceY`) are real,
  FreeCAD-recognized constraint records — see that doc's note on what "real constraints" means
  here (emitted together with already-consistent geometry, not solved from scratch; no 2D
  constraint solver exists in this library).
- **Done (2026-11-27)**: **Pad → Pocket chains** on one Body — `Body.pocket(sketch, { length } |
  { throughAll })`, sketches with several loops (a pad's inner loops become through-holes), and
  sketch offsets (`newSketch(plane, { offset })`). The resulting solids are built directly, not by
  a boolean, so only cuts along the pad's own axis are supported (same plane, loops strictly
  inside the outline and apart from each other, reaching the top or bottom face) — see
  `geometry-and-brep.md`, "Pad + Pocket without a boolean kernel". Verified in `freecadcmd`
  against FreeCAD's own rebuild of each feature.
- **Done (2026-12-26)**: **sketches that follow a Pad** — `newSketch(plane, { onTopOf: pad })`
  binds the sketch's `AttachmentOffset.Base.z` to the pad's sketch offset plus its `Length` with a
  FreeCAD expression, so editing the Pad in FreeCAD moves the sketch (a fixed `offset` stayed put,
  and a through-all pocket then no longer cut through). See `property-serialization.md`,
  "Expressions".
- **Done (2026-11-27)**: **full circles** in sketches (`Sketch.addCircle`): round through-holes
  (a pad's inner circles), round blind pockets and recesses, round pads (cylinders, tubes), mixed
  with polygon loops, under the same Pad/Pocket rules. Written by `src/brep/solid.ts` (planes +
  cylinders, line/circle/seam edges), grounded in a FreeCAD 1.1.4 file
  (`docs/samples/Circles.FCStd`) and checked against FreeCAD's own rebuild — see
  `geometry-and-brep.md`, "Circles".
- **Done (2026-11-27)**: **nested cuts** — a cut strictly inside another (bearing seat with an
  axle hole through its floor, counterbore, seat over a bottom recess), in any pocket order.
  `cut-prism.ts` works on a loop containment tree; see `geometry-and-brep.md`, "Nested cuts".
- **Done (2026-11-27)**: **the same loop cut from both faces** — e.g. a bearing seat pocketed
  into the top and an identical one into the bottom, a wall left between (found by rc-car:
  identical loops were rejected as "touching"). Steps whose loops are equal (`loopsEqual`, any
  start point/direction) share one node of the containment tree; the per-region interval logic
  already handled the depths. Verified in `freecadcmd`.
- **Done (2026-11-27)**: **arcs** in sketch loops (`addArc`, `addSlot`, `addRoundedRectangle`):
  slots, rounded outlines and pockets, concave fillets, D-shapes, under the same Pad/Pocket/boss
  rules. Arc walls are partial cylinders; see `geometry-and-brep.md`, "Arcs".
- **Done (2026-11-27)**: **bosses** — further `pad()` calls after the first add material (a
  standoff, a rib, a pin, stacked bosses), freely mixed with pockets in any order. Same plane as
  the first pad, loops strictly inside its outline. See `geometry-and-brep.md`, "Bosses".
- **Done (2026-11-27)**: **Body placement** — `addBody({ placement })` (with
  `rotationFromAxisAngle`) positions a whole Body; everything inside stays body-local, as in a real
  file. See `geometry-and-brep.md`, "Body placement". (No `App::Part` grouping yet.)
- **Done (2026-11-27)**: **features on other planes, and loops touching or crossing the
  outline** (requested by rc-car) — Pockets and Pads on any standard plane after the first Pad
  (a bore along X through a boss under an XY plate, a channel with snap lips, notches through
  walls), open notches and slots, overlapping cuts, bosses overhanging the edge, ring-shaped
  sketches after the first Pad. Built by `src/brep/feature-solid.ts` (boundary evaluation, no
  kernel) whenever `CutPrism` can't; every place two feature surfaces meet must be a line or a
  circle, so a round wall crossed at an angle (a radial set screw into a round hub) is rejected.
  See `geometry-and-brep.md`, "Features on several planes". Verified in `freecadcmd` with the
  stored and rebuilt solids' symmetric difference = 0.
- **Not done**: any other object type (`Part::Cylinder`, general booleans, splines/ellipses in
  a sketch, sketch constraints for arcs/circles, intersections that are neither lines nor
  circles — a hole meeting a round wall at an angle, a tangent contact in the middle of a face —
  features on a datum plane or face that isn't a standard plane, Pad/Pocket `Reversed`,
  `Midplane` or `TwoLengths`), no
  view settings beyond visibility and a starting camera (`GuiDocument.xml`), no dependency graph
  (`Dependencies="0"` always, relying on callers adding objects in a valid order — Body/Sketch/Pad
  maintain this themselves by construction).
- **Verified in a real FreeCAD (2026-11-27, FreeCAD 1.1.4, headless `freecadcmd`)**: a box, a
  concave 8-sided pad on `XY_Plane` and a rectangle pad on `XZ_Plane` load as valid solids with the
  expected volumes, FreeCAD's recompute rebuilds each pad from its sketch to the same volume, and
  the sketches solve without conflicts (`tests/freecad-open.test.ts`, skipped when `freecadcmd`
  isn't installed). Getting there needed three fixes: the missing empty `<StringHasher2>`
  (`document-xml-schema.md`), the BRep sub-shape reference numbering in `prism.ts`/`wire.ts` and
  the `DistanceX`/`DistanceY` constraint codes (both in `geometry-and-brep.md`). Found by the
  `rc-car` sketch in `~/Arduino/projects/rc-car`, which uses this library for 3D-print parts.
  The same project then opened a generated file in the FreeCAD 1.1.4 **GUI**: it loads, but asked "Some documents require recomputation
  for migration purposes [...] Recompute now?" because every shape object loaded as `Touched`.
  Cause: the shapes' empty `ElementMap=""` version attribute; fixed by writing FreeCAD 1.1's
  version string (`ELEMENT_MAP_VERSION` in `src/xml/property.ts`, `geometry-and-brep.md`). The
  open test now asserts nothing loads `Touched`. A second GUI check (2026-12-23, FreeCAD 1.1.4)
  opened `examples/enclosure-lid.ts` — arcs, a ring-shaped boss, through and blind pockets: the
  model tree and the geometry are as expected, and no feature is marked as needing a recompute.
- **Objects opened hidden in the GUI until 2026-12-24**: without a `GuiDocument.xml` FreeCAD hides
  every object, so the 3D view was empty until the user turned visibility on. Neither manual GUI
  check recorded it, and `freecadcmd` can't see it. Now `src/document/gui-xml-writer.ts` writes each
  object's visibility, and `tests/freecad-gui.test.ts` opens files in the real GUI, in a headless
  Sway session (skipped unless `freecad` and `sway` are installed).

## The shape of the problem

Writing a `.FCStd` that FreeCAD opens cleanly is really **two separable problems**:

1. **The FreeCAD document container** — zip structure, `Document.xml`/`GuiDocument.xml` schema,
   the property/object serialization model. This is genuinely novel, FreeCAD-specific, and exactly
   what a TypeScript library should own. It's also fully reverse-engineerable (and now mostly
   reverse-engineered — see the other docs) because it's "just" XML with well-understood, stable
   structure (`SchemaVersion="4"` unchanged across ~4 years of FreeCAD releases).
2. **Geometry** (`.brp` BRep data for every shape-bearing object) — this is a real CAD kernel
   problem (booleans, fillets, NURBS, meshing), not a serialization problem. **Don't reinvent
   this.** Use a WASM OpenCascade binding (`opencascade.js`/`occt-wasm`/`libcascade`) to build
   actual geometry and export real, guaranteed-correct BRep text via its native write call. See
   `geometry-and-brep.md` for the proof that FreeCAD won't recompute shapes for us, so this isn't
   optional/deferrable — any object with a `Shape` property needs real geometry at write time.

## Recommended architecture

```
┌─────────────────────────────────────────────┐
│  Public TS API                               │
│  (Document, addObject("Part::Box", {...}),   │
│   addObject("Part::Boolean", {Cut, Box,...}),│
│   .save("file.FCStd"))                       │
└───────────────┬───────────────────┬──────────┘
                │                   │
   ┌────────────▼──────────┐  ┌─────▼──────────────────┐
   │ Document model         │  │ Geometry kernel adapter │
   │ - object graph         │  │ (wraps opencascade.js /  │
   │ - property bags, typed │  │  occt-wasm)              │
   │ - dependency ordering  │  │ - build TopoDS_Shape per │
   └────────────┬───────────┘  │   object type            │
                │               │ - export BRep ASCII text │
                │               └─────┬────────────────────┘
                │                     │
   ┌────────────▼─────────────────────▼──────────┐
   │ Serializer                                    │
   │ - Document.xml writer (property → XML per     │
   │   property-serialization.md)                  │
   │ - GuiDocument.xml writer (optional, phase 2)   │
   │ - zip assembly (fflate/jszip/archiver)         │
   └─────────────────────────────────────────────┘
```

Each FreeCAD object *type* (`Part::Box`, `Part::Cylinder`, `Part::Boolean`/`Cut`/`Fusion`, etc.)
needs: (a) its property schema (names/types/defaults — documented per-type in FreeCAD's own
source, `src/Mod/Part/App/*.cpp`, not reverse-engineered in this pass beyond `Part::Box`), and
(b) a geometry-builder function that turns those properties into a `TopoDS_Shape` via the OCCT
binding. Adding a new supported object type is "add a property schema + a builder function," not
"extend a hand-rolled geometry format."

## Phasing

**Phase 0 — prove the container format, by hand, for one object.** ✅ **Done headless
(2026-11-27, FreeCAD 1.1.4)** — see "Verified in a real FreeCAD" above. Answers:
  - Does a file with only `Document.xml` (no `GuiDocument.xml`) open? Yes in `freecadcmd`;
    the GUI opens it too, but with every object hidden, so visibility is now written.
  - Empty `<ElementMap/>` and no `*.Map.txt`: tolerated. `ElementMap=""` loads but marks
    every shape object `Touched` (GUI recompute prompt) — now `15.70200.5`. Omitted
    `StringHasher2`: **not** tolerated (now written empty).
  - `Dependencies="0"` (no `<ObjectDeps>` block): works.
  - The zip needs no `FreeCAD Document` archive comment; `fflate`'s `zipSync` output loads.

**Phase 1 — container + hand-authored/pre-generated BRep.** ✅ **Done for `Part::Box`, and for a
straight-edge sketch → single pad workflow** (general N-sided prism, not templated — see
`geometry-and-brep.md`). Still missing: `Part::Cylinder`/`Part::Sphere`/`Part::Cone` (same
box-template approach would work — see `geometry-and-brep.md`'s primitive-surface list — but each
needs its own real-sample-file grounding the way `box-template.ts` did, not a from-the-spec
derivation), arcs in a sketch (full circles are done — `solid.ts` — but an arc inside a loop
needs partial cylinder faces and arc/line intersection checks), and general feature chains (a second Pad,
cuts across the pad's axis or partly overlapping each other — these need an actual boolean). Pockets
along the pad's axis are done without one (`cut-prism.ts`).

**Phase 2 — OCCT-WASM geometry kernel.** Swap/extend the geometry layer to delegate to
`opencascade.js`/`occt-wasm`, unlocking booleans, fillets/chamfers, extrusions, sketches, and
STEP/IGES import — i.e. the actual value proposition of a CAD file format library, versus "I can
write boxes."

**Phase 3 — `GuiDocument.xml` support.** Visibility and a starting camera are done (visibility turned out to be required: see
"Objects opened hidden" above). Colors are cosmetic,
and still deferred to last.

## Open risks / unresolved questions (flagged, not guessed around)

- **Opening in the FreeCAD GUI** is tested only for visibility, the starting camera and `Touched` objects
  (`tests/freecad-gui.test.ts`); how a part looks is still checked by hand. The headless check found three bugs that every unit test missed, so
  run `tests/freecad-open.test.ts` (needs `freecadcmd` on PATH) and `tests/freecad-gui.test.ts` after any change to the writers,
  and extend it whenever a new object type is added.
- **A failed rebuild keeps the old shape.** FreeCAD leaves the previous `Shape` on an object whose
  recompute fails (and its dependants stay `Touched`), so the probe also requires every object to
  be `Up-to-date` afterwards. Without that, a sketch the solver moved (the `addRectangle` origin
  constraint bug) went unnoticed.
- **The probe's recompute must be forced.** Since nothing loads `Touched` any more, a plain
  `doc.recompute()` rebuilds nothing; `tests/freecad-open.test.ts` touches every object first. (It
  silently compared stored shapes with themselves between the `ElementMap` fix and the Pocket
  work.)
- **`ELEMENT_MAP_VERSION` is tied to the FreeCAD version.** FreeCAD 1.1.4 accepts any value
  ending in `.5`; the 2022 sample has `.4`. A FreeCAD expecting another version shows the
  recompute prompt again (harmless: the recompute rebuilds identical geometry). Re-check it when
  testing against a new FreeCAD release.
- **Per-object-type property schemas** beyond `Part::Box`/the few types sampled aren't documented
  here — each new supported FreeCAD type (Part primitives, PartDesign features, Sketcher,
  booleans...) needs its own property list pulled from FreeCAD's source or a fresh real-file
  sample as it's implemented.
- **`PropertyVectorList`/`PropertyPlacementList` binary side-file layout** (`Points`,
  `PlacementList`, `ScaleList` files) wasn't byte-level reverse engineered — only relevant if/when
  Draft-workbench-style objects are targeted; Part/PartDesign primitives don't need it.
- **The full B-spline/NURBS/triangulation BRep grammar** wasn't captured byte-exact in this pass
  (the OCCT spec page is long; see `geometry-and-brep.md`) — not a blocker given the OCCT-WASM
  delegation plan, since real OCCT writes that correctly; would only matter if Phase 1's
  hand-rolled-BRep approach were extended past simple analytic primitives, which isn't recommended.
