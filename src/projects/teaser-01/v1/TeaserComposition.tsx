import React from "react";
import { AbsoluteFill, Sequence } from "remotion";
import { CinemaStage } from "../../../shared/CinemaStage";
import { ASSETS, PALETTE, TIMELINE } from "./config";
import { Scene1Awakening } from "./scenes/Scene1Awakening";
import { Scene2Ascension } from "./scenes/Scene2Ascension";
import { Scene3Eclipse } from "./scenes/Scene3Eclipse";
import { Scene4TitleCard } from "./scenes/Scene4TitleCard";

const SilenceDrop = () => <AbsoluteFill style={{ backgroundColor: "#000000" }} />;

const shots = [
  [TIMELINE.scene1, Scene1Awakening, 15],
  [TIMELINE.scene2, Scene2Ascension, 15],
  [TIMELINE.scene3, Scene3Eclipse, 15],
  [TIMELINE.silenceDrop, SilenceDrop, undefined],
  [TIMELINE.scene4, Scene4TitleCard, 15],
] as const;

export const TeaserComposition: React.FC = () => (
  <CinemaStage backgroundColor={PALETTE.obsidian} tracks={[ASSETS.audio, "teaser-01/audio/teaser-bgm-frontlift.wav"]}>
    {shots.map(([{ from, duration }, Scene, premountFor]) => (
      <Sequence key={from} from={from} durationInFrames={duration} premountFor={premountFor}>
        <Scene />
      </Sequence>
    ))}
  </CinemaStage>
);
