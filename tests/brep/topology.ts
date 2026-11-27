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

  // Curves section: "Curves N" then N single-line records ("1 px py pz dx dy dz" for a line).
  const curvesAt = lines.findIndex((l) => l.startsWith('Curves '));
  const curveCount = Number(lines[curvesAt]!.split(' ')[1]);
  const curves = lines.slice(curvesAt + 1, curvesAt + 1 + curveCount).map((line, i) => {
    const nums = line.trim().split(/\s+/).map(Number);
    if (nums[0] !== 1) throw new Error(`Curve ${i + 1} is not a line (type ${nums[0]})`);
    return { point: nums.slice(1, 4) as Vec, dir: nums.slice(4, 7) as Vec };
  });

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
        problems.push(
          `${record[0]} #${position}: reference ${tokens[t]} -> #${child} is not an earlier record`,
        );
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
  const key = (ref: { position: number; location: number } | undefined) =>
    ref && `${ref.position}@${ref.location}`;

  for (const edge of shapes.filter((s) => s.type === 'Ed')) {
    const [kind, curve, location, first, last] = edge.lines[2]!.trim().split(/\s+/).map(Number);
    if (kind !== 1 || location !== 0) continue; // no 3D curve, or curve under a Location: skip
    const c = curves[curve! - 1]!;
    const eval_ = (t: number): Vec => [0, 1, 2].map((k) => c.point[k]! + c.dir[k]! * t) as Vec;
    const { start, end } = ends(edge);
    if (start?.location || end?.location) continue; // located vertex: would need the matrix
    const s = start && vertexPoint(start.position);
    const e = end && vertexPoint(end.position);
    if (!s || !near(eval_(first!), s))
      problems.push(`Ed #${edge.position}: curve start doesn't match its + vertex`);
    if (!e || !near(eval_(last!), e))
      problems.push(`Ed #${edge.position}: curve end doesn't match its - vertex`);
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
      return c.orientation === '+'
        ? { from: key(start), to: key(end) }
        : { from: key(end), to: key(start) };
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
        problems.push(
          `Wi #${wire.position}: vertex ${vertex} is left ${count} more time(s) than entered`,
        );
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
 * The enclosed volume of the root solid, by the divergence theorem over its faces as written:
 * each face contributes (point on face . area vector) / 3, where the area vector is the Newell sum
 * over its wires' edges, each traversed in the direction its orientations give (shell -> face ->
 * wire -> edge). An outward-oriented solid comes out positive, an inside-out one negative, and a
 * wrongly oriented hole adds area instead of removing it, so this checks orientation as well as
 * geometry. Only for straight edges with unlocated vertices (what this library writes).
 */
export function solidVolume(topology: Topology): number {
  const at = (position: number) => topology.shapes[position - 1]!;
  const point = (position: number): Vec =>
    at(position).lines[2]!.trim().split(/\s+/).map(Number) as Vec;
  const sign = (orientation: string) => (orientation === '-' ? -1 : 1);
  let volume = 0;
  for (const shell of topology.shapes.filter((s) => s.type === 'Sh')) {
    for (const faceRef of shell.children) {
      const area: Vec = [0, 0, 0];
      let onFace: Vec | undefined;
      for (const wireRef of at(faceRef.position).children) {
        for (const edgeRef of at(wireRef.position).children) {
          const edge = at(edgeRef.position);
          let s = point(edge.children.find((c) => c.orientation === '+')!.position);
          let e = point(edge.children.find((c) => c.orientation === '-')!.position);
          if (
            sign(faceRef.orientation) * sign(wireRef.orientation) * sign(edgeRef.orientation) <
            0
          ) {
            [s, e] = [e, s];
          }
          onFace ??= s;
          area[0] += (s[1] * e[2] - s[2] * e[1]) / 2;
          area[1] += (s[2] * e[0] - s[0] * e[2]) / 2;
          area[2] += (s[0] * e[1] - s[1] * e[0]) / 2;
        }
      }
      volume += (onFace![0] * area[0] + onFace![1] * area[1] + onFace![2] * area[2]) / 3;
    }
  }
  return volume;
}
