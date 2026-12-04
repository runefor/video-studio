import React from "react";
import { AbsoluteFill, Audio, Sequence, staticFile } from "remotion";
import { CinemaOverlays } from "../../../shared/CinemaOverlays";
import { useFontsReady } from "../../../shared/useFontsReady";
import { ASSETS, PALETTE, TIMELINE } from "./config";
import { Scene1Awakening } from "./scenes/Scene1Awakening";
import { Scene2Ascension } from "./scenes/Scene2Ascension";
import { Scene3Eclipse } from "./scenes/Scene3Eclipse";
import { Scene4TitleCard } from "./scenes/Scene4TitleCard";

export const TeaserComposition: React.FC = () => {
  useFontsReady();

  return (
    <AbsoluteFill style={{ backgroundColor: PALETTE.obsidian }}>
      <Audio src={staticFile(ASSETS.audio)} />
      <Audio src={staticFile("teaser-01/audio/teaser-bgm-frontlift.wav")} />

      <Sequence
        from={TIMELINE.scene1.from}
        durationInFrames={TIMELINE.scene1.duration}
        premountFor={15}
      >
        <Scene1Awakening />
      </Sequence>

      <Sequence
        from={TIMELINE.scene2.from}
        durationInFrames={TIMELINE.scene2.duration}
        premountFor={15}
      >
        <Scene2Ascension />
      </Sequence>

      <Sequence
        from={TIMELINE.scene3.from}
        durationInFrames={TIMELINE.scene3.duration}
        premountFor={15}
      >
        <Scene3Eclipse />
      </Sequence>

      {/* Pure pitch-black Silence Drop (frames 432..448 / 0.53s) */}
      <Sequence
        from={TIMELINE.silenceDrop.from}
        durationInFrames={TIMELINE.silenceDrop.duration}
      >
        <AbsoluteFill style={{ backgroundColor: "#000000" }} />
      </Sequence>

      <Sequence
        from={TIMELINE.scene4.from}
        durationInFrames={TIMELINE.scene4.duration}
        premountFor={15}
      >
        <Scene4TitleCard />
      </Sequence>

      <CinemaOverlays letterboxHeight={138} grainOpacity={0.05} />
    </AbsoluteFill>
  );
};
