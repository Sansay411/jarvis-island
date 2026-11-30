import { describe, expect, it } from "vitest";
import { cumulative, drawMs, flightMs, markPoints, normalizeShape, pathD, pointAt, seedOf } from "./marks";

const VP = { width: 1920, height: 1080 };
const R = { x: 800, y: 500, w: 160, h: 40 };

describe("marks", () => {
  it("circles go fully around the target with room to spare", () => {
    const pts = markPoints("circle", R, VP, seedOf("a"));
    const xs = pts.map((p) => p.x);
    const ys = pts.map((p) => p.y);
    expect(Math.min(...xs)).toBeLessThan(R.x - 5);
    expect(Math.max(...xs)).toBeGreaterThan(R.x + R.w + 5);
    expect(Math.min(...ys)).toBeLessThan(R.y - 5);
    expect(Math.max(...ys)).toBeGreaterThan(R.y + R.h + 5);
  });

  it("is deterministic per id and different between ids", () => {
    expect(markPoints("circle", R, VP, seedOf("x"))).toEqual(markPoints("circle", R, VP, seedOf("x")));
    expect(markPoints("circle", R, VP, seedOf("x"))).not.toEqual(markPoints("circle", R, VP, seedOf("y")));
  });

  it("underline sits below, arrow ends at the target", () => {
    const u = markPoints("underline", R, VP, 3);
    expect(u.every((p) => p.y > R.y + R.h)).toBe(true);
    const a = markPoints("arrow", R, VP, 3);
    const tip = a[a.length - 2]!;
    expect(Math.abs(tip.x - (R.x + R.w / 2))).toBeLessThan(R.w / 2 + 12);
    expect(Math.abs(tip.y - (R.y + R.h / 2))).toBeLessThan(40);
  });

  it("walks the polyline by length", () => {
    const pts = [
      { x: 0, y: 0 },
      { x: 10, y: 0 },
      { x: 10, y: 10 },
    ];
    const cum = cumulative(pts);
    expect(pointAt(pts, cum, 0)).toEqual({ x: 0, y: 0 });
    expect(pointAt(pts, cum, 0.5)).toEqual({ x: 10, y: 0 });
    expect(pointAt(pts, cum, 0.75)).toEqual({ x: 10, y: 5 });
    expect(pointAt(pts, cum, 1)).toEqual({ x: 10, y: 10 });
    expect(pathD(pts).startsWith("M0.0 0.0")).toBe(true);
  });

  it("keeps timing in a sane range and normalizes shapes", () => {
    const ms = drawMs(markPoints("circle", R, VP, 1));
    expect(ms).toBeGreaterThanOrEqual(520);
    expect(ms).toBeLessThanOrEqual(1400);
    expect(flightMs({ x: 0, y: 0 }, { x: 0, y: 0 })).toBe(220);
    expect(flightMs({ x: 0, y: 0 }, { x: 3000, y: 0 })).toBe(820);
    expect(normalizeShape("box")).toBe("box");
    expect(normalizeShape("star")).toBe("circle");
  });
});
