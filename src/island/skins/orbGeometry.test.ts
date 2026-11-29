import { describe, expect, it } from "vitest";
import {
  INNER_COUNT,
  ORB_EDGES,
  ORB_SEEDS,
  OUTER_COUNT,
  PARTICLE_COUNT,
  computeTargetPose,
  project3D,
  rotate3D,
  type PoseInput,
} from "./orbGeometry";
import type { EyeMood } from "./types";

function baseInput(overrides: Partial<PoseInput> = {}): PoseInput {
  return {
    mood: "idle",
    emote: null,
    activity: null,
    phase: 1.25,
    gx: 0,
    lift: 0,
    lvl: 0,
    blink: 1,
    widen: 1,
    sizeAsym: 0,
    lidAvg: 0,
    tiltAvg: 0,
    life: 1,
    reduced: false,
    ...overrides,
  };
}

describe("orbGeometry", () => {
  it("builds a normalized two-shell 3D Fibonacci sphere", () => {
    expect(ORB_SEEDS).toHaveLength(PARTICLE_COUNT);
    expect(ORB_SEEDS.filter((s) => s.shell === 0)).toHaveLength(INNER_COUNT);
    expect(ORB_SEEDS.filter((s) => s.shell === 1)).toHaveLength(OUTER_COUNT);

    for (const s of ORB_SEEDS) {
      const r = Math.hypot(s.sx, s.sy, s.sz);
      const expected = s.shell === 0 ? 0.48 : 1.0;
      expect(r).toBeCloseTo(expected, 5);
    }
  });

  it("connects valid unique outer-shell constellation edges", () => {
    expect(ORB_EDGES.length).toBeGreaterThan(60);
    const seen = new Set<string>();
    for (const [a, b] of ORB_EDGES) {
      expect(a).toBeGreaterThanOrEqual(INNER_COUNT);
      expect(b).toBeGreaterThan(a);
      expect(b).toBeLessThan(PARTICLE_COUNT);
      const key = `${a}-${b}`;
      expect(seen.has(key)).toBe(false);
      seen.add(key);
    }
  });

  it("rotates and projects 3D points cleanly without singularity", () => {
    const [rx, ry, rz] = rotate3D(1, 0, 0, Math.PI / 2, 0);
    expect(rx).toBeCloseTo(0, 5);
    expect(ry).toBeCloseTo(0, 5);
    expect(rz).toBeCloseTo(1, 5);

    const pFront = project3D(0.5, 0, 1);
    const pBack = project3D(0.5, 0, -1);
    expect(pFront.persp).toBeGreaterThan(pBack.persp);
    expect(pFront.px).toBeGreaterThan(pBack.px);
  });

  it("computes finite bounded target poses for every mood and emote", () => {
    const moods: EyeMood[] = ["idle", "attentive", "thinking", "listening", "speaking", "happy", "error", "sleep"];
    for (const mood of moods) {
      const input = baseInput({
        mood,
        lvl: mood === "listening" || mood === "speaking" ? 0.72 : 0,
      });
      for (const seed of ORB_SEEDS) {
        const pose = computeTargetPose(seed, input);
        expect(Number.isFinite(pose.tx)).toBe(true);
        expect(Number.isFinite(pose.ty)).toBe(true);
        expect(Number.isFinite(pose.tz)).toBe(true);
        expect(Math.abs(pose.tx)).toBeLessThan(2.5);
        expect(Math.abs(pose.ty)).toBeLessThan(2.5);
        expect(Math.abs(pose.tz)).toBeLessThan(2.5);
        expect(pose.alphaMul).toBeGreaterThan(0);
      }
    }

    for (const emote of ["heart", "star", "wink", "laugh"] as const) {
      const input = baseInput({ mood: "attentive", emote });
      for (const seed of ORB_SEEDS) {
        const pose = computeTargetPose(seed, input);
        expect(Number.isFinite(pose.tx)).toBe(true);
        expect(Number.isFinite(pose.ty)).toBe(true);
        expect(Number.isFinite(pose.tz)).toBe(true);
        expect(pose.sizeMul).toBeGreaterThan(0);
      }
    }
  });
});
