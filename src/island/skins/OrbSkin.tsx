// «Сфера» — a volumetric 3D holographic Fibonacci particle sphere rendered
// with crisp pinpoint optical light and rotating orbital rings on a HiDPI canvas.

import { useEffect, useRef } from "react";
import { ActivityGlyph } from "./ActivityGlyph";
import {
  ORB_EDGES,
  ORB_FOCAL,
  ORB_RADIUS,
  ORB_SEEDS,
  PARTICLE_COUNT,
  computeTargetPose,
  project3D,
  rotate3D,
} from "./orbGeometry";
import type { EyesProps } from "./types";
import { BOX_H, BOX_W, useFaceMotion } from "./useFaceMotion";

const PAD = 10;
const CANVAS_W = BOX_W + PAD * 2;
const CANVAS_H = BOX_H + PAD * 2;
const CENTER_X = CANVAS_W / 2;
const CENTER_Y = CANVAS_H / 2;
const RING_STEPS = 44;

function drawOrbitalRing(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  radius: number,
  yaw: number,
  pitch: number,
  roll: number,
  rgb: string,
  alpha: number,
  lineWidth: number,
) {
  if (alpha < 0.01) return;
  ctx.save();
  ctx.lineWidth = lineWidth;
  const cr = Math.cos(roll);
  const sr = Math.sin(roll);
  for (let s = 0; s < RING_STEPS; s++) {
    const a0 = (s / RING_STEPS) * Math.PI * 2;
    const a1 = ((s + 1) / RING_STEPS) * Math.PI * 2;
    const x0 = Math.cos(a0);
    const y0 = Math.sin(a0) * sr;
    const z0 = Math.sin(a0) * cr;
    const x1 = Math.cos(a1);
    const y1 = Math.sin(a1) * sr;
    const z1 = Math.sin(a1) * cr;

    const [rx0, ry0, rz0] = rotate3D(x0, y0, z0, yaw, pitch);
    const [rx1, ry1, rz1] = rotate3D(x1, y1, z1, yaw, pitch);
    const avgZ = (rz0 + rz1) * 0.5;
    // Fade back hemisphere gently so 3D orientation reads unmistakably.
    const depthAlpha = avgZ >= 0 ? alpha : alpha * 0.24;
    if (depthAlpha < 0.012) continue;

    const p0 = project3D(rx0, ry0, rz0, radius, ORB_FOCAL);
    const p1 = project3D(rx1, ry1, rz1, radius, ORB_FOCAL);
    ctx.strokeStyle = `rgba(${rgb}, ${depthAlpha.toFixed(3)})`;
    ctx.beginPath();
    ctx.moveTo(cx + p0.px, cy + p0.py);
    ctx.lineTo(cx + p1.px, cy + p1.py);
    ctx.stroke();
  }
  ctx.restore();
}

export function OrbSkin(props: EyesProps) {
  const { mood, scale = 1, emote = null, bob = false, alarm = false, activity = null, onBoop } = props;
  const m = useFaceMotion(props, { calmness: 0.9 });

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const phaseRef = useRef(0);
  const structureAlphaRef = useRef(1);

  const simRef = useRef<{
    initialized: boolean;
    cx: Float32Array;
    cy: Float32Array;
    cz: Float32Array;
    cs: Float32Array;
    ca: Float32Array;
    px: Float32Array;
    py: Float32Array;
    pz: Float32Array;
    order: Int32Array;
  } | null>(null);
  if (!simRef.current) {
    const order = new Int32Array(PARTICLE_COUNT);
    for (let i = 0; i < PARTICLE_COUNT; i++) order[i] = i;
    simRef.current = {
      initialized: false,
      cx: new Float32Array(PARTICLE_COUNT),
      cy: new Float32Array(PARTICLE_COUNT),
      cz: new Float32Array(PARTICLE_COUNT),
      cs: new Float32Array(PARTICLE_COUNT),
      ca: new Float32Array(PARTICLE_COUNT),
      px: new Float32Array(PARTICLE_COUNT),
      py: new Float32Array(PARTICLE_COUNT),
      pz: new Float32Array(PARTICLE_COUNT),
      order,
    };
  }

  const propsRef = useRef({ mood, emote, activity, reduced: m.reduced, scale });
  propsRef.current = { mood, emote, activity, reduced: m.reduced, scale };

  const drawFrame = (dt: number) => {
    const canvas = canvasRef.current;
    const sim = simRef.current;
    if (!canvas || !sim) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const { mood: curMood, emote: curEmote, activity: curAct, reduced, scale: curScale } = propsRef.current;
    const dpr = Math.min(3, typeof window !== "undefined" ? window.devicePixelRatio || 1 : 1);
    const backingW = Math.max(1, Math.round(CANVAS_W * curScale * dpr));
    const backingH = Math.max(1, Math.round(CANVAS_H * curScale * dpr));
    if (canvas.width !== backingW || canvas.height !== backingH) {
      canvas.width = backingW;
      canvas.height = backingH;
    }

    const gx = m.gx.get();
    const lift = m.lift.get();
    const lvl = m.lvl.get();
    const blink = (m.blinkL.get() + m.blinkR.get()) * 0.5;
    const widen = m.widen.get();
    const sizeAsym = m.sizeL.get() - m.sizeR.get();
    const lidAvg = (m.lidL.get() + m.lidR.get()) * 0.5;
    const tiltAvg = (m.tiltL.get() - m.tiltR.get()) * 0.5;
    const life = m.life.get();

    const snap = reduced || !sim.initialized || dt <= 0;
    const damp = snap ? 1 : 1 - Math.exp(-9.5 * Math.min(0.08, dt));

    const isError = curMood === "error";
    const isSleep = curMood === "sleep";
    const isThinking = curMood === "thinking";
    const isVoice = curMood === "listening" || curMood === "speaking";
    const isShapeEmote = curMood === "happy" || curEmote === "laugh" || curEmote === "boop" || curEmote === "heart" || curEmote === "star";

    const wantStructure = !isShapeEmote && !isSleep ? 1 : 0;
    structureAlphaRef.current += (wantStructure - structureAlphaRef.current) * (snap ? 1 : Math.min(1, dt * 8));

    const poseInput = {
      mood: curMood,
      emote: curEmote,
      activity: curAct,
      phase: phaseRef.current,
      gx,
      lift,
      lvl,
      blink,
      widen,
      sizeAsym,
      lidAvg,
      tiltAvg,
      life,
      reduced,
    };

    for (let i = 0; i < PARTICLE_COUNT; i++) {
      const target = computeTargetPose(ORB_SEEDS[i]!, poseInput);
      if (snap) {
        sim.cx[i] = target.tx;
        sim.cy[i] = target.ty;
        sim.cz[i] = target.tz;
        sim.cs[i] = target.sizeMul;
        sim.ca[i] = target.alphaMul;
      } else {
        sim.cx[i] = sim.cx[i]! + (target.tx - sim.cx[i]!) * damp;
        sim.cy[i] = sim.cy[i]! + (target.ty - sim.cy[i]!) * damp;
        sim.cz[i] = sim.cz[i]! + (target.tz - sim.cz[i]!) * damp;
        sim.cs[i] = sim.cs[i]! + (target.sizeMul - sim.cs[i]!) * damp;
        sim.ca[i] = sim.ca[i]! + (target.alphaMul - sim.ca[i]!) * damp;
      }
      const proj = project3D(sim.cx[i]!, sim.cy[i]!, sim.cz[i]!, ORB_RADIUS, ORB_FOCAL);
      sim.px[i] = proj.px;
      sim.py[i] = proj.py;
      sim.pz[i] = proj.pz;
    }
    sim.initialized = true;

    ctx.setTransform(backingW / CANVAS_W, 0, 0, backingH / CANVAS_H, 0, 0);
    ctx.clearRect(0, 0, CANVAS_W, CANVAS_H);

    const safeWiden = 1 + (widen - 1) * 0.55;
    const coreShiftX = CENTER_X + gx * 0.52;
    const coreShiftY = CENTER_Y + lift * 0.52;

    // 1. Subtle deep volumetric glow + upper-left holographic core sheen (leaves dark space for crisp points).
    const auraR = isSleep ? 8.5 : isThinking ? 11.2 : isVoice ? 13.5 + lvl * 4.2 : 12.6 * safeWiden;
    const auraGrad = ctx.createRadialGradient(coreShiftX, coreShiftY, 0.4, coreShiftX, coreShiftY, Math.max(4, auraR));
    if (isError) {
      auraGrad.addColorStop(0, "rgba(255, 130, 114, 0.28)");
      auraGrad.addColorStop(0.5, "rgba(255, 90, 74, 0.14)");
      auraGrad.addColorStop(1, "rgba(255, 90, 74, 0)");
    } else {
      const coreAlpha = isSleep ? 0.14 : isThinking ? 0.24 : 0.2 + lvl * 0.18;
      auraGrad.addColorStop(0, `rgba(255, 248, 226, ${coreAlpha.toFixed(3)})`);
      auraGrad.addColorStop(0.42, `rgba(243, 198, 128, ${(coreAlpha * 0.5).toFixed(3)})`);
      auraGrad.addColorStop(1, "rgba(180, 125, 62, 0)");
    }
    ctx.globalCompositeOperation = "source-over";
    ctx.fillStyle = auraGrad;
    ctx.beginPath();
    ctx.arc(coreShiftX, coreShiftY, Math.max(4, auraR), 0, Math.PI * 2);
    ctx.fill();

    // Switch to additive light blending.
    ctx.globalCompositeOperation = "lighter";

    const sAlpha = structureAlphaRef.current * Math.max(0, Math.min(1, blink));
    const baseLineW = Math.max(0.32, 0.42 / Math.max(0.75, curScale * 0.8));

    // 2. Signature J.A.R.V.I.S. holographic Fresnel rim + 2 counter-tilted 3D orbital rings.
    if (sAlpha > 0.04) {
      const shellRgb = isError ? "255, 122, 108" : "248, 214, 152";
      const rimR = ORB_RADIUS * safeWiden * (isVoice ? 1 + lvl * 0.12 : 1);
      ctx.strokeStyle = `rgba(${shellRgb}, ${(0.11 * sAlpha).toFixed(3)})`;
      ctx.lineWidth = baseLineW * 0.9;
      ctx.beginPath();
      ctx.arc(coreShiftX, coreShiftY, rimR, 0, Math.PI * 2);
      ctx.stroke();

      const t = phaseRef.current;
      const ringAlpha = (isThinking ? 0.34 : isVoice ? 0.24 + lvl * 0.16 : 0.2) * sAlpha;
      const rScale = ORB_RADIUS * (isThinking ? 1.03 : 1.07 * safeWiden);
      drawOrbitalRing(
        ctx,
        coreShiftX,
        coreShiftY,
        rScale,
        (reduced ? 0.35 : t * (isThinking ? 1.05 : 0.38)) + gx * 0.14,
        0.25 - lift * 0.1,
        0.58,
        isError ? "255, 120, 105" : "255, 224, 168",
        ringAlpha,
        baseLineW,
      );
      drawOrbitalRing(
        ctx,
        coreShiftX,
        coreShiftY,
        rScale * 0.95,
        (reduced ? -0.45 : -t * (isThinking ? 0.92 : 0.29)) + gx * 0.12,
        -0.22 - lift * 0.1,
        -0.62,
        isError ? "255, 160, 145" : "243, 205, 142",
        ringAlpha * 0.82,
        baseLineW,
      );
    }

    // 3. Expanding acoustic voice ripples.
    if (isVoice && lvl > 0.04) {
      for (let w = 0; w < 2; w++) {
        const t = reduced ? 0.45 + w * 0.35 : (phaseRef.current * 0.9 + w * 0.5) % 1;
        const rr = ORB_RADIUS * (0.95 + t * (0.52 + lvl * 0.4));
        const ra = (1 - t) * (0.12 + lvl * 0.22);
        if (ra > 0.02) {
          ctx.strokeStyle = isError ? `rgba(255, 125, 110, ${ra.toFixed(3)})` : `rgba(255, 232, 188, ${ra.toFixed(3)})`;
          ctx.lineWidth = baseLineW;
          ctx.beginPath();
          ctx.arc(coreShiftX, coreShiftY, rr, 0, Math.PI * 2);
          ctx.stroke();
        }
      }
    }

    // 4. Delicate front-hemisphere lattice filaments between outer Fibonacci neighbors.
    if (sAlpha > 0.02 && !isThinking) {
      ctx.lineWidth = baseLineW * 0.82;
      for (let e = 0; e < ORB_EDGES.length; e++) {
        const [a, b] = ORB_EDGES[e]!;
        const avgZ = (sim.pz[a]! + sim.pz[b]!) * 0.5;
        if (avgZ < 0.0) continue;
        const depth = Math.max(0, Math.min(1, avgZ));
        const edgeA = sAlpha * depth * 0.2;
        if (edgeA < 0.015) continue;
        ctx.strokeStyle = isError
          ? `rgba(255, 130, 118, ${edgeA.toFixed(3)})`
          : `rgba(248, 224, 178, ${edgeA.toFixed(3)})`;
        ctx.beginPath();
        ctx.moveTo(CENTER_X + sim.px[a]!, CENTER_Y + sim.py[a]!);
        ctx.lineTo(CENTER_X + sim.px[b]!, CENTER_Y + sim.py[b]!);
        ctx.stroke();
      }
    }

    // 5. Depth-sort particles back-to-front by projected Z and paint crisp optical nodes.
    const order = sim.order;
    order.sort((a, b) => sim.pz[a]! - sim.pz[b]!);

    const minRadius = curScale < 0.85 ? 0.52 : 0.36;

    for (let k = 0; k < PARTICLE_COUNT; k++) {
      const i = order[k]!;
      const seed = ORB_SEEDS[i]!;
      const x = CENTER_X + sim.px[i]!;
      const y = CENTER_Y + sim.py[i]!;
      const z = sim.pz[i]!;
      const depth = Math.max(0, Math.min(1, (z + 1.05) / 2.1)); // 0 = far back, 1 = front pole
      const dotA = Math.max(0.1, Math.min(0.98, (0.14 + 0.84 * depth * depth) * sim.ca[i]!));

      const persp = Math.max(0.68, Math.min(1.36, ORB_FOCAL / Math.max(0.5, ORB_FOCAL - z)));
      const rad = Math.max(minRadius, seed.baseSize * sim.cs[i]! * persp);

      // Soft localized glow only on top front highlights so interior stays crisp and dark-contrasted.
      if (z > 0.38 || isShapeEmote) {
        const haloR = rad * 1.95;
        const haloA = dotA * (isShapeEmote ? 0.16 : 0.18);
        ctx.fillStyle = isError
          ? `rgba(255, 118, 102, ${haloA.toFixed(3)})`
          : seed.shell === 0
            ? `rgba(255, 246, 218, ${haloA.toFixed(3)})`
            : `rgba(255, 216, 148, ${haloA.toFixed(3)})`;
        ctx.beginPath();
        ctx.arc(x, y, haloR, 0, Math.PI * 2);
        ctx.fill();
      }

      // Rich warm bronze back -> amber-gold mid -> incandescent warm white front.
      let r: number;
      let g: number;
      let b: number;
      if (isError) {
        r = 255;
        g = Math.round(88 + 132 * depth);
        b = Math.round(76 + 126 * depth);
      } else if (seed.shell === 0) {
        r = 255;
        g = Math.round(224 + 28 * depth);
        b = Math.round(170 + 75 * depth);
      } else {
        r = Math.round(178 + 77 * depth);
        g = Math.round(122 + 129 * depth);
        b = Math.round(64 + 180 * depth);
      }

      ctx.fillStyle = `rgba(${r}, ${g}, ${b}, ${dotA.toFixed(3)})`;
      ctx.beginPath();
      ctx.arc(x, y, rad, 0, Math.PI * 2);
      ctx.fill();
    }

    ctx.globalCompositeOperation = "source-over";
  };

  useEffect(() => {
    drawFrame(0);
    const values = [m.gx, m.lift, m.lvl, m.blinkL, m.blinkR, m.widen, m.sizeL, m.sizeR, m.lidL, m.lidR, m.tiltL, m.tiltR, m.life];
    const unsubs = values.map((mv) => mv.on("change", () => drawFrame(0)));
    return () => unsubs.forEach((off) => off());
  }, [mood, emote, activity, scale, m.reduced]);

  useEffect(() => {
    if (m.reduced) {
      drawFrame(0);
      return;
    }
    const highRate =
      mood === "attentive" ||
      mood === "thinking" ||
      mood === "listening" ||
      mood === "speaking" ||
      mood === "happy" ||
      mood === "error" ||
      Boolean(activity) ||
      Boolean(emote) ||
      bob ||
      alarm;

    let raf = 0;
    let last = performance.now();
    const minFrameMs = highRate ? 0 : 32;

    const tick = (now: number) => {
      if (typeof document !== "undefined" && document.hidden) {
        last = now;
        raf = requestAnimationFrame(tick);
        return;
      }
      const elapsedMs = now - last;
      if (elapsedMs >= minFrameMs) {
        const dt = Math.min(0.06, elapsedMs / 1000);
        last = now;
        phaseRef.current += dt;
        drawFrame(dt);
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [mood, emote, activity, bob, alarm, scale, m.reduced]);

  return (
    <span
      style={{
        position: "relative",
        display: "block",
        width: BOX_W * scale,
        height: BOX_H * scale,
        overflow: "visible",
        pointerEvents: onBoop ? "auto" : undefined,
      }}
      aria-hidden="true"
      onDoubleClick={onBoop}
    >
      <canvas
        ref={canvasRef}
        style={{
          position: "absolute",
          left: -PAD * scale,
          top: -PAD * scale,
          width: CANVAS_W * scale,
          height: CANVAS_H * scale,
          display: "block",
          pointerEvents: "none",
        }}
      />
      {activity && (
        <svg
          width={BOX_W * scale}
          height={BOX_H * scale}
          viewBox={`0 0 ${BOX_W} ${BOX_H}`}
          style={{
            position: "relative",
            overflow: "visible",
            display: "block",
            pointerEvents: "none",
          }}
        >
          <ActivityGlyph activity={activity} color="#fff6e2" variant="soft" reduced={m.reduced} scale={scale} />
        </svg>
      )}
    </span>
  );
}
