import type { CalculateMetadataFunction } from "remotion";
import { loadCopy, type Copy } from "../shared/copy";
import { validateCopy, validatePlan } from "./plan.mjs";

export type Scene = {
  frames: number; title?: string; body?: string; image?: string; video?: string;
  technique?: "locked" | "push-in" | "pull-back" | "pan-right";
};
export type Project = {
  slug: string;
  format: "landscape" | "portrait" | "square";
  style: "cinema" | "editorial" | "bold";
  fps: 25 | 30;
  scenes: Scene[];
  logo?: string;
  music?: string;
  voiceover?: string;
  copy?: Copy;
};

export const defaults: Project = { slug: "", format: "landscape", style: "cinema", fps: 30, scenes: [] };

export const metadata: CalculateMetadataFunction<Project> = async ({ props }) => {
  if (props.slug === "" && Array.isArray(props.scenes) && !props.scenes.length) return { width: 1920, height: 1080, fps: 30, durationInFrames: 1 };
  const { keys, ...size } = validatePlan(props);
  const copy = await loadCopy(props.slug, keys);
  validateCopy(props, copy);
  return { ...size, props: { ...props, copy } };
};
