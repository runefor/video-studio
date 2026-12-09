import { createFrameLifecycle, HeroFrameError } from "./frame-lifecycle.mjs";

function checkContext(gl) {
  if (gl.isContextLost()) throw new HeroFrameError("DEVICE_LOST", "Hero3D WebGL context was lost");
}

function localAsset(path) {
  const url = new URL(path, import.meta.url);
  if (url.origin !== globalThis.location.origin || !url.pathname.startsWith(new URL(".", import.meta.url).pathname)) {
    throw new HeroFrameError("MISSING_ASSET", "Hero3D needs a staged local GLB");
  }
  return url;
}

async function completeDraw(gl, signal) {
  const fence = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
  if (!fence) throw new HeroFrameError("DEVICE_LOST", "Cannot create the Hero3D completion fence");
  const channel = new MessageChannel();
  gl.flush();
  try {
    for (;;) {
      signal.throwIfAborted();
      checkContext(gl);
      const result = gl.clientWaitSync(fence, 0, 0);
      if (result === gl.CONDITION_SATISFIED || result === gl.ALREADY_SIGNALED) return;
      if (result === gl.WAIT_FAILED) throw new HeroFrameError("DEVICE_LOST", "Hero3D GPU completion failed");
      await new Promise(resolve => {
        channel.port1.onmessage = resolve;
        channel.port2.postMessage(0);
      });
    }
  } finally {
    channel.port1.close();
    channel.port2.close();
    gl.deleteSync(fence);
  }
}

export function installHeroLayers({scenes, fps, width, height, seed, quality, setupMs, frameMs}, createHero, bindMotionCapture) {
  const controller = new AbortController();
  const layers = scenes.map(scene => {
    const target = globalThis.document.getElementById(scene.canvas);
    const canvas = bindMotionCapture ? globalThis.document.createElement("canvas") : target;
    canvas.addEventListener("webglcontextlost", () => {
      controller.abort(new HeroFrameError("DEVICE_LOST", "Hero3D WebGL context was lost"));
    }, {signal: controller.signal});
    const stage = createFrameLifecycle({fps, width, height, seed, quality, setupMs, frameMs, signal: controller.signal},
      async ({viewport, signal}) => {
        const response = await fetch(localAsset(scene.asset), {signal, redirect: "error"});
        if (!response.ok) throw new HeroFrameError("MISSING_ASSET", `Cannot load staged GLB for ${scene.canvas}: HTTP ${response.status}`);
        const data = await response.arrayBuffer();
        const hero = await createHero(canvas, {...viewport, signal, releaseContext: true,
          envSize: 128, objects: [{id: "hero", kind: "gltf", data}]});
        const gl = hero.renderer.getContext();
        let capture;
        try {
          capture = bindMotionCapture?.({source: canvas, target});
        } catch (error) {
          hero.dispose();
          throw error;
        }
        return {
          async render(frame, signal) {
            const progress = scene.frames > 1 ? frame.index / (scene.frames - 1) : 0;
            const [from, to] = scene.rotationY;
            const angle = (from + (to - from) * progress) * (Math.PI / 180);
            const draw = async (time, drawSignal) => {
              drawSignal.throwIfAborted();
              checkContext(gl);
              hero.renderAt(time, {objects: {hero: {rotation: [0, angle, 0]}}}, frame.index);
              // Only the owned WebGL canvas must finish before capture.
              if (capture || quality === "export") await completeDraw(gl, drawSignal);
              checkContext(gl);
            };
            if (capture) await capture(frame, draw, signal);
            else await draw(frame.time, signal);
          },
          resize(viewport) {
            hero.resize(viewport.width, viewport.height);
            if (capture) {
              target.width = viewport.width;
              target.height = viewport.height;
            }
          },
          dispose() { hero.dispose(); },
        };
      });
    return {start: scene.start, end: scene.start + scene.frames, stage};
  });

  function renderAt(index) {
    if (controller.signal.aborted) return Promise.reject(controller.signal.reason);
    const layer = layers.find(scene => index >= scene.start && index < scene.end);
    if (!layer) return Promise.resolve();
    return layer.stage.renderAt(index - layer.start).then(frame => layer.stage.assertReady(frame));
  }
  function seek(event) {
    const index = Math.round(event.detail.time * fps.numerator / fps.denominator);
    const ready = renderAt(index);
    event.detail.waitUntil(quality === "preview" ? ready.catch(error => {
      if (error.code !== "FRAME_SUPERSEDED") throw error;
    }) : ready);
  }
  globalThis.addEventListener("pagehide", () => {
    globalThis.removeEventListener("hf-seek", seek);
    controller.abort(new HeroFrameError("FRAME_CANCELLED", "Hero3D page closed"));
  }, {once: true});
  return Promise.all(layers.map(({start, stage}) => stage.prepare().then(() => renderAt(start))))
    .then(() => globalThis.addEventListener("hf-seek", seek))
    .catch(error => {
      controller.abort(error);
      throw error;
    });
}
