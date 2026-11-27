import {
  counterClockwise,
  polygonsDisjoint,
  polygonStrictlyInside,
  signedArea,
} from '../math/polygon.js';
import { transformDirection, transformPoint, type Placement } from '../math/placement.js';
import type { Vector2 } from '../math/vector2.js';
import type { Vector3 } from '../math/vector3.js';
import { buildPolyhedronBrep, type PolyhedronFace } from './polyhedron.js';

/**
 * A straight cut through part of a `CutPrism`: the region inside `loop`, between heights `from`
 * and `to` along the prism's axis (either may be infinite).
 */
export interface PrismCut {
  readonly loop: readonly Vector2[];
  readonly from: number;
  readonly to: number;
}

/**
 * A right prism with straight cuts along its own axis, all described in one sketch-plane frame:
 * `outer` extruded from height `bottom` to `top` along the frame's local +Z, minus every cut.
 *
 * This is the whole geometry model behind `Body.pad()` + `Body.pocket()`. It is deliberately
 * narrow, because without a boolean kernel the result has to be built directly (see
 * docs/implementation-strategy.md): each cut must, after clipping to [bottom, top], reach the top
 * or the bottom (a hole or a recess, never an enclosed void), and its loop must lie strictly
 * inside `outer` and share no point with any other cut's loop. Anything else throws.
 */
export interface CutPrism {
  /** The sketch plane's placement (without any sketch offset): heights are along its local +Z. */
  readonly frame: Placement;
  readonly outer: readonly Vector2[];
  readonly bottom: number;
  readonly top: number;
  readonly cuts: readonly PrismCut[];
}

const EPSILON = 1e-9;

interface ClippedCut {
  readonly loop: readonly Vector2[];
  readonly lo: number;
  readonly hi: number;
}

/** Clips every cut to the prism and checks the model's rules; returns the clipped cuts. */
export function checkCutPrism(prism: CutPrism): ClippedCut[] {
  if (!(prism.top - prism.bottom > EPSILON)) {
    throw new RangeError(
      `Prism height must be positive (bottom ${prism.bottom}, top ${prism.top})`,
    );
  }
  const clipped = prism.cuts.map((cut, i) => {
    const lo = Math.max(cut.from, prism.bottom);
    const hi = Math.min(cut.to, prism.top);
    if (!(hi - lo > EPSILON)) {
      throw new RangeError(
        `Cut ${i} (heights ${cut.from}..${cut.to}) misses the solid (${prism.bottom}..${prism.top})`,
      );
    }
    const reachesBottom = lo - prism.bottom <= EPSILON;
    const reachesTop = prism.top - hi <= EPSILON;
    if (!reachesBottom && !reachesTop) {
      throw new RangeError(
        `Cut ${i} (heights ${lo}..${hi}) would leave an enclosed void inside the solid ` +
          `(${prism.bottom}..${prism.top}); it must reach the top or the bottom face`,
      );
    }
    if (!polygonStrictlyInside(cut.loop, prism.outer)) {
      throw new RangeError(
        `Cut ${i}'s profile must lie strictly inside the solid's outline (touching its edge ` +
          "isn't supported)",
      );
    }
    return {
      loop: counterClockwise(cut.loop),
      lo: reachesBottom ? prism.bottom : lo,
      hi: reachesTop ? prism.top : hi,
    };
  });
  for (let i = 0; i < clipped.length; i++) {
    for (let j = i + 1; j < clipped.length; j++) {
      if (!polygonsDisjoint(clipped[i]!.loop, clipped[j]!.loop)) {
        throw new RangeError(
          `Cuts ${i} and ${j} overlap or touch in the sketch plane; overlapping cuts aren't supported`,
        );
      }
    }
  }
  return clipped;
}

/** The solid's volume (outline area x height, minus each clipped cut's area x depth). */
export function cutPrismVolume(prism: CutPrism): number {
  const cuts = checkCutPrism(prism);
  return (
    Math.abs(signedArea(prism.outer)) * (prism.top - prism.bottom) -
    cuts.reduce((sum, c) => sum + Math.abs(signedArea(c.loop)) * (c.hi - c.lo), 0)
  );
}

/**
 * Builds the OCCT ASCII BRep text for a `CutPrism`, with the frame baked into the coordinates
 * (the way a `PartDesign::Pad`'s shape is stored — see docs/geometry-and-brep.md).
 *
 * Faces: one side wall per outline edge; the bottom and top faces, holed where a cut reaches
 * them; per cut, one wall per loop edge (facing into the cut) and, unless it goes all the way
 * through, a floor (cut from the top) or ceiling (cut from the bottom).
 */
export function buildCutPrismBrep(prism: CutPrism): string {
  const cuts = checkCutPrism(prism);
  const outer = counterClockwise(prism.outer);

  const vertices: Vector3[] = [];
  const vertexAt = (p: Vector2, z: number): number =>
    vertices.push(transformPoint(prism.frame, { x: p.x, y: p.y, z })) - 1;
  const normal = (x: number, y: number, z: number): Vector3 =>
    transformDirection(prism.frame, { x, y, z });

  const faces: PolyhedronFace[] = [];
  /** Wall faces along a CCW loop between two vertex rings; outward = away from the loop's inside. */
  const walls = (
    loop: readonly Vector2[],
    low: number[],
    high: number[],
    outward: boolean,
  ): void => {
    const sign = outward ? 1 : -1;
    loop.forEach((a, i) => {
      const j = (i + 1) % loop.length;
      const b = loop[j]!;
      const len = Math.hypot(b.x - a.x, b.y - a.y);
      faces.push({
        normal: normal((sign * (b.y - a.y)) / len, (sign * (a.x - b.x)) / len, 0),
        loops: [[low[i]!, low[j]!, high[j]!, high[i]!]],
      });
    });
  };

  const outerBottom = outer.map((p) => vertexAt(p, prism.bottom));
  const outerTop = outer.map((p) => vertexAt(p, prism.top));
  walls(outer, outerBottom, outerTop, true);

  const bottomHoles: number[][] = [];
  const topHoles: number[][] = [];
  for (const cut of cuts) {
    const low = cut.loop.map((p) => vertexAt(p, cut.lo));
    const high = cut.loop.map((p) => vertexAt(p, cut.hi));
    walls(cut.loop, low, high, false);
    const throughBottom = cut.lo === prism.bottom;
    const throughTop = cut.hi === prism.top;
    if (throughBottom) bottomHoles.push(low);
    else faces.push({ normal: normal(0, 0, 1), loops: [low] }); // floor of a cut from the top
    if (throughTop) topHoles.push(high);
    else faces.push({ normal: normal(0, 0, -1), loops: [high] }); // ceiling of a cut from below
  }
  faces.push({ normal: normal(0, 0, -1), loops: [outerBottom, ...bottomHoles] });
  faces.push({ normal: normal(0, 0, 1), loops: [outerTop, ...topHoles] });

  return buildPolyhedronBrep(vertices, faces);
}
