import React from "react";
import { AbsoluteFill, Img, staticFile } from "remotion";
import { PALETTE } from "../config";

type PhotoProps = React.PropsWithChildren<{ src: string; transform: string; opacity?: number }>;

export function PhotoScene({ src, transform, opacity, children }: PhotoProps) {
  return (
    <AbsoluteFill style={{ backgroundColor: PALETTE.obsidian }}>
      <AbsoluteFill style={{ transform, opacity }}>
        <Img src={staticFile(src)} style={{ width: "100%", height: "100%", objectFit: "cover" }} />
      </AbsoluteFill>
      {children}
    </AbsoluteFill>
  );
}

type LayerProps = Pick<React.CSSProperties, "background" | "opacity" | "mixBlendMode">;

export const LightLayer = (style: LayerProps) => <AbsoluteFill style={{ pointerEvents: "none", ...style }} />;
