/**
 * Scaninator: scan time of a Cartesian protocol, and its signal-to-noise ratio
 * relative to another protocol on the same scanner and coil.
 *
 * The SNR of a voxel is proportional to its volume and to the square root of
 * the time spent sampling, divided by the g-factor of parallel imaging:
 *
 *   SNR ∝ Δx Δy Δz · sqrt(N_phase · N_partitions · NSA · PF / (R · BW)) / g · S
 *
 * with BW the bandwidth per pixel and S the signal the tissue gives.
 */
import { DEG, spgrSignal, spinEchoSignal, type Tissue } from './signal.js';
import { assertValid, checkProtocol } from './validate.js';

export interface Protocol {
  /** 2-D slices, or a 3-D volume encoded along the slice direction too. */
  dimension: '2d' | '3d';
  /** Field of view along the readout and the phase encoding, mm. */
  fov: readonly [read: number, phase: number];
  /** Acquired matrix along the readout and the phase encoding. */
  matrix: readonly [read: number, phase: number];
  /** Slice thickness (2-D) or partition thickness (3-D), mm. */
  thickness: number;
  /** Partitions in the volume; 3-D only. Default 1. */
  partitions?: number;
  /** Separate passes needed to cover all slices (concatenations, packages); 2-D only. Default 1. */
  passes?: number;
  /** Number of signal averages (NSA, NEX). Default 1. */
  averages?: number;
  /** Receiver bandwidth per pixel, Hz. */
  bandwidth: number;
  /** Repetition time, ms. */
  tr: number;
  /** Echoes read per excitation (turbo factor, ETL). Default 1. */
  echoTrain?: number;
  /** Fraction of k-space acquired, from above 0.5 to 1 (no partial Fourier). Default 1. */
  partialFourier?: number;
  /** Total parallel imaging acceleration R. Default 1. */
  acceleration?: number;
  /** g-factor at that acceleration. Default 1. */
  gFactor?: number;
  /** Echo time, ms; needed for a signal model. */
  te?: number;
  /** Flip angle, degrees; needed for the gradient-echo signal model. */
  flipAngle?: number;
}

/** Account for the signal a tissue gives at each protocol's TR, TE and flip angle. */
export interface ProtocolSignal {
  /** Spin echo, or spoiled gradient echo (where the tissue's `t2` is T2*). */
  sequence: 'se' | 'gre';
  tissue: Tissue;
}

/** Scan time in ms: TR × excitations × averages (× passes in 2-D). Preparation scans are not included. */
export function scanTime(protocol: Protocol): number {
  const p = protocol;
  const lines = p.matrix[1] * (p.dimension === '3d' ? (p.partitions ?? 1) : 1);
  // The tolerance keeps products such as 256 × 0.75 / 3 from rounding up by an extra line.
  const up = (value: number): number => Math.ceil(value - 1e-9);
  const acquired = up((lines * (p.partialFourier ?? 1)) / (p.acceleration ?? 1));
  const passes = p.dimension === '2d' ? (p.passes ?? 1) : 1;
  return p.tr * up(acquired / (p.echoTrain ?? 1)) * (p.averages ?? 1) * passes;
}

/** Voxel size along the readout, phase encoding and slice, mm. */
export function voxelSize(protocol: Protocol): [number, number, number] {
  return [
    protocol.fov[0] / protocol.matrix[0],
    protocol.fov[1] / protocol.matrix[1],
    protocol.thickness,
  ];
}

/** Signal of a tissue with a protocol's timing, as a fraction of M0. */
export function protocolSignal(protocol: Protocol, { sequence, tissue }: ProtocolSignal): number {
  const { tr, te = 0, flipAngle = 90 } = protocol;
  return sequence === 'se'
    ? spinEchoSignal(tissue.pd, tissue.t1, tissue.t2, tr, te)
    : spgrSignal(tissue.pd, tissue.t1, tissue.t2, tr, te, flipAngle * DEG);
}

/** What each setting contributes to the SNR ratio; their product is the ratio. */
export interface SnrFactors {
  voxel: number;
  /** Phase-encoding lines and partitions: more lines sample for longer. */
  encoding: number;
  averages: number;
  bandwidth: number;
  partialFourier: number;
  /** Acceleration and g-factor together. */
  acceleration: number;
  /** Tissue signal at each TR, TE and flip angle; 1 without a signal model. */
  signal: number;
}

export interface ProtocolComparison {
  /** SNR of `protocol` divided by that of `reference`. */
  snr: number;
  factors: SnrFactors;
  /** Scan times in ms. */
  time: { reference: number; protocol: number };
  /** Ratio of SNR per square root of scan time. */
  efficiency: number;
  /** Averages (not rounded) with which `protocol` would have the SNR of `reference`. */
  averagesToMatch: number;
  warnings: string[];
}

/** Compare a protocol with a reference; see the top of this file for the model. */
export function compareProtocols(
  reference: Protocol,
  protocol: Protocol,
  signal?: ProtocolSignal,
): ProtocolComparison {
  const warnings = [
    ...assertValid(checkProtocol(reference, 'the reference', signal)),
    ...assertValid(checkProtocol(protocol, 'the new protocol', signal)),
  ];
  const ratio = (of: (p: Protocol) => number): number => of(protocol) / of(reference);
  const volume = (p: Protocol): number => voxelSize(p).reduce((product, side) => product * side, 1);
  const lines = (p: Protocol): number =>
    p.matrix[1] * (p.dimension === '3d' ? (p.partitions ?? 1) : 1);
  const factors: SnrFactors = {
    voxel: ratio(volume),
    encoding: Math.sqrt(ratio(lines)),
    averages: Math.sqrt(ratio((p) => p.averages ?? 1)),
    bandwidth: 1 / Math.sqrt(ratio((p) => p.bandwidth)),
    partialFourier: Math.sqrt(ratio((p) => p.partialFourier ?? 1)),
    acceleration: 1 / ratio((p) => Math.sqrt(p.acceleration ?? 1) * (p.gFactor ?? 1)),
    signal: signal ? ratio((p) => protocolSignal(p, signal)) : 1,
  };
  const snr = Object.values(factors).reduce(
    (product: number, factor: number) => product * factor,
    1,
  );
  const time = { reference: scanTime(reference), protocol: scanTime(protocol) };
  if (!signal && reference.tr !== protocol.tr)
    warnings.push(
      'TR differs between the protocols, which changes the signal as well as the scan time. Choose a signal model to include that.',
    );
  return {
    snr,
    factors,
    time,
    efficiency: snr / Math.sqrt(time.protocol / time.reference),
    averagesToMatch: (protocol.averages ?? 1) / snr ** 2,
    warnings,
  };
}
