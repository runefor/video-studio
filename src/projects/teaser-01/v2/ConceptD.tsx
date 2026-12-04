import React from "react";
import { AbsoluteFill, Sequence, useCurrentFrame } from "remotion";
import { CinemaOverlays } from "../../../shared/CinemaOverlays";
import { CINEMA_QUART_IN_OUT } from "../../../shared/easings";
import { ParticlesCanvas } from "../../../shared/ParticlesCanvas";
import { useCopy } from "../../../shared/copy";
import { useFontsReady } from "../../../shared/useFontsReady";
import { Black, lerp, NameMerge, SweepLine, W } from "./common";

// Concept D (name): typography only. 14s @30fps.
export const D = { total: 420, day: [12, 100], beat: [100, 116], merge: [116, 420] } as const;

const Haze: React.FC = () => {
  const f = useCurrentFrame();
  const drift = Math.sin(f / 90) * 40;
  return (
    <AbsoluteFill
      style={{
        background: `radial-gradient(ellipse 70% 40% at ${50 + drift / 20}% 55%, rgba(60,52,40,0.35) 0%, rgba(10,10,12,0) 70%), #030305`,
      }}
    />
  );
};

/** Vertical light column that tracks the sweep head across line 1. */
const SweepBeam: React.FC<{ start: number; frames: number }> = ({ start, frames }) => {
  const f = useCurrentFrame();
  const head = lerp(f, [start, start + frames], [-0.15, 1.25], CINEMA_QUART_IN_OUT);
  const x = W / 2 + (head - 0.5) * 760;
  const o = lerp(f, [start, start + 8, start + frames, start + frames + 20], [0, 0.55, 0.55, 0]);
  return (
    <div
      style={{
        position: "absolute",
        left: x - 220,
        top: 0,
        width: 440,
        height: "100%",
        background: "radial-gradient(ellipse 50% 60% at 50% 50%, rgba(255,238,205,0.22) 0%, rgba(0,0,0,0) 70%)",
        opacity: o,
        mixBlendMode: "screen",
      }}
    />
  );
};

export const ConceptD: React.FC = () => {
  const copy = useCopy();
  useFontsReady();
  return (
    <AbsoluteFill style={{ backgroundColor: "#000" }}>
      <Sequence from={D.day[0]} durationInFrames={D.day[1] - D.day[0]} premountFor={15}>
        <Haze />
        <SweepBeam start={6} frames={46} />
        <SweepLine text={copy.day} start={6} sweepFrames={46} y={-70} fs={76} />
      </Sequence>
      <Sequence from={D.beat[0]} durationInFrames={D.beat[1] - D.beat[0]}>
        <Black />
      </Sequence>
      <Sequence from={D.merge[0]} durationInFrames={D.merge[1] - D.merge[0]} premountFor={15}>
        <Haze />
        <ParticlesCanvas mode="drift" count={40} opacity={0.35} seedOffset={7} />
        <NameMerge withCopy tagline dur={D.merge[1] - D.merge[0]} />
      </Sequence>
      <CinemaOverlays letterboxHeight={138} grainOpacity={0.05} />
    </AbsoluteFill>
  );
};
