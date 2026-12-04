// Preloaded into the CLI by tests of pair's ten minutes (node --import): each SIGUSR2 moves the wall
// clock (Date.now) by FAKE_CLOCK_WALL_MS and the monotonic clock (performance.now) by
// FAKE_CLOCK_MONOTONIC_MS, as a laptop that slept or a clock set back would, so a test of a deadline
// minutes away takes moments. Only this file reads those variables; the CLI knows nothing of them.
const step = { wall: Number(process.env.FAKE_CLOCK_WALL_MS || 0), monotonic: Number(process.env.FAKE_CLOCK_MONOTONIC_MS || 0) };
const moved = { wall: 0, monotonic: 0 };
const wallNow = Date.now.bind(Date);
const monotonicNow = performance.now.bind(performance);
Date.now = () => wallNow() + moved.wall;
Object.defineProperty(performance, "now", { value: () => monotonicNow() + moved.monotonic, configurable: true });
process.on("SIGUSR2", () => {
  moved.wall += step.wall;
  moved.monotonic += step.monotonic;
});
