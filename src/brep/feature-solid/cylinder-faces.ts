import { cycleArea, traceCycles, type DirectedEdge } from '../../math/arrangement.js';
import type { PathSegment } from '../../math/path.js';
import type { Vector2 } from '../../math/vector2.js';
import { add, dot, scale, subtract, type Vector3 } from '../../math/vector3.js';
import { TWO_PI, type Curve3, type ResultFace } from './shared.js';

/**
 * Faces on a cylinder, from a grid of cells (columns of angle by rows of height) each classified
 * by which side of the cylinder its material is on.
 */

/** A cylinder: axis a (unit) through c, radius r, and x, y completing a right-handed frame. */
export interface CylinderFrame {
  readonly a: Vector3;
  readonly c: Vector3;
  readonly r: number;
  readonly x: Vector3;
  readonly y: Vector3;
}

/** Which side of the cylinder a cell's material is on: +1 inside (the face looks away from the
 * axis), -1 outside, 0 none or both (no face). */
export type CellSide = -1 | 0 | 1;

type Line2 = Extract<PathSegment, { kind: 'line' }>;

/** The grid on a cylinder: column k spans angles colStart(k)..colEnd(k) (the last one wraps past
 * 2pi to the first), row j heights rows[j]..rows[j + 1] along the axis. */
export class CylinderGrid {
  /** Columns and rows. */
  readonly C: number;
  readonly R: number;

  constructor(
    readonly s: CylinderFrame,
    private readonly cols: readonly number[],
    readonly rows: readonly number[],
  ) {
    this.C = cols.length;
    this.R = rows.length - 1;
  }

  colStart(k: number): number {
    return this.cols[k]!;
  }

  colEnd(k: number): number {
    return k + 1 < this.C ? this.cols[k + 1]! : this.cols[0]! + TWO_PI;
  }

  /** The outward unit normal at angle theta. */
  radial(theta: number): Vector3 {
    return add(scale(this.s.x, Math.cos(theta)), scale(this.s.y, Math.sin(theta)));
  }

  /** The point at angle theta and height v. */
  at(theta: number, v: number): Vector3 {
    return add(this.s.c, add(scale(this.s.a, v), scale(this.radial(theta), this.s.r)));
  }
}

/** One face per connected group of same-side cells; `state[k][j]` is cell (column k, row j)'s side. */
export function cylinderGridFaces(grid: CylinderGrid, state: readonly (readonly CellSide[])[]): ResultFace[] {
  return components(grid, state).map(({ side, has }) => {
    const strip = unroll(grid, has);
    return stripFace(grid, side, strip, has);
  });
}

/** Whether a cell (column taken round the circle) belongs to a component. */
type Membership = (k: number, j: number) => boolean;

/** Same-side cells joined across shared sides (all the way round), in grid order of first cell. */
function components(grid: CylinderGrid, state: readonly (readonly CellSide[])[]): { side: 1 | -1; has: Membership }[] {
  const { C, R } = grid;
  const seen = state.map((col) => col.map(() => false));
  const out: { side: 1 | -1; has: Membership }[] = [];
  for (let k0 = 0; k0 < C; k0++) {
    for (let j0 = 0; j0 < R; j0++) {
      const side = state[k0]![j0]!;
      if (side === 0 || seen[k0]![j0]) continue;
      const cells = new Set<string>();
      const stack: [number, number][] = [[k0, j0]];
      seen[k0]![j0] = true;
      while (stack.length > 0) {
        const [k, j] = stack.pop()!;
        cells.add(`${k},${j}`);
        for (const [nk, nj] of [
          [(k + 1) % C, j],
          [(k - 1 + C) % C, j],
          [k, j + 1],
          [k, j - 1],
        ] as const) {
          if (nj < 0 || nj >= R || seen[nk]![nj] || state[nk]![nj] !== side) continue;
          seen[nk]![nj] = true;
          stack.push([nk, nj]);
        }
      }
      out.push({ side, has: (k, j) => cells.has(`${((k % C) + C) % C},${j}`) });
    }
  }
  return out;
}

/** A column of an unrolled component: grid column k, over angles t0..t1. */
interface StripColumn {
  readonly k: number;
  readonly t0: number;
  readonly t1: number;
}

/**
 * The component unrolled into a strip of angle A in [0, 2pi] from its first column's t0: from a
 * column boundary it doesn't cross; or, when it wraps all the way round, from a seam through the
 * middle of a column whose cells form one run of rows (so the seam is one edge).
 */
function unroll(grid: CylinderGrid, has: Membership): StripColumn[] {
  const { C } = grid;
  const from = (b: number): StripColumn[] =>
    Array.from({ length: C }, (_, U) => {
      const k = (b + U) % C;
      return { k, t0: grid.colStart(k), t1: grid.colEnd(k) };
    });
  if (C > 1) {
    for (let b = 0; b < C; b++) if (!crossesBoundary(grid, has, b)) return from(b);
  }
  for (let k = 0; k < C; k++) {
    if (!isOneRun(grid, has, k)) continue;
    const mid = (grid.colStart(k) + grid.colEnd(k)) / 2;
    return [{ k, t0: mid, t1: grid.colEnd(k) }, ...from(k).slice(1), { k, t0: grid.colStart(k), t1: mid }];
  }
  throw new RangeError(
    "a round face would wrap round its axis with openings in every column; this library can't write that face",
  );
}

/** Whether the component has cells on both sides of the boundary before column b. */
function crossesBoundary(grid: CylinderGrid, has: Membership, b: number): boolean {
  for (let j = 0; j < grid.R; j++) if (has(b - 1, j) && has(b, j)) return true;
  return false;
}

/** Whether the component's cells in column k are one non-empty run of rows. */
function isOneRun(grid: CylinderGrid, has: Membership, k: number): boolean {
  const run: number[] = [];
  for (let j = 0; j < grid.R; j++) if (has(k, j)) run.push(j);
  return run.length > 0 && run.at(-1)! - run[0]! === run.length - 1;
}

/** The face of one unrolled component: its boundary traced in the face's (u, v) parameters. */
function stripFace(grid: CylinderGrid, side: 1 | -1, strip: readonly StripColumn[], has: Membership): ResultFace {
  const { s, rows, R } = grid;
  const NU = strip.length;
  const theta0 = strip[0]!.t0;
  const startAs = [0];
  for (const col of strip) startAs.push(startAs.at(-1)! + (col.t1 - col.t0));
  startAs[NU] = TWO_PI;
  // Face parameter u = A on a face looking away from the axis, 2pi - A on one looking at it
  // (an indirect cylinder).
  const uOf = (A: number): number => (side > 0 ? A : TWO_PI - A);
  const pool = new Map<string, number>();
  const vertices: Vector2[] = [];
  const vertex = (U: number, j: number): number => {
    const key = `${U},${j}`;
    let id = pool.get(key);
    if (id === undefined) {
      id = vertices.push({ x: uOf(startAs[U]!), y: rows[j]! }) - 1;
      pool.set(key, id);
    }
    return id;
  };
  const directed: DirectedEdge[] = [];
  const line = (a: number, b: number): DirectedEdge => ({
    start: a,
    end: b,
    segment: { kind: 'line', start: vertices[a]!, end: vertices[b]! },
  });
  const inStrip = (U: number, j: number): boolean => U >= 0 && U < NU && j >= 0 && j < R && has(strip[U]!.k, j);
  let volume = 0;
  for (let U = 0; U < NU; U++) {
    for (let j = 0; j < R; j++) {
      if (!inStrip(U, j)) continue;
      // Corners in (u, v): low/high u are columns U / U + 1 (swapped on an indirect face).
      const [uLo, uHi] = side > 0 ? [U, U + 1] : [U + 1, U];
      const [nLo, nHi] = side > 0 ? [U - 1, U + 1] : [U + 1, U - 1];
      if (!inStrip(U, j - 1)) directed.push(line(vertex(uLo, j), vertex(uHi, j)));
      if (!inStrip(nHi, j)) directed.push(line(vertex(uHi, j), vertex(uHi, j + 1)));
      if (!inStrip(U, j + 1)) directed.push(line(vertex(uHi, j + 1), vertex(uLo, j + 1)));
      if (!inStrip(nLo, j)) directed.push(line(vertex(uLo, j + 1), vertex(uLo, j)));
      volume += cellVolume(s, side, strip[U]!, rows[j + 1]! - rows[j]!);
    }
  }
  const cycles = traceCycles(vertices, directed, 'cw');
  const outers = cycles.filter((c) => cycleArea(c) > 0);
  if (outers.length !== 1) throw new Error('Internal error: a round face with several outer boundaries');
  const thetaOf = (u: number): number => theta0 + (side > 0 ? u : TWO_PI - u);
  return {
    surface: {
      kind: 'cylinder',
      origin: s.c,
      axis: s.a,
      xDir: grid.radial(theta0),
      radius: s.r,
      normalTowardAxis: side < 0,
    },
    wires: [outers[0]!, ...cycles.filter((c) => cycleArea(c) <= 0)].map((c) =>
      mergeStraight(c).map((e) => gridEdgeCurve(grid, thetaOf, e.segment as Line2)),
    ),
    volume,
  };
}

/** A cell's share of the volume integral, over angles col.t0..col.t1 and height dv. */
function cellVolume(s: CylinderFrame, side: 1 | -1, col: StripColumn, dv: number): number {
  const { t0, t1 } = col;
  const e = subtract(scale(s.x, Math.sin(t1) - Math.sin(t0)), scale(s.y, Math.cos(t1) - Math.cos(t0)));
  return (side * s.r * dv * (s.r * (t1 - t0) + dot(s.c, e))) / 3;
}

/** A boundary edge in (u, v), back in space: an arc round the axis where v is constant, else a
 * line along it. */
function gridEdgeCurve(grid: CylinderGrid, thetaOf: (u: number) => number, seg: Line2): Curve3 {
  const { s } = grid;
  if (Math.abs(seg.start.y - seg.end.y) < 1e-15) {
    const v = seg.start.y;
    const th0 = thetaOf(seg.start.x);
    const th1 = thetaOf(seg.end.x);
    return {
      kind: 'arc',
      center: add(s.c, scale(s.a, v)),
      axis: th1 > th0 ? s.a : scale(s.a, -1),
      radius: s.r,
      p0: grid.at(th0, v),
      p1: grid.at(th1, v),
      sweep: Math.abs(th1 - th0),
    };
  }
  const th = thetaOf(seg.start.x);
  return { kind: 'line', p0: grid.at(th, seg.start.y), p1: grid.at(th, seg.end.y) };
}

/** Joins consecutive straight grid edges of a cycle that run the same way (fewer vertices to
 * match up later; arcs at one height are joined the same way since they're lines in (u, v)). */
function mergeStraight(cycle: readonly DirectedEdge[]): DirectedEdge[] {
  const out: DirectedEdge[] = [];
  const dir = (e: DirectedEdge): [number, number] => {
    const s = e.segment as Line2;
    return [Math.sign(Math.round((s.end.x - s.start.x) * 1e12)), Math.sign(Math.round((s.end.y - s.start.y) * 1e12))];
  };
  const sameDir = (a: DirectedEdge, b: DirectedEdge): boolean => dir(a)[0] === dir(b)[0] && dir(a)[1] === dir(b)[1];
  const join = (a: DirectedEdge, b: DirectedEdge): DirectedEdge => ({
    start: a.start,
    end: b.end,
    segment: { kind: 'line', start: (a.segment as Line2).start, end: (b.segment as Line2).end },
  });
  for (const e of cycle) {
    const last = out.at(-1);
    if (last && sameDir(last, e)) out[out.length - 1] = join(last, e);
    else out.push(e);
  }
  // The first and last may join too.
  if (out.length > 1 && sameDir(out[0]!, out.at(-1)!)) {
    out[0] = join(out.at(-1)!, out[0]!);
    out.pop();
  }
  return out;
}
