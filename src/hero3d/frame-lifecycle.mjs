export class HeroFrameError extends Error {
  constructor(code, message) {
    super(message);
    this.name = "HeroFrameError";
    this.code = code;
  }
}

function beforeAbort(signal, work, phase) {
  const errorForAbort = () => signal.reason?.name === "TimeoutError"
    ? new HeroFrameError("FRAME_TIMEOUT", `Hero3D ${phase} exceeded its deadline`) : signal.reason;
  if (signal.aborted) return Promise.reject(errorForAbort());
  let abort;
  const interrupted = new Promise((_, reject) => {
    abort = () => reject(errorForAbort());
    signal.addEventListener("abort", abort, {once: true});
  });
  return Promise.race([Promise.resolve().then(work), interrupted]).finally(() => signal.removeEventListener("abort", abort));
}

const positiveInteger = value => Number.isSafeInteger(value) && value > 0;
function viewportOf(width, height) {
  if (!positiveInteger(width) || !positiveInteger(height)) {
    throw new HeroFrameError("INVALID_VIEWPORT", "Hero3D viewport needs positive integer dimensions");
  }
  return Object.freeze({width, height});
}

export function createFrameLifecycle({fps, width, height, seed, quality, signal, setupMs = 20_000, frameMs = 5_000}, setup) {
  if (!positiveInteger(fps?.numerator) || !positiveInteger(fps.denominator) ||
      !Number.isInteger(seed) || seed < 0 || seed > 0xffffffff ||
      !["preview", "export"].includes(quality) || !positiveInteger(setupMs) || !positiveInteger(frameMs)) {
    throw new HeroFrameError("INVALID_FRAME_CONFIG", "Hero3D needs a rational FPS, uint32 seed, quality and positive deadlines");
  }
  const timebase = Object.freeze({numerator: fps.numerator, denominator: fps.denominator});
  const job = new AbortController();
  const lifetime = AbortSignal.any(signal ? [job.signal, signal] : [job.signal]);
  let viewport = viewportOf(width, height);
  let backend, pending, current, ready;

  function dispose() {
    if (job.signal.aborted) return;
    job.abort(new HeroFrameError("FRAME_CANCELLED", "Hero3D was disposed"));
    ready = undefined;
    backend?.dispose();
    backend = undefined;
  }
  lifetime.addEventListener("abort", dispose, {once: true});

  function prepare() {
    if (!pending) {
      const deadline = AbortSignal.any([lifetime, AbortSignal.timeout(setupMs)]);
      pending = beforeAbort(deadline, async () => {
        const prepared = await setup({viewport, seed, quality, signal: deadline});
        if (deadline.aborted) {
          prepared.dispose();
          return;
        }
        backend = prepared;
      }, "setup");
    }
    return pending;
  }

  function invalidate() {
    current?.abort(new HeroFrameError("FRAME_SUPERSEDED", "A newer Hero3D frame or viewport replaced this request"));
    ready = undefined;
  }

  async function renderAt(index) {
    if (!Number.isSafeInteger(index) || index < 0) throw new HeroFrameError("INVALID_FRAME", "Hero3D needs a nonnegative integer frame");
    invalidate();
    const request = new AbortController();
    current = request;
    const scope = AbortSignal.any([lifetime, request.signal]);
    const frame = Object.freeze({
      index, time: index * timebase.denominator / timebase.numerator,
      fps: timebase, viewport, quality, seed,
    });
    await beforeAbort(scope, prepare, "setup");
    const deadline = AbortSignal.any([scope, AbortSignal.timeout(frameMs)]);
    await beforeAbort(deadline, () => backend.render(frame, deadline), "frame");
    scope.throwIfAborted();
    ready = frame;
    return frame;
  }

  async function resize(nextWidth, nextHeight) {
    const next = viewportOf(nextWidth, nextHeight);
    invalidate();
    viewport = next;
    await beforeAbort(lifetime, prepare, "resize");
    lifetime.throwIfAborted();
    if (viewport === next) backend.resize(next);
  }

  function assertReady(frame) {
    lifetime.throwIfAborted();
    if (!ready || ready !== frame) throw new HeroFrameError("FRAME_NOT_READY", "Hero3D frame is no longer ready for capture");
  }

  return {prepare, renderAt, resize, assertReady, dispose};
}
