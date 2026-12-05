import React from "react";
import { useCurrentFrame } from "remotion";
import { PhotoScene, LightLayer } from "./PhotoScene";
import { CinematicText } from "../../../../shared/CinematicText";
import { lerp, CINEMA_EXPO_OUT, CINEMA_QUART_IN_OUT } from "../../../../shared/easings";
import { ParticlesCanvas } from "../../../../shared/ParticlesCanvas";
import { useCopy } from "../../../../shared/copy";
import { ASSETS, TIMELINE } from "../config";

// Local frame 47 inside Scene 4 = global frame 495 = exact 16.50s Boom in teaser-bgm.wav
const BOOM_LOCAL_FRAME = 47;

export const Scene4TitleCard: React.FC = () => {
  const frame = useCurrentFrame();
  const copy = useCopy();
  const dur = TIMELINE.scene4.duration;

  // Ultra-slow majestic zoom-out
  const scale = lerp(frame, [0, dur], [1.08, 1.0]);

  // Gentle fade-in from the Silence Drop pitch black
  const bgOpacity = lerp(frame, [0, 22], [0, 1], CINEMA_EXPO_OUT);

  // Thin horizontal gold hairline expanding at Boom frame
  const hairlineWidth = lerp(frame, [BOOM_LOCAL_FRAME, BOOM_LOCAL_FRAME + 36], [0, 560], CINEMA_EXPO_OUT);
  const hairlineOpacity = lerp(frame, [BOOM_LOCAL_FRAME, BOOM_LOCAL_FRAME + 10, dur - 28, dur - 4], [0, 0.65, 0.5, 0]);

  // Subtle ambient gold pulse behind main title on Boom impact
  const boomGlow = lerp(frame, [BOOM_LOCAL_FRAME, BOOM_LOCAL_FRAME + 8, BOOM_LOCAL_FRAME + 60], [0, 0.38, 0.08]);

  // Graceful end fade to black
  const endFadeToBlack = lerp(frame, [dur - 28, dur - 2], [0, 1], CINEMA_QUART_IN_OUT);

  return (
    <PhotoScene
      src={ASSETS.cut4}
      transform={`translateY(98px) scale(${scale.toFixed(4)})`}
      opacity={bgOpacity}
    >
      <ParticlesCanvas
        mode="drift"
        count={40}
        seedOffset={44}
        opacity={0.45}
        colorRgb="238, 198, 122"
      />

      <LightLayer
        background="radial-gradient(ellipse 46% 24% at 50% 52%, rgba(245, 206, 132, 0.45) 0%, rgba(201, 152, 74, 0.08) 55%, rgba(0, 0, 0, 0) 100%)"
        opacity={boomGlow}
        mixBlendMode="screen"
      />

      {/* Phase 1 (14.93s - 16.45s): Quiet anticipatory sub-copy */}
      <CinematicText
        text={copy.sub}
        mode="rackFocus"
        startFrame={4}
        endFrame={BOOM_LOCAL_FRAME - 2}
        fontFamily="sans"
        fontSize={26}
        color="#DFD7C8"
        trackingFrom={0.32}
        trackingTo={0.42}
        offsetY={32}
      />

      {/* Thin theatrical gold rule expanding on Boom */}
      <div
        style={{
          position: "absolute",
          top: "calc(50% - 26px)",
          left: "50%",
          width: `${hairlineWidth.toFixed(1)}px`,
          height: "1px",
          transform: "translateX(-50%)",
          background:
            "linear-gradient(90deg, rgba(229,200,139,0) 0%, rgba(229,200,139,0.85) 50%, rgba(229,200,139,0) 100%)",
          opacity: hairlineOpacity,
          pointerEvents: "none",
        }}
      />

      {/* Phase 2 (16.50s - 20.00s): Solo wide-tracked main title */}
      <CinematicText
        text={`${copy.nameA} ${copy.nameB} ${copy.shared}`}
        mode="regalImpact"
        startFrame={BOOM_LOCAL_FRAME}
        fontSize={64}
        goldGradient
        lightSweep
        trackingFrom={0.26}
        trackingTo={0.42}
        offsetY={38}
      />

      <LightLayer
        background="#010204"
        opacity={endFadeToBlack}
      />
    </PhotoScene>
  );
};
