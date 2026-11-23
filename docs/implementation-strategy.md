# Implementation Strategy

Synthesis of the other research docs into an actual plan. Read `README.md`'s "single most
important finding" first if you haven't.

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

**Phase 0 — prove the container format, by hand, for one object.** Before writing any code:
hand-author a minimal `Document.xml` for a single `Part::Box` (using the real
`Box.Shape.brp` from `docs/samples/Test/Box.Shape.brp` as the geometry, copy-pasted) with no
`GuiDocument.xml`, zip it up, and confirm FreeCAD actually opens it. This validates/invalidates
several assumptions made in this research (no local FreeCAD means these are informed guesses, not
confirmed facts) — especially:
  - Does a file with only `Document.xml` (no `GuiDocument.xml`) really open fine in the GUI?
  - Is an empty `<ElementMap/>` and omitted `StringHasher2`/`*.Map.txt` really tolerated?
  - Does `Dependencies="0"` (no `<ObjectDeps>` block) work as long as object order is already
    topological?
  - Does the zip need the `FreeCAD Document` comment / any particular zip metadata, or is a
    bog-standard zip (e.g. from `fflate`) good enough?

  This is cheap (one hand-built fixture, one manual open) and de-risks everything downstream.
  **Do this before investing in the OCCT-WASM integration.**

**Phase 1 — container + hand-authored/pre-generated BRep.** Build the `Document.xml` writer, the
property serializer, and zip assembly. For geometry, don't integrate OCCT-WASM yet — support only
analytic primitives (`Part::Box`, `Part::Cylinder`, `Part::Sphere`, `Part::Cone`) by writing their
BRep text directly (these have fully analytic, documented encodings — see
`geometry-and-brep.md`'s primitive-surface list). This gets a usable, real library out fast and
validates the container format against more object types.

**Phase 2 — OCCT-WASM geometry kernel.** Swap/extend the geometry layer to delegate to
`opencascade.js`/`occt-wasm`, unlocking booleans, fillets/chamfers, extrusions, sketches, and
STEP/IGES import — i.e. the actual value proposition of a CAD file format library, versus "I can
write boxes."

**Phase 3 — `GuiDocument.xml` support.** Colors, visibility, camera. Purely cosmetic/UX, correctly
deferred to last since Phase 0 established the file opens fine without it.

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
