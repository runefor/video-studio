import { Easing } from "remotion";

/**
 * Named cinema easing curves aligned with theatrical motion design.
 */
export const CINEMA_EXPO_OUT = Easing.bezier(0.16, 1, 0.3, 1);
export const CINEMA_QUART_IN_OUT = Easing.bezier(0.76, 0, 0.24, 1);
export const TENSION_RAMP = Easing.bezier(0.45, 0, 0.85, 0.4);
export const IMPACT_SNAP = Easing.bezier(0.08, 0.96, 0.22, 1);
export const REGAL_SETTLE = Easing.bezier(0.22, 1, 0.36, 1);
