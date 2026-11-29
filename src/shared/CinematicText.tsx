import React from "react";
import { interpolate, useCurrentFrame } from "remotion";
import {
  CINEMA_EXPO_OUT,
  CINEMA_QUART_IN_OUT,
  IMPACT_SNAP,
  REGAL_SETTLE,
} from "./easings";

export type TextEntranceMode =
  | "rackFocus"
  | "maskRise"
  | "gravityPull"
  | "regalImpact";

interface CinematicTextProps {
  text: string;
  mode: TextEntranceMode;
  /** Local start frame inside the current Sequence */
  startFrame: number;
  /** Local end frame (set to null or >= sequence duration for hard cut out) */
  endFrame?: number | null;
  fontFamily?: "serif" | "sans";
  fontSize?: number;
  fontWeight?: number;
  color?: string;
  /** Optional subtle champagne-gold vertical gradient fill */
  goldGradient?: boolean;
  /** Starting letter-spacing in em */
  trackingFrom?: number;
  /** Ending letter-spacing in em */
  trackingTo?: number;
  /** Optional vertical offset in px relative to center */
  offsetY?: number;
  /** Optional subtle light sweep across text (recommended for regalImpact) */
  lightSweep?: boolean;
}

export const CinematicText: React.FC<CinematicTextProps> = ({
  text,
  mode,
  startFrame,
  endFrame = null,
  fontFamily = "serif",
  fontSize = 44,
  fontWeight = 300,
  color = "#F4EFE6",
  goldGradient = false,
  trackingFrom = 0.24,
  trackingTo = 0.34,
  offsetY = 0,
  lightSweep = false,
}) => {
  const frame = useCurrentFrame();
  const localT = frame - startFrame;

  if (localT < 0 || (endFrame !== null && frame > endFrame)) {
    return null;
  }

  const resolvedFont =
    fontFamily === "serif"
      ? '"Noto Serif KR", "Batang", "AppleMyungjo", serif'
      : '"Noto Sans KR", "Malgun Gothic", "Apple SD Gothic Neo", sans-serif';

  const lifeEnd = endFrame ?? startFrame + 140;
  const duration = Math.max(1, lifeEnd - startFrame);

  let opacity = 1;
  let blurPx = 0;
  let translateY = offsetY;
  let scale = 1;
  let clipPath = "none";

  // Exit fade only when endFrame is explicitly set
  const exitOpacity =
    endFrame !== null
      ? interpolate(frame, [endFrame - 16, endFrame], [1, 0], {
          extrapolateLeft: "clamp",
          extrapolateRight: "clamp",
          easing: CINEMA_QUART_IN_OUT,
        })
      : 1;

  if (mode === "rackFocus") {
    opacity =
      interpolate(localT, [0, 22], [0, 1], {
        extrapolateLeft: "clamp",
        extrapolateRight: "clamp",
        easing: CINEMA_EXPO_OUT,
      }) * exitOpacity;
    blurPx = interpolate(localT, [0, 26], [14, 0], {
      extrapolateLeft: "clamp",
      extrapolateRight: "clamp",
      easing: CINEMA_EXPO_OUT,
    });
    if (endFrame !== null) {
      blurPx += interpolate(frame, [endFrame - 14, endFrame], [0, 8], {
        extrapolateLeft: "clamp",
        extrapolateRight: "clamp",
      });
    }
    scale = interpolate(localT, [0, duration], [1.03, 1.0], {
      extrapolateLeft: "clamp",
      extrapolateRight: "clamp",
    });
  } else if (mode === "maskRise") {
    opacity =
      interpolate(localT, [0, 14], [0, 1], {
        extrapolateLeft: "clamp",
        extrapolateRight: "clamp",
      }) * exitOpacity;
    const riseProgress = interpolate(localT, [0, 28], [0, 1], {
      extrapolateLeft: "clamp",
      extrapolateRight: "clamp",
      easing: CINEMA_EXPO_OUT,
    });
    translateY = offsetY + (1 - riseProgress) * 38;
    const insetBottom = (1 - riseProgress) * 100;
    clipPath = `inset(0% 0% ${insetBottom.toFixed(2)}% 0%)`;
  } else if (mode === "gravityPull") {
    opacity =
      interpolate(localT, [0, 18], [0, 1], {
        extrapolateLeft: "clamp",
        extrapolateRight: "clamp",
        easing: CINEMA_EXPO_OUT,
      }) * exitOpacity;
    blurPx = interpolate(localT, [0, 16], [6, 0], {
      extrapolateLeft: "clamp",
      extrapolateRight: "clamp",
      easing: CINEMA_EXPO_OUT,
    });
    scale = interpolate(localT, [0, duration], [1.06, 0.98], {
      extrapolateLeft: "clamp",
      extrapolateRight: "clamp",
    });
  } else if (mode === "regalImpact") {
    opacity =
      interpolate(localT, [0, 12], [0, 1], {
        extrapolateLeft: "clamp",
        extrapolateRight: "clamp",
        easing: IMPACT_SNAP,
      }) * exitOpacity;
    scale = interpolate(localT, [0, 18, duration], [1.09, 1.0, 0.985], {
      extrapolateLeft: "clamp",
      extrapolateRight: "clamp",
      easing: REGAL_SETTLE,
    });
    blurPx = interpolate(localT, [0, 10], [5, 0], {
      extrapolateLeft: "clamp",
      extrapolateRight: "clamp",
    });
  }

  const letterSpacingEm = interpolate(
    localT,
    [0, duration],
    [trackingFrom, trackingTo],
    {
      extrapolateLeft: "clamp",
      extrapolateRight: "clamp",
    }
  );

  // Subtle light sweep sheen position across the text
  const sweepPos = interpolate(localT, [12, 72], [-30, 130], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
    easing: CINEMA_QUART_IN_OUT,
  });

  const textStyle: React.CSSProperties = {
    fontFamily: resolvedFont,
    fontSize,
    fontWeight,
    letterSpacing: `${letterSpacingEm.toFixed(3)}em`,
    paddingLeft: `${letterSpacingEm.toFixed(3)}em`, // visually center wide-tracked Korean text
    lineHeight: 1.35,
    textAlign: "center",
    whiteSpace: "nowrap",
    userSelect: "none",
    textShadow: "0 4px 28px rgba(0, 0, 0, 0.72)",
    ...(goldGradient
      ? {
          backgroundImage: lightSweep
            ? `linear-gradient(110deg, #E8DEC9 0%, #F7F2E8 ${Math.max(
                0,
                sweepPos - 14
              )}%, #FFFDF8 ${sweepPos}%, #E2C686 ${Math.min(
                100,
                sweepPos + 14
              )}%, #D5B572 100%)`
            : "linear-gradient(180deg, #FBF7EE 0%, #E7D4A6 62%, #C9A96A 100%)",
          WebkitBackgroundClip: "text",
          backgroundClip: "text",
          color: "transparent",
        }
      : { color }),
  };

  return (
    <div
      style={{
        position: "absolute",
        left: 0,
        right: 0,
        top: "50%",
        display: "flex",
        justifyContent: "center",
        alignItems: "center",
        transform: `translateY(calc(-50% + ${translateY.toFixed(2)}px)) scale(${scale.toFixed(4)})`,
        opacity,
        filter: blurPx > 0.05 ? `blur(${blurPx.toFixed(2)}px)` : undefined,
        clipPath,
        pointerEvents: "none",
      }}
    >
      <div style={textStyle}>{text}</div>
    </div>
  );
};
