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

## Generalizing beyond templating: `prism.ts` and `wire.ts` (for `Sketch`/`PartDesign::Pad`)

`box-template.ts` only works because there's exactly one box-shaped real file to template from.
Supporting a FreeCAD-like **sketch → pad** workflow (`src/document/body.ts`'s `Body`/`Sketch`)
needed a *general* N-sided straight-edge prism, which no single real file can template (every
real sketch profile is a different N). `src/brep/prism.ts` instead derives the same record
grammar from first principles — same `Ve`/`Ed`/`Wi`/`Fa`/`Sh`/`So` records, same
end(`-`)/start(`+`) vertex-reference convention, same backward-counting `TShapes` index scheme —
all of which *were* learned from real files (`box-template.ts`, plus reading `Pad.Shape.brp` and
`Sketch.Shape.brp` out of `docs/samples/Test.FCStd` directly), just generalized to arbitrary N
instead of hardcoded at 4. It deliberately picks a simpler orientation convention than real
FreeCAD output (every face's stored normal is genuinely outward, no shell-level sign compensation
— see `prism.ts`'s doc comment) since there's no real file to match byte-for-byte here; instead
`tests/brep/prism.test.ts` verifies correctness numerically (right-handed per-face basis, outward
normals via centroid comparison, exact vertex placement, and the record-count identity
`TShapes = 7n + 6` — confirmed against the real box's `n=4` case: `7*4+6=34`, matching
`box-template.ts` exactly).

Two further findings came out of reading `Sketch.Shape.brp` and `Pad.Shape.brp` for real:

- **A `Sketcher::SketchObject`'s `Shape` is a loose `Wire`** — no `Face`, no `Surface` at all
  (`Surfaces 0`, `Curve2ds 0` in a real file). A sketch is just its curve/vertex geometry; it's
  the *consumer* (a `Pad`) that interprets a closed loop as a profile and builds a face/solid from
  it. `src/brep/wire.ts` mirrors this exactly — see its own doc comment.
- **`PartDesign::Pad` cannot use the `Locations`-entry shortcut `box.ts`/`wire.ts` use.** Box's
  `Placement` *property* always equals its BRep's `Locations` translation — that's how a
  top-level `Part::Feature` carries its placement. But a `Pad`'s own `Placement` property is
  always identity (confirmed in a real file) regardless of which plane its sketch is attached to
  — a `PartDesign` feature's geometry is expressed directly in body-space, with nowhere else for
  the sketch plane's rotation to go. So `Body.pad()` (`src/document/body.ts`) bakes the sketch
  plane's placement directly into each vertex (via `transformPoint`/`transformDirection` in
  `src/math/placement.ts`) before writing the solid — originally with `buildPrismBrep`, now with
  `cut-prism.ts` (see below) — rather than deferring to a
  `Locations` entry. Verified for a non-trivial case in `tests/document-body.test.ts`: a rectangle
  sketched on `XZ_Plane` (a 90° rotation) and padded lands at the correct rotated 3D coordinates.

## Pad + Pocket without a boolean kernel: `polyhedron.ts` and `cut-prism.ts` (2026-11-27)

A `PartDesign::Pocket`'s stored `Shape` is the Body's solid *after* the cut (its `BaseFeature`
minus the pocket's prism), and FreeCAD won't compute it on open, so it has to be written. In
general that's a boolean; this library instead builds the result directly for a narrow family:
**a right prism with straight cuts along its own axis** (`CutPrism` in `src/brep/cut-prism.ts`).
Rules, all checked (anything else throws): every pocket sketch is on the pad's standard plane (any
offset); every cut loop lies strictly inside the pad outline, and any two cut loops are either
strictly nested or share no point (no touching, no partial overlap); inside each region of the
loop tree, one layer of material must remain or none (a cut leaving material above *and* below it
would be an enclosed void, needing a second shell), and every cut must remove something. A pad
sketch's inner loops are through-cuts in the same model, which is what FreeCAD does with nested
wires.

**Nested cuts (added after the first Pocket release)** — a bearing seat with an axle hole through
its floor, a counterbore, a seat over a recess from below. `cut-prism.ts` builds a containment
tree (each cut's parent = smallest loop strictly around it) and gives each region (a loop minus
the loops directly inside it) one material interval: its parent's minus the cut's height range.
That's independent of the order the pockets were added in. Faces follow from the intervals:
- a **wall band** at each cut loop wherever the parent region has material and the cut's region
  doesn't (up to two bands, e.g. a membrane left between a seat and a recess below it);
- a **cap** at each end of each region's material, where neighbouring regions ending at the same
  height share one face: a counterbore's outer region and the body share the bottom face, and a
  seat's floor is one face with the axle hole's rim as its hole.
Each rim (loop at a height) belongs to exactly one band and one cap, used once each way.
Steps with *identical* loops (a seat pocketed into each face) share one tree node: its region
applies all of them in order, so a top seat and a bottom seat leave one interval (the wall
between) with two inward bands — no special case beyond merging the nodes.
Checked: `tests/brep/cut-prism.test.ts` (topology + independent volume, all three planes) and
`tests/freecad-open.test.ts` (seat + axle in both orders, counterbore, membrane; stored and
rebuilt volumes equal; by hand, face counts too).

Facts checked in real FreeCAD 1.1.4 (a Pad + two-loop Pocket built in `freecadcmd` and saved):

- **A Pocket cuts against its sketch's normal**: a sketch on `XY_Plane` with
  `AttachmentOffset` z=5 and `Length` 2 removes z ∈ [3, 5]. Pocket direction with `Reversed=false`
  is the opposite of a Pad's.
- **`Type` is `App::PropertyEnumeration`** written as `<Integer value="N"/>`; Pocket's list is
  `Length, ThroughAll, UpToFirst, UpToFace, TwoLengths, UpToShape` (from
  `getEnumerationsOfProperty`). The library used to write a Pad's `Type` (and a sketch's
  `MapMode`) as `App::PropertyInteger`; FreeCAD converts that on load, but `Type` is now written
  with the real type.
- **`BaseFeature`** links the previous feature; the Body's `Tip` and `Shape` are the last
  feature's; only the Tip is visible.
- **An offset sketch** stores the offset in `AttachmentOffset` (`Pz="5..."`) and the resulting
  global position in its own `Placement`.
- **A sketch with several loops** stores its `Shape` as a `Compound` (`Co`, flags `1100000`) of
  one wire per loop (`buildWiresBrep` in `wire.ts`).
- The resulting solid's **top face has one wire per boundary** (outer + one per hole). OCCT tells
  them apart by orientation only: outer counter-clockwise about the outward normal, holes
  clockwise.

`src/brep/polyhedron.ts` is the general writer under it: any closed solid with planar faces (holes
allowed) and straight edges, given vertices + faces (outward normal + loops). It orients loops
itself, shares edges by vertex pair and checks that every edge borders exactly two faces in
opposite directions, so a bad face list throws instead of producing an inside-out or open shell.
`prism.ts` is now a thin wrapper over it (same record counts as before; it also re-orients a
clockwise base, which used to give inward side normals).

Verification: `tests/brep/cut-prism.test.ts` checks topology (`tests/brep/topology.ts`) and volume
through `solidVolume` (divergence theorem over the faces as written, so orientation errors show as
wrong or negative volumes) on all three planes; `tests/freecad-open.test.ts` opens Pad → Pocket
chains in FreeCAD, forces a full recompute and requires the stored and rebuilt volumes to match
(stored and rebuilt face counts matched too when checked by hand).

**Bosses (later Pads)** — generalized from the nested-cut model. Additions and cuts don't commute
(a boss inside an earlier seat partly fills it; a seat cut into an earlier boss doesn't), so the
model became *ordered steps*: the base Pad, then each Pad (`add`) or Pocket (`cut`) on a loop. A
region's material is the result of applying, in feature order, every step whose loop contains
it. Rules: one interval per region at the end (two = an enclosed void, or a boss floating off the
surface), each region's material overlaps its parent region's by a positive height (no islands in
a through hole, nothing joined only along an edge), every step changes something. Walls come from
the symmetric difference of a loop's parent and own material: parent-only bands face into the loop
(a cut's wall), own-only bands face out of it (a boss's side, oriented like the outline). Cap rules
are unchanged. A later sketch with one loop inside another (FreeCAD would make a ring) throws:
pad the boss, then pocket its hole. Checked in FreeCAD 1.1.4: a standoff with a hole through it
and the plate, a rib below the plate (negative offset), a pin rising from a seat floor, stacked
bosses, a boss on an XZ flange — stored and rebuilt volumes and bounding boxes equal, and face
counts equal by hand.

## Circles: cylinders, circle edges and seams (2026-11-27)

Full circles in sketches (`Sketch.addCircle`) give round holes, round pockets and round pads. The
encoding was read off `docs/samples/Circles.FCStd`, written by FreeCAD 1.1.4 itself from
`docs/samples/circles.py` (a plate padded from a sketch with a round hole, a round blind pocket,
and a padded circle), then generalized in `src/brep/solid.ts`:

- **Circle curve** (`Curves`, type 2): `2 centre(3) axis(3) x(3) y(3) radius`, parameter
  t ∈ [0, 2π]: `centre + r (cos t · x + sin t · y)`. A circle edge is closed: one vertex at t = 0,
  referenced `+v 0 -v 0`, edge flags `0101100` (closed bit set).
- **Cylinder surface** (`Surfaces`, type 2): `2 origin(3) axis(3) x(3) y(3) radius`, u = angle,
  v = distance along the axis. The frame may be **indirect** (y = x × axis): FreeCAD's padded
  circle has axis −Z with x = +X, y = +Y. Natural normal = ∂u × ∂v, so a direct frame's points away
  from the axis and an indirect one's at it. This library writes a round pad's wall direct and a
  round hole's wall indirect, so every face's normal points out of the material and stays forward
  (FreeCAD instead keeps inward normals and reverses the whole shell: `So` → `-shell`).
- **A cylindrical wall is one face** bounded by its two circles and a **seam**: a line edge at
  u = 0 used twice by that face (forward and reversed), with both pcurves in one record:
  `3  c1 c2CN surface location first last` (note `CN` glued to the second index — OCCT's writer
  prints it that way). The first pcurve belongs to the forward use. Going counter-clockwise around
  the (u, v) rectangle — bottom circle, seam up at u = 2π, top circle back, seam down at u = 0 — a
  seam running towards +v is forward at u = 2π.
- **Pcurves**: circles get one on the cylinder (the line v = height, u = t), so the circle and
  cylinder must share x/y (a round hole's circles run with axis −n for that reason). Real FreeCAD
  writes **no pcurves on planes at all** (not even for lines); OCCT computes them. This library
  keeps its plane pcurves for lines and skips them for circles.
- **Sketch geometry**: `<Geometry type="Part::GeomCircle">` with `<Circle CenterX CenterY CenterZ
  NormalX NormalY NormalZ AngleXU Radius/>`; the sketch's `Shape` has a wire of one circle edge.
- Real FreeCAD stores a Pocket's result as a `Compound` around the solid; a bare `Solid` (what this
  library writes) loads the same.

`tests/brep/topology.ts` now evaluates circle curves, and `solidVolume` handles circle edges (a full
circle adds πr²(x × y) to its face's area vector) and cylinder faces (±2πr²h/3); it also rejects
plane faces whose boundary runs against their surface normal. Both are checked against the real
file in `tests/brep/topology.test.ts`.

**Two test-trust bugs found while doing this** (both fixed):
- `Sketch.addRectangle(x, y, …)` pinned its first corner to the sketch origin with a `Coincident`
  even when (x, y) ≠ (0, 0). The stored geometry was right, but FreeCAD's solver moved the
  rectangle to the origin as soon as the sketch was recomputed. Now only a rectangle at the origin
  gets that constraint.
- When a rebuild fails, FreeCAD keeps the object's old shape (and later features just stay
  `Touched`), so "rebuilt volume = stored volume" passed for the Pocket test of the previous
  release even though FreeCAD had rebuilt nothing (its moved rectangle made the Pad `Invalid`).
  `tests/freecad-open.test.ts` now requires every object to be `Up-to-date` after the rebuild.

## Arcs: arc edges and partial cylinders (2026-11-27)

Arcs inside sketch loops (`Sketch.addArc`, `addSlot`, `addRoundedRectangle`) give slots, rounded
outlines and pockets, concave fillets and D-shapes. Read off `docs/samples/Arcs.FCStd` (FreeCAD
1.1.4, from `arcs.py`: a rounded-rectangle pad with a slot through it):

- **Sketch geometry**: `Part::GeomArcOfCircle` with `<ArcOfCircle Center… Normal… AngleXU Radius
  StartAngle EndAngle/>`, radians, always counter-clockwise from StartAngle to EndAngle (EndAngle
  may exceed 2π: 4.712 → 7.854). `addArc` takes a drawing direction instead (end < start =
  clockwise) so a loop can be drawn in order; a clockwise arc is written with its ends swapped.
- **Arc edge**: the full circle curve (type 2) with a parameter range, two distinct vertices
  (`-end 0 +start 0`), flags `0101000` (not closed). Its pcurve on a cylinder is the same line
  v = height as a full circle's, over the range.
- **Partial cylinder face**: bounded by the two arcs and two straight edges along the axis — no
  seam. Those straight edges are shared with the neighbouring walls; on the cylinder their pcurve
  is u = their angle (brought into the face's u-range), v along the axis (`rulingPcurve` in
  `solid.ts`).

Orientation (`cut-prism.ts`): an arc wall's normal points away from its axis when the arc is
convex on an outward-facing wall or concave on an inward-facing one, else toward it. The circle
curve then takes the cylinder's parameterization (axis n and t = angle, or axis −n and t = −angle),
which works out so that on an outward wall the arc edge's own direction is always
counter-clockwise about n and on an inward wall always clockwise — the same as a line's — so the
cap rules didn't change. Which ring vertex sits at the arc's parameter end follows the same way:
segment k's end on an outward wall, its start on an inward one.

2D (`src/math/path.ts`): line–arc and arc–arc contact tests (circle–line and circle–circle
intersections filtered by angular range, with a tolerance; collinear lines and arcs on one circle
are checked for overlap), area by Green's theorem (an arc from a to b around c adds
½[c.x(y_b − y_a) − c.y(x_b − x_a) + r²(b − a)]), point-inside by a ray in a fixed irrational
direction. `profile.ts` runs every loop relation on segments (a full circle as two half-turn arcs).

Checked: unit tests on all three planes (rounded outline, slot hole and blind slot, L outline with
a concave fillet, the same L as a pocket — a concave arc on an inward wall —, slot boss, slot
through a rounded seat) with topology and the independent volume (`solidVolume` now integrates
arcs and partial cylinders); the topology reader against the real file; and FreeCAD: angled
slots, a rounded seat with a slot through its floor, a D-shaped boss drawn clockwise, an L bracket
with a concave fillet on XZ — stored and rebuilt volumes and bounding boxes equal, face counts
equal by hand.

## Body placement (2026-11-27)

Checked by building a Body with `Placement` = (100, 50, 10), 90° about Z, in FreeCAD 1.1.4 and
saving it:

- Only the **Body's own `Placement` property** changes. Its `Origin`, axes, datum planes, sketches
  and features keep their usual body-local placements (sketch and Pad at identity), and their
  shapes (`Sketch.Shape.brp`, `Pad.Shape.brp`) stay in body-local coordinates.
- **`Body.Shape.brp` is the Tip's shape with the body placement as the root's location**: its
  `Locations` entry 1 is the placement matrix (`0 -1 0 100 / 1 0 0 50 / 0 0 1 10`) and the root is
  referenced as `+1 1`. This library's solid writers already reference one identity entry from the
  root only, so `placeBrepRoot` (`src/brep/format.ts`) swaps that entry for the body's matrix.

So this is the `Part::Box` mechanism (one shared root `Location`) applied to the Body, while the
features inside keep the Pad mechanism (geometry baked into body-local coordinates). API:
`doc.addBody({ placement })`, with `rotationFromAxisAngle(axis, degrees)` to build the rotation.
Checked in `tests/freecad-open.test.ts`: the body lands at FreeCAD's own bounding box for that
placement, features stay local, and FreeCAD's rebuild gives the same volume and bounding box for
a skewed placement too.

## Features on several planes and cuts through the outline: `feature-solid.ts` (2026-11-27)

Requested by rc-car: Pockets and Pads on another standard plane than the base Pad (a bearing
bore along X through a boss under an XY plate, a motor channel with snap lips, a one-piece
steering knuckle, notches in tray walls), and loops touching or crossing the solid's outline (an
open notch or slot, a boss overhanging the edge) or overlapping earlier features. `CutPrism`'s
1D height intervals can't express any of that, and the user chose (over adding an OCCT-WASM
kernel) to extend the hand-written approach. `src/brep/feature-solid.ts` is the result: a
**boundary evaluator for an ordered list of extruded features**, restricted so that every
intersection curve is a line or a circle — exactly the edge kinds `solid.ts` already writes.

**Model.** Each feature is the region of its sketch loops (even-odd: a loop inside another is a
hole, as FreeCAD makes faces from nested wires) in its plane's frame, extruded over [from, to]
along the frame's z (`ThroughAll` = infinite; geometry is clamped to the bounding box of all
padded material plus a margin, and a clamped end gets no cap). Whether a point is inside the
solid is evaluated directly: walk the features in order, a Pad sets "inside", a Pocket clears it.

**Boundary evaluation.** The solid's boundary lies on the features' own faces (caps, flat walls,
round walls), so:
1. collect the distinct carrier surfaces — planes and cylinders, merged when two features'
   faces lie on the same one (a boss's bottom on the plate's top, a seat's wall continuing a
   hole of the same radius);
2. on each **plane**, intersect every other feature face with it (plane ∩ plane = line;
   cylinder ∩ plane = a circle when the plane is square to the axis, lines when parallel to it),
   clip each curve to that face's extent, and split the plane into a 2D arrangement of those
   lines and arcs (`src/math/arrangement.ts`);
3. on each **cylinder**, everything crossing it can only be a circle around it or a line along
   it, so its pieces are the cells of an angle × height grid;
4. probe each piece: material on exactly one side keeps it, facing away from the material; both
   sides or neither drops it (it's inside the solid, or in empty space);
5. merge neighbouring kept pieces on one surface into faces (a plane's by tracing its boundary
   edges into wires, outer counter-clockwise about the outward normal, holes clockwise; a
   cylinder's by unrolling each connected group of cells into a strip and tracing that), then
   match edges between faces, split each edge wherever another face's vertex lies on it (the two
   faces along an edge may have been split differently), rejoin edges at vertices where nothing
   else meets, and hand the shell to `buildSolidBrep`, which re-checks it.

Things that turned out to matter:
- **Probe deep inside each piece, not next to its edge.** Where a cylinder touches a plane
  tangentially (a slot's straight side runs into its round end), the cylinder is only ~d²/2r
  off the plane at distance d from the contact line. A probe 1e-5 beside the edge and 1e-5 off
  the plane landed inside the cylinder and read empty space as material (the first version
  failed every slot this way). Plane pieces are probed from the edge midpoint half way to the
  nearest other edge, cylinder cells at their centre, with the offset off the surface scaled to
  that depth (d²/100, at least 2e-7 — above the 1e-7 the loop tests treat as "on the loop").
- **Cylinder seams.** A cylinder face that doesn't wrap round is unrolled from a grid line it
  doesn't cross, so it needs no seam. One that wraps (a bore, a tube wall) gets its seam through
  the middle of a column whose cells form one run of rows — a tube with windows through both
  walls has no grid line every row crosses, so a seam on a grid line would leave an opening on it.
  The face's `xDir` is the seam's angle, and every circle or arc on that face is parameterized in
  its frame (`solid.ts` checks this).
- **Edge matching needs splitting and rejoining.** A full circle on a plane gets its vertex at
  the plane's angle 0, the same circle on a cylinder at the seam; both are split at both
  vertices, then rejoined at the plane's vertex (degree 2), leaving one closed circle at the
  seam vertex, as `solid.ts` requires.

What it rejects (RangeError, with which features):
- two surfaces meeting along a curve that isn't a line or a circle: a round wall crossed by a
  plane at an angle (an ellipse) or by a round wall on a non-parallel axis — e.g. **a radial set
  screw hole into a round hub**. Detected by sampling the would-be curve inside both faces. (A set
  screw from a milled flat onto a D-bore's flat is fine: both ends are circles on planes.)
- a round wall touching another face tangentially where neither face ends there (a round pocket
  tangent to the outline, two round pockets touching): material of zero thickness along a line,
  faces touching without sharing an edge;
- material touching only along an edge (non-manifold);
- more than one shell: an enclosed void (a shell with negative volume) or separate pieces (a
  floating boss, a cut slicing the solid in two — FreeCAD's PartDesign needs one solid);
- in `Body`, a feature that doesn't change the volume ("adds nothing" / "misses the solid").

**How `Body` uses it.** `CutPrism` still builds every solid it can (same plane, loops nested or
apart): its output is the one verified so far, and rc-car's parts didn't change. Anything it
rejects, and everything after the first feature it can't express, goes to `buildFeatureSolid`.

**Verified.** `tests/brep/feature-solid.test.ts`: agreement with `cutPrismVolume` on `CutPrism`
cases on all three planes, then notches, open slots, overlapping cuts, overhangs, ring bosses, a
window through a tube, a groove through rounded corners, the D-flat set screw and the rc-car
cases, each checked through `readTopology` (references, closed wires) and `solidVolume` (read
back from the BRep; its cylinder term is now Green's theorem over the edges' pcurves, since
cylinder faces are no longer (u, v) rectangles). `tests/freecad-open.test.ts` opens the same
shapes in FreeCAD 1.1.4: every stored shape valid, one solid, nothing `Touched`, every object
`Up-to-date` after a forced recompute, and the **symmetric difference between the stored and the
rebuilt solid is 0** (new in the probe: `stored.cut(rebuilt).Volume + rebuilt.cut(stored).Volume`).

## Sketcher geometry and constraints — real format, grounded by example

`Sketcher::SketchObject`'s `Geometry` (`Part::PropertyGeometryList`) and `Constraints`
(`Sketcher::PropertyConstraintList`) properties were read directly off a real sketch in
`docs/samples/Test.FCStd` (a 10×10 square, fully constrained) rather than guessed:

```xml
<Geometry type="Part::GeomLineSegment" id="1" migrated="1">
  <GeoExtensions count="1">
    <GeoExtension type="Sketcher::SketchGeometryExtension" id="1" internalGeometryType="0"
                  geometryModeFlags="00000000000000000000000000000000"/>
  </GeoExtensions>
  <LineSegment StartX="-10.0" StartY="10.0" StartZ="0.0" EndX="0.0" EndY="10.0" EndZ="0.0"/>
  <Construction value="0"/>
</Geometry>
```
```xml
<Constrain Name="" Type="1" Value="0.0" First="0" FirstPos="2" Second="1" SecondPos="1"
           Third="-2000" ThirdPos="0" LabelDistance="10.0" LabelPosition="0.0"
           IsDriving="1" IsInVirtualSpace="0" IsActive="1" />
```

Key findings, all confirmed against that real sketch's actual constraint set (a square: 4 lines,
closed loop, pinned to the origin, made square via an `Equal` constraint plus one `Distance`):

- Constraints reference geometry by **0-based position in the `Geometry` list**, *not* the
  cosmetic `id` attribute on each `<Geometry>` element (which just happened to equal
  position+1 in this unedited example — don't rely on that holding in general).
- `FirstPos`/`SecondPos` follow FreeCAD's own convention: `0` = the whole edge (no specific
  point), `1` = start point, `2` = end point. An unused `Second`/`SecondPos` is written as the
  literal sentinel `-2000`/`0` (`GeoUndef`), never omitted.
- Every sketch has two built-in negative-index reference geometries — `-1` is its own H-axis
  (through the origin), `-2` its V-axis — confirmed from the real sketch's `ExternalGeo` property.
  Constraining a point `Coincident` to `{geometry: -1, pos: 1}` (that axis's start point) pins it
  to the sketch's local origin — this is exactly how FreeCAD's own "pin to origin" works, and
  `SKETCH_ORIGIN_REF` (`src/sketch/types.ts`) is that exact reference.
- Numeric `Type` codes (FreeCAD's `Sketcher::ConstraintType` enum): `Coincident`=1,
  `Horizontal`=2, `Vertical`=3, `Distance`=6, `DistanceX`=7, `DistanceY`=8, `Equal`=12.
  **Corrected 2026-11-27:** code 7 was first recorded here as `Distance`. The real sample uses it
  on a *horizontal* edge, where a signed horizontal distance and a plain distance agree, so the
  mistake was invisible until `addRectangle` put the same code on a vertical edge: FreeCAD 1.1.4
  reported that height constraint as conflicting with the edge's `Vertical`. `addRectangle` now
  writes `DistanceX` (width, bottom edge) and `DistanceY` (height, right edge), both signed
  (`second - first`); `tests/freecad-open.test.ts` checks FreeCAD reads them back and solves the
  sketch. `Equal` isn't implemented (not needed by `addRectangle`).

See `docs/implementation-strategy.md`'s scoping note on what "real constraints" means in this
library: constraints are emitted *together with* already-consistent geometry (computed directly,
not via a numeric solver) — not derived *from* an independent constraint specification the way
FreeCAD's own PlaneGCS solver works. A full standalone 2D constraint solver remains unimplemented
and would be a separate project.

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

## Sub-shape reference numbering (corrected 2026-11-27)

Inside `TShapes`, a record refers to its sub-shapes (`-34 0 +33 0 *`) by **`N - p + 1`**, where
`p` is the sub-shape's 1-based write-order position and `N` is the **total** number of TShapes in
the file (OCCT writes its shape map in reverse, so the last record, the root, is `1`). The first
`prism.ts`/`wire.ts` implementation used the count *so far* instead of `N`, which produces "distance
back from the current record" numbers: every edge of a sketch referred to `-11 0 +12 0`. All
record-count and geometry tests still passed, but OCCT can't resolve them (FreeCAD 1.1.4:
`Reading failed from embedded file: Pad.Shape.brp`, OCCT `NCollection_IndexedMap::FindKey`).
`TShapeTable` (`src/brep/format.ts`) now resolves references only after the last record is added;
`tests/brep/topology.ts` parses a `.brp`, resolves references the OCCT way and checks child types,
edge endpoints and closed wires — validated against real FreeCAD sketch/pad/box files before
being pointed at generated ones.

Note that real FreeCAD pads also use *located* references (`+24 5 -24 7`: the same bottom vertex
reused for the top through a translation `Location`); this library never writes those.

## What can be skipped / stubbed safely

- **`<ElementMap>` / `<ElementMap2>` / `StringHasher`**: topological-naming-problem (TNP)
  robustness metadata. Confirmed from source + samples that an **empty** `<ElementMap/>` is valid
  (seen as-is on a plain `Part::Box`, and accepted by FreeCAD 1.1.4 on generated files). **The
  `ElementMap="..."` version attribute on `<Part>` is not skippable, though**: on restore FreeCAD
  compares it with its own element-map version, and on a mismatch marks the object `Touched`, so
  the GUI asks to "recompute for migration purposes" on open. FreeCAD 1.1.4 writes `15.70200.5`
  (also on a `Part::Box` with an empty `<ElementMap/>`) and, tested by patching generated files,
  only checks the part after the last `.`: `15.70200.5`, `x.5`, `1.5` load clean; `""`, `5`,
  `15.70200.4`, `15.70200.6` all load `Touched`. The library writes `15.70200.5` everywhere
  (`ELEMENT_MAP_VERSION`, `src/xml/property.ts`). It then declares a current map that is empty;
  FreeCAD itself does exactly that for a plain box, and a recompute builds real maps. Skip
  *populating* these for an MVP — the cost is reduced robustness of feature-chain references
  *inside FreeCAD* after further edits, not load failure. **But the empty `<StringHasher2>`
  element must still be written** (see `document-xml-schema.md`; omitting it makes FreeCAD load
  nothing).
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
