# Geometry: Why `.brp` Files Are the Hard Part

## FreeCAD does not recompute geometry on file load

This was verified by reading `src/App/Document.cpp` on the FreeCAD GitHub `main` branch directly
(not inferred from docs), tracing the actual load path:

```
Application::openDocumentPrivate()
  → newDoc->restore(filePath, ...)
      → Document::Restore(reader)        // reads Document.xml, calls DocumentObject::Restore()
                                          // for every object — this restores PROPERTIES, including
                                          // the Shape property's reference to its .brp file, but
                                          // does not execute the object's recompute logic
      → afterRestore(true)
          → afterRestore(objectArray, checkPartial)
              → prop->afterRestore()              // per-property hook, link-resolution only
              → obj->ExpressionEngine.execute(ExecuteOnRestore, &touched)
              → obj->onDocumentRestored()          // extension/object hook, not a recompute
              → (touched objects get added to a set, but nothing in this path calls
                 obj->recompute() / obj->execute() / Document::recompute())
```

`openDocumentPrivate()` returns right after `restore()` — there is **no** subsequent
`document->recompute()` call anywhere in the App-layer open path. A grep across
`src/App/Application.cpp` confirms `recompute()` is only ever invoked from: (a) an explicit
`RecomputeRequest` (user action / API call), and (b) `Gui::Command` handlers bound to menu actions
(`"App.getDocument('%s').recompute()"`) — i.e. the GUI's "Refresh" button, or Python scripts, not
automatic file-open behavior.

**Consequence**: if a `Part::Box`'s `Length`/`Width`/`Height` properties are written correctly but
its `Shape` property's `Box.Shape.brp` file is missing, empty, or malformed, FreeCAD opens the
object with a null/empty shape. It does **not** fall back to evaluating the box parametrically.
The object sits there "touched" and in error state until a user explicitly hits recompute — which
is not a state we want a freshly-written file to be in.

This rules out the tempting shortcut of "just write the properties, let FreeCAD's parametric
engine fill in geometry" — **every object with a `Shape` property needs a real, valid BRep file
written at save time**, for any object that's supposed to display/measure/boolean-combine
correctly on open.

## What a `.brp` file actually is

It's OpenCascade's **native ASCII BRep format** (the same thing `BRepTools::Write()` /
`BRepTools::Read()` produce/consume in C++ OCCT code), confirmed byte-for-byte from a real sample
(`Box.Shape.brp` from `Test.FCStd`):

```
CASCADE Topology V1, (c) Matra-Datavision
Locations 1
1
1.000000000000000 0.000000000000000 0.000000000000000 0.000000000000000 
0.000000000000000 1.000000000000000 0.000000000000000 0.000000000000000 
0.000000000000000 0.000000000000000 1.000000000000000 0.000000000000000 
Curve2ds 24
1 0.00000000000000000 0.00000000000000000 1.00000000000000000 0.00000000000000000 
...
```

### File structure (per the official [OCCT BRep format spec](https://dev.opencascade.org/doc/overview/html/specification__brep_format.html))

```
<content type line>        "CASCADE Topology V1/V2/V3, (c) ..."
<Locations>                 N 3x4 affine transforms (translation+rotation+scale), or
                             compositions of previously-defined locations by index
<geometry>
   Curve2ds                 2D curves (for edges' pcurves on surfaces)
   Curves                   3D curves: line / circle / ellipse / parabola / hyperbola /
                             Bezier / B-spline / trimmed / offset  (type codes 1–9)
   Polygon3D                 3D polylines (tessellation fallback for curves)
   PolygonOnTriangulations   polylines over a mesh
   Surfaces                  plane / cylinder / cone / sphere / torus / linear-extrusion /
                             revolution / Bezier-surface / B-spline-surface / rect-trim /
                             offset-surface  (type codes 1–11)
   Triangulations            mesh data (nodes, triangles, optional normals)
<Shapes>
   TShape records: Ve (vertex) / Ed (edge) / Wi (wire) / Fa (face) /
                    Sh (shell) / So (solid) / CS (compsolid) / Co (compound)
   each with: 7 boolean flags (free/modified/checked/orientable/closed/infinite/convex),
              a list of (orientation, subshape-index, location-index) references to earlier
              records, and type-specific data (e.g. a Face record points at a Surface record
              plus its bounding Wire(s); a Solid points at its bounding Shell(s))
   final line: index of (and orientation of) the root shape
```

Primitive-surface types (plane/cylinder/cone/sphere/torus — i.e. exactly what `Part::Box`,
`Part::Cylinder`, `Part::Sphere`, `Part::Cone`, `Part::Torus` need) have a compact, fully
analytic, documented encoding. **General curved/freeform geometry** (anything that comes out of a
fillet, loft, sweep, sketch-based extrude with a spline, or an imported mesh/STEP import) ends up
needing full B-spline/NURBS curve+surface records, which is a much larger surface area to get
byte-correct (rational flags, knot vectors/multiplicities, pole grids, continuity at trim
boundaries...).

The OCCT spec page itself warns the full grammar is large; this research pass captured the
high-level structure and the primitive-surface subset precisely enough to act on, but the
complete B-spline/offset-surface/triangulation grammar should be pulled from the primary source
(linked below) at implementation time rather than re-derived from this summary.

## Confirmed: `Placement` is applied as one shared `Location`, not baked into geometry

This was a hypothesis when first drafting this doc; it's now **confirmed** against real files, and
is what `src/brep/box.ts` relies on.

Comparing two real `Part::Box` objects of the *same* dimensions but *different* `Placement`s
(`docs/samples/EngineBlock.FCStd`'s `Box` at position `(0,-40,0)` vs. a same-sized box at a
different offset) shows their `Curve2ds`/`Curves`/`Surfaces`/vertex-coordinate data is **byte-for-byte
identical** — all in local, unplaced coordinates spanning `[0,Length] x [0,Width] x [0,Height]`.
The only thing that differs is the `Locations` block: exactly one entry, a row-major 3x4 affine
matrix `[R | T]` where `T` is the Placement's position and `R` is its rotation — and the final
root-shape pointer line (`+<rootIndex> 1`) always references location index `1`, applying that
transform to the whole shape on read.

The rotation matrix itself was verified against a real **rotated** object (`Cylinder002` in the
same sample file, a 90° rotation about +Y): its `Locations` matrix matches the standard
quaternion→rotation-matrix formula exactly (same convention as three.js/glTF — see
`src/math/quaternion.ts`), under FreeCAD's `Q0,Q1,Q2,Q3 = x,y,z,w` field ordering (scalar last).

Practically: a BRep writer for any primitive never needs to transform its own geometry by the
object's `Placement` — generate the shape in its own canonical local frame, always emit exactly
one `Locations` entry built from the `Placement`, and always close with `+<rootIndex> 1`.

## `box-template.ts`: why a hand-rolled box writer is still trustworthy

`src/brep/box.ts` (and its `box-template.ts` data file) hand-writes a `Part::Box`'s BRep text
directly, rather than going through an OCCT binding. This doesn't contradict the "use a real OCCT
kernel" recommendation below — it's viable here specifically because the *template* isn't
hand-derived from the format spec (error-prone — see the orientation-sign complexity in the BRep
grammar above), it's a **literal, real** `Box.Shape.brp` that FreeCAD 26.3 itself wrote (for a
140×80×110 box in `docs/samples/EngineBlock.FCStd`), with every occurrence of the literal numbers
`140`/`80`/`110` mechanically replaced by a placeholder for Length/Width/Height — verified correct
by substituting the real numbers back in and byte-diffing against the original file before
trusting the template. The generator is then exercised against a *second*, independent real file
in `tests/brep/box.test.ts` (a differently-placed, identically-sized box from the same sample) and
matches it byte-for-byte. This "templating a real file" approach only works because a box's
topology is fixed and small (34 TShape records) — it is not a strategy that scales to other
primitives' topology without doing the same real-file legwork again, let alone to booleans/NURBS,
which is the actual argument for delegating to OCCT below.

## The real strategic choice: write a BRep serializer, or use a real OCCT kernel?

Two paths:

**(A) Hand-roll a BRep ASCII writer in TypeScript.** Tractable for the primitive-analytic-surface
case (a `Part::Box` is 6 planar faces, 12 edges, 8 vertices, all plane/line records — genuinely
simple), but turns into "reimplement a chunk of a CAD kernel" the moment anything needs a
boolean operation, a fillet, a sketch-based profile, or NURBS — which is most of what a CAD file
format library is for.

**(B) Depend on a real OpenCascade build compiled to WASM** (`opencascade.js` /
`taucad/opencascade.js`, `occt-wasm`, or `libcascade`), build actual `TopoDS_Shape` geometry with
it (box/cylinder/boolean/fillet/extrude primitives are all native OCCT calls), and call its
*actual* `BRepTools::Write`-equivalent export to get **byte-correct, guaranteed-compatible** BRep
text — the same code FreeCAD itself links against, since FreeCAD *is* built on OCCT. This also
gets boolean ops, filleting, STEP import/export, and meshing "for free" instead of reimplemented.

**Recommendation: (B).** The complexity this library should own is the FreeCAD *document*
format — `Document.xml`/`GuiDocument.xml`, the property/object model, the zip container — because
that's genuinely FreeCAD-specific and not available anywhere else as a library. The *geometry
kernel* is a solved, open-source problem (OCCT) with existing WASM bindings; re-deriving BRep
byte-encoding by hand only pays off for a deliberately narrow "primitives only, no booleans, no
sketches" MVP, and even then should be scoped explicitly as a limitation, not grown into a
parallel geometry kernel over time. See `implementation-strategy.md`.

## What can be skipped / stubbed safely

- **`<ElementMap>` / `<ElementMap2>` / `StringHasher`**: topological-naming-problem (TNP)
  robustness metadata. Confirmed from source + samples that an **empty** `<ElementMap/>` is valid
  (seen as-is on a plain `Part::Box`). Skip populating these for an MVP — the cost is reduced
  robustness of feature-chain references *inside FreeCAD* after further edits, not load failure.
- **`*.Shape.Map.txt`** side files — same TNP bookkeeping, same "safe to omit" conclusion, confirmed
  by their total absence on simple (non-boolean) objects like a bare `Box` or `Cylinder` in the
  samples (they only appear for objects that resulted from boolean ops like `Cut`/`Fusion`/`Common`).
- **Inline (`ForceXML`) and binary (`BinaryBrep`) shape encodings** exist in the source
  (`Part::PropertyPartShape::Save()` branches on `writer.isForceXML()` / `writer.getMode("BinaryBrep")`)
  but the default — and what every sample actually uses — is the external-`.brp`-file path. Target
  that; the others are optional alternate encodings, not requirements.

## Sources

- `src/App/Document.cpp`, `src/App/Application.cpp`, `src/App/DocumentObject.cpp` on FreeCAD
  `main` — read directly for the restore/recompute control flow
- `src/Mod/Part/App/PropertyTopoShape.cpp` on FreeCAD `main` — read directly for `.brp` file
  writing logic
- [OCCT BRep Format specification](https://dev.opencascade.org/doc/overview/html/specification__brep_format.html) (official)
- [OCCT BRep format — GitHub wiki mirror](https://github.com/Open-Cascade-SAS/OCCT/wiki/brep_format)
- `docs/samples/Test/Box.Shape.brp` — real reference file
- `opencascade.js` (https://github.com/donalffons/opencascade.js and forks), `occt-wasm`,
  `libcascade` (`@taucad/opencascade.js`) — candidate WASM OCCT bindings for Node/TS
