import React from "react";
import { Composition, Folder } from "remotion";
import { TeaserComposition } from "./projects/teaser-01/TeaserComposition";
import {
  VIDEO_FPS,
  VIDEO_HEIGHT,
  VIDEO_TOTAL_FRAMES,
  VIDEO_WIDTH,
} from "./projects/teaser-01/config";

export const RemotionRoot: React.FC = () => {
  return (
    <Folder name="2026">
      <Composition
        id="Teaser01"
        component={TeaserComposition}
        durationInFrames={VIDEO_TOTAL_FRAMES}
        fps={VIDEO_FPS}
        width={VIDEO_WIDTH}
        height={VIDEO_HEIGHT}
      />
    </Folder>
  );
};
