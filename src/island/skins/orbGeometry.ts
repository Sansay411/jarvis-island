// Pure 3D geometry, constellation topology and target pose math for the
// «Сфера» (orb) holographic particle sphere. Zero DOM dependencies.

import type { Activity, Emote } from "../../store/emote";
import type { EyeMood } from "./types";

export const INNER_COUNT = 16;
export const OUTER_COUNT = 58;
export const PARTICLE_COUNT = INNER_COUNT + OUTER_COUNT;
export const ORB_RADIUS = 10.4;
export const ORB_FOCAL = 3.4;

export interface OrbParticleSeed {
  index: number;
  shell: 0 | 1; // 0 = inner counter-rotating core, 1 = outer Fibonacci lattice
  sx: number;
  sy: number;
  sz: number;
  lat: number; // -PI/2 .. PI/2
  lon: number; // 0 .. 2*PI
  baseSize: number;
  phaseOffset: number;
  scatterX: number;
  scatterY: number;
  scatterZ: number;
}

export interface TargetPose {
  tx: number;
  ty: number;
  tz: number;
  sizeMul: number;
  alphaMul: number;
}

export interface PoseInput {
  mood: EyeMood;
  emote: Emote | null;
  activity: Activity | null;
  phase: number;
  gx: number;
  lift: number;
  lvl: number;
  blink: number;
  widen: number;
  sizeAsym: number;
  lidAvg: number;
  tiltAvg: number;
  life: number;
  reduced: boolean;
}

const GOLDEN_ANGLE = Math.PI * (3 - Math.sqrt(5));

function fibonacciSphere(count: number, shell: 0 | 1, radius: number, startIndex: number): OrbParticleSeed[] {
  const out: OrbParticleSeed[] = [];
  for (let i = 0; i < count; i++) {
    const idx = startIndex + i;
    const u = 1 - ((i + 0.5) / count) * 2;
    const radial = Math.sqrt(Math.max(0, 1 - u * u));
    const lon = (i * GOLDEN_ANGLE + (shell === 0 ? 1.15 : 0)) % (Math.PI * 2);
    const sx = Math.cos(lon) * radial * radius;
    const sy = u * radius;
    const sz = Math.sin(lon) * radial * radius;
    const lat = Math.asin(Math.max(-1, Math.min(1, u)));

    // Mild spherical radial scatter for error state (keeps silhouette round).
    const scLon = lon + ((idx * 1.6180339) % 1 - 0.5) * 0.65;
    const scLat = lat + (((idx * 2.71828) % 1) - 0.5) * 0.55;
    const scMag = 0.14 + ((idx * 13) % 5) * 0.032;
    out.push({
      index: idx,
      shell,
      sx,
      sy,
      sz,
      lat,
      lon,
      baseSize: shell === 0 ? 0.64 : 0.56 + ((i * 7) % 3) * 0.06,
      phaseOffset: (idx * 0.6180339) % (Math.PI * 2),
      scatterX: Math.cos(scLon) * Math.cos(scLat) * scMag,
      scatterY: Math.sin(scLat) * scMag,
      scatterZ: Math.sin(scLon) * Math.cos(scLat) * scMag,
    });
  }
  return out;
}

export const ORB_SEEDS: OrbParticleSeed[] = [
  ...fibonacciSphere(INNER_COUNT, 0, 0.48, 0),
  ...fibonacciSphere(OUTER_COUNT, 1, 1.0, INNER_COUNT),
];

/** Nearest-neighbor outer lattice edges (`distance <= 0.56` on unit sphere). */
export const ORB_EDGES: ReadonlyArray<readonly [number, number]> = (() => {
  const edges: [number, number][] = [];
  const maxD2 = 0.56 * 0.56;
  for (let a = INNER_COUNT; a < PARTICLE_COUNT; a++) {
    const pa = ORB_SEEDS[a]!;
    for (let b = a + 1; b < PARTICLE_COUNT; b++) {
      const pb = ORB_SEEDS[b]!;
      const dx = pa.sx - pb.sx;
      const dy = pa.sy - pb.sy;
      const dz = pa.sz - pb.sz;
      if (dx * dx + dy * dy + dz * dz <= maxD2) {
        edges.push([a, b]);
      }
    }
  }
  return edges;
})();

export function rotate3D(x: number, y: number, z: number, yaw: number, pitch: number): [number, number, number] {
  const cy = Math.cos(yaw);
  const sy = Math.sin(yaw);
  const x1 = x * cy - z * sy;
  const z1 = x * sy + z * cy;
  const cp = Math.cos(pitch);
  const sp = Math.sin(pitch);
  const y2 = y * cp - z1 * sp;
  const z2 = y * sp + z1 * cp;
  return [x1, y2, z2];
}

export function project3D(
  x: number,
  y: number,
  z: number,
  radius: number = ORB_RADIUS,
  focal: number = ORB_FOCAL,
): { px: number; py: number; pz: number; persp: number } {
  const denom = Math.max(0.5, focal - z);
  const persp = focal / denom;
  return {
    px: x * radius * persp,
    py: y * radius * persp,
    pz: z,
    persp,
  };
}

function happySmilePose(i: number, input: PoseInput): TargetPose {
  const t = PARTICLE_COUNT > 1 ? i / (PARTICLE_COUNT - 1) : 0.5;
  const u = (t - 0.5) * 2; // -1..1
  const row = i % 2;
  const angle = u * 1.12;
  const shimmer = input.reduced ? 0 : Math.sin(input.phase * 4.5 + i * 0.7) * 0.025;
  const x = Math.sin(angle) * 1.06 + input.gx * 0.05;
  const y = -0.22 + (1 - u * u) * 0.56 + (row ? 0.13 : -0.05) + shimmer + input.lift * 0.05;
  const z = Math.cos(angle) * 0.28 + (row ? -0.14 : 0.14);
  return {
    tx: x,
    ty: y,
    tz: z,
    sizeMul: row === 0 ? 1.18 : 0.92,
    alphaMul: 0.96,
  };
}

function heartPose(i: number, input: PoseInput): TargetPose {
  const isCore = i < INNER_COUNT;
  const count = isCore ? INNER_COUNT : OUTER_COUNT;
  const localIdx = isCore ? i : i - INNER_COUNT;
  const t = (localIdx / count) * Math.PI * 2;
  const s = isCore ? 0.036 : 0.062;
  const cyc = (input.phase * 1.25) % 1;
  const beat = input.reduced
    ? 1
    : 1 + 0.095 * Math.exp(-((cyc - 0.15) ** 2) / 0.004) + 0.055 * Math.exp(-((cyc - 0.32) ** 2) / 0.005);

  const hx = 16 * Math.sin(t) ** 3 * s * beat;
  const hy = -(13 * Math.cos(t) - 5 * Math.cos(2 * t) - 2 * Math.cos(3 * t) - Math.cos(4 * t)) * s * beat + 0.06;
  const hz = (isCore ? 0.25 : 0.12) * Math.sin(t * 2 + (isCore ? 0.6 : 0));
  const yaw = input.reduced ? 0 : Math.sin(input.phase * 0.9) * 0.36;
  const [rx, ry, rz] = rotate3D(hx, hy, hz, yaw, 0.08);
  return {
    tx: rx + input.gx * 0.04,
    ty: ry + input.lift * 0.05,
    tz: rz,
    sizeMul: isCore ? 1.05 : 1.18,
    alphaMul: 0.96,
  };
}

function starPose(i: number, input: PoseInput): TargetPose {
  if (i === 0) {
    return { tx: input.gx * 0.04, ty: input.lift * 0.04, tz: 0.35, sizeMul: 1.6, alphaMul: 1 };
  }
  const idx = i - 1;
  const rays = 4;
  const ray = idx % rays;
  const posInRay = Math.floor(idx / rays);
  const maxStep = Math.ceil((PARTICLE_COUNT - 1) / rays);
  const frac = (posInRay + 1) / maxStep;
  const diag = posInRay % 3 === 2 && frac < 0.62;
  const baseA = (ray * Math.PI) / 2 + (diag ? Math.PI / 4 : 0);
  const rad = diag ? frac * 0.52 : 0.1 + frac * 1.0;
  const x0 = Math.cos(baseA) * rad;
  const y0 = Math.sin(baseA) * rad;
  const z0 = (0.34 - frac * 0.28) * (posInRay % 2 === 0 ? 1 : -0.5);
  const rot = input.reduced ? 0 : input.phase * 0.72;
  const pitch = input.reduced ? 0.1 : Math.sin(input.phase * 0.8) * 0.2;
  const [rx, ry, rz] = rotate3D(x0, y0, z0, rot, pitch);
  return {
    tx: rx + input.gx * 0.04,
    ty: ry + input.lift * 0.04,
    tz: rz,
    sizeMul: Math.max(0.75, 1.38 - frac * 0.45),
    alphaMul: 0.98,
  };
}

function thinkingGyroPose(seed: OrbParticleSeed, input: PoseInput): TargetPose {
  const { phase, reduced, gx, lift, widen, life } = input;
  if (seed.shell === 0) {
    const yaw = reduced ? 0.3 : -phase * 1.9;
    const pitch = reduced ? 0.2 : phase * 0.95;
    const [rx, ry, rz] = rotate3D(seed.sx * 0.72, seed.sy * 0.72, seed.sz * 0.72, yaw, pitch);
    return {
      tx: rx + gx * 0.06,
      ty: ry + lift * 0.06,
      tz: rz,
      sizeMul: 1.05,
      alphaMul: 0.96 * life,
    };
  }
  const outerIdx = seed.index - INNER_COUNT;
  const ring = outerIdx % 2;
  const countInRing = Math.ceil(OUTER_COUNT / 2);
  const pos = Math.floor(outerIdx / 2);
  const theta = (pos / countInRing) * Math.PI * 2 + (reduced ? 0 : phase * (ring === 0 ? 1.5 : -1.25));
  const radialBand = 0.94;
  const rx0 = Math.cos(theta) * radialBand * Math.min(1.12, widen);
  const ry0 = Math.sin(pos * 1.7) * 0.03;
  const rz0 = Math.sin(theta) * radialBand * Math.min(1.12, widen);
  const tiltZ = ring === 0 ? 0.58 : -0.58;
  const cz = Math.cos(tiltZ);
  const sz = Math.sin(tiltZ);
  const tx1 = rx0 * cz - ry0 * sz;
  const ty1 = rx0 * sz + ry0 * cz;
  const [fx, fy, fz] = rotate3D(tx1, ty1, rz0, reduced ? 0.3 : phase * 0.36 + gx * 0.14, 0.24 - lift * 0.1);
  return {
    tx: fx + gx * 0.05,
    ty: fy + lift * 0.05,
    tz: fz,
    sizeMul: 0.98,
    alphaMul: 0.92 * life,
  };
}

/** Target 3D coordinates and styling multipliers for particle `i` in unit radius space (~±1.18). */
export function computeTargetPose(seed: OrbParticleSeed, input: PoseInput): TargetPose {
  const { mood, emote, activity, phase, gx, lift, lvl, blink, widen, sizeAsym, lidAvg, tiltAvg, life, reduced } = input;

  if (mood === "happy" || emote === "laugh" || emote === "boop") {
    return happySmilePose(seed.index, input);
  }
  if (emote === "heart") {
    return heartPose(seed.index, input);
  }
  if (emote === "star") {
    return starPose(seed.index, input);
  }
  if (mood === "thinking" && !activity) {
    return thinkingGyroPose(seed, input);
  }

  const isError = mood === "error";
  const isSleep = mood === "sleep";
  const isVoice = mood === "listening" || mood === "speaking";
  const isWink = emote === "wink";

  const baseYaw = reduced
    ? 0.28
    : isSleep
      ? phase * 0.12
      : seed.shell === 0
        ? -phase * 0.45
        : activity === "draw" || activity === "code"
          ? phase * 0.8
          : phase * 0.26;
  const basePitch = reduced ? 0.14 : Math.sin(phase * 0.62) * 0.16;

  const yaw = baseYaw + gx * 0.17;
  const pitch = basePitch - lift * 0.13;

  let [x, y, z] = rotate3D(seed.sx, seed.sy, seed.sz, yaw, pitch);

  // Clamp widen gently so activity beats stay circular and balanced inside the notch.
  const safeWiden = 1 + (widen - 1) * 0.55;
  let radialMul = safeWiden;
  let sizeMul = 1.0;

  if (isVoice) {
    // Symmetric isotropic pulse + gentle traveling surface ripple (never stretches Y over X).
    const ripple = reduced
      ? 0
      : Math.sin(phase * 5.8 - seed.lon * 2.0 + seed.lat * 2.0) * (0.03 + lvl * 0.11);
    const expand = seed.shell === 0 ? lvl * 0.18 : lvl * 0.13;
    radialMul *= 1 + ripple + expand;
    sizeMul += lvl * (seed.shell === 0 ? 0.34 : 0.22);
  } else if (activity === "connect" || activity === "speak") {
    const wave = reduced ? 0 : Math.sin(phase * 4.5 + seed.lon * 2.0) * 0.065;
    radialMul *= 1 + wave;
  } else if (activity === "code") {
    radialMul *= 0.86;
  } else if (mood === "idle" && !reduced) {
    radialMul *= 1 + 0.02 * Math.sin(phase * 1.4 + (seed.shell === 0 ? 1.5 : 0));
  }

  x *= radialMul;
  y *= radialMul;
  z *= radialMul;

  const flatY = isSleep ? 0.16 : Math.max(0.11, blink);
  y *= flatY;

  if (isWink && x > 0.08) {
    y = y * 0.2 - 0.18 * Math.sin(Math.min(1, x) * Math.PI);
  }

  if (Math.abs(sizeAsym) > 0.04) {
    const sideScale = x < 0 ? 1 + sizeAsym * 0.32 : 1 - sizeAsym * 0.32;
    y *= Math.max(0.45, sideScale);
  }

  if (lidAvg > 0.04) {
    if (y < 0) y *= 1 - lidAvg * 0.58;
    if (tiltAvg < -5) y += Math.abs(x) * 0.24 * lidAvg;
    else if (tiltAvg > 5) y -= Math.abs(x) * 0.19 * lidAvg;
  }

  if (isError) {
    const jitter = reduced ? 0.9 : 0.72 + 0.32 * Math.sin(phase * 10.5 + seed.index);
    x += seed.scatterX * jitter;
    y += seed.scatterY * jitter;
    z += seed.scatterZ * jitter;
    sizeMul *= 1.05;
  }

  const gxShift = gx * (0.045 + seed.shell * 0.014);
  const lyShift = lift * (0.045 + seed.shell * 0.014);

  return {
    tx: x + gxShift,
    ty: y + lyShift,
    tz: z,
    sizeMul,
    alphaMul: (isSleep ? 0.55 : 1) * life,
  };
}
