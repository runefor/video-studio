import React from "react";
import { AbsoluteFill, Easing, useCurrentFrame } from "remotion";
import { CinemaStage } from "../../../shared/CinemaStage";
import { useCopy } from "../../../shared/copy";
import { Shot, Corona, FocusLine, H, lerp, NameMerge, Orb, Stars, W } from "./common";

export const S = { total: 540, open: [0, 120], converge: [120, 270], eclipse: [270, 390], silence: [390, 406], title: [406, 540] } as const;

const LightField: React.FC<{ phase: number }> = ({ phase }) => {
  const f = useCurrentFrame() + phase;
  const p = lerp(f, [0, 390], [0, 1], Easing.inOut(Easing.quad));
  const ax = W * (0.22 + 0.28 * p);
  const bx = W * (0.78 - 0.28 * p);
  const y = H * (0.36 + 0.08 * p);
  return <AbsoluteFill>
    <Stars opacity={0.4} count={180} />
    <Orb x={ax} y={y} r={8 + 14 * p} rgb="200,216,240" power={0.85 + p * 0.15} />
    <Orb x={bx} y={H * (0.62 - 0.18 * p)} r={8 + 14 * p} rgb="246,200,128" power={0.8 + p * 0.2} />
    <AbsoluteFill style={{ background: "radial-gradient(ellipse at 50% 78%, rgba(205,151,75,0.3) 0%, rgba(0,0,0,0) 52%)" }} />
  </AbsoluteFill>;
};

const Eclipse: React.FC = () => {
  const f = useCurrentFrame();
  const p = lerp(f, [0, 100], [0, 1], Easing.out(Easing.cubic));
  return <AbsoluteFill><Stars opacity={0.48} /><Corona x={W / 2} y={H * 0.4} r={118 + 28 * p} power={0.65 + 0.35 * p} bead={p} rot={f * 0.12} /></AbsoluteFill>;
};

export const ConceptS: React.FC = () => {
  const copy = useCopy();
  return <CinemaStage tracks={["teaser-01/audio/bgm-galactic-s.wav", "teaser-01/audio/vo-001-s.wav"]}>
    <Shot frames={S.open}>
      <LightField phase={0} />
      <FocusLine text={copy.day} start={20} end={106} y={-180} fs={68} />
    </Shot>
    <Shot frames={S.converge}>
      <LightField phase={120} />
      <FocusLine text={copy.lineA} start={8} end={66} x={-260} y={-60} fs={78} />
      <FocusLine text={copy.lineB} start={52} end={116} x={260} y={80} fs={78} />
      <FocusLine text={copy.merge} start={112} end={148} y={-210} fs={66} tracking={0.45} />
    </Shot>
    <Shot frames={S.eclipse}>
      <Eclipse />
      <FocusLine text={copy.sub} start={28} end={112} y={170} fs={56} weight={300} tracking={0.32} />
    </Shot>
    <Shot frames={S.silence} />
    <Shot frames={S.title}>
      <Eclipse />
      <NameMerge dur={S.title[1] - S.title[0]} />
    </Shot>
  </CinemaStage>;
};
