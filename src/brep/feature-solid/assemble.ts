import { add, cross, dot, length, normalize, scale, subtract, type Vector3 } from '../../math/vector3.js';
import { buildSolidBrep, type SolidEdge, type SolidEdgeUse, type SolidFace } from '../solid.js';
import { TOL, TWO_PI, type Curve3, type ResultFace } from './shared.js';

/** Sharing edges between faces, checking the shell, and writing the BRep. */

interface Edge3 {
  kind: 'line' | 'arc';
  start: number;
  end: number;
  /** Arcs: centre, unit axis (counter-clockwise from start to end about it), radius, sweep. */
  center?: Vector3;
  axis?: Vector3;
  radius?: number;
  sweep?: number;
}

type Arc3 = Extract<Curve3, { kind: 'arc' }>;
/** Each face's wires, as uses of shared edges. */
type Wires = SolidEdgeUse[][][];

/** Turns per-face wires of curves into a shared-edge shell and writes it. */
export function assemble(faces: readonly ResultFace[]): { brep: string; volume: number } {
  const vertices = new Vertices();
  for (const face of faces)
    for (const wire of face.wires) for (const c of wire) [c.p0, c.p1].forEach((p) => vertices.of(p));
  // Split every curve at the vertices lying inside it, so both faces along an edge agree.
  const table = new EdgeTable(vertices);
  const wires: Wires = faces.map((face) =>
    face.wires.map((wire) => wire.flatMap((c) => splitAtVertices(c, vertices.points)).map((c) => table.use(c))),
  );
  checkEdgeUses(table.edges.length, wires);
  mergeEdges(vertices.points, table.edges, wires);
  const faceOfEdge = facesOfEdges(wires);
  const volume = shellVolume(faces, wires, faceOfEdge);
  return { brep: writeBrep(faces, vertices.points, table.edges, wires, faceOfEdge), volume };
}

/** Points of the shell, merged within a small distance. */
class Vertices {
  readonly points: Vector3[] = [];

  of(p: Vector3): number {
    const found = this.points.findIndex((q) => length(subtract(p, q)) <= TOL * 10);
    return found >= 0 ? found : this.points.push(p) - 1;
  }
}

/** The angle of `p` round an arc, from its start, in [0, 2pi). */
function arcAngle(c: Arc3, p: Vector3): number {
  const e1 = normalize(subtract(c.p0, c.center));
  const e2 = cross(c.axis, e1);
  const r = subtract(p, c.center);
  let a = Math.atan2(dot(r, e2), dot(r, e1));
  if (a < 0) a += TWO_PI;
  return a;
}

/** Where `p` lies inside curve `c` (not at its ends): its distance along a line, or angle round an
 * arc; undefined when it's off the curve. */
function innerParameter(c: Curve3, p: Vector3): number | undefined {
  if (c.kind === 'line') {
    const d = subtract(c.p1, c.p0);
    const len = length(d);
    const t = dot(subtract(p, c.p0), d) / len;
    if (t <= TOL * 10 || t >= len - TOL * 10) return undefined;
    if (length(subtract(p, add(c.p0, scale(d, t / len)))) > TOL * 10) return undefined;
    return t;
  }
  const r = subtract(p, c.center);
  if (Math.abs(dot(r, c.axis)) > TOL * 10 || Math.abs(length(r) - c.radius) > TOL * 10) return undefined;
  const a = arcAngle(c, p);
  if (a * c.radius <= TOL * 10 || a * c.radius >= c.sweep * c.radius - TOL * 10) return undefined;
  return a;
}

/** `c` split at every vertex lying inside it. */
function splitAtVertices(c: Curve3, points: readonly Vector3[]): Curve3[] {
  const inner: { t: number; p: Vector3 }[] = [];
  for (const p of points) {
    const t = innerParameter(c, p);
    if (t !== undefined) inner.push({ t, p });
  }
  if (inner.length === 0) return [c];
  inner.sort((a, b) => a.t - b.t);
  const out: Curve3[] = [];
  let prev = c.p0;
  let prevT = 0;
  for (const { t, p } of [...inner, { t: c.kind === 'arc' ? c.sweep : length(subtract(c.p1, c.p0)), p: c.p1 }]) {
    out.push(c.kind === 'line' ? { kind: 'line', p0: prev, p1: p } : { ...c, p0: prev, p1: p, sweep: t - prevT });
    prev = p;
    prevT = t;
  }
  return out;
}

/** Edges, matched between the faces that use them. */
class EdgeTable {
  readonly edges: Edge3[] = [];
  private readonly byPair = new Map<string, number[]>();

  constructor(private readonly vertices: Vertices) {}

  /** The use of the edge along `c`: an existing one if another face already has it. */
  use(c: Curve3): SolidEdgeUse {
    const start = this.vertices.of(c.p0);
    const end = this.vertices.of(c.p1);
    const candidate: Edge3 =
      c.kind === 'line'
        ? { kind: 'line', start, end }
        : { kind: 'arc', start, end, center: c.center, axis: normalize(c.axis), radius: c.radius, sweep: c.sweep };
    if (candidate.kind === 'line' && start === end) throw new Error('Internal error: zero-length edge');
    const key = `${Math.min(start, end)},${Math.max(start, end)},${c.kind}`;
    const mid = this.midpoint(candidate);
    for (const i of this.byPair.get(key) ?? []) {
      const e = this.edges[i]!;
      if (length(subtract(this.midpoint(e), mid)) > TOL * 100) continue;
      if (e.kind === 'arc' && start === end && dot(e.axis!, candidate.axis!) < 0) return { edge: i, forward: false };
      return { edge: i, forward: e.start === start };
    }
    const index = this.edges.push(candidate) - 1;
    this.byPair.set(key, [...(this.byPair.get(key) ?? []), index]);
    return { edge: index, forward: true };
  }

  private midpoint(e: Edge3): Vector3 {
    const points = this.vertices.points;
    if (e.kind === 'line') return scale(add(points[e.start]!, points[e.end]!), 0.5);
    const e1 = normalize(subtract(points[e.start]!, e.center!));
    const e2 = cross(e.axis!, e1);
    const h = e.sweep! / 2;
    return add(e.center!, scale(add(scale(e1, Math.cos(h)), scale(e2, Math.sin(h))), e.radius!));
  }
}

/** Each edge must border exactly two faces, once each way. */
function checkEdgeUses(edgeCount: number, wires: Wires): void {
  const usage = Array.from({ length: edgeCount }, () => [] as boolean[]);
  wires.forEach((ws) => ws.forEach((w) => w.forEach((u) => usage[u.edge]!.push(u.forward))));
  for (const list of usage) {
    if (list.length !== 2 || list[0] === list[1]) {
      throw new RangeError(
        'two parts of the solid would touch only along an edge or at a line where several faces ' +
          "meet, which a valid solid can't have",
      );
    }
  }
}

/** The edges still used, and the faces using each (in face order). */
function facesOfEdges(wires: Wires): Map<number, number[]> {
  const faceOfEdge = new Map<number, number[]>();
  wires.forEach((ws, f) =>
    ws.forEach((w) => w.forEach((u) => faceOfEdge.set(u.edge, [...(faceOfEdge.get(u.edge) ?? []), f]))),
  );
  return faceOfEdge;
}

/** The enclosed volume, after checking the faces form one connected shell around material. */
function shellVolume(faces: readonly ResultFace[], wires: Wires, faceOfEdge: Map<number, number[]>): number {
  const component = faces.map(() => -1);
  let components = 0;
  for (let f0 = 0; f0 < faces.length; f0++) {
    if (component[f0]! >= 0) continue;
    const stack = [f0];
    component[f0] = components;
    while (stack.length > 0) {
      const f = stack.pop()!;
      for (const u of wires[f]!.flat()) {
        for (const g of faceOfEdge.get(u.edge)!) {
          if (component[g]! < 0) {
            component[g] = components;
            stack.push(g);
          }
        }
      }
    }
    components++;
  }
  const volumes = new Array<number>(components).fill(0);
  faces.forEach((face, f) => (volumes[component[f]!]! += face.volume));
  if (components > 1) {
    if (volumes.some((v) => v < 0)) {
      throw new RangeError(
        'it would leave an enclosed void inside the solid; a cut must reach the outside of the material',
      );
    }
    throw new RangeError(
      'it would leave separate pieces of material — e.g. a pad that would float off the solid, or ' +
        "material left standing in a hole — and FreeCAD's PartDesign needs one solid",
    );
  }
  const volume = volumes[0]!;
  if (!(volume > 0)) throw new RangeError('nothing would be left of the solid');
  return volume;
}

/** Writes the shell: edges renumbered to those still used, arcs parameterized in the frame of the
 * cylinder face they lie on (which may reverse them). */
function writeBrep(
  faces: readonly ResultFace[],
  points: readonly Vector3[],
  edges: readonly Edge3[],
  wires: Wires,
  faceOfEdge: Map<number, number[]>,
): string {
  const usedEdges = [...faceOfEdge.keys()].sort((a, b) => a - b);
  const newIndex = new Map(usedEdges.map((e, i) => [e, i]));
  const flip = new Set<number>();
  const solidEdges: SolidEdge[] = usedEdges.map((ei) => {
    const e = edges[ei]!;
    if (e.kind === 'line') return { kind: 'line', start: e.start, end: e.end };
    const cylinder = faceOfEdge
      .get(ei)!
      .map((f) => faces[f]!.surface)
      .find((s) => s.kind === 'cylinder');
    const { edge, reversed } = solidArc(e, points, cylinder);
    if (reversed) flip.add(ei);
    return edge;
  });
  const solidFaces: SolidFace[] = faces.map((face, f) => ({
    surface: face.surface,
    wires: wires[f]!.map((w) =>
      w.map((u) => ({ edge: newIndex.get(u.edge)!, forward: flip.has(u.edge) ? !u.forward : u.forward })),
    ),
  }));
  return buildSolidBrep(points, solidEdges, solidFaces);
}

/** An arc or circle edge, in its cylinder face's frame when it has one; `reversed` when that
 * frame runs the other way round, so the edge's start and end swap. */
function solidArc(
  e: Edge3,
  points: readonly Vector3[],
  cylinder: SolidFace['surface'] | undefined,
): { edge: SolidEdge; reversed: boolean } {
  let axis = e.axis!;
  let xDir = normalize(subtract(points[e.start]!, e.center!));
  if (cylinder?.kind === 'cylinder') {
    axis = cylinder.normalTowardAxis ? scale(normalize(cylinder.axis), -1) : normalize(cylinder.axis);
    xDir = normalize(cylinder.xDir);
  }
  const yDir = cross(axis, xDir);
  const angle = (p: Vector3): number => {
    const r = subtract(p, e.center!);
    let a = Math.atan2(dot(r, yDir), dot(r, xDir));
    if (a < 0) a += TWO_PI;
    if (a > TWO_PI - 1e-9) a -= TWO_PI;
    if (a < 1e-9) a = 0;
    return a;
  };
  const reversed = !(dot(axis, e.axis!) > 0);
  const [start, end] = reversed ? [e.end, e.start] : [e.start, e.end];
  if (start === end) {
    return { edge: { kind: 'circle', vertex: start, center: e.center!, axis, xDir, radius: e.radius! }, reversed };
  }
  const from = angle(points[start]!);
  return {
    edge: { kind: 'arc', start, end, from, to: from + e.sweep!, center: e.center!, axis, xDir, radius: e.radius! },
    reversed,
  };
}

// --- Rejoining split edges ---

/**
 * Rejoins edges split at a vertex where nothing else meets: a vertex with exactly two edge ends,
 * on the same line or circle. Done after matching, so both faces along the edges change alike.
 */
function mergeEdges(points: readonly Vector3[], edges: Edge3[], wires: Wires): void {
  for (;;) {
    const found = findMerge(points, edges, wires);
    if (!found) return;
    const k = edges.push(found.merged) - 1;
    replaceEdgePair(wires, edges, found.i, found.j, k, found.v);
  }
}

/** The first pair of used edges that can be rejoined at a vertex, and the edge replacing them. */
function findMerge(
  points: readonly Vector3[],
  edges: readonly Edge3[],
  wires: Wires,
): { i: number; j: number; v: number; merged: Edge3 } | undefined {
  for (const [v, list] of edgeEnds(edges, wires)) {
    if (list.length !== 2 || list[0] === list[1]) continue;
    const [i, j] = list as [number, number];
    const a = edges[i]!;
    const b = edges[j]!;
    if (!sameCarrier(points, a, b, v)) continue;
    const merged = joined(a, b, v);
    if (merged) return { i, j, v, merged };
  }
  return undefined;
}

/** For each vertex, the used edges ending there (an edge twice if both its ends are there). */
function edgeEnds(edges: readonly Edge3[], wires: Wires): Map<number, number[]> {
  const map = new Map<number, number[]>();
  const live = new Set(wires.flatMap((ws) => ws.flatMap((w) => w.map((u) => u.edge))));
  for (const i of live) {
    const e = edges[i]!;
    for (const v of [e.start, e.end]) map.set(v, [...(map.get(v) ?? []), i]);
  }
  return map;
}

/** Whether edges a and b, meeting at vertex v, lie on one line (running on through v) or circle. */
function sameCarrier(points: readonly Vector3[], a: Edge3, b: Edge3, v: number): boolean {
  if (a.kind !== b.kind) return false;
  if (a.kind === 'line') {
    const pa = points[a.start === v ? a.end : a.start]!;
    const pb = points[b.start === v ? b.end : b.start]!;
    const pv = points[v]!;
    const da = normalize(subtract(pa, pv));
    const db = normalize(subtract(pb, pv));
    return dot(da, db) < -1 + 1e-12;
  }
  return (
    length(subtract(a.center!, b.center!)) <= TOL * 10 &&
    Math.abs(a.radius! - b.radius!) <= TOL * 10 &&
    length(cross(a.axis!, b.axis!)) <= 1e-9
  );
}

/** The edge running from a's far end, through v, to b's far end; undefined for arcs turning
 * opposite ways or together sweeping over a full turn. */
function joined(a: Edge3, b: Edge3, v: number): Edge3 | undefined {
  const far = (e: Edge3): number => (e.start === v ? e.end : e.start);
  if (a.kind === 'line') return { kind: 'line', start: far(a), end: far(b) };
  // a's own direction runs toward v; b's away from it.
  const axisA = a.end === v ? a.axis! : scale(a.axis!, -1);
  const axisB = b.start === v ? b.axis! : scale(b.axis!, -1);
  if (dot(axisA, axisB) < 0) return undefined;
  const sweep = a.sweep! + b.sweep!;
  if (sweep > TWO_PI + 1e-9) return undefined;
  return {
    kind: 'arc',
    start: far(a),
    end: far(b),
    center: a.center!,
    axis: axisA,
    radius: a.radius!,
    sweep: Math.min(sweep, TWO_PI),
  };
}

/** In every wire, replaces each use of edges i then j through vertex v (either way round) by one
 * use of edge k, which runs from i's far end to j's. */
function replaceEdgePair(wires: Wires, edges: readonly Edge3[], i: number, j: number, k: number, v: number): void {
  const a = edges[i]!;
  const b = edges[j]!;
  const towardV = (u: SolidEdgeUse, e: Edge3): boolean => (u.forward ? e.end === v : e.start === v);
  const replacementFor = (u1: SolidEdgeUse, u2: SolidEdgeUse): SolidEdgeUse | undefined => {
    if (u1.edge === i && u2.edge === j && towardV(u1, a) && !towardV(u2, b)) return { edge: k, forward: true };
    if (u1.edge === j && u2.edge === i && towardV(u1, b) && !towardV(u2, a)) return { edge: k, forward: false };
    return undefined;
  };
  // A seam is used twice in its wire, so keep replacing until no pair is left.
  for (const w of wires.flat()) while (replaceFirstPair(w, replacementFor));
}

/** Replaces the first consecutive pair of uses in cyclic wire `w` that `replacementFor` matches;
 * whether there was one. */
function replaceFirstPair(
  w: SolidEdgeUse[],
  replacementFor: (u1: SolidEdgeUse, u2: SolidEdgeUse) => SolidEdgeUse | undefined,
): boolean {
  const n = w.length;
  for (let p = 0; p < n; p++) {
    const replacement = replacementFor(w[p]!, w[(p + 1) % n]!);
    if (!replacement) continue;
    if (p + 1 < n) w.splice(p, 2, replacement);
    else {
      w.splice(p, 1, replacement);
      w.splice(0, 1);
    }
    return true;
  }
  return false;
}
