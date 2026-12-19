// A dependency-free check of the built package with node:test, so that every
// Node version the package supports is tested. Vitest 5 (the main suite in
// tests/*.test.ts) needs Node 22.12 or later; the package supports Node 20.
// Run it after `npm run build`: npm run test:node
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import {
  DATABASE,
  InvalidInputError,
  RAW_DATABASE,
  compareProtocols,
  createFitter,
  doubleInversionTimes,
  ernstAngleDeg,
  fitCurve,
  fitVoxels,
  inversionMz,
  nullingTime,
  optimiseContrast,
  searchDatabase,
  shiftFrequency,
  simulateMprageImage,
} from '../../dist/index.js';

const close = (actual, expected, digits) =>
  assert.ok(
    Math.abs(actual - expected) < 10 ** -digits / 2,
    `${actual} is not ${expected} to ${digits} decimals`,
  );

test('Ernst angle matches the previous site', () => {
  close(ernstAngleDeg(750, 10), 9.336, 3);
  close(ernstAngleDeg(1450, 10), 6.721, 3);
});

test('GRE contrast reproduces the previous site', () => {
  const r = optimiseContrast({
    mode: 'gre',
    tissues: [
      { pd: 0.92, t1: 750, t2: 75 },
      { pd: 1, t1: 1450, t2: 100 },
    ],
    te: 5,
    tr: 100,
  });
  close(r.optimum, 45, 0);
  close(r.signals[0], 0.199, 3);
});

test('MP-RAGE EPG gives the corrected values on the previous site case', () => {
  // Validated against an isochromat simulation in tests/epg.test.ts; the 2012
  // algorithm gave 0.024424690025312324 and 0.047124053975078295.
  const r = simulateMprageImage(
    { pd: 1, t1: 1450, t2: 100 },
    { pd: 0.92, t1: 750, t2: 75 },
    { flipAngle: 9, spoilIncrement: 50, tr: 7, td1: 330, td2: 830, np: 160 },
  );
  close(r.signalA, 0.02435879570540178, 12);
  close(r.signalB, 0.047107333947596135, 12);
  // One inversion cycle, where the corrected and the 2012 algorithms agree.
  const one = simulateMprageImage(
    { pd: 1, t1: 1450, t2: 100 },
    { pd: 0.92, t1: 750, t2: 75 },
    { flipAngle: 9, spoilIncrement: 50, tr: 7, td1: 330, td2: 830, np: 160, maxLoops: 1 },
  );
  assert.deepEqual(one.loops, [1, 1]);
});

test('curve fitting and pixel-wise mapping recover T2', () => {
  const x = [10, 20, 40, 60, 80, 120, 160, 240];
  const y = x.map((te) => 1000 * Math.exp(-te / 85));
  close(fitCurve({ model: 't2', x, y }).value, 85, 4);
  const data = Float32Array.from([...y, ...y.map((v) => v / 2)]);
  const out = fitVoxels(createFitter({ model: 't2', x, options: {} }), data, 2);
  close(out[0], 85, 3);
  close(out[5], 85, 3);
  close(out[6] / out[1], 0.5, 4);
  assert.throws(() => fitCurve({ model: 't2', x: [-10, 20, 40], y: [9, 8, 7] }), InvalidInputError);
});

test('inversion times null, and the shift and SNR rules hold', () => {
  close(nullingTime(1000, { tr: Infinity }), 1000 * Math.LN2, 9);
  const sequence = { tr: 9000, readout: 300 };
  const { between, second } = doubleInversionTimes([4300, 830], sequence);
  for (const t1 of [4300, 830]) close(inversionMz(t1, [between, second], sequence), 0, 8);
  close(shiftFrequency(3), 434.3, 1);
  const protocol = {
    dimension: '2d',
    fov: [240, 240],
    matrix: [256, 256],
    thickness: 5,
    bandwidth: 200,
    tr: 4000,
  };
  const doubled = compareProtocols(protocol, { ...protocol, averages: 2 });
  close(doubled.snr, Math.SQRT2, 12);
  assert.equal(doubled.time.protocol, 2 * doubled.time.reference);
});

test('the database ships every record of its source file', () => {
  const file = JSON.parse(readFileSync('data/parameter-database.json', 'utf8'));
  assert.deepEqual(RAW_DATABASE, file);
  assert.equal(DATABASE.length, 232);
  assert.ok(searchDatabase('liver', 3).length > 0);
});
