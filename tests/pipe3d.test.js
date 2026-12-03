import assert from 'node:assert/strict';
import test from 'node:test';
import { measureNetwork, measureRoute, parseRoute } from '../dist/pipe3d.js';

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


test('counts selected 45 and 90 degree elbows using 3D direction changes', () => {
  const z = Math.SQRT2;
  const result = measureRoute([
    point(0, 0, 0),
    { ...point(1, 1, 0), fittingAngle: 45 },
    { ...point(2, 2, z), fittingAngle: 90 },
    point(3, 1, z),
  ]);

  assert.equal(Math.round(result.bends.get(1)), 45);
  assert.equal(Math.round(result.bends.get(2)), 90);
  assert.ok(Math.abs(result.total - (2 + 2 * Math.SQRT2)) < 1e-12);
  assert.deepEqual(result.fittingCounts, { 45: 1, 90: 1 });
  assert.equal(result.unclassified.size, 0);
  assert.equal(result.mismatches.size, 0);
});

test('requires an assignment even when a bend has a standard angle', () => {
  const result = measureRoute([point(0, 0, 0), point(1, 0, 0), point(1, 0, 1), point(1, 1, 0)]);

  assert.deepEqual([...result.bends], [[1, 90], [2, 135]]);
  assert.deepEqual([...result.unclassified], [1, 2]);
  assert.deepEqual(result.fittingCounts, { 45: 0, 90: 0 });
  assert.equal(result.mismatches.size, 0);
});

test('flags a retained assignment after an edit makes the route straight, reversed, or nonstandard', () => {
  const first = point(0, 0, 0);
  const selected = { ...point(1, 0, 0), fittingAngle: 90 };
  const route = [first, selected, point(1, 0, 1)];
  assert.equal(measureRoute(route).fittingCounts[90], 1);

  for (const [last, reversals] of [
    [point(2, 0, 0), []],
    [first, [1]],
    [point(0, 1, 0), []],
  ]) {
    const edited = measureRoute([first, selected, last]);
    assert.deepEqual([...edited.mismatches], [1]);
    assert.deepEqual([...edited.reversals], reversals);
    assert.deepEqual(edited.fittingCounts, { 45: 0, 90: 0 });
  }
});

test('includes both tolerance boundaries and excludes angles just outside them', () => {
  for (const fittingAngle of [45, 90]) {
    for (const difference of [-0.010001, -0.01, 0.01, 0.010001]) {
      const radians = (fittingAngle + difference) * Math.PI / 180;
      const result = measureRoute([
        point(0, 0, 0),
        { ...point(1, 0, 0), fittingAngle },
        point(1 + Math.cos(radians), Math.sin(radians), 0),
      ]);
      const matches = Math.abs(difference) <= 0.01;
      assert.equal(result.fittingCounts[fittingAngle], Number(matches));
      assert.equal(result.mismatches.has(1), !matches);
    }
  }
});

test('round-trips assignments, including a stale assignment awaiting review', () => {
  const route = {
    version: 1,
    diameter: 62.25,
    points: [point(0, 0, 0), { ...point(2, 0, 0), fittingAngle: 90 }, point(2, 0, 2),
      { ...point(2, 0, 5), fittingAngle: 45 }, point(2, 0, 7)],
  };
  assert.deepEqual(parseRoute(JSON.stringify(route)), route);
  for (const fittingAngle of ['90', 135, null]) {
    const invalid = { ...route, points: [{ ...route.points[0], fittingAngle }] };
    assert.throws(() => parseRoute(JSON.stringify(invalid)), /Invalid fitting angle/);
  }
});

function teeRoute(outlet = point(2, 0, 4)) {
  return {
    version: 2,
    diameter: 100,
    points: [point(0, 0, 0), { ...point(2, 0, 0), fittingAngle: 90 }, point(5, 0, 0)],
    branches: [{ anchor: { path: 0, index: 1 }, points: [outlet] }],
  };
}

test('counts a vertical tee once, retaining any old assignment without reporting an elbow or mismatch at the shared node', () => {
  const route = teeRoute();
  const parsed = parseRoute(JSON.stringify(route));
  const { paths, total } = measureNetwork(parsed);

  assert.deepEqual(parsed, route);
  assert.deepEqual(total, {
    length: 9, segments: 3, bends: 0, reversals: 0, unclassified: 0, mismatches: 0,
    tees: 1, invalidTees: 0, fittingCounts: { 45: 0, 90: 0 },
  });
  assert.deepEqual(paths[0].junctions.get(1), { valid: true, runAngle: 180, outletAngles: [90, 90], path: 1 });
  assert.deepEqual(paths[1].points[0], point(2, 0, 0));
});

test('counts nested tees and independent elbows with each segment measured once', () => {
  const route = teeRoute(point(2, 0, 2));
  route.branches[0].points.push({ ...point(2, 0, 4), fittingAngle: 90 }, point(2, 2, 4));
  route.branches.push({ anchor: { path: 1, index: 1 }, points: [point(5, 0, 2)] });

  const parsed = parseRoute(JSON.stringify(route));
  const { paths, total } = measureNetwork(parsed);
  assert.deepEqual(parsed, route);
  assert.equal(total.length, 14);
  assert.equal(total.segments, 6);
  assert.equal(total.tees, 2);
  assert.equal(total.bends, 1);
  assert.deepEqual(total.fittingCounts, { 45: 0, 90: 1 });

  parsed.branches[0].points[0].z = 2.5;
  const edited = measureNetwork(parsed);
  assert.equal(paths[2].points[0].z, 2);
  assert.equal(edited.paths[2].points[0].z, 2.5);
  assert.equal(edited.total.invalidTees, 1);
  assert.equal(edited.total.tees, 1);
  assert.ok(Math.abs(edited.total.length - (11 + Math.hypot(3, 0.5))) < 1e-12);
});

test('estimates a tee on a sloped 3D run and warns when an edit bends the run', () => {
  const route = teeRoute(point(4, 0, 0));
  route.points = [point(0, 0, 0), { ...point(2, 0, 2), fittingAngle: 90 }, point(5, 0, 5)];
  assert.equal(measureNetwork(route).total.tees, 1);

  route.points[2] = point(0, 0, 4);
  const { paths, total } = measureNetwork(route);
  assert.equal(total.tees, 0);
  assert.equal(total.invalidTees, 1);
  assert.equal(total.fittingCounts[90], 0);
  assert.equal(total.unclassified, 0);
  assert.equal(paths[0].junctions.get(1).runAngle, 90);
});

test('applies the 3D tee tolerance on the outlet rather than only checking the plan view', () => {
  for (const [delta, valid] of [[0.01, true], [0.010001, false]]) {
    const offset = Math.tan(delta * Math.PI / 180);
    const route = teeRoute(point(2 + offset, 0, 1));
    assert.equal(measureNetwork(route).total.tees, Number(valid));
    assert.equal(measureNetwork(route).total.invalidTees, Number(!valid));
  }
});

test('rejects empty or collapsed branches, invalid or duplicate anchors, and forward references', () => {
  const valid = teeRoute();
  for (const badBranches of [
    [],
    [null],
    [{ ...valid.branches[0], points: [] }],
    [{ ...valid.branches[0], points: [point(2, 0, 0)] }],
    [{ ...valid.branches[0], points: [point(2, 0, 4), point(2, 0, 4)] }],
    [{ ...valid.branches[0], anchor: { path: 0, index: 0 } }],
    [{ ...valid.branches[0], anchor: { path: 0, index: 2 } }],
    [{ ...valid.branches[0], anchor: { path: 0, index: 1.5 } }],
    [{ ...valid.branches[0], anchor: { path: '0', index: 1 } }],
    [{ ...valid.branches[0], anchor: { path: 1, index: 1 } }],
    [...valid.branches, { anchor: { path: 1, index: 0 }, points: [point(5, 0, 4)] }],
    [...valid.branches, { anchor: { path: 0, index: 1 }, points: [point(2, 0, -4)] }],
  ]) {
    assert.throws(() => parseRoute(JSON.stringify({ ...valid, branches: badBranches })));
  }
  assert.throws(() => parseRoute(JSON.stringify({ ...valid, version: 1 })), /Invalid route version/);
});

test('shares the 1,000-point limit across main and branch waypoints', () => {
  const route = teeRoute(point(1, 0, 1));
  route.points = Array.from({ length: 999 }, (_, index) => point(index, 0, 0));
  assert.equal(parseRoute(JSON.stringify(route)).branches[0].points.length, 1);

  route.branches[0].points.push(point(1, 0, 2));
  assert.throws(() => parseRoute(JSON.stringify(route)), /Invalid route points/);
});
