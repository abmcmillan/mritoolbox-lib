import { describe, expect, it } from 'vitest';
import {
  convertBandwidth,
  fatWaterSignal,
  larmorFrequency,
  phaseEchoTimes,
  shiftFrequency,
  type BandwidthUnit,
} from '../dist/index.js';

describe('fat-water frequency difference', () => {
  it('gives the usual values at clinical field strengths', () => {
    expect(larmorFrequency(1.5)).toBeCloseTo(63.87, 2);
    expect(larmorFrequency(3)).toBeCloseTo(127.73, 2);
    expect(shiftFrequency(1.5)).toBeCloseTo(217, 0);
    expect(shiftFrequency(3)).toBeCloseTo(434, 0);
    expect(shiftFrequency(3, 3.5)).toBeCloseTo(447, 0);
  });
  it('refuses a field strength or shift of zero', () => {
    expect(() => shiftFrequency(0)).toThrow(/field strength/);
    expect(() => shiftFrequency(3, 0)).toThrow(/chemical shift/);
  });
});

describe('opposed-phase and in-phase echo times', () => {
  it('fall where the signal has its minima and maxima', () => {
    const df = shiftFrequency(3);
    const { opposed, inPhase } = phaseEchoTimes(df, 3);
    expect(opposed[0]).toBeCloseTo(1.15, 2);
    expect(inPhase[0]).toBeCloseTo(2.3, 2);
    for (const te of opposed) expect(fatWaterSignal(0.3, te, df)).toBeCloseTo(0.4, 10);
    for (const te of inPhase) expect(fatWaterSignal(0.3, te, df)).toBeCloseTo(1, 10);
    // Nothing between consecutive extremes goes beyond them.
    for (let te = 0; te < 7; te += 0.01) {
      const s = fatWaterSignal(0.3, te, df);
      expect(s).toBeGreaterThanOrEqual(0.4 - 1e-9);
      expect(s).toBeLessThanOrEqual(1 + 1e-9);
    }
  });
  it('cancels completely only for equal fat and water, and decays with T2*', () => {
    const [te] = phaseEchoTimes(400, 1).opposed as [number];
    expect(fatWaterSignal(0.5, te, 400)).toBeCloseTo(0, 12);
    expect(fatWaterSignal(0, te, 400)).toBeCloseTo(1, 12);
    expect(fatWaterSignal(0, 20, 400, 20)).toBeCloseTo(Math.exp(-1), 12);
  });
});

describe('receiver bandwidth', () => {
  it('converts a known protocol', () => {
    // ±31.25 kHz over 256 pixels is 62.5 kHz in all, 244 Hz per pixel, and reads a line in 4.096 ms.
    const b = convertBandwidth(31.25, 'half-khz', 256, 434);
    expect(b.totalKhz).toBeCloseTo(62.5, 10);
    expect(b.hzPerPixel).toBeCloseTo(244.14, 2);
    expect(b.readout).toBeCloseTo(4.096, 10);
    expect(b.shiftPixels).toBeCloseTo(434 / 244.140625, 10);
  });
  it('gives the same bandwidth whichever unit it is entered in', () => {
    const b = convertBandwidth(180, 'hz-per-pixel', 320, 434);
    const entries: [BandwidthUnit, number][] = [
      ['hz-per-pixel', b.hzPerPixel],
      ['total-khz', b.totalKhz],
      ['half-khz', b.halfKhz],
      ['shift-pixels', b.shiftPixels],
    ];
    for (const [unit, value] of entries) {
      const again = convertBandwidth(value, unit, 320, 434);
      for (const key of ['hzPerPixel', 'totalKhz', 'halfKhz', 'shiftPixels', 'readout'] as const)
        expect(again[key], `${unit} ${key}`).toBeCloseTo(b[key], 10);
    }
  });
  it('refuses what cannot be converted', () => {
    expect(() => convertBandwidth(0, 'hz-per-pixel', 256, 434)).toThrow(/bandwidth must be/);
    expect(() => convertBandwidth(0, 'shift-pixels', 256, 434)).toThrow(/fat-water shift/);
    expect(() => convertBandwidth(200, 'hz-per-pixel', 25.5, 434)).toThrow(/whole number/);
    expect(() => convertBandwidth(200, 'khz' as BandwidthUnit, 256, 434)).toThrow(/Unknown/);
  });
});
