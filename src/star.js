// Local screening only. Detect a bright four-point concave star in a corner crop.
// No model, provenance or invisible watermark attribution follows from this shape.
export function screenCorner({ width: w, height: h, data }) {
  const n = Math.min(w, h);
  if (n < 64 || !data || data.length !== w * h * 4) return { status: 'unreadable' };
  const light = new Float32Array(w * h);
  let min = 255,
    max = 0;
  for (let i = 0; i < light.length; i++) {
    const j = i * 4;
    if (data[j + 3] < 220) return { status: 'uncertain' };
    const v = (light[i] = (data[j] + 2 * data[j + 1] + data[j + 2]) / 4);
    min = Math.min(min, v);
    max = Math.max(max, v);
  }
  if (min > 225) return { status: 'uncertain' };
  if (max - min < 12) return { status: 'no_candidate' };
  // Compare the interior, arm tips and diagonal gaps across positions and scales.
  // Sample both sides of the concave boundary to reject disks and straight edges.
  for (let r = 6; r <= n * 0.31; r += Math.max(1, Math.round(r * 0.13))) {
    const step = Math.max(1, Math.floor(r / 10));
    const offsets = (a, b) => [a + b * w, -a - b * w, b - a * w, -b + a * w];
    const tips = offsets(Math.round(r * 0.64), 0);
    const gaps = offsets(Math.round(r * 0.44), Math.round(r * 0.44));
    const inside = [],
      outside = [];
    for (let i = -8; i <= 8; i++)
      for (let j = -8; j <= 8; j++) {
        const x = Math.abs(i) / 8,
          y = Math.abs(j) / 8;
        const d = Math.hypot(1 - x, 1 - y);
        if (d >= 1.03) inside.push(Math.round((i * r) / 8) + w * Math.round((j * r) / 8));
        if (d <= 0.96 && d > 0.66) outside.push(Math.round((i * r) / 8) + w * Math.round((j * r) / 8));
      }
    for (let y = r; y < h - r; y += step)
      for (let x = r; x < w - r; x += step) {
        const center = y * w + x;
        const gap =
          (light[center + gaps[0]] +
            light[center + gaps[1]] +
            light[center + gaps[2]] +
            light[center + gaps[3]]) /
          4;
        if (light[center] < gap + 10 || tips.some((o) => light[center + o] < gap + 5)) continue;
        let a = 0,
          b = 0,
          squares = 0;
        for (const o of inside) {
          const v = light[center + o];
          a += v;
          squares += v * v;
        }
        for (const o of outside) {
          const v = light[center + o];
          b += v;
          squares += v * v;
        }
        const count = inside.length + outside.length;
        const variance = squares - (a + b) ** 2 / count;
        const delta = a / inside.length - b / outside.length;
        if (delta < 12 || variance <= 0) continue;
        const fit = delta * Math.sqrt((inside.length * outside.length) / (count * variance));
        if (fit > 0.79) return { status: 'candidate', x: x / w, y: y / h, radius: r / n };
      }
  }
  return { status: 'no_candidate' };
}
