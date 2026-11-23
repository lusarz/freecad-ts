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
- **Not done**: everything else — no other object types, no `GuiDocument.xml`, no dependency
  graph (`Dependencies="0"` always, relying on callers adding objects in a valid order — trivially
  true today since `Part::Box` has no cross-object references), no round-trip-tested *open in a
  real FreeCAD* (see "Open risks" below — this is the one thing Phase 0 called for that still
  hasn't happened).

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

**Phase 0 — prove the container format, by hand, for one object.** ⚠️ **Still not done** — the
code now exists (`FreeCADDocument.addBox().toArchive()` produces a complete `.FCStd`), but nobody
has actually opened its output in a real FreeCAD yet (no local install was available — see "Open
risks"). Call `new FreeCADDocument().addBox({length,width,height})` and then `saveFCStd(doc,
"test.FCStd")`, open the result in FreeCAD, and confirm it loads before trusting this further —
especially:
  - Does a file with only `Document.xml` (no `GuiDocument.xml`) really open fine in the GUI?
  - Is an empty `<ElementMap/>`/`ElementMap=""`, and the omitted `StringHasher2`/`*.Map.txt`,
    really tolerated?
  - Does `Dependencies="0"` (no `<ObjectDeps>` block) work as implemented?
  - Does the zip need the `FreeCAD Document` archive comment (not reproduced — see
    `fcstd-container-format.md`) or any other zip metadata `fflate`'s `zipSync` doesn't produce?

**Phase 1 — container + hand-authored/pre-generated BRep.** ✅ **Done for `Part::Box`.** Still
missing: `Part::Cylinder`/`Part::Sphere`/`Part::Cone` (same approach would work — see
`geometry-and-brep.md`'s primitive-surface list — but each needs its own real-sample-file
grounding the way `box-template.ts` did for the box, not a from-the-spec derivation).

**Phase 2 — OCCT-WASM geometry kernel.** Swap/extend the geometry layer to delegate to
`opencascade.js`/`occt-wasm`, unlocking booleans, fillets/chamfers, extrusions, sketches, and
STEP/IGES import — i.e. the actual value proposition of a CAD file format library, versus "I can
write boxes."

**Phase 3 — `GuiDocument.xml` support.** Colors, visibility, camera. Purely cosmetic/UX, correctly
deferred to last — per `fcstd-container-format.md`, FreeCAD builds default view providers for any
object when it's absent, so it's not needed for a file to open (that specific claim is itself one
of the things Phase 0 has not yet confirmed — see above).

## Open risks / unresolved questions (flagged, not guessed around)

- **Unverified without a real FreeCAD install** (user declined installing it in this research
  pass): every "should work" claim about *opening* a hand-built file is inferred from source code
  and the save-side behavior of real files, not confirmed by an actual open-in-FreeCAD round-trip.
  Phase 0 above exists specifically to close this gap at near-zero cost before deeper investment.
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
