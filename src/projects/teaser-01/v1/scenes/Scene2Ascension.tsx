import React from "react";
import { useCurrentFrame } from "remotion";
import { PhotoScene, LightLayer } from "./PhotoScene";
import { CinematicText } from "../../../../shared/CinematicText";
import { lerp, CINEMA_EXPO_OUT } from "../../../../shared/easings";
import { ParticlesCanvas } from "../../../../shared/ParticlesCanvas";
import { useCopy } from "../../../../shared/copy";
import { ASSETS, PALETTE, TIMELINE } from "../config";

export const Scene2Ascension: React.FC = () => {
  const frame = useCurrentFrame();
  const copy = useCopy();
  const dur = TIMELINE.scene2.duration;

  // Vertical Crane-up movement (ascension concept)
  const scale = lerp(frame, [0, dur], [1.16, 1.05], CINEMA_EXPO_OUT);
  const translateY = lerp(frame, [0, dur], [-28, 42]);

  // Volumetric vertical light-column glow intensification
  const shaftGlow = lerp(frame, [0, 75, dur], [0.12, 0.34, 0.44]);

  return (
    <PhotoScene
      src={ASSETS.cut2}
      transform={`scale(${scale.toFixed(4)}) translateY(${translateY.toFixed(2)}px)`}
    >
      <LightLayer
        background="radial-gradient(ellipse 26% 85% at 52% 28%, rgba(255, 232, 185, 0.72) 0%, rgba(242, 192, 114, 0.24) 48%, rgba(0, 0, 0, 0) 80%)"
        opacity={shaftGlow}
        mixBlendMode="screen"
      />

      {/* Lower dark ridge scrim for clean subtitle contrast */}
      <LightLayer background="linear-gradient(180deg, rgba(0,0,0,0) 55%, rgba(2,3,6,0.68) 84%, rgba(2,3,6,0.92) 100%)" />

      <ParticlesCanvas
        mode="ascend"
        count={88}
        seedOffset={23}
        opacity={0.78}
        focusX={0.52}
        colorRgb="255, 222, 154"
      />

      <CinematicText
        text={copy.lineA}
        mode="maskRise"
        startFrame={22}
        endFrame={132}
        fontSize={44}
        color={PALETTE.champagneWhite}
        trackingFrom={0.28}
        trackingTo={0.38}
        offsetY={168}
      />
    </PhotoScene>
  );
};
