export const heroBackend = "hero3d-webgl2";
export const motionHeroBackend = "hero3d-webgl2-motion";
export const maxHeroScenes = 4;

export function heroModels(plan) {
  return plan.scenes.flatMap(scene => (scene.layers ?? []).filter(layer => layer.kind === "model"));
}

export function supportsHeroModel(layer) {
  return (layer.preset !== undefined || /\.glb$/i.test(layer.asset)) && !layer.features?.length &&
    (layer.passes === undefined || (layer.passes.length === 1 && layer.passes[0] === "color"));
}
