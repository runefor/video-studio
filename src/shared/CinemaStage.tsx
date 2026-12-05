import React from "react";
import { AbsoluteFill, Audio, staticFile } from "remotion";
import { CinemaOverlays } from "./CinemaOverlays";
import { useFontsReady } from "./useFontsReady";

type StageProps = React.PropsWithChildren<{ tracks?: string[]; backgroundColor?: string }>;

export function CinemaStage({ tracks = [], backgroundColor = "#000", children }: StageProps) {
  useFontsReady();
  return (
    <AbsoluteFill style={{ backgroundColor }}>
      {tracks.map(track => <Audio key={track} src={staticFile(track)} />)}
      {children}
      <CinemaOverlays />
    </AbsoluteFill>
  );
}
