// Time per frame over the last few seconds, as a line chart. See perf.js.
export const SPAN = 5000; // ms of history shown
const WIDE = 320;
const HIGH = 150;
const TOP = 18;           // room for the key
const GPU_GAP = 250;      // ms without a reading before that line is broken
const LINES = [
  { key: 'ms', label: 'frame', colour: '#fff' },
  { key: 'busy', label: 'our code', colour: '#4fc3f7' },
  { key: 'gpu', label: 'graphics card', colour: '#ffb02e' },
];

// samples: [{ at, ms, busy, gpu: ms or null }], oldest first.
export function createPerfChart(canvas, ratio = globalThis.devicePixelRatio ?? 1) {
  const context = canvas.getContext?.('2d');
  if (context) Object.assign(canvas, { width: Math.round(WIDE * ratio), height: Math.round(HIGH * ratio) });

  function draw(samples) {
    if (!context) return;
    context.setTransform(ratio, 0, 0, ratio, 0, 0);
    context.clearRect(0, 0, WIDE, HIGH);
    context.font = '10px monospace';
    // Tall enough for the slowest frame in view.
    const most = samples.reduce((m, s) => Math.max(m, s.ms, s.gpu ?? 0), 0);
    const scale = Math.max(40, Math.ceil(most / 20) * 20);
    const end = samples.at(-1)?.at ?? 0;
    const x = (at) => WIDE - ((end - at) / SPAN) * WIDE;
    const y = (ms) => HIGH - (ms / scale) * (HIGH - TOP);
    context.lineWidth = 1;
    // 60 and 30 frames a second.
    for (const [ms, label] of [[1000 / 60, '16.7 ms'], [1000 / 30, '33.3 ms']]) {
      context.fillStyle = context.strokeStyle = '#777';
      context.beginPath();
      context.moveTo(0, y(ms));
      context.lineTo(WIDE, y(ms));
      context.stroke();
      context.fillText(label, 2, y(ms) - 2);
    }
    context.fillStyle = '#bbb';
    context.fillText(`${scale}`, WIDE - 20, TOP + 8);
    let at = 4;
    for (const { key, label, colour } of LINES) {
      context.fillStyle = context.strokeStyle = colour;
      context.fillText(label, at, 12);
      at += label.length * 6 + 14;
      context.beginPath();
      let last = null;
      for (const sample of samples) {
        if (sample[key] === null) continue;
        // The card is only asked about some frames: join those that are close.
        if (last === null || sample.at - last > GPU_GAP) context.moveTo(x(sample.at), y(sample[key]));
        else context.lineTo(x(sample.at), y(sample[key]));
        last = sample.at;
      }
      context.stroke();
    }
  }

  return {
    draw,
    show(on) {
      canvas.hidden = !on;
    },
  };
}
