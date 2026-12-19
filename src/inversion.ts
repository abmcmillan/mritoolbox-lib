/**
 * Nullinator: inversion times that null one tissue (STIR, FLAIR) or two
 * tissues at once (double inversion recovery). Times in ms.
 *
 * The sequence repeats every TR: one or two inversions, each followed by a
 * delay, then a 90° excitation and a readout (an echo train) that keeps Mz at
 * zero until it ends, then free recovery until the next first inversion.
 */
import { assertValid, checkInversion } from './validate.js';

export interface InversionSequence {
  /** Repetition time, from one excitation to the next. `Infinity` is allowed. */
  tr: number;
  /** Time after the excitation during which Mz stays zero: the echo train. Default 0. */
  readout?: number;
  /** Inversion efficiency A (Mz becomes (1 - 2A) Mz): 1 is perfect, the default. */
  efficiency?: number;
}

/**
 * Longitudinal magnetisation in the steady state, as a fraction of M0, at
 * time `t` after the first inversion. `delays` are the times from each
 * inversion to the next event: `[TI]` for a single inversion, `[between the
 * inversions, second inversion to excitation]` for two. Without `t` it is the
 * value just before the excitation, which is the (signed) signal.
 *
 * One inversion and no readout gives {@link inversionRecoverySignal}; two
 * perfect inversions give 1 - 2 e^(-b/T1) + 2 e^(-(a+b)/T1) - e^(-TR/T1).
 */
export function inversionMz(
  t1: number,
  delays: readonly number[],
  sequence: InversionSequence,
  t?: number,
): number {
  const { tr, readout = 0, efficiency = 1 } = sequence;
  const prepared = delays.reduce((sum, delay) => sum + delay, 0);
  // From the end of the readout (Mz = 0) to the next first inversion.
  let mz = 1 - Math.exp(-(tr - readout - prepared) / t1);
  const recover = (from: number, time: number): number => 1 + (from - 1) * Math.exp(-time / t1);
  let left = t ?? prepared;
  if (left > prepared)
    return left - prepared <= readout ? 0 : recover(0, left - prepared - readout);
  for (const [n, delay] of delays.entries()) {
    mz *= 1 - 2 * efficiency;
    // At the instant of an inversion the value is the one just after it, except at the excitation.
    if (left < delay || n === delays.length - 1) return recover(mz, left);
    mz = recover(mz, delay);
    left -= delay;
  }
  return mz;
}

/**
 * Inversion time at which a tissue gives no signal:
 *
 *   TI = T1 ln(2A / (1 + (2A - 1) e^(-(TR - readout)/T1)))
 *
 * which is T1 ln 2 for a perfect inversion and a very long TR.
 */
export function nullingTime(t1: number, sequence: InversionSequence): number {
  assertValid(checkInversion([t1], sequence));
  const { tr, readout = 0, efficiency: a = 1 } = sequence;
  return t1 * Math.log((2 * a) / (1 + (2 * a - 1) * Math.exp(-(tr - readout) / t1)));
}

export interface DoubleInversion {
  /** From the first inversion to the second. */
  between: number;
  /** From the second inversion to the excitation. */
  second: number;
  /** From the first inversion to the excitation: `between + second`. */
  first: number;
  warnings: string[];
}

/**
 * The two delays at which two tissues with different T1 give no signal at once.
 *
 * For one tissue and a given second delay b, the first delay that nulls it has
 * a closed form: Mz before the second inversion must be (e^(b/T1) - 1)/(2A - 1).
 * That delay grows from the single-inversion null without limit as b approaches
 * T1 ln(2A / (1 - (2A - 1)^2 e^(-(TR - readout)/T1))), and faster for a short T1
 * than for a long one, so the two tissues' delays cross. The crossing is found
 * by bisection.
 *
 * It always fits in TR. With k = 2A - 1, R = 1/T1, delays a and b and the rest
 * of the cycle r, the signal times e^(bR) is
 *
 *   e^(bR) - (1 + k) + k (1 + k) e^(-aR) - k^2 e^(-(a + r)R)
 *
 * which is zero at R = 0. If r were not positive its coefficients, in order of
 * exponent, would change sign only twice (+ - - +), so by Descartes' rule for
 * sums of exponentials it would have at most one zero at R > 0: two tissues
 * could not both be nulled.
 */
export function doubleInversionTimes(
  t1: readonly [number, number],
  sequence: InversionSequence,
): DoubleInversion {
  const warnings = assertValid(checkInversion(t1, sequence));
  const { tr, readout = 0, efficiency: a = 1 } = sequence;
  const k = 2 * a - 1;
  const room = tr - readout;
  const short = Math.min(...t1);
  const long = Math.max(...t1);
  const firstDelay = (t: number, b: number): number => {
    const left = (1 + k * Math.exp((b - room) / t) - Math.expm1(b / t) / k) / (2 * a);
    return left > 0 ? -t * Math.log(left) : Infinity;
  };
  let lo = 0;
  let hi = short * Math.log((2 * a) / (1 - k * k * Math.exp(-room / short)));
  for (let i = 0; i < 200 && hi - lo > 1e-12 * hi; i++) {
    const b = (lo + hi) / 2;
    if (firstDelay(long, b) > firstDelay(short, b)) lo = b;
    else hi = b;
  }
  const second = (lo + hi) / 2;
  // The longer T1 changes more slowly with the second delay, so it is the better conditioned of the two.
  const between = firstDelay(long, second);
  return { between, second, first: between + second, warnings };
}
