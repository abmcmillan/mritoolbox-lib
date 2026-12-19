import { describe, expect, it } from 'vitest';
import {
  compareProtocols,
  ernstAngleDeg,
  protocolSignal,
  scanTime,
  voxelSize,
  type Protocol,
} from '../dist/index.js';

/** A 2-D turbo spin echo. */
const tse: Protocol = {
  dimension: '2d',
  fov: [240, 240],
  matrix: [256, 256],
  thickness: 5,
  averages: 2,
  bandwidth: 200,
  tr: 4000,
  echoTrain: 16,
};
const snr = (change: Partial<Protocol>, base = tse): number =>
  compareProtocols(base, { ...base, ...change }).snr;

describe('scan time', () => {
  it('is TR × excitations × averages', () => {
    expect(scanTime(tse)).toBe(4000 * 16 * 2);
    expect(scanTime({ ...tse, passes: 2 })).toBe(4000 * 16 * 2 * 2);
    // 2-D slices share TR: only passes add time, and partitions mean nothing.
    expect(scanTime({ ...tse, partitions: 30 })).toBe(scanTime(tse));
  });
  it('counts every partition in 3-D', () => {
    const p: Protocol = {
      dimension: '3d',
      fov: [256, 256],
      matrix: [256, 256],
      thickness: 1,
      partitions: 160,
      bandwidth: 300,
      tr: 8,
    };
    expect(scanTime(p)).toBe(8 * 256 * 160);
    expect(scanTime({ ...p, acceleration: 4 })).toBe((8 * 256 * 160) / 4);
  });
  it('rounds up to whole lines and whole excitations', () => {
    // 256 × 0.75 = 192 lines, 12 excitations of 16; R = 2 gives 96 and 6.
    expect(scanTime({ ...tse, partialFourier: 0.75 })).toBe(4000 * 12 * 2);
    expect(scanTime({ ...tse, partialFourier: 0.75, acceleration: 2 })).toBe(4000 * 6 * 2);
    // 256 / 3 = 85.3 lines: 86, in 6 excitations.
    expect(scanTime({ ...tse, acceleration: 3 })).toBe(4000 * 6 * 2);
  });
});

describe('relative SNR', () => {
  it('follows the textbook rules', () => {
    expect(snr({})).toBe(1);
    expect(snr({ averages: 4 })).toBeCloseTo(Math.SQRT2, 12);
    expect(snr({ thickness: 2.5 })).toBeCloseTo(0.5, 12);
    expect(snr({ bandwidth: 400 })).toBeCloseTo(Math.SQRT1_2, 12);
    expect(snr({ partialFourier: 0.75 })).toBeCloseTo(Math.sqrt(0.75), 12);
    expect(snr({ acceleration: 2, gFactor: 1.2 })).toBeCloseTo(Math.SQRT1_2 / 1.2, 12);
    // Twice the matrix in both directions at the same FOV and bandwidth per
    // pixel: a quarter of the voxel, twice the lines.
    expect(snr({ matrix: [512, 512] })).toBeCloseTo(Math.SQRT2 / 4, 12);
    // Twice the phase FOV and lines: the same voxel, twice the sampling time.
    expect(snr({ fov: [240, 480], matrix: [256, 512] })).toBeCloseTo(Math.SQRT2, 12);
    // The echo train changes the scan time, not the sampling time.
    expect(snr({ echoTrain: 8 })).toBe(1);
  });

  it('gains from partitions in 3-D only', () => {
    const volume: Protocol = { ...tse, dimension: '3d', partitions: 32, tr: 1000 };
    expect(snr({ partitions: 64 }, volume)).toBeCloseTo(Math.SQRT2, 12);
    expect(snr({ partitions: 64 })).toBe(1);
  });

  it('agrees with the SNR measured in simulated reconstructions', () => {
    let state = 5;
    const uniform = (): number => ((state = (state * 1664525 + 1013904223) >>> 0) + 1) / 4294967297;
    const gauss = (): number =>
      Math.sqrt(-2 * Math.log(uniform())) * Math.cos(2 * Math.PI * uniform());
    /**
     * Acquire a uniform object that fills the phase field of view line by line,
     * with the same noise in every sample, average, reconstruct with a discrete
     * Fourier transform, and return mean / standard deviation of the image.
     */
    const measured = (fov: number, lines: number, averages: number): number => {
      let sum = 0;
      let squares = 0;
      let count = 0;
      for (let trial = 0; trial < 1500; trial++) {
        const re = new Float64Array(lines);
        const im = new Float64Array(lines);
        for (let k = 0; k < lines; k++)
          for (let n = 0; n < averages; n++) {
            // The object's only non-zero spatial frequency is k = 0, where the sample is its integral.
            re[k]! += ((k === 0 ? 50 * fov : 0) + 10 * gauss()) / averages;
            im[k]! += (10 * gauss()) / averages;
          }
        for (let y = 0; y < lines; y++) {
          let value = 0;
          for (let k = 0; k < lines; k++) {
            const phase = (2 * Math.PI * k * y) / lines;
            value += re[k]! * Math.cos(phase) - im[k]! * Math.sin(phase);
          }
          sum += value / fov;
          squares += (value / fov) ** 2;
          count++;
        }
      }
      const mean = sum / count;
      return mean / Math.sqrt(squares / count - mean ** 2);
    };
    const protocol = (fov: number, lines: number, averages: number): Protocol => ({
      ...tse,
      fov: [240, fov],
      matrix: [256, lines],
      averages,
      echoTrain: 1,
    });
    const reference = measured(1, 16, 1);
    for (const [fov, lines, averages] of [
      [1, 32, 1],
      [1, 16, 3],
      [2, 32, 1],
      [1.5, 20, 2],
    ] as const) {
      const predicted = compareProtocols(protocol(1, 16, 1), protocol(fov, lines, averages)).snr;
      const ratio = measured(fov, lines, averages) / reference;
      expect(Math.abs(ratio / predicted - 1), `${fov} ${lines} ${averages}`).toBeLessThan(0.04);
    }
  });

  it('splits the ratio into factors whose product it is', () => {
    const other: Protocol = {
      ...tse,
      fov: [220, 180],
      matrix: [320, 224],
      thickness: 3,
      averages: 3,
      bandwidth: 260,
      partialFourier: 0.875,
      acceleration: 2,
      gFactor: 1.1,
      tr: 3500,
      te: 90,
    };
    const tissue = { pd: 0.8, t1: 1300, t2: 80 };
    const r = compareProtocols({ ...tse, te: 100 }, other, { sequence: 'se', tissue });
    const product = Object.values(r.factors).reduce((a, b) => a * b, 1);
    expect(r.snr).toBeCloseTo(product, 14);
    expect(r.warnings).toEqual([]);
    // Straight from the formula at the top of protocol.ts.
    const absolute = (p: Protocol): number =>
      voxelSize(p).reduce((a, b) => a * b, 1) *
      Math.sqrt(
        (p.matrix[1] * (p.averages ?? 1) * (p.partialFourier ?? 1)) /
          ((p.acceleration ?? 1) * p.bandwidth),
      ) *
      (protocolSignal(p, { sequence: 'se', tissue }) / (p.gFactor ?? 1));
    expect(r.snr).toBeCloseTo(absolute(other) / absolute({ ...tse, te: 100 }), 12);
    expect(r.efficiency).toBeCloseTo(r.snr / Math.sqrt(scanTime(other) / scanTime(tse)), 12);
  });

  it('says how many averages restore the reference SNR', () => {
    const thin = { ...tse, thickness: 2.5 };
    const r = compareProtocols(tse, thin);
    expect(r.averagesToMatch).toBeCloseTo(8, 10);
    expect(compareProtocols(tse, { ...thin, averages: r.averagesToMatch }).snr).toBeCloseTo(1, 12);
  });
});

describe('signal model', () => {
  const tissue = { pd: 0.7, t1: 830, t2: 53 };
  const gre: Protocol = { ...tse, echoTrain: 1, tr: 20, te: 5, averages: 1, flipAngle: 12 };
  it('includes TR, TE and the flip angle', () => {
    const signal = { sequence: 'gre', tissue } as const;
    const ernst = ernstAngleDeg(830, 20);
    const best = compareProtocols(gre, { ...gre, flipAngle: ernst }, signal).snr;
    expect(best).toBeGreaterThan(
      compareProtocols(gre, { ...gre, flipAngle: ernst + 3 }, signal).snr,
    );
    expect(best).toBeGreaterThan(
      compareProtocols(gre, { ...gre, flipAngle: ernst - 3 }, signal).snr,
    );
    const later = compareProtocols(gre, { ...gre, te: 15 }, signal).snr;
    expect(later).toBeCloseTo(Math.exp(-10 / 53), 12);
  });
  it('warns when TR changes without one', () => {
    expect(compareProtocols(tse, { ...tse, tr: 3000 }).warnings[0]).toMatch(/TR differs/);
    expect(compareProtocols(tse, { ...tse, averages: 3 }).warnings).toEqual([]);
  });
});

describe('protocol input checks', () => {
  const refuse = (change: Partial<Protocol>, message: RegExp): void =>
    expect(() => compareProtocols(tse, { ...tse, ...change })).toThrow(message);
  it('refuses impossible protocols and names the one at fault', () => {
    refuse({ thickness: 0 }, /slice thickness of the new protocol/);
    refuse({ matrix: [256, 100.5] }, /phase matrix of the new protocol must be a whole number/);
    refuse({ partialFourier: 0.5 }, /Partial Fourier/);
    refuse({ acceleration: 0.5 }, /acceleration/);
    refuse({ gFactor: 0.9 }, /g-factor/);
    refuse({ bandwidth: 2 }, /does not fit in TR/);
    expect(() => compareProtocols({ ...tse, averages: 0 }, tse)).toThrow(
      /averages of the reference/,
    );
  });
  it('needs TE, and a flip angle for gradient echo, with a signal model', () => {
    const tissue = { pd: 1, t1: 900, t2: 80 };
    expect(() => compareProtocols(tse, tse, { sequence: 'se', tissue })).toThrow(
      /TE of the reference/,
    );
    expect(() =>
      compareProtocols({ ...tse, te: 10 }, { ...tse, te: 10 }, { sequence: 'gre', tissue }),
    ).toThrow(/flip angle/);
  });
});
