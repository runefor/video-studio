import React from "react";
import { AbsoluteFill, Audio, Easing, Img, Sequence, staticFile, useCurrentFrame } from "remotion";
import { CinemaOverlays } from "../../../shared/CinemaOverlays";
import { ParticlesCanvas } from "../../../shared/ParticlesCanvas";
import { useCopy } from "../../../shared/copy";
import { useFontsReady } from "../../../shared/useFontsReady";
import { Black, Corona, FocusLine, H, lerp, NameMerge, Orb, Stars, SweepLine, W } from "./common";

// Concept A (convergence): two lights on their own orbits finally become one. 30s @30fps.
// Shot list (global frames). Cross-cut shots shrink 75 → 60 → 45 → 30 → 15 → 15.
export const A = {
  total: 900,
  open: [0, 120],
  second: [120, 210],
  c1: [210, 285],
  c2: [285, 345],
  c3: [345, 390],
  c4: [390, 420],
  c5: [420, 435],
  c6: [435, 450],
  merge: [450, 540],
  silence: [540, 556],
  ring: [556, 780],
  title: [780, 900],
} as const;

const RGB_A = "200,216,240"; // name A — cool, from above
const RGB_B = "246,200,128"; // name B — warm, from within

/** Where the two lights are at global frame g (they accelerate toward each other). */
const orbits = (g: number) => {
  const p = lerp(g, [0, A.merge[1]], [0, 1], Easing.in(Easing.quad));
  return {
    a: { x: W * (0.27 + 0.23 * p), y: H * (0.34 + 0.08 * p) },
    b: { x: W * (0.73 - 0.23 * p), y: H * (0.6 - 0.18 * p) },
    r: 7 + 15 * p,
    p,
  };
};

const Horizon: React.FC<{ from: number; opacity?: number }> = ({ from, opacity = 1 }) => {
  const g = useCurrentFrame() + from;
  const s = lerp(g, [210, 900], [1.0, 1.08]);
  return (
    <AbsoluteFill style={{ opacity, transform: `translateY(610px) scale(${s.toFixed(4)})` }}>
      <Img
        src={staticFile("teaser-01/images/cut4.jpg")}
        style={{ width: "100%", height: "100%", objectFit: "cover", WebkitMaskImage: "linear-gradient(180deg, rgba(0,0,0,0) 0%, #000 13%)" }}
      />
    </AbsoluteFill>
  );
};

const Wide: React.FC<{ from: number; horizon?: boolean; shake?: number }> = ({ from, horizon = true, shake = 0 }) => {
  const g = useCurrentFrame() + from;
  const { a, b, r, p } = orbits(g);
  const bInPower = lerp(g, [130, 165], [0, 1]);
  const aInPower = lerp(g, [24, 60], [0, 1]) * (0.85 + 0.15 * Math.sin(g * 0.21));
  const d = Math.hypot(a.x - b.x, a.y - b.y);
  const fuse = lerp(d, [0, r * 6], [1, 0]);
  const sx = Math.sin(g * 2.7) * shake;
  const sy = Math.cos(g * 3.3) * shake * 0.6;
  return (
    <AbsoluteFill style={{ transform: `translate(${sx.toFixed(2)}px, ${sy.toFixed(2)}px)` }}>
      <Stars opacity={0.35 + p * 0.2} />
      {horizon ? <Horizon from={from} opacity={lerp(g, [210, 260], [0.6, 1])} /> : null}
      <Orb x={a.x} y={a.y} r={r} rgb={RGB_A} power={aInPower} />
      <Orb x={b.x} y={b.y} r={r} rgb={RGB_B} power={bInPower} />
      {fuse > 0 ? <Orb x={(a.x + b.x) / 2} y={(a.y + b.y) / 2} r={r * (1 + fuse * 2.5)} rgb="255,236,200" power={fuse} streak={1} /> : null}
    </AbsoluteFill>
  );
};

const CloseUp: React.FC<{ rgb: string; r: number; dur: number; text?: string; left?: boolean }> = ({ rgb, r, dur, text, left }) => {
  const f = useCurrentFrame();
  const s = lerp(f, [0, dur], [1, 1.08]);
  const flicker = 0.9 + 0.1 * Math.sin(f * 0.6);
  const ox = left ? -0.06 : 0.06;
  return (
    <AbsoluteFill>
      <AbsoluteFill style={{ transform: `scale(${s.toFixed(4)})` }}>
        <AbsoluteFill style={{ background: `radial-gradient(ellipse at ${50 + ox * 100}% 42%, rgba(${rgb},0.12) 0%, rgba(0,0,0,0) 55%), #020203` }} />
        <Stars count={90} opacity={0.4} seed={11} />
        <Orb x={W * (0.5 + ox)} y={H * 0.42} r={r} rgb={rgb} power={flicker} streak={0.5} />
        <ParticlesCanvas mode="drift" count={36} opacity={0.4} colorRgb={rgb} seedOffset={left ? 2 : 5} />
      </AbsoluteFill>
      {text ? <FocusLine text={text} start={8} end={dur} x={W * ox} y={110} fs={72} /> : null}
    </AbsoluteFill>
  );
};

const RingShot: React.FC = () => {
  const copy = useCopy();
  const f = useCurrentFrame();
  const dur = A.ring[1] - A.ring[0];
  const flash = lerp(f, [0, 12], [1, 0]);
  const bead = lerp(f, [0, 70], [1, 0.12]);
  const power = lerp(f, [0, 30], [0.5, 1]);
  const s = lerp(f, [0, dur], [1, 1.12]);
  return (
    <AbsoluteFill>
      <AbsoluteFill style={{ transform: `scale(${s.toFixed(4)})` }}>
        <Stars opacity={0.45} />
        <Horizon from={A.ring[0]} />
        <Corona x={W / 2} y={H * 0.42} r={150} power={power} bead={bead} rot={f * 0.08} />
      </AbsoluteFill>
      <FocusLine text={copy.sub} start={110} end={dur} y={130} fs={56} weight={300} tracking={0.32} />
      <AbsoluteFill style={{ backgroundColor: "#FFF8EC", opacity: flash }} />
    </AbsoluteFill>
  );
};

const TitleShot: React.FC = () => {
  const f = useCurrentFrame();
  const dur = A.title[1] - A.title[0];
  const k = lerp(f, [0, 40], [0, 1], Easing.inOut(Easing.cubic));
  const y = H * (0.42 - 0.14 * k);
  const power = 1 - 0.55 * k;
  return (
    <AbsoluteFill>
      <Stars opacity={0.35} />
      <AbsoluteFill style={{ opacity: lerp(f, [0, 30], [1, 0.45]) }}>
        <Horizon from={A.title[0]} />
      </AbsoluteFill>
      <Corona x={W / 2} y={y} r={150 - 45 * k} power={power} bead={0} rot={f * 0.08 + 18} />
      <NameMerge dur={dur} />
    </AbsoluteFill>
  );
};

const seq = (r: readonly [number, number]) => ({ from: r[0], durationInFrames: r[1] - r[0] });

/** A short optical bridge keeps adjacent shots from feeling like unrelated hard cuts. */
const CutBridges: React.FC = () => {
  const f = useCurrentFrame();
  const boundaries = [A.second[0], A.c1[0], A.c2[0], A.c3[0], A.c4[0], A.c5[0], A.c6[0], A.merge[0], A.ring[0], A.title[0]];
  const distance = Math.min(...boundaries.map((b) => Math.abs(f - b)));
  const opacity = lerp(distance, [0, 8, 14], [0.18, 0.07, 0]);
  return (
    <AbsoluteFill
      style={{
        pointerEvents: "none",
        background: "radial-gradient(ellipse at 50% 46%, rgba(255,238,205,0.9) 0%, rgba(214,170,96,0.22) 18%, rgba(0,0,0,0) 58%)",
        mixBlendMode: "screen",
        opacity,
        filter: "blur(8px)",
      }}
    />
  );
};

export const ConceptA: React.FC = () => {
  const copy = useCopy();
  useFontsReady();
  return (
    <AbsoluteFill style={{ backgroundColor: "#000" }}>
      <Audio src={staticFile("teaser-01/audio/teaser-bgm-action.wav")} />
      <Sequence {...seq(A.open)} premountFor={15}>
        <Wide from={A.open[0]} horizon={false} />
      </Sequence>
      <Sequence {...seq(A.second)} premountFor={15}>
        <Wide from={A.second[0]} horizon={false} />
        <SweepLine text={copy.day} start={22} sweepFrames={40} y={120} fs={64} />
      </Sequence>
      <Sequence {...seq(A.c1)} premountFor={15}>
        <Wide from={A.c1[0]} />
      </Sequence>
      <Sequence {...seq(A.c2)} premountFor={15}>
        <CloseUp rgb={RGB_A} r={64} dur={60} text={copy.lineA} left />
      </Sequence>
      <Sequence {...seq(A.c3)} premountFor={15}>
        <CloseUp rgb={RGB_B} r={64} dur={45} text={copy.lineB} />
      </Sequence>
      <Sequence {...seq(A.c4)} premountFor={15}>
        <Wide from={A.c4[0]} />
      </Sequence>
      <Sequence {...seq(A.c5)} premountFor={15}>
        <CloseUp rgb={RGB_A} r={110} dur={15} left />
      </Sequence>
      <Sequence {...seq(A.c6)} premountFor={15}>
        <CloseUp rgb={RGB_B} r={110} dur={15} />
      </Sequence>
      <Sequence {...seq(A.merge)} premountFor={15}>
        <MergeShot />
      </Sequence>
      <Sequence {...seq(A.silence)}>
        <Black />
      </Sequence>
      <Sequence {...seq(A.ring)} premountFor={15}>
        <RingShot />
      </Sequence>
      <Sequence {...seq(A.title)} premountFor={15}>
        <TitleShot />
      </Sequence>
      <CutBridges />
      <CinemaOverlays letterboxHeight={138} grainOpacity={0.05} />
    </AbsoluteFill>
  );
};

const MergeShot: React.FC = () => {
  const copy = useCopy();
  const f = useCurrentFrame();
  const dur = A.merge[1] - A.merge[0];
  const shake = lerp(f, [40, dur], [0, 4], Easing.in(Easing.quad));
  const white = lerp(f, [dur - 6, dur], [0, 1]);
  return (
    <AbsoluteFill>
      <Wide from={A.merge[0]} shake={shake} />
      <FocusLine text={copy.merge} start={18} end={dur - 4} y={120} fs={66} tracking={0.5} />
      <AbsoluteFill style={{ backgroundColor: "#FFF8EC", opacity: white }} />
    </AbsoluteFill>
  );
};
