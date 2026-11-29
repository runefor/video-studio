import React, { useEffect, useRef } from "react";
import {
  AbsoluteFill,
  interpolate,
  useCurrentFrame,
  useVideoConfig,
} from "remotion";
import { CINEMA_EXPO_OUT } from "./easings";

interface CinemaOverlaysProps {
  /** Letterbox bar height in px at 1080p (138px = ~2.39:1 Cinemascope) */
  letterboxHeight?: number;
  /** Grain intensity 0..1 */
  grainOpacity?: number;
}

const GRAIN_SIZE = 240;

export const CinemaOverlays: React.FC<CinemaOverlaysProps> = ({
  letterboxHeight = 138,
  grainOpacity = 0.05,
}) => {
  const frame = useCurrentFrame();
  const { width, height } = useVideoConfig();
  const grainCanvasRef = useRef<HTMLCanvasElement | null>(null);

  // Intro letterbox settle (frames 0..28)
  const barHeight = interpolate(frame, [0, 28], [0, letterboxHeight], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
    easing: CINEMA_EXPO_OUT,
  });

  // Deterministic per-frame 35mm film grain on a lightweight 240x240 tile
  useEffect(() => {
    const canvas = grainCanvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const imgData = ctx.createImageData(GRAIN_SIZE, GRAIN_SIZE);
    const data = imgData.data;

    // Frame-seeded LCG PRNG (zero Math.random)
    let seed = ((frame + 1) * 747796405 + 2891336453) >>> 0;

    for (let i = 0; i < data.length; i += 4) {
      seed = (1664525 * seed + 1013904223) >>> 0;
      const v = (seed >>> 24) & 0xff;
      data[i] = v;
      data[i + 1] = v;
      data[i + 2] = Math.max(0, v - 8); // subtle warm film tint
      data[i + 3] = 255;
    }

    ctx.putImageData(imgData, 0, 0);
  }, [frame]);

  return (
    <AbsoluteFill style={{ pointerEvents: "none" }}>
      {/* Subtle obsidian-amber unifying cinema wash */}
      <AbsoluteFill
        style={{
          background:
            "radial-gradient(ellipse at 50% 45%, rgba(255, 200, 110, 0.03) 0%, rgba(5, 8, 15, 0.25) 68%, rgba(2, 3, 6, 0.62) 100%)",
          mixBlendMode: "multiply",
        }}
      />

      {/* Deep theatrical edge vignette */}
      <AbsoluteFill
        style={{
          background:
            "radial-gradient(circle at 50% 50%, rgba(0,0,0,0) 52%, rgba(2,3,6,0.52) 86%, rgba(1,2,4,0.88) 100%)",
        }}
      />

      {/* Deterministic 35mm Film Grain Layer */}
      <canvas
        ref={grainCanvasRef}
        width={GRAIN_SIZE}
        height={GRAIN_SIZE}
        style={{
          position: "absolute",
          inset: 0,
          width,
          height,
          opacity: grainOpacity,
          mixBlendMode: "overlay",
          imageRendering: "pixelated",
        }}
      />

      {/* 2.39:1 Cinemascope Top & Bottom Letterbox Bars */}
      <div
        style={{
          position: "absolute",
          top: 0,
          left: 0,
          right: 0,
          height: barHeight,
          backgroundColor: "#020305",
        }}
      />
      <div
        style={{
          position: "absolute",
          bottom: 0,
          left: 0,
          right: 0,
          height: barHeight,
          backgroundColor: "#020305",
        }}
      />
    </AbsoluteFill>
  );
};
