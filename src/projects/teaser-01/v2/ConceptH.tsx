import React from "react";
import { AbsoluteFill, Audio, Easing, Img, Sequence, staticFile, useCurrentFrame } from "remotion";
import { CinemaOverlays } from "../../../shared/CinemaOverlays";
import { useCopy } from "../../../shared/copy";
import { useFontsReady } from "../../../shared/useFontsReady";
import { FocusLine, lerp, NameMerge } from "./common";

export const HN = { total: 600, reveal: [0, 180], walk: [180, 390], title: [390, 600] } as const;

const HumanScene: React.FC = () => {
  const f = useCurrentFrame();
  const zoom = lerp(f, [0, 210], [1, 1.08], Easing.out(Easing.quad));
  const flare = lerp(f, [0, 60, 180], [0, 0.4, 0.16], Easing.out(Easing.quad));
  return <AbsoluteFill style={{ background: "linear-gradient(180deg, #030407 0%, #0b0b10 58%, #171117 100%)" }}>
    <AbsoluteFill style={{ transform: `scale(${zoom})` }}><Img src={staticFile("teaser-01/images/human-eclipse.png")} style={{ width: "100%", height: "100%", objectFit: "cover" }} /></AbsoluteFill>
    <AbsoluteFill style={{ background: "radial-gradient(ellipse at 50% 40%, rgba(255,225,169,0.25) 0%, rgba(0,0,0,0) 58%)", opacity: flare, mixBlendMode: "screen" }} />
  </AbsoluteFill>;
};

export const ConceptH: React.FC = () => {
  const copy = useCopy();
  useFontsReady();
  return <AbsoluteFill style={{ backgroundColor: "#000" }}>
    <Audio src={staticFile("teaser-01/audio/teaser-bgm-action.wav")} />
    <Sequence from={HN.reveal[0]} durationInFrames={180} premountFor={15}><HumanScene /><FocusLine text={copy.day} start={28} end={150} y={-280} fs={68} tracking={0.26} /></Sequence>
    <Sequence from={HN.walk[0]} durationInFrames={210} premountFor={15}><HumanScene /><FocusLine text={copy.lineA} start={20} end={100} x={-280} y={-90} fs={78} /><FocusLine text={copy.lineB} start={100} end={180} x={280} y={20} fs={78} /><FocusLine text={copy.merge} start={180} end={200} y={-210} fs={66} tracking={0.45} /></Sequence>
    <Sequence from={HN.title[0]} durationInFrames={210} premountFor={15}><HumanScene /><NameMerge withCopy tagline dur={210} /></Sequence>
    <CinemaOverlays letterboxHeight={138} grainOpacity={0.05} />
  </AbsoluteFill>;
};
