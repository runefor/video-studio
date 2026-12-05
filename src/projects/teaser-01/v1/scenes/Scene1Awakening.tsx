import React from "react";
import { useCurrentFrame } from "remotion";
import { PhotoScene, LightLayer } from "./PhotoScene";
import { CinematicText } from "../../../../shared/CinematicText";
import { lerp, CINEMA_EXPO_OUT } from "../../../../shared/easings";
import { ParticlesCanvas } from "../../../../shared/ParticlesCanvas";
import { useCopy } from "../../../../shared/copy";
import { ASSETS, PALETTE, TIMELINE } from "../config";

export const Scene1Awakening: React.FC = () => {
  const frame = useCurrentFrame();
  const copy = useCopy();
  const dur = TIMELINE.scene1.duration;

  // Slow optical push-in toward the eye & dawn light
  const scale = lerp(frame, [0, dur], [1.02, 1.13]);
  const translateX = lerp(frame, [0, dur], [0, -18]);

  // Opening fade from pitch black over first 18 frames; ends on a crisp hard cut
  const fadeFromBlack = lerp(frame, [0, 18], [0, 1], CINEMA_EXPO_OUT);

  // Subtle diagonal warm light-beam breathing across the face
  const beamBloom = lerp(frame, [15, 85, dur], [0.06, 0.24, 0.3]);

  return (
    <PhotoScene
      src={ASSETS.cut1}
      transform={`scale(${scale.toFixed(4)}) translateX(${translateX.toFixed(2)}px)`}
      opacity={fadeFromBlack}
    >
      <LightLayer
        background="linear-gradient(232deg, rgba(255, 214, 145, 0.72) 0%, rgba(235, 170, 82, 0.22) 28%, rgba(0, 0, 0, 0) 62%)"
        opacity={beamBloom}
        mixBlendMode="screen"
      />

      {/* Bottom readability scrim over out-of-focus foreground shadow */}
      <LightLayer background="linear-gradient(180deg, rgba(0,0,0,0) 52%, rgba(2,3,6,0.72) 86%, rgba(2,3,6,0.92) 100%)" />

      <ParticlesCanvas
        mode="drift"
        count={48}
        seedOffset={11}
        opacity={0.55}
        colorRgb="252, 216, 146"
      />

      <CinematicText
        text={copy.day}
        mode="rackFocus"
        startFrame={26}
        endFrame={118}
        fontSize={42}
        color={PALETTE.champagneWhite}
        trackingFrom={0.22}
        trackingTo={0.32}
        offsetY={228}
      />
    </PhotoScene>
  );
};
