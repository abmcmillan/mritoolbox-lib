import { describe, expect, it } from 'vitest';
import {
  checkInversion,
  doubleInversionTimes,
  inversionMz,
  inversionRecoverySignal,
  nullingTime,
  type InversionSequence,
} from '../dist/index.js';

/**
 * Mz just before the excitation after many repetitions from equilibrium,
 * by stepping dMz/dt = (1 - Mz)/T1 through the sequence in 0.05 ms steps:
 * no closed-form recovery and no steady-state assumption. (Second-order steps.)
 */
function stepped(
  t1: number,
  delays: number[],
  seq: InversionSequence,
  repetitions: number,
): number {
  const { tr, readout = 0, efficiency = 1 } = seq;
  const dt = 0.05;
  const recover = (mz: number, time: number): number => {
    const steps = Math.round(time / dt);
    const h = time / Math.max(1, steps) / t1;
    for (let i = 0; i < steps; i++) mz += (1 - mz) * (h - (h * h) / 2);
    return mz;
  };
  const rest = tr - readout - delays.reduce((a, b) => a + b, 0);
  let mz = 1;
  let signal = 0;
  for (let n = 0; n < repetitions; n++) {
    for (const delay of delays) mz = recover((1 - 2 * efficiency) * mz, delay);
    signal = mz;
    mz = recover(0, rest); // the excitation and readout leave Mz at zero
  }
  return signal;
}

/** Deterministic pseudo-random numbers in 0..1. */
function uniform(seed: number): () => number {
  let s = seed;
  return () => (s = (s * 1664525 + 1013904223) >>> 0) / 4294967296;
}

describe('inversion-prepared magnetisation', () => {
  it('is the inversion-recovery equation for one inversion without a readout', () => {
    for (const t1 of [250, 900, 4300])
      for (const ti of [50, 400, 2400])
        for (const efficiency of [0.8, 0.95, 1])
          expect(inversionMz(t1, [ti], { tr: 5000, efficiency })).toBeCloseTo(
            inversionRecoverySignal(1, t1, ti, 5000, efficiency),
            13,
          );
  });

  it('is the textbook double-inversion equation for two perfect inversions', () => {
    const [a, b, tr] = [2600, 450, 9000];
    for (const t1 of [380, 830, 1330, 4300])
      expect(inversionMz(t1, [a, b], { tr })).toBeCloseTo(
        1 - 2 * Math.exp(-b / t1) + 2 * Math.exp(-(a + b) / t1) - Math.exp(-tr / t1),
        13,
      );
  });

  it('matches stepping the Bloch equation through repeated cycles', () => {
    const seq = { tr: 6000, readout: 320, efficiency: 0.92 };
    for (const t1 of [300, 1200, 4000])
      for (const delays of [[700], [2300, 480]])
        expect(inversionMz(t1, delays, seq)).toBeCloseTo(stepped(t1, delays, seq, 4), 7);
  });

  it('follows the magnetisation through the cycle', () => {
    const seq = { tr: 5000, readout: 300, efficiency: 0.95 };
    const delays = [2000, 500];
    const mz = (t: number): number => inversionMz(900, delays, seq, t);
    // Each inversion multiplies Mz by 1 - 2A.
    expect(mz(0) / mz(5000)).toBeCloseTo(-0.9, 10);
    expect(mz(2000) / mz(2000 - 1e-9)).toBeCloseTo(-0.9, 8);
    // Zero during the readout, then recovery from zero.
    expect(mz(2501)).toBe(0);
    expect(mz(2800)).toBe(0);
    expect(mz(3700)).toBeCloseTo(1 - Math.exp(-1), 12);
    expect(mz(2500)).toBe(inversionMz(900, delays, seq));
  });
});

describe('nulling one tissue', () => {
  it('is T1 ln 2 for a perfect inversion and a very long TR', () => {
    expect(nullingTime(1000, { tr: Infinity })).toBeCloseTo(1000 * Math.LN2, 10);
  });

  it('leaves no signal, for random tissues and timings', () => {
    const random = uniform(7);
    for (let i = 0; i < 500; i++) {
      const t1 = 100 + 4400 * random();
      const tr = 500 + 11500 * random();
      const seq = { tr, readout: 0.3 * tr * random(), efficiency: 0.6 + 0.4 * random() };
      const ti = nullingTime(t1, seq);
      expect(ti).toBeGreaterThan(0);
      expect(ti).toBeLessThan(tr - seq.readout);
      expect(Math.abs(inversionMz(t1, [ti], seq))).toBeLessThan(1e-12);
    }
  });

  it('gives the familiar STIR and FLAIR times', () => {
    // Fat T1 382 ms at 3 T, CSF T1 4300 ms.
    expect(nullingTime(382, { tr: 4000 })).toBeCloseTo(264.8, 1);
    const flair = nullingTime(4300, { tr: 9000, readout: 300 });
    expect(flair).toBeGreaterThan(2400);
    expect(flair).toBeLessThan(2500);
  });
});

describe('nulling two tissues', () => {
  it('leaves no signal from either and always fits in TR, in the order given or swapped', () => {
    const random = uniform(11);
    for (let i = 0; i < 3000; i++) {
      const a = 50 + 5000 * random();
      const b = 50 + 5000 * random();
      // Down to a TR far shorter than T1, with a readout that may take most of it.
      const tr = 50 + 14000 * random() ** 2;
      const seq = { tr, readout: 0.9 * tr * random(), efficiency: 0.55 + 0.45 * random() };
      const r = doubleInversionTimes([a, b], seq);
      expect(r.between).toBeGreaterThan(0);
      expect(r.second).toBeGreaterThan(0);
      expect(r.first).toBeLessThan(tr - seq.readout);
      for (const t1 of [a, b])
        expect(Math.abs(inversionMz(t1, [r.between, r.second], seq))).toBeLessThan(1e-9);
      expect(doubleInversionTimes([b, a], seq).second).toBe(r.second);
    }
  });

  it('is the only solution: a scan of both delays finds no other', () => {
    const seq = { tr: 9000, readout: 300, efficiency: 0.95 };
    const r = doubleInversionTimes([4300, 830], seq);
    const step = 20;
    for (let between = step; between < 8700; between += step)
      for (let second = step; between + second < 8700; second += step) {
        const left = Math.hypot(
          inversionMz(4300, [between, second], seq),
          inversionMz(830, [between, second], seq),
        );
        if (left < 0.01)
          expect(Math.hypot(between - r.between, second - r.second)).toBeLessThan(120);
      }
  });

  it('keeps gray matter while CSF and white matter are nulled', () => {
    const seq = { tr: 9000, readout: 300 };
    const r = doubleInversionTimes([4300, 830], seq);
    expect(Math.abs(inversionMz(1330, [r.between, r.second], seq))).toBeGreaterThan(0.15);
  });
});

describe('inversion input checks', () => {
  it('refuses what cannot be computed and says why', () => {
    expect(() => nullingTime(0, { tr: 5000 })).toThrow(/T1 must be greater than zero/);
    expect(() => nullingTime(900, { tr: 0 })).toThrow(/TR must be greater than zero/);
    expect(() => nullingTime(900, { tr: 500, readout: 500 })).toThrow(/must be shorter than TR/);
    expect(() => nullingTime(900, { tr: 500, readout: -1 })).toThrow(/cannot be negative/);
    expect(() => nullingTime(900, { tr: 5000, efficiency: 0.5 })).toThrow(/there is no null/);
    expect(() => doubleInversionTimes([900, 900], { tr: 5000 })).toThrow(/different T1/);
  });
  it('warns about unusual values', () => {
    expect(checkInversion([900], { tr: 5000, efficiency: 0.7 }).warnings).toHaveLength(1);
    expect(checkInversion([900, 950], { tr: 5000 }).warnings).toHaveLength(1);
    expect(checkInversion([900, 4300], { tr: 5000 })).toEqual({ errors: [], warnings: [] });
  });
});
