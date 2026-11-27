/**
 * A small reader for the topology part of an OCCT ASCII `.brp` file, used by tests to check that
 * sub-shape references actually point where they should — the thing record-count and geometry
 * tests can't see (they all passed while every reference in `prism.ts`/`wire.ts` was wrong).
 *
 * It resolves references the way OCCT does (`printed = N - position + 1`, see `TShapeTable` in
 * src/brep/format.ts) and reports, as human-readable strings:
 * - references out of range or to a record not written before the referencing one;
 * - children of the wrong type (edge -> vertices, wire -> edges, face -> wires, shell -> faces,
 *   solid -> shells);
 * - edges whose straight-line 3D curve, evaluated at its parameter range, doesn't land on the
 *   edge's own vertices (`+` vertex = start, `-` vertex = end; skipped when a vertex is referenced
 *   through a non-identity Location, as real FreeCAD pads do);
 * - wires that aren't closed (some vertex entered more or less often than left, following each
 *   edge's orientation in the wire; skipped for wires with located references).
 *
 * Only what this library writes is understood in depth (line curves, `Locations` index 0 on
 * edges); other curve types make it throw rather than guess. It's validated against real
 * FreeCAD-written files in topology.test.ts.
 */

type Vec = [number, number, number];

/** A 3D curve record: "1 p d" (line) or "2 c n x y r" (circle), evaluated at parameter t. */
interface Curve {
  readonly type: number;
  readonly at: (t: number) => Vec;
  readonly nums: readonly number[];
}

/** Curves section: "Curves N" then N single-line records. Other curve types throw. */
function readCurves(lines: readonly string[]): Curve[] {
  const curvesAt = lines.findIndex((l) => l.startsWith('Curves '));
  const curveCount = Number(lines[curvesAt]!.split(' ')[1]);
  return lines.slice(curvesAt + 1, curvesAt + 1 + curveCount).map((line, i) => {
    const nums = line.trim().split(/\s+/).map(Number);
    if (nums[0] === 1) {
      return {
        type: 1,
        nums,
        at: (t) => [0, 1, 2].map((k) => nums[1 + k]! + nums[4 + k]! * t) as Vec,
      };
    }
    if (nums[0] === 2) {
      const r = nums[13]!;
      return {
        type: 2,
        nums,
        at: (t) =>
          [0, 1, 2].map((k) => nums[1 + k]! + r * (Math.cos(t) * nums[7 + k]! + Math.sin(t) * nums[10 + k]!)) as Vec,
      };
    }
    throw new Error(`Curve ${i + 1} is neither a line nor a circle (type ${nums[0]})`);
  });
}

/** Curve2ds section: "1 u v du dv" (lines) — the only 2D curves this library writes. */
function readCurve2ds(lines: readonly string[]): number[][] {
  const at = lines.findIndex((l) => l.startsWith('Curve2ds '));
  const count = Number(lines[at]!.split(' ')[1]);
  return lines.slice(at + 1, at + 1 + count).map((line) => line.trim().split(/\s+/).map(Number));
}

/** An edge's pcurve on surface `surfaceIndex` (a seam's first one for its forward use, its
 * second for its reversed use), as a 2D line u + du t, v + dv t over [first, last]. */
function pcurveOn(
  record: readonly string[],
  surfaceIndex: number,
  occurrence: number,
  curve2ds: readonly number[][],
): { u: number; v: number; du: number; dv: number; first: number; last: number } {
  for (const line of record.slice(3)) {
    const fields = line.trim().split(/\s+/);
    if (fields[0] === '0') break;
    let curve: number;
    let rest: string[];
    if (fields[0] === '2') [curve, rest] = [Number(fields[1]), fields.slice(2)];
    else if (fields[0] === '3') {
      const [c1, c2] = [Number(fields[1]), Number(fields[2]!.replace(/CN$|C0$|C1$|C2$/, ''))];
      [curve, rest] = [occurrence > 0 ? c1 : c2, fields.slice(3)];
    } else continue;
    if (Number(rest[0]) !== surfaceIndex) continue;
    const c = curve2ds[curve - 1]!;
    if (c[0] !== 1) throw new Error(`2D curve ${curve} isn't a line`);
    return { u: c[1]!, v: c[2]!, du: c[3]!, dv: c[4]!, first: Number(rest[2]), last: Number(rest[3]) };
  }
  throw new Error(`Edge "${record[0]}" has no pcurve on surface ${surfaceIndex}`);
}

/** Surfaces section: "1 o n x y" (plane) or "2 o z x y r" (cylinder). */
function readSurfaces(lines: readonly string[]): number[][] {
  const at = lines.findIndex((l) => l.startsWith('Surfaces '));
  const count = Number(lines[at]!.split(' ')[1]);
  return lines.slice(at + 1, at + 1 + count).map((line) => line.trim().split(/\s+/).map(Number));
}

interface TShape {
  readonly position: number;
  readonly type: string;
  readonly lines: readonly string[];
  readonly children: readonly {
    readonly orientation: string;
    readonly position: number;
    readonly location: number;
  }[];
}

export interface Topology {
  readonly shapes: readonly TShape[];
  readonly root: number;
  readonly problems: readonly string[];
}

const CHILD_TYPE: Readonly<Record<string, string>> = {
  Ed: 'Ve',
  Wi: 'Ed',
  Fa: 'Wi',
  Sh: 'Fa',
  So: 'Sh',
};

export function readTopology(brep: string): Topology {
  const lines = brep.split('\n');
  const problems: string[] = [];

  const curves = readCurves(lines);

  // TShapes section: records start with a 2-letter type line and end with a line ending in "*".
  const tshapesAt = lines.findIndex((l) => l.startsWith('TShapes '));
  const n = Number(lines[tshapesAt]!.split(' ')[1]);
  const raw: string[][] = [];
  let i = tshapesAt + 1;
  while (raw.length < n) {
    const record: string[] = [];
    while (!/(^|\s)\*$/.test(lines[i]!)) record.push(lines[i++]!);
    record.push(lines[i++]!);
    raw.push(record);
  }
  const resolve = (printed: number) => n - printed + 1;

  const shapes: TShape[] = raw.map((record, index) => {
    const position = index + 1;
    const flagsAt = record.findIndex((l) => /^[01]{7}$/.test(l.trim()));
    const tokens = record
      .slice(flagsAt + 1)
      .join(' ')
      .trim()
      .split(/\s+/);
    const children = [];
    for (let t = 0; tokens[t] !== '*'; t += 2) {
      const printed = Number(tokens[t]!.slice(1));
      const child = resolve(printed);
      if (!(child >= 1 && child < position)) {
        problems.push(`${record[0]} #${position}: reference ${tokens[t]} -> #${child} is not an earlier record`);
      }
      children.push({
        orientation: tokens[t]![0]!,
        position: child,
        location: Number(tokens[t + 1]),
      });
    }
    return { position, type: record[0]!.trim(), lines: record, children };
  });
  const at = (position: number) => shapes[position - 1];

  for (const shape of shapes) {
    const expected = CHILD_TYPE[shape.type];
    if (!expected) continue;
    for (const child of shape.children) {
      const type = at(child.position)?.type;
      if (type !== expected) {
        problems.push(
          `${shape.type} #${shape.position}: child #${child.position} is ${type ?? 'missing'}, expected ${expected}`,
        );
      }
    }
  }

  const vertexPoint = (position: number): Vec | undefined => {
    const v = at(position);
    return v?.type === 'Ve' ? (v.lines[2]!.trim().split(/\s+/).map(Number) as Vec) : undefined;
  };
  const near = (a: Vec, b: Vec) => a.every((x, k) => Math.abs(x - b[k]!) < 1e-6);
  /** Start/end vertex reference of an edge (by the `+`/`-` orientation). */
  const ends = (edge: TShape) => ({
    start: edge.children.find((c) => c.orientation === '+'),
    end: edge.children.find((c) => c.orientation === '-'),
  });
  /** A vertex as placed: the same vertex under another Location is another point. Real FreeCAD
   * pads reuse one bottom vertex for the top through a translation Location (`+24 5 -24 7`). */
  const key = (ref: { position: number; location: number } | undefined) => ref && `${ref.position}@${ref.location}`;

  for (const edge of shapes.filter((s) => s.type === 'Ed')) {
    const [kind, curve, location, first, last] = edge.lines[2]!.trim().split(/\s+/).map(Number);
    if (kind !== 1 || location !== 0) continue; // no 3D curve, or curve under a Location: skip
    const eval_ = curves[curve! - 1]!.at;
    const { start, end } = ends(edge);
    if (start?.location || end?.location) continue; // located vertex: would need the matrix
    const s = start && vertexPoint(start.position);
    const e = end && vertexPoint(end.position);
    if (!s || !near(eval_(first!), s)) problems.push(`Ed #${edge.position}: curve start doesn't match its + vertex`);
    if (!e || !near(eval_(last!), e)) problems.push(`Ed #${edge.position}: curve end doesn't match its - vertex`);
  }

  for (const wire of shapes.filter((s) => s.type === 'Wi')) {
    // Locations compose through every level (wire -> edge -> vertex); checking closure under them
    // would need the matrices. This library never writes located references, so skip such wires.
    const located = wire.children.some(
      (c) => c.location !== 0 || (at(c.position)?.children ?? []).some((v) => v.location !== 0),
    );
    if (located) continue;
    const oriented = wire.children.map((c) => {
      const edge = at(c.position);
      if (edge?.type !== 'Ed') return undefined;
      const { start, end } = ends(edge);
      return c.orientation === '+' ? { from: key(start), to: key(end) } : { from: key(end), to: key(start) };
    });
    // OCCT doesn't keep a wire's edges in chain order (real FreeCAD boxes don't), so check that
    // the wire is closed: every vertex is entered exactly as often as it is left.
    const balance = new Map<string | undefined, number>();
    for (const e of oriented) {
      if (!e) continue;
      balance.set(e.from, (balance.get(e.from) ?? 0) + 1);
      balance.set(e.to, (balance.get(e.to) ?? 0) - 1);
    }
    for (const [vertex, count] of balance) {
      if (count !== 0 || vertex === undefined) {
        problems.push(`Wi #${wire.position}: vertex ${vertex} is left ${count} more time(s) than entered`);
      }
    }
  }

  const rootLine = lines.slice(i).find((l) => /^[+-]\d+ \d+$/.test(l.trim()))!;
  const root = resolve(Number(rootLine.trim().split(' ')[0]!.slice(1)));
  if (!(root >= 1 && root <= n)) problems.push(`root reference resolves to #${root}`);

  return { shapes, root, problems };
}

/** The type (`So`, `Wi`, ...) of the root shape. */
export function rootType(topology: Topology): string | undefined {
  return topology.shapes[topology.root - 1]?.type;
}

/**
 * The enclosed volume of the root solid, by the divergence theorem (flux of r/3) over its faces as
 * written, each face oriented by shell -> face orientation:
 * - a plane face contributes (point on plane . area vector) / 3, where the area vector is the
 *   Newell sum over its wires' edges, each traversed as its orientations say (face -> wire ->
 *   edge). A line edge from s to e adds (s x e) / 2; a circle or arc over [t0, t1] adds
 *   (1/2)[c x (P(t1) - P(t0)) + r^2 (t1 - t0)(x x y)] (pi r^2 (x x y) for a full circle), negated
 *   when reversed. The area vector must also point along the surface's own normal (times the
 *   face orientation) — a boundary that disagrees with its surface throws;
 * - a cylinder face contributes +-(1/3) of the boundary integral of F(u) dv over its pcurves,
 *   F(u) = r O . (x sin u - y cos u) + r^2 u (Green's theorem on r (O . rho(u) + r) du dv): + when
 *   its natural normal points away from the axis (direct frame, y = axis x x), - when it points at
 *   it. For a rectangle in (u, v) that is +-r (v1 - v0) [O . E + r (u1 - u0)] / 3,
 *   E = x (sin u1 - sin u0) - y (cos u1 - cos u0) (+-2 pi r^2 h / 3 for a full cylinder).
 * An outward-oriented solid comes out positive, an inside-out one negative, and a wrongly oriented
 * hole adds area instead of removing it, so this checks orientation as well as geometry. Only for
 * line/circle edges, plane/cylinder faces and unlocated vertices (what this library writes).
 */
export function solidVolume(topology: Topology, brep: string): number {
  const lines = brep.split('\n');
  const curves = readCurves(lines);
  const surfaces = readSurfaces(lines);
  const curve2ds = readCurve2ds(lines);
  const at = (position: number) => topology.shapes[position - 1]!;
  const point = (position: number): Vec => at(position).lines[2]!.trim().split(/\s+/).map(Number) as Vec;
  const sign = (orientation: string) => (orientation === '-' ? -1 : 1);
  const sub = (a: readonly number[], b: readonly number[]): Vec => [a[0]! - b[0]!, a[1]! - b[1]!, a[2]! - b[2]!];
  const dot = (a: readonly number[], b: readonly number[]) => a[0]! * b[0]! + a[1]! * b[1]! + a[2]! * b[2]!;
  const cross = (a: readonly number[], b: readonly number[]): Vec => [
    a[1]! * b[2]! - a[2]! * b[1]!,
    a[2]! * b[0]! - a[0]! * b[2]!,
    a[0]! * b[1]! - a[1]! * b[0]!,
  ];
  let volume = 0;
  for (const shell of topology.shapes.filter((s) => s.type === 'Sh')) {
    for (const faceRef of shell.children) {
      const face = at(faceRef.position);
      const surface = surfaces[Number(face.lines[1]!.trim().split(/\s+/)[2]) - 1]!;
      const faceSign = sign(faceRef.orientation);
      if (surface[0] === 2) {
        const [z, x, y, r] = [surface.slice(4, 7), surface.slice(7, 10), surface.slice(10, 13), surface[13]!];
        const origin = surface.slice(1, 4);
        const direct = dot(cross(z, x), y) > 0;
        // Green's theorem in (u, v): the integral of r (O . rho(u) + r) du dv over the face is the
        // boundary integral of F(u) dv, F(u) = r O . (x sin u - y cos u) + r^2 u. Only pcurves
        // running along v (lines along the axis) contribute; circles (v constant) don't.
        const F = (u: number) =>
          r *
            dot(
              origin,
              [0, 1, 2].map((k) => x[k]! * Math.sin(u) - y[k]! * Math.cos(u)),
            ) +
          r * r * u;
        const surfaceIndex = Number(face.lines[1]!.trim().split(/\s+/)[2]);
        let integral = 0;
        for (const wireRef of face.children) {
          for (const edgeRef of at(wireRef.position).children) {
            const occurrence = sign(wireRef.orientation) * sign(edgeRef.orientation);
            const pcurve = pcurveOn(at(edgeRef.position).lines, surfaceIndex, occurrence, curve2ds);
            if (Math.abs(pcurve.dv) < 1e-12) continue;
            if (Math.abs(pcurve.du) > 1e-12) throw new Error(`Fa #${face.position}: slanted pcurve on a cylinder`);
            integral += F(pcurve.u) * pcurve.dv * (pcurve.last - pcurve.first) * occurrence;
          }
        }
        volume += (faceSign * (direct ? 1 : -1) * integral) / 3;
        continue;
      }
      const area: Vec = [0, 0, 0];
      for (const wireRef of face.children) {
        for (const edgeRef of at(wireRef.position).children) {
          const edge = at(edgeRef.position);
          const traversal = faceSign * sign(wireRef.orientation) * sign(edgeRef.orientation);
          const curve = curves[Number(edge.lines[2]!.trim().split(/\s+/)[1]) - 1]!;
          let contribution: Vec;
          if (curve.type === 2) {
            // (1/2) [c x (P(t1) - P(t0)) + r^2 (t1 - t0) (x cross y)] over the edge's range.
            const [t0, t1] = edge.lines[2]!.trim().split(/\s+/).slice(3, 5).map(Number);
            const r = curve.nums[13]!;
            const c = curve.nums.slice(1, 4);
            const chord = sub(curve.at(t1!), curve.at(t0!));
            const xy = cross(curve.nums.slice(7, 10), curve.nums.slice(10, 13));
            const cc = cross(c, chord);
            contribution = [0, 1, 2].map((k) => (traversal * (cc[k]! + r * r * (t1! - t0!) * xy[k]!)) / 2) as Vec;
          } else {
            let s = point(edge.children.find((c) => c.orientation === '+')!.position);
            let e = point(edge.children.find((c) => c.orientation === '-')!.position);
            if (traversal < 0) [s, e] = [e, s];
            contribution = cross(s, e).map((v) => v / 2) as Vec;
          }
          for (let k = 0; k < 3; k++) area[k]! += contribution[k]!;
        }
      }
      const normal = surface.slice(4, 7);
      if (dot(area, normal) * faceSign <= 0) {
        throw new Error(`Fa #${face.position}: its boundary runs against its surface's normal`);
      }
      volume += dot(surface.slice(1, 4), area) / 3;
    }
  }
  return volume;
}
