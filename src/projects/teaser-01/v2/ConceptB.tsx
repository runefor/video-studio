import React from "react";
import { AbsoluteFill, Easing, Img, interpolateColors, Sequence, staticFile, useCurrentFrame } from "remotion";
import { CinemaOverlays } from "../../../shared/CinemaOverlays";
import { ParticlesCanvas } from "../../../shared/ParticlesCanvas";
import { useCopy } from "../../../shared/copy";
import { useFontsReady } from "../../../shared/useFontsReady";
import { Black, FocusLine, H, lerp, NameMerge, Orb, Stars, SweepLine, W } from "./common";

// Concept B (ascension): one unbroken climb from the ground to beyond the clouds. 25s @30fps.
export const B = { total: 750, silence: [420, 435], sub: 470, title: [570, 750] } as const;

/** Camera altitude in "screens climbed". */
const altitude = (g: number) => {
  if (g < 120) return lerp(g, [0, 120], [0, 0.05]);
  if (g < 270) return lerp(g, [120, 270], [0.05, 1.6], Easing.in(Easing.quad));
  if (g < 380) return lerp(g, [270, 380], [1.6, 3.1]);
  if (g < 420) return lerp(g, [380, 420], [3.1, 3.5], Easing.out(Easing.cubic));
  return lerp(g, [435, 750], [3.5, 3.75], Easing.out(Easing.quad));
};

// Cloud layers are slices of the real cloud photograph in cut2 (top 48% only), mirrored, scaled and offset per band.
const BANDS = [
  { w: 1.15, sc: 1.6, flip: false, dx: -0.1, k: 1.0, o: 0.85 },
  { w: 1.9, sc: 1.6, flip: true, dx: 0.25, k: 1.15, o: 0.9 },
  { w: 2.85, sc: 2.0, flip: false, dx: 0.1, k: 1.3, o: 1 },
  { w: 3.3, sc: 1.7, flip: true, dx: -0.2, k: 1.3, o: 0.9 }, // cloud sea seen from above
];

const Clouds: React.FC<{ c: number }> = ({ c }) => (
  <>
    {BANDS.map((band, i) => {
      const iw = W * band.sc;
      const ih = (iw * 9) / 16;
      const bh = ih * 0.48;
      const yc = H * 0.5 + (c - band.w) * H * band.k;
      if (yc < -bh || yc > H + bh) return null;
      return (
        <div
          key={i}
          style={{
            position: "absolute",
            left: (W - iw) / 2 + band.dx * W,
            width: iw,
            top: yc - bh / 2,
            height: bh,
            overflow: "hidden",
            opacity: band.o,
            transform: band.flip ? "scaleX(-1)" : undefined,
            WebkitMaskImage: "linear-gradient(180deg, rgba(0,0,0,0) 0%, #000 28%, #000 68%, rgba(0,0,0,0) 100%)",
          }}
        >
          <Img src={staticFile("teaser-01/images/cut2.jpg")} style={{ width: iw, height: ih, filter: "brightness(0.9) contrast(1.1)" }} />
        </div>
      );
    })}
  </>
);

const Climb: React.FC = () => {
  const g = useCurrentFrame();
  const c = altitude(g);
  const top = interpolateColors(c, [0, 1.5, 2.8, 3.4, 4], ["#0d1118", "#070a10", "#0a0d14", "#020205", "#010103"]);
  const bottom = interpolateColors(c, [0, 1.5, 2.8, 3.4, 4], ["#2a2620", "#141720", "#1a1d26", "#0b0c12", "#07080d"]);
  const whiteout = lerp(c, [2.86, 2.97, 3.02, 3.14], [0, 0.95, 0.95, 0]);
  const fromAbove = lerp(c, [0, 3.5], [0.12, 0.85]);
  const fromBelow = lerp(g, [120, 200, 360, 400], [0, 0.45, 0.6, 0]);
  const speed = c < 3.5 ? Math.abs(altitude(g + 1) - c) : 0;
  const shake = Math.min(6, speed * 260) * (c > 2.4 && c < 3.4 ? 1 : 0.3);
  const sx = Math.sin(g * 2.1) * shake;
  const sy = Math.cos(g * 2.9) * shake * 0.5;
  const iris = lerp(g, [440, 560], [0, 1], Easing.out(Easing.cubic));
  return (
    <AbsoluteFill style={{ background: `linear-gradient(180deg, ${top} 0%, ${bottom} 100%)`, transform: `translate(${sx.toFixed(2)}px, ${sy.toFixed(2)}px)` }}>
      <Stars opacity={lerp(c, [3.2, 3.6], [0, 0.7])} count={220} />
      {/* ground */}
      {c < 1.3 ? (
        <AbsoluteFill style={{ transform: `translateY(${(c * H * 1.1).toFixed(1)}px) scale(${lerp(g, [0, 120], [1.06, 1.0]).toFixed(4)})` }}>
          <Img
            src={staticFile("teaser-01/images/cut2.jpg")}
            style={{ width: "100%", height: "100%", objectFit: "cover", WebkitMaskImage: `linear-gradient(180deg, rgba(0,0,0,${(1 - c * 8).toFixed(3)}) 0%, #000 30%)` }}
          />
        </AbsoluteFill>
      ) : null}
      {/* light from above (name A) */}
      <AbsoluteFill
        style={{
          background: `radial-gradient(ellipse 60% 70% at 50% -10%, rgba(235,242,255,${fromAbove.toFixed(3)}) 0%, rgba(210,222,245,${(fromAbove * 0.45).toFixed(3)}) 22%, rgba(190,205,235,${(fromAbove * 0.15).toFixed(3)}) 48%, rgba(0,0,0,0) 85%)`,
          mixBlendMode: "screen",
        }}
      />
      {/* light from below (name B) */}
      <AbsoluteFill
        style={{
          background: `linear-gradient(0deg, rgba(246,200,128,${fromBelow.toFixed(3)}) 0%, rgba(246,200,128,${(fromBelow * 0.25).toFixed(3)}) 45%, rgba(0,0,0,0) 80%)`,
          WebkitMaskImage: "linear-gradient(90deg, rgba(0,0,0,0) 38%, #000 50%, rgba(0,0,0,0) 62%)",
          mixBlendMode: "screen",
        }}
      />
      {g > 110 && g < 420 ? <ParticlesCanvas mode="ascend" count={80} opacity={0.7} seedOffset={4} /> : null}
      <Clouds c={c} />
      <AbsoluteFill style={{ backgroundColor: "#F3EEE6", opacity: whiteout }} />
      {iris > 0 ? <Orb x={W / 2} y={H * 0.3} r={6 + iris * 26} rgb="250,228,190" power={iris * lerp(g, [570, 610], [1, 0.45])} streak={0.5} /> : null}
    </AbsoluteFill>
  );
};

export const ConceptB: React.FC = () => {
  const copy = useCopy();
  useFontsReady();
  return (
    <AbsoluteFill style={{ backgroundColor: "#000" }}>
      <Climb />
      <SweepLine text={copy.day} start={24} end={116} y={-300} fs={68} />
      <FocusLine text={copy.lineA} start={150} end={262} x={-300} y={-130} fs={72} />
      <FocusLine text={`${copy.lineB} ${copy.merge}`} start={282} end={348} x={180} y={-30} fs={72} />
      <Sequence from={B.silence[0]} durationInFrames={B.silence[1] - B.silence[0]}>
        <Black />
      </Sequence>
      <FocusLine text={copy.sub} start={B.sub} end={B.title[0] - 4} y={120} fs={56} weight={300} tracking={0.32} />
      <Sequence from={B.title[0]} durationInFrames={B.title[1] - B.title[0]} premountFor={15}>
        <NameMerge dur={B.title[1] - B.title[0]} />
      </Sequence>
      <AbsoluteFill
        style={{
          pointerEvents: "none",
          background: "radial-gradient(ellipse at 50% 42%, rgba(255,238,205,0.22) 0%, rgba(0,0,0,0) 58%)",
          opacity: lerp(useCurrentFrame(), [B.silence[1], B.silence[1] + 14], [0.12, 0]),
          mixBlendMode: "screen",
        }}
      />
      <CinemaOverlays letterboxHeight={138} grainOpacity={0.05} />
    </AbsoluteFill>
  );
};
