/**
 * Shiftinator: what the fat-water frequency difference does to an image (echo
 * times at which fat and water add or cancel, chemical shift along the readout)
 * and the ways scanners state the receiver bandwidth.
 */
import { assertValid, checkBandwidth, checkField } from './validate.js';

/** Proton gyromagnetic ratio over 2π, in MHz/T (CODATA). */
export const GAMMA_BAR = 42.577478518;

/** Shift between water and the main (methylene) fat peak at body temperature, in ppm. */
export const FAT_WATER_PPM = 3.4;

/** Proton Larmor frequency in MHz at a field strength in tesla. */
export function larmorFrequency(b0: number): number {
  return GAMMA_BAR * b0;
}

/** Frequency difference in Hz of two species `ppm` apart; fat is the lower of fat and water. */
export function shiftFrequency(b0: number, ppm: number = FAT_WATER_PPM): number {
  assertValid(checkField(b0, ppm));
  return larmorFrequency(b0) * ppm;
}

/**
 * The first `count` echo times, in ms, at which fat and water are in opposed
 * phase (odd multiples of half a period of the frequency difference) and in
 * phase (whole periods, after TE = 0).
 */
export function phaseEchoTimes(
  differenceHz: number,
  count = 4,
): { opposed: number[]; inPhase: number[] } {
  const period = 1000 / differenceHz;
  const index = Array.from({ length: count }, (_, n) => n);
  return {
    opposed: index.map((n) => (n + 0.5) * period),
    inPhase: index.map((n) => (n + 1) * period),
  };
}

/**
 * Gradient-echo signal of a voxel with fat signal fraction `fatFraction`, as a
 * fraction of its signal at TE = 0: |W + F e^(i 2π Δf TE)| e^(-TE/T2*). One fat
 * peak, and the same T2* for fat and water.
 */
export function fatWaterSignal(
  fatFraction: number,
  te: number,
  differenceHz: number,
  t2star = Infinity,
): number {
  const phase = (2 * Math.PI * differenceHz * te) / 1000;
  const water = 1 - fatFraction;
  return (
    Math.hypot(water + fatFraction * Math.cos(phase), fatFraction * Math.sin(phase)) *
    Math.exp(-te / t2star)
  );
}

/**
 * How a receiver bandwidth is stated: per pixel (Hz), the whole receiver
 * bandwidth (kHz), half of it, written ± (kHz), or as the fat-water shift it
 * causes (pixels).
 */
export type BandwidthUnit = 'hz-per-pixel' | 'total-khz' | 'half-khz' | 'shift-pixels';

export interface Bandwidth {
  /** Receiver bandwidth per pixel, Hz. */
  hzPerPixel: number;
  /** Whole receiver bandwidth, kHz. */
  totalKhz: number;
  /** Half the receiver bandwidth, kHz: the x in "±x kHz". */
  halfKhz: number;
  /** Displacement of fat from water along the readout, pixels. */
  shiftPixels: number;
  /** Time to read one line, ms. */
  readout: number;
}

/**
 * Express a receiver bandwidth in every unit. `matrix` is the number of pixels
 * along the readout, without oversampling; `differenceHz` is the fat-water
 * frequency difference.
 */
export function convertBandwidth(
  value: number,
  unit: BandwidthUnit,
  matrix: number,
  differenceHz: number,
): Bandwidth {
  assertValid(checkBandwidth(value, unit, matrix, differenceHz));
  const hzPerPixel = {
    'hz-per-pixel': value,
    'total-khz': (1000 * value) / matrix,
    'half-khz': (2000 * value) / matrix,
    'shift-pixels': differenceHz / value,
  }[unit];
  return {
    hzPerPixel,
    totalKhz: (hzPerPixel * matrix) / 1000,
    halfKhz: (hzPerPixel * matrix) / 2000,
    shiftPixels: differenceHz / hzPerPixel,
    readout: 1000 / hzPerPixel,
  };
}
