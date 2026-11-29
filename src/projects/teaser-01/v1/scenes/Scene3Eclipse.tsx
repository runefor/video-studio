import React from "react";
import {
  AbsoluteFill,
  Img,
  interpolate,
  staticFile,
  useCurrentFrame,
} from "remotion";
import { CinematicText } from "../../../../shared/CinematicText";
import { TENSION_RAMP } from "../../../../shared/easings";
import { useCopy } from "../../../../shared/copy";
import { ASSETS, PALETTE, TIMELINE } from "../config";

export const Scene3Eclipse: React.FC = () => {
  const frame = useCurrentFrame();
  const copy = useCopy();
  const dur = TIMELINE.scene3.duration;

  // Steady orbital push-in toward the eclipse
  const scale = interpolate(frame, [0, dur], [1.0, 1.15], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
    easing: TENSION_RAMP,
  });

  // Subtle high-tension micro-shake in the final 30 frames before impact cut
  const shakeIntensity = interpolate(frame, [dur - 32, dur - 6], [0, 2.8], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
  });
  const shakeX = Math.sin(frame * 1.9) * shakeIntensity;
  const shakeY = Math.cos(frame * 2.4) * shakeIntensity * 0.7;

  // Diamond-ring corona bloom at upper-right rim (climax frames 92..dur)
  const coronaIntensity = interpolate(
    frame,
    [0, 88, 128, dur - 4],
    [0.08, 0.22, 0.72, 1.0],
    {
      extrapolateLeft: "clamp",
      extrapolateRight: "clamp",
    }
  );

  // Horizontal anamorphic lens flare streak stretching outward during convergence
  const flareWidthPct = interpolate(frame, [85, dur - 4], [18, 88], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
  });
  const flareOpacity = interpolate(frame, [80, 122, dur - 4], [0, 0.65, 0.92], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
  });

  // Crisp 5-frame impact flash right before Silence Drop hard cut
  const impactFlash = interpolate(frame, [dur - 6, dur - 1], [0, 0.92], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
  });

  return (
    <AbsoluteFill style={{ backgroundColor: PALETTE.obsidian }}>
      <AbsoluteFill
        style={{
          transform: `scale(${scale.toFixed(4)}) translate(${shakeX.toFixed(2)}px, ${shakeY.toFixed(2)}px)`,
        }}
      >
        <Img
          src={staticFile(ASSETS.cut3)}
          style={{
            width: "100%",
            height: "100%",
            objectFit: "cover",
          }}
        />
      </AbsoluteFill>

      {/* Diamond-ring solar corona bloom around upper-right convergence edge */}
      <AbsoluteFill
        style={{
          background:
            "radial-gradient(circle at 56.5% 38.5%, rgba(255, 248, 224, 0.95) 0%, rgba(255, 206, 120, 0.55) 10%, rgba(235, 165, 70, 0.14) 24%, rgba(0, 0, 0, 0) 48%)",
          opacity: coronaIntensity,
          mixBlendMode: "screen",
          pointerEvents: "none",
        }}
      />

      {/* Horizontal anamorphic optical flare streak */}
      <div
        style={{
          position: "absolute",
          top: "38.3%",
          left: "56.5%",
          width: `${flareWidthPct.toFixed(2)}%`,
          height: "3px",
          transform: "translate(-50%, -50%)",
          background:
            "linear-gradient(90deg, rgba(255,255,255,0) 0%, rgba(255,222,158,0.5) 35%, rgba(255,252,240,0.95) 50%, rgba(255,222,158,0.5) 65%, rgba(255,255,255,0) 100%)",
          boxShadow: "0 0 24px 4px rgba(255, 212, 138, 0.55)",
          opacity: flareOpacity,
          mixBlendMode: "screen",
          pointerEvents: "none",
        }}
      />

      {/* Crisp gravitational pull typography */}
      <CinematicText
        text={`${copy.lineB} ${copy.merge}`}
        mode="gravityPull"
        startFrame={18}
        endFrame={112}
        fontFamily="serif"
        fontSize={44}
        fontWeight={300}
        color={PALETTE.champagneWhite}
        trackingFrom={0.42}
        trackingTo={0.22}
        offsetY={228}
      />

      {/* Final convergence golden-white flash snapping into Silence Drop */}
      <AbsoluteFill
        style={{
          background:
            "radial-gradient(circle at 56% 39%, #FFFDF7 0%, #F7D794 35%, rgba(255, 232, 185, 0.45) 100%)",
          opacity: impactFlash,
          pointerEvents: "none",
        }}
      />
    </AbsoluteFill>
  );
};
