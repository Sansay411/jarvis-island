// The companion: a small JARVIS (the island's face in its current look)
// that flies out of the island to where it is needed. It draws hand-made
// marks around things (the pen tip and the companion move together), says
// short explanations in a bubble, rides along the virtual second cursor
// while JARVIS clicks and types, and flies back into the island when done.
//
// Everything that moves each frame is written straight to the DOM from one
// rAF loop; React renders only when items or the cursor change.

import { useMotionValue } from "motion/react";
import { useEffect, useMemo, useRef, useState } from "react";
import { emit } from "@tauri-apps/api/event";
import { Eyes, type EyeMood } from "../island/Eyes";
import { isTauri } from "../lib/ipc";
import { physicalToCssPoint, physicalToCssRect, type ViewportSize } from "./coords";
import { cumulative, drawMs, flightMs, homePoint, markPoints, normalizeShape, pathD, pointAt, seedOf } from "./marks";
import type { OverlayBubbleItem, OverlayCursorState, OverlayMarkItem, OverlayMonitor, OverlayTone, Point2D } from "./types";

export interface CompanionMark {
  key: string;
  item: OverlayMarkItem;
}

export interface CompanionBubble {
  key: string;
  item: OverlayBubbleItem;
}

interface Props {
  marks: CompanionMark[];
  bubbles: CompanionBubble[];
  cursor: OverlayCursorState | null;
  monitor: OverlayMonitor;
  viewport: ViewportSize;
  reducedMotion: boolean;
}

const BUDDY_W = 60;
const BUDDY_H = 40;
/** Where the buddy sits relative to the point it is drawing or pointing at. */
const PEN_OFFSET = { x: 10, y: 8 };
const HOLD_MS = 650;
const HOME_IDLE_MS = 1400;

function inkOf(tone: OverlayTone | undefined): string {
  switch (tone) {
    case "ok":
      return "#7cd992";
    case "warn":
      return "#ffcf5a";
    case "danger":
      return "#ff6b5a";
    default:
      return "#ffb23f";
  }
}

/** Tell the island its face is out on the screen (it hides its own eyes). */
function announce(out: boolean) {
  if (isTauri()) void emit("companion:out", { out }).catch(() => {});
}

const ease = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);

interface Prepared {
  key: string;
  pts: Point2D[];
  cum: number[];
  d: string;
  ink: string;
  label?: string;
  labelAt: Point2D;
  startAt: number;
  drawDur: number;
}

type Phase =
  | { kind: "idle" }
  | { kind: "fly"; key: string; from: Point2D; t0: number; dur: number }
  | { kind: "draw"; key: string; t0: number }
  | { kind: "hold"; key: string; t0: number };

export function Companion({ marks, bubbles, cursor, monitor, viewport, reducedMotion }: Props) {
  const buddyRef = useRef<HTMLDivElement | null>(null);
  const bubbleRef = useRef<HTMLDivElement | null>(null);
  const pathRefs = useRef(new Map<string, SVGPathElement>());
  const labelRefs = useRef(new Map<string, HTMLDivElement>());
  const firstSeen = useRef(new Map<string, number>());
  const progress = useRef(new Map<string, number>());
  const pos = useRef<Point2D>(homePoint(viewport));
  const visible = useRef(false);
  const phase = useRef<Phase>({ kind: "idle" });
  const lastBusy = useRef(0);
  /** Where the buddy rests after a mark: just outside it, not covering it. */
  const rest = useRef<Point2D | null>(null);
  const lookX = useMotionValue(0);
  const [mood, setMood] = useState<EyeMood>("attentive");

  const now0 = Date.now();
  for (const m of marks) if (!firstSeen.current.has(m.key)) firstSeen.current.set(m.key, now0);
  for (const b of bubbles) if (!firstSeen.current.has(b.key)) firstSeen.current.set(b.key, now0);

  const prepared: Prepared[] = useMemo(() => {
    return marks
      .map(({ key, item }) => {
        const css = physicalToCssRect({ x: item.x, y: item.y, w: item.w, h: item.h }, monitor);
        const pts = markPoints(normalizeShape(item.shape), css, viewport, seedOf(key));
        const cum = cumulative(pts);
        const top = pts.reduce((a, p) => (p.y < a.y ? p : a), pts[0]!);
        return {
          key,
          pts,
          cum,
          d: pathD(pts),
          ink: inkOf(item.tone),
          label: item.label?.trim() || undefined,
          labelAt: { x: top.x, y: top.y - 12 },
          startAt: (firstSeen.current.get(key) ?? now0) + Math.max(0, item.delay ?? 0),
          drawDur: reducedMotion ? 1 : drawMs(pts),
        };
      })
      .sort((a, b) => a.startAt - b.startAt);
    // firstSeen is stable per key; now0 only seeds new keys.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [marks, monitor, viewport.width, viewport.height, reducedMotion]);

  // Bubbles: the newest one whose delay has passed is shown.
  const bubbleList = useMemo(
    () =>
      bubbles
        .map(({ key, item }) => ({ key, text: item.text, showAt: (firstSeen.current.get(key) ?? now0) + Math.max(0, item.delay ?? 0) }))
        .sort((a, b) => a.showAt - b.showAt),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [bubbles],
  );
  const [bubbleText, setBubbleText] = useState<string | null>(null);

  const cursorCss = cursor && cursor.visible ? physicalToCssPoint({ x: cursor.x, y: cursor.y }, monitor) : null;
  const cursorRef = useRef<Point2D | null>(null);
  cursorRef.current = cursorCss;
  const cursorMode = cursor?.state;

  // Forget the progress of marks that are gone.
  useEffect(() => {
    const keys = new Set(marks.map((m) => m.key));
    for (const k of [...progress.current.keys()]) if (!keys.has(k)) progress.current.delete(k);
    for (const k of [...firstSeen.current.keys()]) {
      if (!keys.has(k) && !bubbles.some((b) => b.key === k)) firstSeen.current.delete(k);
    }
    const p = phase.current;
    if (p.kind !== "idle" && !keys.has(p.key)) phase.current = { kind: "idle" };
  }, [marks, bubbles]);

  useEffect(() => {
    let raf = 0;
    let lastMood: EyeMood = "attentive";
    const setM = (m: EyeMood) => {
      if (m !== lastMood) {
        lastMood = m;
        setMood(m);
      }
    };
    let lastBubble: string | null = null;

    const tick = () => {
      const now = Date.now();
      const home = homePoint(viewport);
      let target: Point2D | null = null;
      let snap = false;

      // 1. The virtual cursor: ride along it, to its left (or right near the edge).
      const cur = cursorRef.current;
      if (cur) {
        const left = cur.x > BUDDY_W + 40;
        target = { x: cur.x + (left ? -BUDDY_W / 2 - 14 : 34), y: cur.y + 22 };
        lastBusy.current = now;
        rest.current = null;
        setM(cursorMode === "click" ? "happy" : cursorMode === "typing" ? "thinking" : "attentive");
      } else {
        // 2. Marks, one after another.
        let p = phase.current;
        if (p.kind === "idle") {
          const next = prepared.find((m) => (progress.current.get(m.key) ?? 0) < 1 && m.startAt <= now);
          if (next) {
            const from = visible.current ? { ...pos.current } : home;
            p = phase.current = { kind: "fly", key: next.key, from, t0: now, dur: reducedMotion ? 1 : flightMs(from, next.pts[0]!) };
          }
        }
        const m = p.kind === "idle" ? undefined : prepared.find((x) => x.key === p.key);
        if (p.kind !== "idle" && !m) {
          phase.current = { kind: "idle" };
        } else if (m && p.kind === "fly") {
          const t = Math.min(1, (now - p.t0) / p.dur);
          const e = ease(t);
          const to = m.pts[0]!;
          // A small hop up mid-flight: it flies, not slides.
          const arc = Math.sin(t * Math.PI) * Math.min(60, Math.hypot(to.x - p.from.x, to.y - p.from.y) * 0.12);
          target = { x: p.from.x + (to.x - p.from.x) * e + PEN_OFFSET.x, y: p.from.y + (to.y - p.from.y) * e - arc + PEN_OFFSET.y };
          snap = true;
          setM("attentive");
          if (t >= 1) phase.current = { kind: "draw", key: m.key, t0: now };
        } else if (m && p.kind === "draw") {
          const t = Math.min(1, (now - p.t0) / m.drawDur);
          progress.current.set(m.key, t);
          const pt = pointAt(m.pts, m.cum, t);
          target = { x: pt.x + PEN_OFFSET.x, y: pt.y + PEN_OFFSET.y };
          snap = true;
          setM("thinking");
          if (t >= 1) {
            // Step out of the way: away from the mark's middle.
            const c = m.pts.reduce((a, q) => ({ x: a.x + q.x / m.pts.length, y: a.y + q.y / m.pts.length }), { x: 0, y: 0 });
            const dx = pt.x - c.x;
            const dy = pt.y - c.y;
            const n = Math.hypot(dx, dy) || 1;
            rest.current = {
              x: Math.max(BUDDY_W, Math.min(viewport.width - BUDDY_W, pt.x + (dx / n) * 44)),
              y: Math.max(BUDDY_H, Math.min(viewport.height - BUDDY_H, pt.y + (dy / n) * 44)),
            };
            phase.current = { kind: "hold", key: m.key, t0: now };
          }
        } else if (m && p.kind === "hold") {
          progress.current.set(m.key, 1);
          target = rest.current ? { ...rest.current } : { ...pos.current };
          snap = true;
          setM("happy");
          if (now - p.t0 > HOLD_MS) phase.current = { kind: "idle" };
        }
        if (target) lastBusy.current = now;
      }

      // 3. A bubble: stay put and talk.
      const bub = [...bubbleList].reverse().find((b) => b.showAt <= now) ?? null;
      const text = bub ? bub.text : null;
      if (text !== lastBubble) {
        lastBubble = text;
        setBubbleText(text);
      }
      if (text) {
        lastBusy.current = now;
        if (!target) {
          target = visible.current ? (rest.current ? { ...rest.current } : { ...pos.current }) : { x: home.x, y: home.y + 70 };
          if (!cur) setM("speaking");
        }
      }

      // 4. Nothing to do for a while: fly home into the island and vanish.
      let scale = 1;
      let opacity = 1;
      if (!target) {
        if (!visible.current) {
          raf = requestAnimationFrame(tick);
          return;
        }
        if (now - lastBusy.current < HOME_IDLE_MS) {
          target = rest.current ? { ...rest.current } : { ...pos.current };
        } else {
          target = home;
          const d = Math.hypot(pos.current.x - home.x, pos.current.y - home.y);
          scale = Math.max(0.35, Math.min(1, d / 160));
          opacity = Math.max(0, Math.min(1, d / 60));
          setM("happy");
          if (d < 4) {
            visible.current = false;
            announce(false);
            rest.current = null;
            const el = buddyRef.current;
            if (el) el.style.opacity = "0";
            raf = requestAnimationFrame(tick);
            return;
          }
        }
      }

      if (!visible.current) {
        // Appear out of the island.
        visible.current = true;
        announce(true);
        pos.current = { ...home };
      }
      const prev = pos.current;
      const k = reducedMotion || snap ? 1 : 0.2;
      const next = { x: prev.x + (target.x - prev.x) * k, y: prev.y + (target.y - prev.y) * k };
      lookX.set(Math.max(-1, Math.min(1, (next.x - prev.x) / 12)));
      pos.current = next;
      const fromHome = Math.hypot(next.x - home.x, next.y - home.y);
      if (scale === 1 && fromHome < 120) scale = Math.max(0.45, fromHome / 120);

      const el = buddyRef.current;
      if (el) {
        el.style.opacity = String(opacity);
        el.style.transform = `translate3d(${(next.x - BUDDY_W / 2).toFixed(1)}px, ${(next.y - BUDDY_H / 2).toFixed(1)}px, 0) scale(${scale.toFixed(3)})`;
      }
      const b = bubbleRef.current;
      if (b) {
        const right = next.x + BUDDY_W / 2 + 10 + b.offsetWidth < viewport.width - 12;
        const bx = right ? next.x + BUDDY_W / 2 + 10 : next.x - BUDDY_W / 2 - 10 - b.offsetWidth;
        const by = Math.max(12, Math.min(viewport.height - b.offsetHeight - 12, next.y - b.offsetHeight / 2));
        b.style.transform = `translate3d(${bx.toFixed(1)}px, ${by.toFixed(1)}px, 0)`;
        b.style.opacity = visible.current ? "1" : "0";
        b.dataset.side = right ? "right" : "left";
      }
      for (const pm of prepared) {
        const path = pathRefs.current.get(pm.key);
        if (!path) continue;
        const len = Number(path.dataset.len) || pm.cum[pm.cum.length - 1]!;
        const pr = progress.current.get(pm.key) ?? 0;
        path.style.strokeDashoffset = String(len * (1 - pr));
        const glow = path.previousElementSibling as SVGPathElement | null;
        if (glow) glow.style.strokeDashoffset = String(len * (1 - pr));
        const lab = labelRefs.current.get(pm.key);
        if (lab) lab.style.opacity = pr >= 1 ? "1" : "0";
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
    // `visible` survives effect restarts; the unmount effect below tells the island.
  }, [prepared, bubbleList, viewport, reducedMotion, cursorMode, lookX]);

  useEffect(() => () => announce(false), []);

  return (
    <>
      <svg className="ov-svg ov-marks" aria-hidden="true">
        {prepared.map((m) => (
          <g key={m.key}>
            <path d={m.d} className="ov-mark-glow" stroke={m.ink} />
            <path
              ref={(el) => {
                if (el) {
                  pathRefs.current.set(m.key, el);
                  try {
                    const len = el.getTotalLength();
                    el.dataset.len = String(len);
                    el.style.strokeDasharray = String(len);
                    if (!progress.current.has(m.key)) el.style.strokeDashoffset = String(len);
                    const glow = el.previousElementSibling as SVGPathElement | null;
                    if (glow) {
                      glow.style.strokeDasharray = String(len);
                    }
                  } catch {
                    /* jsdom */
                  }
                } else {
                  pathRefs.current.delete(m.key);
                }
              }}
              d={m.d}
              className="ov-mark-stroke"
              stroke={m.ink}
            />
          </g>
        ))}
      </svg>
      {prepared
        .filter((m) => m.label)
        .map((m) => (
          <div
            key={`${m.key}-label`}
            ref={(el) => {
              if (el) labelRefs.current.set(m.key, el);
              else labelRefs.current.delete(m.key);
            }}
            className="ov-mark-label"
            style={{ left: `${m.labelAt.x}px`, top: `${m.labelAt.y}px`, color: m.ink }}
          >
            {m.label}
          </div>
        ))}
      <div ref={buddyRef} className="ov-buddy" style={{ opacity: 0 }} aria-hidden="true">
        <Eyes mood={mood} lookX={lookX} />
      </div>
      {bubbleText && (
        <div ref={bubbleRef} className="ov-bubble" role="status" style={{ opacity: 0 }}>
          {bubbleText}
        </div>
      )}
    </>
  );
}
