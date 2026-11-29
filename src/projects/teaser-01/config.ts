export const VIDEO_WIDTH = 1920;
export const VIDEO_HEIGHT = 1080;
export const VIDEO_FPS = 30;
export const VIDEO_TOTAL_FRAMES = 600; // 20.0s @ 30fps

export const ASSETS = {
  cut1: "teaser-01/images/cut1.jpg",
  cut2: "teaser-01/images/cut2.jpg",
  cut3: "teaser-01/images/cut3.jpg",
  cut4: "teaser-01/images/cut4.jpg",
  audio: "teaser-01/audio/teaser-bgm.wav",
} as const;

export const TIMELINE = {
  scene1: { from: 0, duration: 135 }, // 0.00s - 4.50s
  scene2: { from: 135, duration: 150 }, // 4.50s - 9.50s
  scene3: { from: 285, duration: 147 }, // 9.50s - 14.40s
  silenceDrop: { from: 432, duration: 16 }, // 14.40s - 14.93s (0.53s pure black & silence)
  scene4: { from: 448, duration: 152 }, // 14.93s - 20.00s (boom at local 47 -> global 495 = 16.50s)
} as const;

export const COPY = {
  cut1: "",
  cut2: "",
  cut3: "",
  cut4Sub: "",
  cut4Main: "",
} as const;

export const PALETTE = {
  obsidian: "#030407",
  champagneWhite: "#F5F0E6",
  warmGold: "#E5C88B",
} as const;
