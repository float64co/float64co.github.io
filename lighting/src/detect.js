// Picks the starting object count by timing real frames of the heavier scene.
export const FEW = 36;
export const MANY = 64;

const WARMUP = 30;     // frames ignored while shaders compile
const SAMPLES = 40;
const BUDGET_MS = 12;  // leaves headroom within a 60 fps frame
const GIVE_UP_MS = 6000;

// Call `frame(render)` once per animation frame. It returns the chosen count
// once it has decided, and null until then.
export function createDetector(device) {
  const times = [];
  let seen = 0, waiting = false, since = null;

  return function frame(render) {
    // Without WebGPU there's no way to time the GPU, and it's a weaker path anyway.
    if (!device) return FEW;
    since ??= performance.now();

    if (!waiting) {
      // Time to completion of the GPU work, so the display's refresh rate
      // doesn't hide how much headroom there is.
      const start = performance.now();
      const measured = seen++ >= WARMUP;
      render();
      waiting = true;
      device.queue.onSubmittedWorkDone().then(() => {
        if (measured) times.push(performance.now() - start);
        waiting = false;
      });
    }

    const expired = performance.now() - since > GIVE_UP_MS;
    if (times.length < SAMPLES && !expired) return null;
    // The median ignores one-off stalls. Too few samples means a slow system.
    const median = times.sort((a, b) => a - b)[times.length >> 1];
    const fast = times.length >= 10 && median < BUDGET_MS;
    console.info(`startup check: ${median?.toFixed(1)} ms per frame over ${times.length} frames`);
    return fast ? MANY : FEW;
  };
}
