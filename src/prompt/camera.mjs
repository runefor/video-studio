// Translation is a percentage of the unscaled frame. At 1.18× zoom, 9% on either
// side takes the crop from the left edge of the source to its right edge.
export function cameraPose(technique, progress) {
  switch (technique) {
    case "locked": return { scale: 1, xPercent: 0 };
    case "push-in": return { scale: 1 + 0.18 * progress, xPercent: 0 };
    case "pull-back": return { scale: 1.18 - 0.18 * progress, xPercent: 0 };
    case "pan-right": return { scale: 1.18, xPercent: 9 - 18 * progress };
    default: throw new Error(`Unknown camera technique: ${technique}`);
  }
}
