import React from "react";
import {
  AbsoluteFill,
  Easing,
  interpolate,
  interpolateColors,
  useCurrentFrame,
} from "remotion";
import { useCopy } from "../../../shared/copy";
import { CINEMA_EXPO_OUT, CINEMA_QUART_IN_OUT, REGAL_SETTLE } from "../../../shared/easings";

export const W = 1920;
export const H = 1080;
export const FPS = 30;

export const SERIF = '"Noto Serif KR", "Batang", serif';
export const SANS = '"Noto Sans KR", "Malgun Gothic", sans-serif';

export const C = {
  black: "#020305",
  platinum: "#D9E2EC", // name A — light from above
  gold: "#E8C78A", // name B — light from within
  champagne: "#F6F0E4",
} as const;


const clamp = { extrapolateLeft: "clamp", extrapolateRight: "clamp" } as const;
export const lerp = (f: number, i: number[], o: number[], easing?: (t: number) => number) =>
  interpolate(f, i, o, { ...clamp, easing });

export const hash01 = (n: number) => {
  const x = Math.sin(n * 12.9898 + 78.233) * 43758.5453;
  return x - Math.floor(x);
};

/** Lay a line out syllable by syllable (Hangul is ~1em wide) so each glyph can be animated. */
export const layoutLine = (text: string, fs: number, tracking: number, gapEm = 0.5) => {
  const adv = fs * (1 + tracking);
  const out: { ch: string; x: number }[] = [];
  let cursor = 0;
  for (const ch of text) {
    if (ch === " ") {
      cursor += fs * gapEm;
      continue;
    }
    const w = ch === "!" ? fs * 0.45 + fs * tracking : adv;
    out.push({ ch, x: cursor + w / 2 });
    cursor += w;
  }
  const total = cursor - fs * tracking;
  return out.map((g) => ({ ...g, x: g.x - total / 2 }));
};

const Glyph: React.FC<{
  ch: string;
  x: number;
  y: number;
  fs: number;
  style?: React.CSSProperties;
}> = ({ ch, x, y, fs, style }) => (
  <span
    style={{
      position: "absolute",
      left: W / 2 + x,
      top: H / 2 + y,
      transform: "translate(-50%, -50%)",
      fontSize: fs,
      lineHeight: 1,
      whiteSpace: "pre",
      ...style,
    }}
  >
    {ch}
  </span>
);

/** A beam of light passes left→right and each syllable ignites as the beam crosses it. */
export const SweepLine: React.FC<{
  text: string;
  start: number;
  end?: number;
  x?: number;
  y?: number;
  fs?: number;
  weight?: number;
  sweepFrames?: number;
  color?: string;
  font?: string;
  tracking?: number;
}> = ({
  text,
  start,
  end = 1e9,
  x = 0,
  y = 0,
  fs = 58,
  weight = 400,
  sweepFrames = 42,
  color = C.champagne,
  font = SERIF,
  tracking = 0.2,
}) => {
  const f = useCurrentFrame();
  if (f < start || f >= end) return null;
  const glyphs = layoutLine(text, fs, tracking);
  const span = glyphs[glyphs.length - 1].x - glyphs[0].x || 1;
  const head = lerp(f, [start, start + sweepFrames], [-0.15, 1.25], CINEMA_QUART_IN_OUT);
  const exit = lerp(f, [end - 12, end], [1, 0]);
  return (
    <>
      {glyphs.map((g, i) => {
        const p = (g.x - glyphs[0].x) / span;
        const d = head - p;
        const on = Math.min(1, Math.max(0, d / 0.1));
        const hot = Math.exp(-((d / 0.07) ** 2));
        return (
          <Glyph
            key={i}
            ch={g.ch}
            x={x + g.x}
            y={y}
            fs={fs}
            style={{
              fontFamily: font,
              fontWeight: weight,
              color: interpolateColors(hot, [0, 1], [color, "#FFFFFF"]),
              opacity: on * exit,
              filter: `blur(${((1 - on) * 6).toFixed(2)}px)`,
              textShadow: `0 0 ${(8 + hot * 34).toFixed(1)}px rgba(255,238,200,${(0.15 + hot * 0.75).toFixed(3)}), 0 4px 24px rgba(0,0,0,0.7)`,
            }}
          />
        );
      })}
    </>
  );
};

/** Plain positioned line with a rack-focus entrance (for off-centre placement). */
export const FocusLine: React.FC<{
  text: string;
  start: number;
  end?: number;
  x?: number;
  y?: number;
  fs?: number;
  weight?: number;
  color?: string;
  font?: string;
  tracking?: number;
}> = ({ text, start, end = 1e9, x = 0, y = 0, fs = 52, weight = 400, color = C.champagne, font = SERIF, tracking = 0.22 }) => {
  const f = useCurrentFrame();
  if (f < start || f >= end) return null;
  const t = f - start;
  const o = lerp(t, [0, 16], [0, 1], CINEMA_EXPO_OUT) * lerp(f, [end - 10, end], [1, 0]);
  const blur = lerp(t, [0, 20], [12, 0], CINEMA_EXPO_OUT);
  const tr = tracking + lerp(t, [0, 120], [0, 0.06]);
  return (
    <>
      {layoutLine(text, fs, tr).map((g, i) => (
        <Glyph
          key={i}
          ch={g.ch}
          x={x + g.x}
          y={y}
          fs={fs}
          style={{
            fontFamily: font,
            fontWeight: weight,
            color,
            opacity: o,
            filter: blur > 0.05 ? `blur(${blur.toFixed(2)}px)` : undefined,
            textShadow: "0 4px 26px rgba(0,0,0,0.8)",
          }}
        />
      ))}
    </>
  );
};

/**
 * Title moment: two names that share their last word stack right-aligned on it, fall into
 * each other, and the shared word lands on the same pixels -> "nameA nameB shared".
 * All text comes from the project's copy.json (see src/shared/copy.tsx).
 *
 * withCopy: the lines read lineA / lineB (names + shared + particle) and copy.merge shows;
 * particles dissolve before the merge. Impact frames are in NAME_MERGE_IMPACT for SFX sync.
 */
export const NAME_MERGE_IMPACT = { withCopy: 96, quick: 40 } as const;

const syllables = (t: string) => [...t.replace(/ /g, "")];

export const NameMerge: React.FC<{ withCopy?: boolean; tagline?: boolean; fs?: number; dur: number }> = ({
  withCopy = false,
  tagline = false,
  fs = 112,
  dur,
}) => {
  const f = useCurrentFrame();
  const copy = useCopy();
  const A = syllables(copy.nameA);
  const B = syllables(copy.nameB);
  const S = syllables(copy.shared);
  const particle = (line: string, name: string) => {
    const head = name + copy.shared;
    if (!line.startsWith(head)) throw new Error(`copy: "${line}" must start with "${head}"`);
    return syllables(line.slice(head.length));
  };
  const pA = withCopy ? particle(copy.lineA, copy.nameA) : [];
  const pB = withCopy ? particle(copy.lineB, copy.nameB) : [];

  const T = withCopy
    ? { in1: 0, in2: 18, merge: 50, slide: [58, 86], fall: [66, NAME_MERGE_IMPACT.withCopy] }
    : { in1: 0, in2: 4, merge: -1, slide: [8, 32], fall: [12, NAME_MERGE_IMPACT.quick] };
  const impact = T.fall[1];
  const tr = 0.16;
  const gap = fs * 0.55;
  const adv = fs * (1 + tr);
  const fin = layoutLine(`${A.join("")} ${B.join("")} ${S.join("")}`, fs, tr, 0.55);
  const iS = A.length + B.length; // first glyph of the shared word
  const last = fin.length - 1;
  const dy = fs * 0.92;

  // after impact: tracking breathes open, whole title settles
  const settle = lerp(f, [impact, dur], [0, 1], REGAL_SETTLE);
  const spread = (x: number) => x * (1 + 0.045 * settle);

  const fall = lerp(f, T.fall, [0, 1], Easing.in(Easing.cubic));
  const slide = lerp(f, T.slide, [0, 1], CINEMA_QUART_IN_OUT);
  const yTop = -dy * (1 - fall);
  const yBot = dy * (1 - fall);

  const since = f - impact;
  const hit = since >= 0 ? Math.exp(-since / 5) : 0; // flash decay
  const glowHit = since >= 0 ? Math.exp(-since / 30) : 0;
  const shake = since >= 0 ? Math.exp(-since / 5) * 7 : 0;
  const sx = Math.sin(f * 2.3) * shake;
  const sy = Math.cos(f * 3.1) * shake * 0.6;

  const colorFor = (base: string) =>
    interpolateColors(f, [impact - 2, impact, impact + 30], [base, "#FFFFFF", C.champagne]);
  const fadeIn = (s: number) => lerp(f, [s, s + 18], [0, 1], CINEMA_EXPO_OUT);
  const blurIn = (s: number) => lerp(f, [s, s + 22], [10, 0], CINEMA_EXPO_OUT);
  const end = lerp(f, [dur - 24, dur - 2], [1, 0]);

  type G = { ch: string; x: number; y: number; c: string; o: number; b: number; key: string };
  const gs: G[] = [];
  const starts: number[] = [];
  const joined = withCopy ? 0 : gap; // "AS" vs "A S"
  const move = (x0: number, x1: number) => {
    starts.push(x0);
    return interpolate(slide, [0, 1], [x0, x1]);
  };
  // line 1: nameA sits right before the shared word
  const shiftA = fin[iS].x - adv - joined - fin[A.length - 1].x;
  A.forEach((ch, i) =>
    gs.push({ key: `a${i}`, ch, x: move(fin[i].x + shiftA, fin[i].x), y: yTop, c: C.platinum, o: fadeIn(T.in1 + i * 2), b: blurIn(T.in1 + i * 2) }),
  );
  // line 2: nameB
  B.forEach((ch, j) => {
    const i = A.length + j;
    gs.push({ key: `b${j}`, ch, x: move(fin[i].x + gap - joined, fin[i].x), y: yBot, c: C.gold, o: fadeIn(T.in2 + 2 + j * 2), b: blurIn(T.in2 + 2 + j * 2) });
  });
  // the shared word twice — the top one disappears into the bottom one at impact
  for (let i = iS; i <= last; i++) {
    starts.push(fin[i].x);
    gs.push({ key: `st${i}`, ch: fin[i].ch, x: fin[i].x, y: yTop, c: C.platinum, o: fadeIn(T.in1 + i * 2) * (f < impact ? 1 : 0), b: blurIn(T.in1 + i * 2) });
    gs.push({ key: `sb${i}`, ch: fin[i].ch, x: fin[i].x, y: yBot, c: C.gold, o: fadeIn(T.in2 + i * 2), b: blurIn(T.in2 + i * 2) });
  }
  if (withCopy) {
    const dissolve = lerp(f, [T.merge, T.merge + 16], [1, 0]);
    const lift = lerp(f, [T.merge, T.merge + 16], [0, -18]);
    const tail = (ps: string[], y: number, c: string, s: number, k: string) =>
      ps.forEach((ch, n) => {
        const x = fin[last].x + adv * (n + 1);
        starts.push(x);
        gs.push({ key: `${k}${n}`, ch, x, y: y + lift, c, o: fadeIn(s + n * 2) * dissolve, b: blurIn(s + n * 2) + (1 - dissolve) * 8 });
      });
    tail(pA, yTop, C.platinum, T.in1 + 14, "pa");
    tail(pB, yBot, C.gold, T.in2 + 14, "pb");
  }

  const titleCenterX = (fin[iS].x + fin[last].x) / 2;
  // centre the stacked pair on screen, then glide to the centred title as it merges
  const shift0 = -(Math.min(...starts) + Math.max(...starts)) / 2;
  const shift = shift0 * (1 - lerp(f, [T.slide[0], impact], [0, 1], CINEMA_QUART_IN_OUT));

  return (
    <AbsoluteFill style={{ transform: `translate(${sx.toFixed(2)}px, ${sy.toFixed(2)}px)` }}>
      {/* bloom behind the merged shared word */}
      <div
        style={{
          position: "absolute",
          left: W / 2 + spread(titleCenterX) + shift - 520,
          top: H / 2 - 260,
          width: 1040,
          height: 520,
          background: "radial-gradient(ellipse at center, rgba(255,232,185,0.55) 0%, rgba(235,190,110,0.18) 35%, rgba(0,0,0,0) 70%)",
          opacity: glowHit * 0.6 + settle * 0.12,
        }}
      />
      {/* anamorphic streak */}
      <div
        style={{
          position: "absolute",
          left: 0,
          right: 0,
          top: H / 2 - 7,
          height: 14,
          background: "linear-gradient(90deg, rgba(0,0,0,0) 0%, rgba(200,220,255,0.0) 10%, rgba(255,246,225,0.95) 50%, rgba(200,220,255,0.0) 90%, rgba(0,0,0,0) 100%)",
          filter: "blur(7px)",
          opacity: hit * 0.7,
          transform: `scaleX(${(0.4 + (1 - hit) * 0.9).toFixed(3)})`,
        }}
      />
      {gs.map((g) => (
        <Glyph
          key={g.key}
          ch={g.ch}
          x={spread(g.x) + shift}
          y={g.y}
          fs={fs}
          style={{
            fontFamily: SERIF,
            fontWeight: 400,
            color: colorFor(g.c),
            opacity: g.o * end,
            filter: g.b > 0.05 ? `blur(${g.b.toFixed(2)}px)` : undefined,
            textShadow: `0 0 ${(10 + glowHit * 50).toFixed(1)}px rgba(255,236,196,${(0.12 + glowHit * 0.7).toFixed(3)}), 0 6px 30px rgba(0,0,0,0.75)`,
          }}
        />
      ))}
      {withCopy ? (
        <FocusLine text={copy.merge} start={T.merge + 4} end={impact + 6} y={fs * 1.95} fs={44} weight={300} font={SANS} tracking={0.6} color="#CFC7B8" />
      ) : null}
      {tagline ? (
        <FocusLine text={copy.sub} start={impact + 40} end={dur - 2} y={fs * 1.35} fs={38} weight={300} font={SANS} tracking={0.42} color="#D8CFBF" />
      ) : null}
      {/* hit flash */}
      <AbsoluteFill style={{ backgroundColor: "#FFF6E6", opacity: hit * 0.12, mixBlendMode: "screen" }} />
    </AbsoluteFill>
  );
};

/** Soft glowing body of light. */
export const Orb: React.FC<{ x: number; y: number; r: number; rgb: string; power?: number; streak?: number }> = ({
  x,
  y,
  r,
  rgb,
  power = 1,
  streak = 0.6,
}) => (
  <>
    <div
      style={{
        position: "absolute",
        left: x - r * 9,
        top: y - r * 9,
        width: r * 18,
        height: r * 18,
        borderRadius: "50%",
        background: `radial-gradient(circle, rgba(255,255,255,${power}) 0%, rgba(255,250,240,${power}) 5.5%, rgba(${rgb},${0.55 * power}) 9%, rgba(${rgb},${0.16 * power}) 24%, rgba(${rgb},0) 60%)`,
        mixBlendMode: "screen",
      }}
    />
    <div
      style={{
        position: "absolute",
        left: x - r * 40,
        top: y - Math.max(1.5, r * 0.12),
        width: r * 80,
        height: Math.max(3, r * 0.24),
        background: `linear-gradient(90deg, rgba(${rgb},0) 0%, rgba(${rgb},${0.5 * streak * power}) 42%, rgba(255,255,255,${0.9 * streak * power}) 50%, rgba(${rgb},${0.5 * streak * power}) 58%, rgba(${rgb},0) 100%)`,
        filter: "blur(1px)",
        mixBlendMode: "screen",
      }}
    />
  </>
);

// Irregular coronal streamers (deterministic): uneven widths, gaps and strengths.
const STREAMERS = (() => {
  const stops: string[] = [];
  let a = 0;
  for (let i = 0; a < 360; i++) {
    const gapDeg = 4 + hash01(i * 5 + 1) * 16;
    const width = 2 + hash01(i * 5 + 2) * 7;
    const s = (0.05 + hash01(i * 5 + 3) * 0.22).toFixed(3);
    stops.push(`rgba(255,230,185,0) ${a.toFixed(1)}deg`, `rgba(255,230,185,${s}) ${(a + width / 2).toFixed(1)}deg`, `rgba(255,230,185,0) ${(a + width).toFixed(1)}deg`);
    a += width + gapDeg;
  }
  return stops.join(", ");
})();

/** Total eclipse: dark disc + corona + rays. bead = diamond-ring intensity 0..1. */
export const Corona: React.FC<{ x: number; y: number; r: number; power: number; bead: number; rot: number }> = ({
  x,
  y,
  r,
  power,
  bead,
  rot,
}) => {
  const box = r * 6;
  return (
    <>
      <div
        style={{
          position: "absolute",
          left: x - box / 2,
          top: y - box / 2,
          width: box,
          height: box,
          background: `radial-gradient(circle, rgba(0,0,0,0) ${r * 0.98}px, rgba(255,250,236,${power}) ${r + 1}px, rgba(248,220,160,${0.6 * power}) ${r + 10}px, rgba(220,170,95,${0.22 * power}) ${r + 60}px, rgba(160,110,60,${0.08 * power}) ${r + 180}px, rgba(0,0,0,0) ${box / 2}px)`,
          mixBlendMode: "screen",
        }}
      />
      <div
        style={{
          position: "absolute",
          left: x - box / 2,
          top: y - box / 2,
          width: box,
          height: box,
          background: `conic-gradient(from ${rot}deg, ${STREAMERS})`,
          WebkitMaskImage: `radial-gradient(circle, rgba(0,0,0,0) ${r}px, rgba(0,0,0,1) ${r + 8}px, rgba(0,0,0,0.25) ${r + 120}px, rgba(0,0,0,0) ${box / 2}px)`,
          opacity: power,
          mixBlendMode: "screen",
          filter: "blur(5px)",
        }}
      />
      {/* moon */}
      <div
        style={{
          position: "absolute",
          left: x - r,
          top: y - r,
          width: r * 2,
          height: r * 2,
          borderRadius: "50%",
          background: "radial-gradient(circle at 45% 40%, #0b0a09 0%, #030303 70%)",
        }}
      />
      {bead > 0.01 ? <Orb x={x + r * 0.62} y={y - r * 0.79} r={r * 0.11} rgb="255,236,200" power={bead} streak={1} /> : null}
    </>
  );
};

/** Deterministic star field. */
export const Stars: React.FC<{ count?: number; opacity?: number; seed?: number }> = ({ count = 160, opacity = 0.6, seed = 3 }) => {
  const f = useCurrentFrame();
  return (
    <AbsoluteFill>
      {Array.from({ length: count }, (_, i) => {
        const a = hash01(i * 7 + seed);
        const b = hash01(i * 13 + seed * 3);
        const s = 0.6 + hash01(i * 3 + seed) * 1.8;
        const tw = 0.6 + 0.4 * Math.sin(f * 0.05 + i);
        return (
          <div
            key={i}
            style={{
              position: "absolute",
              left: a * W,
              top: b * H,
              width: s,
              height: s,
              borderRadius: "50%",
              backgroundColor: "#EDEBE6",
              opacity: opacity * tw * (0.3 + hash01(i + seed * 11) * 0.7),
            }}
          />
        );
      })}
    </AbsoluteFill>
  );
};

export const Black: React.FC = () => <AbsoluteFill style={{ backgroundColor: "#000" }} />;
