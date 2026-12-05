// Small signal tools shared by tracing and matching.

/** In-place radix-2 FFT. `re` and `im` have a power-of-two length. */
export function fft(re: Float64Array, im: Float64Array): void {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      [re[i], re[j]] = [re[j], re[i]];
      [im[i], im[j]] = [im[j], im[i]];
    }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = (-2 * Math.PI) / len;
    const wr = Math.cos(ang);
    const wi = Math.sin(ang);
    for (let i = 0; i < n; i += len) {
      let cr = 1;
      let ci = 0;
      for (let k = 0; k < len / 2; k++) {
        const ar = re[i + k + len / 2] * cr - im[i + k + len / 2] * ci;
        const ai = re[i + k + len / 2] * ci + im[i + k + len / 2] * cr;
        re[i + k + len / 2] = re[i + k] - ar;
        im[i + k + len / 2] = im[i + k] - ai;
        re[i + k] += ar;
        im[i + k] += ai;
        const nr = cr * wr - ci * wi;
        ci = cr * wi + ci * wr;
        cr = nr;
      }
    }
  }
}

/**
 * Share of the energy between bins `lo` and `hi` that sits in sharp peaks:
 * bins ten times stronger than the median of the bins around them, leaving
 * out their immediate neighbours, which a peak spills into. The median shrugs
 * off both a steep slope (coloured noise) and the empty bins lossy encoders
 * leave behind. Near 1 for notes, a few percent for noise. `power` needs 8
 * bins of margin on both sides.
 */
export function peakShare(power: ArrayLike<number>, lo: number, hi: number): number {
  const around = new Float64Array(12);
  let peaks = 0;
  let total = 0;
  for (let k = lo; k < hi; k++) {
    let n = 0;
    for (let d = 3; d <= 8; d++) {
      around[n++] = power[k - d];
      around[n++] = power[k + d];
    }
    around.sort();
    const typical = (around[5] + around[6]) / 2;
    if (power[k] > typical * 10) peaks += power[k];
    total += power[k];
  }
  return total > 0 ? peaks / total : 0;
}

/** The middle value of `n` numbers in `buf` (reordered in place). */
function middle(buf: Float64Array, n: number): number {
  // Insertion sort: the windows here are a handful of values.
  for (let i = 1; i < n; i++) {
    const v = buf[i];
    let j = i - 1;
    while (j >= 0 && buf[j] > v) {
      buf[j + 1] = buf[j];
      j--;
    }
    buf[j + 1] = v;
  }
  return buf[n >> 1];
}

/**
 * Harmonic/percussive split of a magnitude spectrogram (Fitzgerald's median
 * filtering). Held notes are horizontal lines, steady across time; hits are
 * vertical streaks, broad across frequency. A median along time keeps the
 * first, along frequency the second. Returns, per frame and bin, the share of
 * the energy that is percussive (0..1).
 */
export function percussiveShare(frames: ArrayLike<number>[], bins: number, span = 8): Float32Array[] {
  const n = frames.length;
  const out: Float32Array[] = [];
  const buf = new Float64Array(2 * span + 1);
  for (let f = 0; f < n; f++) {
    const row = new Float32Array(bins);
    for (let k = 0; k < bins; k++) {
      let c = 0;
      for (let g = Math.max(0, f - span); g <= Math.min(n - 1, f + span); g++) buf[c++] = frames[g][k];
      const h = middle(buf, c);
      c = 0;
      for (let q = Math.max(0, k - span); q <= Math.min(bins - 1, k + span); q++) buf[c++] = frames[f][q];
      const p = middle(buf, c);
      const hh = h * h;
      const pp = p * p;
      row[k] = hh + pp > 0 ? pp / (hh + pp) : 0;
    }
    out.push(row);
  }
  return out;
}
