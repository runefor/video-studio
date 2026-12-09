import { HeroFrameError } from "./frame-lifecycle.mjs";

export function createMotionCapture({captureFrame, evaluateFrame}, {source, target}) {
  const presentation = target.getContext("2d");
  if (!presentation) throw new HeroFrameError("DEVICE_LOST", "Cannot create the Motion frame presentation surface");
  return function render(frame, draw, signal) {
    const clock = evaluateFrame([], frame.index, frame.fps);
    return captureFrame({
      capabilities: new Set(),
      async prepare(prepared, prepareSignal) {
        prepareSignal.throwIfAborted();
        const resource = new AbortController();
        return {
          ready(readySignal) {
            return draw(prepared.seconds, AbortSignal.any([resource.signal, readySignal]));
          },
          async capture(captureSignal) {
            captureSignal.throwIfAborted();
            resource.signal.throwIfAborted();
            presentation.globalCompositeOperation = "copy";
            presentation.drawImage(source, 0, 0);
          },
          dispose() {
            resource.abort();
          },
        };
      },
    }, clock, {signal, timeoutMs: 4500, disposeTimeoutMs: 500});
  };
}
