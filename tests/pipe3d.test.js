import assert from 'node:assert/strict';
import test from 'node:test';
import { measureRoute, parseRoute } from '../dist/pipe3d.js';

const point = (x, y, z) => ({ x, y, z });

test('measures 25 m across diagonal, vertical and straight sections with one bend', () => {
  const points = [point(0, 0, 0), point(3, 4, 0), point(6, 8, 0), point(6, 8, 5), point(6, 8, 15)];
  const result = measureRoute(points);

  assert.deepEqual(result.lengths, [5, 5, 5, 10]);
  assert.equal(result.total, 25);
  assert.equal(result.bendCount, 1);
  assert.deepEqual([...result.bends], [[2, 90]]);
  assert.equal(result.reversals.size, 0);
});

test('measures one segment combining changes in X, Y and Z', () => {
  const result = measureRoute([point(0, 0, 0), point(3, 4, 12)]);

  assert.equal(result.total, 13);
  assert.equal(result.bendCount, 0);
});

test('reports a 180-degree reversal separately from bends', () => {
  const result = measureRoute([point(0, 0, 0), point(3, 4, 12), point(0, 0, 0)]);

  assert.equal(result.total, 26);
  assert.equal(result.bendCount, 0);
  assert.deepEqual([...result.reversals], [1]);
});

test('round-trips exact coordinates, vertical movement and diameter', () => {
  const route = {
    version: 1,
    diameter: 125.5,
    points: [point(-1.125, 2.25, -3.5), point(-1.125, 2.25, 3.5)],
  };

  assert.deepEqual(parseRoute(JSON.stringify(route)), route);
});

test('rejects adjacent duplicate points', () => {
  const invalid = { version: 1, diameter: 100, points: [point(12, 0, 10), point(12, 0, 10)] };

  assert.throws(() => parseRoute(JSON.stringify(invalid)), /Repeated adjacent point/);
});
