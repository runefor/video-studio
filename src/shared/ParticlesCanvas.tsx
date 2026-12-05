import React, { useEffect, useRef } from "react";
import { AbsoluteFill, useCurrentFrame, useVideoConfig } from "remotion";

export type ParticleMode = "drift" | "ascend";

interface ParticlesCanvasProps {
  mode: ParticleMode;
  count?: number;
  seedOffset?: number;
  opacity?: number;
  /** Focus X normalized (0..1) used mainly for upward column convergence in ascend mode */
  focusX?: number;
  /** Color RGB string without alpha, e.g. "246, 214, 146" */
  colorRgb?: string;
}

export function hash01(n: number): number {
  const x = Math.sin(n * 12.9898 + 78.233) * 43758.5453;
  return x - Math.floor(x);
}

export const ParticlesCanvas: React.FC<ParticlesCanvasProps> = ({
  mode,
  count = 64,
  seedOffset = 1,
  opacity = 0.75,
  focusX = 0.5,
  colorRgb = "245, 212, 142",
}) => {
  const frame = useCurrentFrame();
  const { width, height } = useVideoConfig();
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    ctx.clearRect(0, 0, width, height);

    for (let i = 0; i < count; i++) {
      const base = i * 17 + seedOffset * 101;
      const r1 = hash01(base + 1);
      const r2 = hash01(base + 2);
      const r3 = hash01(base + 3);
      const r4 = hash01(base + 4);
      const r5 = hash01(base + 5);

      const radius = 0.9 + r3 * 2.4;
      const flicker = 0.65 + 0.35 * Math.sin(frame * 0.08 + r4 * Math.PI * 2);

      let x = 0;
      let y = 0;
      let alpha = 0;

      if (mode === "ascend") {
        // Vertical ascension: particles rise from earth toward the upper light shaft
        const speed = 1.6 + r3 * 2.8;
        const cycle = (r2 + (frame * speed) / height) % 1;
        y = height * (1 - cycle);

        // Gently funnel inward toward focusX as they ascend
        const spreadX = (r1 - 0.5) * width * (0.48 - cycle * 0.24);
        const swayX = Math.sin(frame * 0.03 + r4 * 12) * (10 + r5 * 14);
        x = width * focusX + spreadX + swayX;

        const edgeFade = Math.sin(cycle * Math.PI);
        alpha = opacity * edgeFade * (0.35 + 0.65 * r5) * flicker;
      } else {
        // Gentle dust motes drifting diagonally across light beams
        const vx = (r3 - 0.3) * 0.42;
        const vy = -0.22 - r4 * 0.28;
        x = ((r1 * width + frame * vx + Math.sin(frame * 0.02 + r5 * 8) * 14) % width + width) % width;
        y = ((r2 * height + frame * vy) % height + height) % height;

        alpha = opacity * (0.2 + 0.75 * r5) * flicker;
      }

      if (alpha <= 0.01) continue;

      // Soft outer halo + bright core
      const grad = ctx.createRadialGradient(x, y, 0, x, y, radius * 3.2);
      grad.addColorStop(0, `rgba(255, 246, 224, ${Math.min(1, alpha * 1.15)})`);
      grad.addColorStop(0.35, `rgba(${colorRgb}, ${alpha * 0.75})`);
      grad.addColorStop(1, `rgba(${colorRgb}, 0)`);

      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.arc(x, y, radius * 3.2, 0, Math.PI * 2);
      ctx.fill();
    }
  }, [frame, width, height, mode, count, seedOffset, opacity, focusX, colorRgb]);

  return (
    <AbsoluteFill style={{ pointerEvents: "none" }}>
      <canvas
        ref={canvasRef}
        width={width}
        height={height}
        style={{
          width: "100%",
          height: "100%",
          mixBlendMode: "screen",
        }}
      />
    </AbsoluteFill>
  );
};
