const COORD_LIMIT = 100_000;
const POINT_LIMIT = 1_000;
const FITTING_ANGLES = [45, 90];
const FITTING_TOLERANCE = 0.01;
const STORAGE_KEY = 'scalesketch.pipe3d.v1';
const FIT_PADDING = 48;
const DEFAULT_AZIMUTH = Math.PI / 4;
const DEFAULT_ELEVATION = Math.PI / 6;
const ACCENT = '#55d8cb';
const GOLD = '#f7bf62';
const BRANCH_COLOR = '#b9a5fb';
const REVERSAL_COLOR = '#ffaba0';
const PIPE_PALETTES = [
  ['#1d574f', '#398f87', '#a0ede4', '#52bcae', '#235951'],
  ['#433569', '#7660ad', '#dfd5fb', '#a78dde', '#453568'],
];
const LENGTH_FORMAT = new Intl.NumberFormat('th-TH', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const COORD_FORMAT = new Intl.NumberFormat('th-TH', { maximumFractionDigits: 4 });
const formatSegmentLength = (meters) => meters > 0 && meters < 0.01 ? '<0.01' : LENGTH_FORMAT.format(meters);

const clamp = (value, min, max) => Math.max(min, Math.min(max, value));
const difference = (a, b) => [b.x - a.x, b.y - a.y, b.z - a.z];
const length = (vector) => Math.hypot(...vector);
const distance = (a, b) => length(difference(a, b));
const samePoint = (a, b) => distance(a, b) < 1e-9;
const validCoordinate = (value) => Number.isFinite(value) && Math.abs(value) <= COORD_LIMIT;
const validDiameter = (value) => Number.isFinite(value) && value >= 1 && value <= 10_000;
const keyOf = ({ path, index }) => `${path}:${index}`;
const pointName = (path, index) => path ? `B${path}.${index}` : String(index + 1);
const pathName = (path) => path ? `แขนง B${path}` : 'แนวหลัก';

function angleBetween([a, b, c], [x, y, z]) {
  const crossLength = Math.hypot(b * z - c * y, c * x - a * z, a * y - b * x);
  return Math.atan2(crossLength, a * x + b * y + c * z) * 180 / Math.PI;
}

export function measureRoute(points, junctions = new Map()) {
  let total = 0;
  const lengths = [];
  const bends = new Map();
  const reversals = new Set();
  let previousDirection;

  for (let index = 1; index < points.length; index++) {
    const vector = difference(points[index - 1], points[index]);
    const segmentLength = length(vector);
    lengths.push(segmentLength);
    total += segmentLength;
    if (!segmentLength) continue;

    const [x, y, z] = vector.map((component) => component / segmentLength);
    if (previousDirection && !junctions.has(index - 1)) {
      const [a, b, c] = previousDirection;
      const crossLength = Math.hypot(b * z - c * y, c * x - a * z, a * y - b * x);
      const dot = a * x + b * y + c * z;
      if (crossLength > 1e-7) bends.set(index - 1, Math.atan2(crossLength, dot) * 180 / Math.PI);
      else if (dot < 0) reversals.add(index - 1);
    }
    previousDirection = [x, y, z];
  }

  const fittingCounts = { 45: 0, 90: 0 };
  const unclassified = new Set();
  const mismatches = new Set();
  points.forEach(({ fittingAngle }, index) => {
    if (junctions.has(index)) return;
    const angle = bends.get(index);
    if (fittingAngle === undefined) {
      if (angle !== undefined) unclassified.add(index);
    } else if (angle !== undefined && FITTING_ANGLES.includes(fittingAngle) &&
        Math.abs(angle - fittingAngle) <= FITTING_TOLERANCE + 1e-10) {
      fittingCounts[fittingAngle]++;
    } else {
      mismatches.add(index);
    }
  });
  return { total, lengths, bends, bendCount: bends.size, reversals, fittingCounts, unclassified, mismatches };
}

export function measureNetwork(route) {
  const paths = [{ points: route.points, junctions: new Map() }];
  const total = { length: 0, segments: 0, bends: 0, reversals: 0, unclassified: 0, mismatches: 0, tees: 0, invalidTees: 0, fittingCounts: { 45: 0, 90: 0 } };
  for (const branch of route.branches ?? []) {
    const { path, index } = branch.anchor;
    const parent = paths[path];
    const origin = parent.points[index];
    const before = difference(origin, parent.points[index - 1]);
    const after = difference(origin, parent.points[index + 1]);
    const outlet = difference(origin, branch.points[0]);
    const runAngle = angleBetween(before, after);
    const outletAngles = [angleBetween(before, outlet), angleBetween(after, outlet)];
    const valid = 180 - runAngle <= FITTING_TOLERANCE + 1e-10 &&
      outletAngles.every((angle) => Math.abs(angle - 90) <= FITTING_TOLERANCE + 1e-10);
    parent.junctions.set(index, { valid, runAngle, outletAngles, path: paths.length });
    total[valid ? 'tees' : 'invalidTees']++;
    const { x, y, z } = origin;
    paths.push({ anchor: branch.anchor, points: [{ x, y, z }, ...branch.points], junctions: new Map() });
  }

  for (const path of paths) {
    const measured = measureRoute(path.points, path.junctions);
    path.metrics = measured;
    total.length += measured.total;
    total.segments += measured.lengths.length;
    total.bends += measured.bendCount;
    total.reversals += measured.reversals.size;
    total.unclassified += measured.unclassified.size;
    total.mismatches += measured.mismatches.size;
    for (const angle of FITTING_ANGLES) total.fittingCounts[angle] += measured.fittingCounts[angle];
  }
  return { paths, total };
}

export function parseRoute(input) {
  const route = JSON.parse(input);
  if (![1, 2].includes(route?.version) || !validDiameter(route.diameter)) {
    throw new Error('Invalid route');
  }
  let pointCount = 0;
  function parsePoints(values, precedingPoint) {
    if (!Array.isArray(values) || pointCount + values.length > POINT_LIMIT) throw new Error('Invalid route points');
    pointCount += values.length;
    return values.map((point, index) => {
      if (!point || ![point.x, point.y, point.z].every(validCoordinate)) throw new Error('Invalid point');
      const previous = index ? values[index - 1] : precedingPoint;
      if (previous && samePoint(previous, point)) throw new Error('Repeated adjacent point');
      const { x, y, z, fittingAngle } = point;
      if (fittingAngle === undefined) return { x, y, z };
      if (!FITTING_ANGLES.includes(fittingAngle)) throw new Error('Invalid fitting angle');
      return { x, y, z, fittingAngle };
    });
  }

  const points = parsePoints(route.points);
  const result = { version: route.version, diameter: route.diameter, points };
  if (route.version === 1) {
    if (route.branches !== undefined) throw new Error('Invalid route version for branches');
    return result;
  }

  if (!Array.isArray(route.branches) || !route.branches.length || route.branches.length > POINT_LIMIT - pointCount) {
    throw new Error('Invalid branches');
  }
  const paths = [points];
  const anchors = new Set();
  result.branches = route.branches.map((branch) => {
    const { path, index } = branch?.anchor ?? {};
    const parent = Number.isInteger(path) && paths[path];
    const anchor = { path, index };
    const key = keyOf(anchor);
    if (!parent || !Number.isInteger(index) || index <= 0 || index >= parent.length - 1 || anchors.has(key)) {
      throw new Error('Invalid branch anchor');
    }
    const origin = parent[index];
    const branchPoints = parsePoints(branch.points, origin);
    if (!branchPoints.length) throw new Error('Empty branch');
    anchors.add(key);
    paths.push([origin, ...branchPoints]);
    return { anchor, points: branchPoints };
  });
  return result;
}

function extent(points, axis) {
  const values = points.map((point) => point[axis]);
  return values.length ? [Math.min(...values), Math.max(...values)] : [0, 0];
}

function gridStep(target) {
  const power = 10 ** Math.floor(Math.log10(target));
  return [1, 2, 5, 10].find((step) => step * power >= target) * power;
}

function prepareCanvas(canvas) {
  const { width, height } = canvas.getBoundingClientRect();
  if (!width || !height) return null;
  const density = window.devicePixelRatio || 1;
  const pixelsWide = Math.round(width * density);
  const pixelsHigh = Math.round(height * density);
  if (canvas.width !== pixelsWide || canvas.height !== pixelsHigh) {
    canvas.width = pixelsWide;
    canvas.height = pixelsHigh;
  }
  const context = canvas.getContext('2d');
  context.setTransform(pixelsWide / width, 0, 0, pixelsHigh / height, 0, 0);
  context.clearRect(0, 0, width, height);
  context.font = '11px Segoe UI, sans-serif';
  return { context, width, height };
}

function stroke(context, a, b, color, width = 1) {
  context.beginPath();
  context.strokeStyle = color;
  context.lineWidth = width;
  context.moveTo(a.x, a.y);
  context.lineTo(b.x, b.y);
  context.stroke();
}

function circle(context, point, radius, color) {
  context.beginPath();
  context.fillStyle = color;
  context.arc(point.x, point.y, radius, 0, Math.PI * 2);
  context.fill();
}

function label(context, text, x, y, color = '#b4c6d7') {
  context.fillStyle = color;
  context.fillText(text, x, y);
}

function visibleSegmentMidpoint(from, to, width, height) {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  let start = 0;
  let end = 1;
  // Restrict the segment parameter to the interval inside both canvas axes.
  for (const [origin, delta, edge] of [[from.x, dx, width], [from.y, dy, height]]) {
    if (delta === 0) {
      if (origin < 0 || origin > edge) return;
      continue;
    }
    const near = -origin / delta;
    const far = (edge - origin) / delta;
    start = Math.max(start, Math.min(near, far));
    end = Math.min(end, Math.max(near, far));
  }
  if (end < start) return;
  const middle = (start + end) / 2;
  return { x: from.x + dx * middle, y: from.y + dy * middle };
}

function start() {
  const element = (id) => document.getElementById(id);
  const planCanvas = element('plan-canvas');
  const orbitCanvas = element('orbit-canvas');
  const dimensionToggle = element('show-dimensions');
  const dimensionOverflow = element('dimension-overflow');
  const coordinateForm = element('coordinate-form');
  const coordinateInputs = ['point-x', 'point-y', 'point-z'].map(element);
  const diameterInput = element('diameter');
  const fittingInput = element('fitting-angle');
  const fittingMessage = element('fitting-message');
  const pathInput = element('active-path');
  const branchButton = element('start-branch');
  const branchMessage = element('branch-message');
  const updateButton = element('update-point');
  const undoButton = element('undo');
  const redoButton = element('redo');
  const saveStatus = element('save-status');
  const message = element('route-message');
  const table = element('route-table');
  let route = { version: 1, diameter: 100, points: [] };
  const history = [];
  const future = [];
  let network;
  let selected;
  let activePath = 0;
  let pendingBranch;
  let planDrag;
  let orbitDrag;
  let planFrame = { x: 0, y: 0, zoom: 1, spanX: 16, spanY: 16 };
  const orbit = { azimuth: DEFAULT_AZIMUTH, elevation: DEFAULT_ELEVATION, zoom: 1 };

  try {
    const saved = localStorage.getItem(STORAGE_KEY);
    if (saved !== null) route = parseRoute(saved);
    saveStatus.textContent = saved === null ? 'บันทึกอัตโนมัติในเบราว์เซอร์นี้' : 'โหลดแนวท่อจากเบราว์เซอร์นี้แล้ว';
  } catch {
    saveStatus.textContent = 'เปิดแนวท่อที่บันทึกไว้ไม่ได้';
  }

  function announce(text, error = false) {
    message.textContent = text;
    message.toggleAttribute('data-error', error);
  }

  function persist() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(route));
      saveStatus.textContent = 'บันทึกในเบราว์เซอร์นี้แล้ว';
    } catch {
      saveStatus.textContent = 'บันทึกในเบราว์เซอร์นี้ไม่ได้';
    }
  }

  function selectPoint(reference, keepDraft = false) {
    selected = reference;
    const point = reference && network.paths[reference.path].points[reference.index];
    if (point && !keepDraft) coordinateInputs.forEach((input, axis) => { input.value = point[['x', 'y', 'z'][axis]]; });
    updateButton.disabled = !point;
    renderSelectedFitting();
    renderBranchButton();
    for (const row of table.rows) {
      const active = selected && Number(row.dataset.path) === selected.path && Number(row.dataset.index) === selected.index;
      row.toggleAttribute('data-selected', active);
      row.querySelector('button').setAttribute('aria-pressed', String(Boolean(active)));
    }
    draw();
  }

  function renderSelectedFitting() {
    const path = selected && network.paths[selected.path];
    const index = selected?.index;
    const point = path?.points[index];
    const junction = path?.junctions.get(index);
    const angle = path?.metrics.bends.get(index);
    const isBend = angle !== undefined;
    const fittingAngle = point?.fittingAngle;
    fittingInput.disabled = Boolean(junction) || (!isBend && fittingAngle === undefined);
    for (const option of fittingInput.options) {
      option.disabled = option.value !== '' && !isBend;
    }
    fittingInput.value = junction ? '' : fittingAngle ?? '';
    element('fitting-label').textContent = point ? `ข้อต่อที่จุด ${pointName(selected.path, index)}` : 'ข้อต่อที่จุดดัด';

    let detail = 'เลือกจุดดัดในตารางหรือบนผัง';
    if (isBend) detail = `มุมเปลี่ยนทิศ 3D ${COORD_FORMAT.format(angle)}°`;
    else if (point) detail = path.metrics.reversals.has(index) ? 'กลับทิศ 180°' : 'ไม่มีมุมดัด';
    if (junction) {
      const outletAngles = junction.outletAngles.map((angle) => `${COORD_FORMAT.format(angle)}°`).join(' / ');
      detail = `${junction.valid ? 'สามทาง 90°' : 'ตรวจมุมสามทาง'} · แนวผ่าน ${COORD_FORMAT.format(junction.runAngle)}° · แขนง ${outletAngles}`;
    }

    const mismatch = path?.metrics.mismatches.has(index);
    fittingMessage.textContent = mismatch ? `${detail} · ข้อต่อไม่ตรงมุม` : detail;
    fittingMessage.toggleAttribute('data-error', Boolean(mismatch || (junction && !junction.valid)));
  }

  function renderPathInput() {
    const options = network.paths.map((path, index) => {
      const label = path.anchor ? `${pathName(index)} จากจุด ${pointName(path.anchor.path, path.anchor.index)}` : pathName(index);
      return new Option(label, index);
    });
    if (pendingBranch) options.push(new Option('แขนงใหม่', -1));
    pathInput.replaceChildren(...options);
    pathInput.value = pendingBranch ? -1 : activePath;
    element('cancel-branch').hidden = !pendingBranch;
  }

  function renderBranchButton() {
    const path = selected && network.paths[selected.path];
    const index = selected?.index;
    const junction = path?.junctions.get(index);
    const interior = path && index > 0 && index < path.points.length - 1;
    branchButton.disabled = Boolean(pendingBranch) || !interior || Boolean(junction);
    if (pendingBranch) {
      branchMessage.textContent = `เริ่มจากจุด ${pointName(pendingBranch.path, pendingBranch.index)} · วางจุดแรกของแขนง`;
    } else if (junction) {
      branchMessage.textContent = `จุด ${pointName(selected.path, index)} เชื่อมกับ${pathName(junction.path)}`;
    } else {
      branchMessage.textContent = 'เลือกจุดระหว่างท่อสองช่วงเพื่อเริ่มแขนง';
    }
  }

  function renderMaterials() {
    const { total } = network;
    element('material-length').textContent = LENGTH_FORMAT.format(total.length);
    element('material-diameter').textContent = COORD_FORMAT.format(route.diameter);
    for (const angle of FITTING_ANGLES) element(`material-${angle}`).textContent = total.fittingCounts[angle];
    element('material-unclassified').textContent = total.unclassified;
    element('material-mismatches').textContent = total.mismatches;
    element('material-reversals').textContent = total.reversals;
    element('material-tees').textContent = total.tees;
    element('material-invalid-tees').textContent = total.invalidTees;
  }

  function renderRoute(keepDraft = false) {
    network = measureNetwork(route);
    const { paths, total } = network;
    element('total-length').textContent = LENGTH_FORMAT.format(total.length);
    element('bend-count').textContent = total.bends;
    element('reversal-count').hidden = !total.reversals;
    element('reversal-count').textContent = `กลับทิศ 180° ${total.reversals} จุด`;
    element('reversal-legend').hidden = !total.reversals;
    element('branch-legend').hidden = paths.length === 1;
    element('segment-count').textContent = total.segments;
    element('empty').hidden = route.points.length > 0;
    undoButton.disabled = !history.length;
    redoButton.disabled = !future.length;
    diameterInput.value = route.diameter;
    renderMaterials();
    renderPathInput();

    const diameter = COORD_FORMAT.format(route.diameter);
    table.replaceChildren(...paths.flatMap(({ points, anchor, metrics, junctions }, path) => points.flatMap((point, index) => {
      if (anchor && !index) return [];
      const row = document.createElement('tr');
      row.dataset.path = path;
      row.dataset.index = index;
      const pointButton = document.createElement('button');
      pointButton.type = 'button';
      pointButton.className = 'point-button';
      const name = pointName(path, index);
      pointButton.textContent = name;
      const angle = metrics.bends.get(index);
      const junction = junctions.get(index);
      let description = `เลือกจุด ${name}`;
      if (angle !== undefined) description += ` เปลี่ยนทิศ ${COORD_FORMAT.format(angle)} องศา`;
      if (metrics.reversals.has(index)) description += ' กลับทิศ 180 องศา';
      if (junction) description += junction.valid ? ' สามทาง 90 องศา' : ' ตรวจมุมสามทาง';
      pointButton.title = description;
      pointButton.setAttribute('aria-label', description);
      pointButton.classList.toggle('bend-number', angle !== undefined);
      pointButton.classList.toggle('reversal-number', metrics.reversals.has(index));
      pointButton.classList.toggle('branch-number', Boolean((path && angle === undefined && !metrics.reversals.has(index)) || junction));
      pointButton.addEventListener('click', () => {
        selectPoint({ path, index });
        announce(`เลือกจุด ${name} แล้ว`);
      });
      row.insertCell().append(pointButton);
      for (const value of [point.x, point.y, point.z]) row.insertCell().textContent = COORD_FORMAT.format(value);
      row.insertCell().textContent = index ? formatSegmentLength(metrics.lengths[index - 1]) : '–';
      row.insertCell().textContent = index ? diameter : '–';
      const angleCell = row.insertCell();
      angleCell.textContent = angle !== undefined ? `${COORD_FORMAT.format(angle)}°` : metrics.reversals.has(index) ? '180°' : '–';
      if (junction) angleCell.textContent = 'สามทาง';
      if (metrics.mismatches.has(index) || (junction && !junction.valid)) {
        const marker = document.createElement('span');
        marker.className = 'mismatch-marker';
        marker.textContent = ' ⚠';
        marker.title = junction ? 'ตรวจมุมสามทาง' : 'ข้อต่อไม่ตรงมุม';
        marker.setAttribute('aria-label', marker.title);
        angleCell.append(marker);
      }
      return row;
    })));
    selectPoint(selected, keepDraft);
  }

  function commit(next, reference = selected, keepDraft = false, path = activePath) {
    history.push({ route, selected, activePath });
    if (history.length > 50) history.shift();
    future.length = 0;
    route = next;
    selected = reference;
    activePath = path;
    persist();
    planDrag = undefined;
    renderRoute(keepDraft);
  }

  function markerColor(path, index) {
    const { metrics, junctions } = network.paths[path];
    const junction = junctions.get(index);
    if (junction) return junction.valid ? BRANCH_COLOR : REVERSAL_COLOR;
    if (pendingBranch?.path === path && pendingBranch.index === index) return BRANCH_COLOR;
    if (metrics.bends.has(index)) return GOLD;
    if (metrics.reversals.has(index)) return REVERSAL_COLOR;
    return path ? BRANCH_COLOR : ACCENT;
  }

  function ensurePointInView(point) {
    const bounds = planCanvas.getBoundingClientRect();
    if (!bounds.width || !bounds.height) return;
    const view = planProjection(bounds.width, bounds.height);
    const position = view.project(point);
    if (position.x < 12 || position.x > bounds.width - 12 || position.y < 12 || position.y > bounds.height - 12) fitPlan();
  }

  function withUpdatedPoint(path, index, point) {
    if (!path) {
      const points = route.points.slice();
      points[index] = point;
      return { ...route, points };
    }
    const branches = route.branches.slice();
    const branch = branches[path - 1];
    const points = branch.points.slice();
    points[index - 1] = point;
    branches[path - 1] = { ...branch, points };
    return { ...route, branches };
  }

  function savePoint(point, reference) {
    if (![point.x, point.y, point.z].every(validCoordinate)) {
      announce('กรอกพิกัด X, Y และ Z ระหว่าง −100,000 ถึง 100,000 เมตร', true);
      return;
    }
    const newBranch = !reference && pendingBranch;
    const path = reference?.path ?? (newBranch ? network.paths.length : activePath);
    const line = network.paths[path];
    const index = reference?.index ?? (newBranch ? 1 : line.points.length);
    const existing = line?.points[index];
    const count = network.total.segments + Number(route.points.length > 0);
    if (!existing && count >= POINT_LIMIT) {
      announce('แนวท่อมีจุดครบ 1,000 จุดแล้ว', true);
      return;
    }
    const before = newBranch ? network.paths[newBranch.path].points[newBranch.index] : line.points[index - 1];
    const after = line?.points[index + 1];
    const junction = line?.junctions.get(index);
    const outlet = junction && network.paths[junction.path].points[1];
    if ([before, after, outlet].some((neighbor) => neighbor && samePoint(neighbor, point))) {
      announce('พิกัดซ้ำกับจุดติดกัน กรุณาระบุพิกัดหรือระดับ Z ใหม่', true);
      return;
    }
    if (existing && samePoint(existing, point)) return;
    const next = newBranch
      ? { ...route, version: 2, branches: [...(route.branches ?? []), { anchor: newBranch, points: [point] }] }
      : withUpdatedPoint(path, index, { ...existing, ...point });
    if (newBranch) pendingBranch = undefined;
    commit(next, { path, index }, false, reference ? activePath : path);
    ensurePointInView(point);
    announce(`${existing ? 'แก้ไข' : 'เพิ่ม'}จุด ${pointName(path, index)} แล้ว`);
  }

  function pointFromForm() {
    const [x, y, z] = coordinateInputs.map((input) => input.valueAsNumber);
    return { x, y, z };
  }

  function fitPlan() {
    const points = network.paths.flatMap(({ points }) => points);
    const [minX, maxX] = extent(points, 'x');
    const [minY, maxY] = extent(points, 'y');
    planFrame = { x: (minX + maxX) / 2, y: (minY + maxY) / 2, zoom: 1, spanX: Math.max(8, maxX - minX), spanY: Math.max(8, maxY - minY) };
    if (!route.points.length) planFrame.spanX = planFrame.spanY = 16;
    drawPlan();
  }

  function planProjection(width, height) {
    const scale = planFrame.zoom * Math.min(Math.max(30, width - FIT_PADDING * 2) / planFrame.spanX, Math.max(30, height - FIT_PADDING * 2) / planFrame.spanY);
    return {
      project: ({ x, y }) => ({ x: width / 2 + (x - planFrame.x) * scale, y: height / 2 - (y - planFrame.y) * scale }),
      unproject: ({ x, y }) => ({ x: planFrame.x + (x - width / 2) / scale, y: planFrame.y - (y - height / 2) / scale }),
      step: gridStep(23 / scale),
    };
  }

  function drawnPaths() {
    const dragged = planDrag?.moved && planDrag.reference;
    return network.paths.map(({ anchor, points }, path) => {
      if (!dragged) return points;
      const direct = dragged.path === path;
      const attached = anchor?.path === dragged.path && anchor.index === dragged.index;
      if (!direct && !attached) return points;
      const preview = points.slice();
      preview[direct ? dragged.index : 0] = planDrag.point;
      return preview;
    });
  }

  function drawMarkers(context, markers, isPlan = false) {
    for (const { point, path, index } of markers) {
      const color = markerColor(path, index);
      const junction = network.paths[path].junctions.get(index);
      const text = `${pointName(path, index)}${junction ? ' · T' : ''}`;
      const labelX = point.x + 10;
      const labelY = point.y - 8;
      if (selected?.path === path && selected.index === index) circle(context, point, isPlan ? 10 : 8, '#d9f6f3');
      circle(context, point, isPlan ? 7 : 5.5, isPlan ? '#091724' : '#112a39');
      circle(context, point, junction ? 5.5 : isPlan ? 4.5 : 3.5, color);
      if (isPlan) {
        context.fillStyle = '#091724';
        context.fillRect(labelX - 2, labelY - 11, context.measureText(text).width + 4, 14);
      }
      label(context, text, labelX, labelY, isPlan || junction ? color : undefined);
    }
  }

  function markersOf(paths) {
    return paths.flatMap((points, path) => points.flatMap((point, index) =>
      path && !index ? [] : [{ point, path, index }]));
  }

  function drawPlan() {
    const surface = prepareCanvas(planCanvas);
    if (!surface) return;
    const { context, width, height } = surface;
    const { project, unproject, step } = planProjection(width, height);
    const min = unproject({ x: 0, y: height });
    const max = unproject({ x: width, y: 0 });
    const maxX = Math.floor(max.x / step);
    const maxY = Math.floor(max.y / step);
    element('plan-grid').textContent = `กริด ${COORD_FORMAT.format(step)} ม. · วางจุดตามกริด`;

    for (let index = Math.ceil(min.x / step); index <= maxX; index++) {
      const x = project({ x: index * step, y: 0 }).x;
      stroke(context, { x, y: 0 }, { x, y: height }, index ? '#172d3e' : '#406173');
      if (index && index % 2 === 0 && x < width - 31) label(context, COORD_FORMAT.format(index * step), x + 4, height - 8, '#839eb1');
    }
    for (let index = Math.ceil(min.y / step); index <= maxY; index++) {
      const y = project({ x: 0, y: index * step }).y;
      stroke(context, { x: 0, y }, { x: width, y }, index ? '#172d3e' : '#406173');
      if (index && index % 2 === 0 && y > 15) label(context, COORD_FORMAT.format(index * step), 6, y - 4, '#839eb1');
    }

    const origin = project({ x: 0, y: 0 });
    if (origin.y >= 12 && origin.y < height) label(context, 'X', width - 17, origin.y - 7);
    if (origin.x >= 0 && origin.x < width - 14) label(context, 'Y', origin.x + 7, 17);
    if (origin.x >= 0 && origin.x < width && origin.y >= 0 && origin.y < height) circle(context, origin, 2, '#819bab');

    const paths = drawnPaths().map((points) => points.map(project));
    paths.forEach((points, path) => {
      const color = path ? BRANCH_COLOR : ACCENT;
      for (let index = 1; index < points.length; index++) stroke(context, points[index - 1], points[index], color, path === activePath ? 3 : 2);
    });
    const markers = markersOf(paths);
    if (selected) {
      const selectedIndex = markers.findIndex(({ path, index }) => path === selected.path && index === selected.index);
      if (selectedIndex >= 0) markers.push(...markers.splice(selectedIndex, 1));
    }
    drawMarkers(context, markers, true);
    if (planDrag?.moved && !planDrag.reference) {
      const preview = project(planDrag.point);
      const start = pendingBranch ? paths[pendingBranch.path][pendingBranch.index] : paths[activePath].at(-1);
      const color = pendingBranch || activePath ? BRANCH_COLOR : ACCENT;
      if (start) {
        context.setLineDash([4, 4]);
        stroke(context, start, preview, color, 2);
        context.setLineDash([]);
      }
      circle(context, preview, 5, color);
    }
  }

  function orbitProjection(points, width, height) {
    const [minX, maxX] = extent(points, 'x');
    const [minY, maxY] = extent(points, 'y');
    const [minZ, maxZ] = extent(points, 'z');
    const floor = Math.min(0, minZ);
    const margin = Math.max(2, Math.max(maxX - minX, maxY - minY, maxZ - floor) * 0.1);
    const frame = { left: minX - margin, right: maxX + margin, bottom: minY - margin, top: maxY + margin, floor };
    const cosAz = Math.cos(orbit.azimuth);
    const sinAz = Math.sin(orbit.azimuth);
    const cosEl = Math.cos(orbit.elevation);
    const sinEl = Math.sin(orbit.elevation);

    function rotate({ x, y, z }) {
      const away = x * sinAz + y * cosAz;
      return { x: x * cosAz - y * sinAz, y: -away * sinEl - z * cosEl, depth: away * cosEl - z * sinEl };
    }

    const corners = [frame.left, frame.right].flatMap((x) => [frame.bottom, frame.top].flatMap((y) => [floor, Math.max(maxZ, 0)].map((z) => rotate({ x, y, z }))));
    const [left, right] = extent(corners, 'x');
    const [top, bottom] = extent(corners, 'y');
    const scale = orbit.zoom * Math.min(Math.max(30, width - FIT_PADDING) / (right - left), Math.max(30, height - FIT_PADDING) / (bottom - top));
    return {
      frame,
      scale,
      project(point) {
        const rotated = rotate(point);
        return { x: width / 2 + (rotated.x - (left + right) / 2) * scale, y: height / 2 + (rotated.y - (top + bottom) / 2) * scale, depth: rotated.depth };
      },
    };
  }

  function drawPipe(context, a, b, diameter, palette) {
    const projectedLength = Math.hypot(b.x - a.x, b.y - a.y);
    if (projectedLength < 1e-3) {
      circle(context, a, diameter / 2, palette[1]);
      return;
    }
    const normalX = (a.y - b.y) / projectedLength * diameter / 2;
    const normalY = (b.x - a.x) / projectedLength * diameter / 2;
    const gradient = context.createLinearGradient(a.x - normalX, a.y - normalY, a.x + normalX, a.y + normalY);
    [0, 0.27, 0.48, 0.65, 1].forEach((offset, index) => gradient.addColorStop(offset, palette[index]));
    context.lineCap = 'round';
    stroke(context, a, b, '#0b302d', diameter + 2);
    stroke(context, a, b, gradient, diameter);
    context.lineCap = 'butt';
  }

  function drawDimensions({ context, width, height }, paths, segments, markers, visualDiameter) {
    const occupied = [{ left: 5, top: height - 58, right: 67, bottom: height }];
    for (const { point: { x, y }, path, index } of markers) {
      const name = pointName(path, index);
      const text = network.paths[path].junctions.has(index) ? `${name} · T` : name;
      occupied.push({ left: x - 11, top: y - 21, right: x + 13 + context.measureText(text).width, bottom: y + 11 });
    }
    const diameter = COORD_FORMAT.format(route.diameter);
    const badgeHeight = 24;
    const margin = 6;
    let shown = 0;
    context.save();
    context.font = '600 12px Segoe UI, Leelawadee UI, sans-serif';
    context.textAlign = 'center';
    context.textBaseline = 'middle';
    // Start with segments nearest the viewer when projected spans compete for space.
    for (let segment = segments.length - 1; segment >= 0; segment--) {
      const { from, to, path, index } = segments[segment];
      const midpoint = visibleSegmentMidpoint(from, to, width, height);
      if (!midpoint) continue;
      const meters = distance(paths[path][index], paths[path][index + 1]);
      const text = `${formatSegmentLength(meters)} ม. · OD ${diameter} มม.`;
      const badgeWidth = Math.ceil(context.measureText(text).width) + 16;
      if (badgeWidth + 2 * margin > width || badgeHeight + 2 * margin > height) continue;

      const dx = to.x - from.x;
      const dy = to.y - from.y;
      const projectedLength = Math.hypot(dx, dy);
      const nx = projectedLength < 2 ? 0 : -dy / projectedLength;
      const ny = projectedLength < 2 ? -1 : dx / projectedLength;
      const offset = visualDiameter / 2 + 8 + (Math.abs(nx) * badgeWidth + Math.abs(ny) * badgeHeight) / 2;
      const outer = offset + 30;
      const offsets = [[offset, 0], [-offset, 0], [outer, 0], [-outer, 0],
        [offset, 30], [-offset, 30], [offset, -30], [-offset, -30],
        [outer, 30], [-outer, 30], [outer, -30], [-outer, -30],
        [offset, 60], [-offset, 60], [offset, -60], [-offset, -60]];
      for (const [normal, tangent] of offsets) {
        const left = clamp(midpoint.x + nx * normal - ny * tangent - badgeWidth / 2, margin, width - margin - badgeWidth);
        const top = clamp(midpoint.y + ny * normal + nx * tangent - badgeHeight / 2, margin, height - margin - badgeHeight);
        const right = left + badgeWidth;
        const bottom = top + badgeHeight;
        if (occupied.some((box) => left < box.right + 3 && right > box.left - 3 &&
          top < box.bottom + 3 && bottom > box.top - 3)) continue;

        const color = path ? BRANCH_COLOR : ACCENT;
        const badgeEdge = { x: clamp(midpoint.x, left, right), y: clamp(midpoint.y, top, bottom) };
        stroke(context, midpoint, badgeEdge, color);
        circle(context, midpoint, 2, color);
        context.beginPath();
        context.roundRect(left, top, badgeWidth, badgeHeight, 5);
        context.fillStyle = '#102231';
        context.fill();
        context.strokeStyle = color;
        context.stroke();
        label(context, text, left + badgeWidth / 2, top + badgeHeight / 2, '#e6eef6');
        occupied.push({ left, top, right, bottom });
        shown++;
        break;
      }
    }
    context.restore();
    return shown;
  }

  function drawOrbit() {
    const surface = prepareCanvas(orbitCanvas);
    if (!surface) return;
    const { context, width, height } = surface;
    const paths = drawnPaths();
    const { frame, scale, project } = orbitProjection(paths.flat(), width, height);
    const { left, right, bottom, top, floor } = frame;
    const grid = gridStep(Math.max((right - left) / 12, (top - bottom) / 12, 18 / scale));
    const ground = (x, y) => project({ x, y, z: floor });
    const mesh = [ground(left, bottom), ground(right, bottom), ground(right, top), ground(left, top)];
    context.beginPath();
    context.moveTo(mesh[0].x, mesh[0].y);
    for (const point of mesh.slice(1)) context.lineTo(point.x, point.y);
    context.closePath();
    context.fillStyle = '#0b1d2a';
    context.fill();
    context.strokeStyle = '#294255';
    context.stroke();

    for (let index = Math.ceil(left / grid); index <= Math.floor(right / grid); index++) stroke(context, ground(index * grid, bottom), ground(index * grid, top), '#20384a');
    for (let index = Math.ceil(bottom / grid); index <= Math.floor(top / grid); index++) stroke(context, ground(left, index * grid), ground(right, index * grid), '#20384a');

    const positions = paths.map((points) => points.map(project));
    context.setLineDash([3, 4]);
    paths.forEach((points, path) => {
      const feet = points.map((point) => ground(point.x, point.y));
      for (let index = path ? 1 : 0; index < feet.length; index++) stroke(context, feet[index], positions[path][index], '#476279');
      for (let index = 1; index < feet.length; index++) stroke(context, feet[index - 1], feet[index], '#37566a', 2);
    });
    context.setLineDash([]);

    const visualDiameter = Math.max(5, route.diameter / 1_000 * scale);
    const segments = positions.flatMap((points, path) =>
      points.slice(1).map((to, index) => ({ from: points[index], to, path, index })));
    segments.sort((a, b) => b.from.depth + b.to.depth - a.from.depth - a.to.depth);
    for (const { from, to, path } of segments) drawPipe(context, from, to, visualDiameter, PIPE_PALETTES[Number(path > 0)]);

    const markers = markersOf(positions);
    markers.sort((a, b) => b.point.depth - a.point.depth);
    drawMarkers(context, markers);
    const hiddenDimensions = dimensionToggle.checked && segments.length
      ? segments.length - drawDimensions(surface, paths, segments, markers, visualDiameter)
      : 0;
    dimensionOverflow.hidden = !hiddenDimensions;
    if (hiddenDimensions) dimensionOverflow.textContent = `ดูขนาดอีก ${hiddenDimensions} ช่วงในตาราง`;

    const origin = { x: 35, y: height - 30 };
    const rotatedOrigin = project({ x: 0, y: 0, z: 0 });
    const axisLength = 22 / scale;
    const axes = [
      { text: 'X', color: '#e18e86', end: { x: axisLength, y: 0, z: 0 } },
      { text: 'Y', color: '#80d4a5', end: { x: 0, y: axisLength, z: 0 } },
      { text: 'Z', color: '#8ebcf5', end: { x: 0, y: 0, z: axisLength } },
    ];
    for (const { text, color, end } of axes) {
      const position = project(end);
      const tip = { x: origin.x + position.x - rotatedOrigin.x, y: origin.y + position.y - rotatedOrigin.y };
      stroke(context, origin, tip, color, 2);
      label(context, text, tip.x + 3, tip.y - 3, color);
    }
  }

  function draw() {
    drawPlan();
    drawOrbit();
  }

  function planPointer(event) {
    const bounds = planCanvas.getBoundingClientRect();
    const position = { x: event.clientX - bounds.left, y: event.clientY - bounds.top };
    const view = planProjection(bounds.width, bounds.height);
    const world = view.unproject(position);
    const snap = (value) => Math.round(Math.round(value / view.step) * view.step * 1e6) / 1e6;
    return { view, position, x: snap(world.x), y: snap(world.y) };
  }

  function findPoint({ view, position }) {
    function withinTarget(point) {
      const pixel = view.project(point);
      return Math.hypot(pixel.x - position.x, pixel.y - position.y) <= 10;
    }
    if (selected && withinTarget(network.paths[selected.path].points[selected.index])) return selected;
    for (let path = network.paths.length - 1; path >= 0; path--) {
      const index = network.paths[path].points.findLastIndex((point, index) => (!path || index > 0) && withinTarget(point));
      if (index >= 0) return { path, index };
    }
  }

  planCanvas.addEventListener('pointerdown', (event) => {
    if (event.button !== 0 || planDrag) return;
    const pointer = planPointer(event);
    const reference = findPoint(pointer);
    if (reference) selectPoint(reference);
    planDrag = { pointerId: event.pointerId, reference, start: pointer.position, moved: false };
    planCanvas.setPointerCapture(event.pointerId);
  });
  planCanvas.addEventListener('pointermove', (event) => {
    const pointer = planPointer(event);
    element('plan-position').textContent = `X ${COORD_FORMAT.format(pointer.x)}  Y ${COORD_FORMAT.format(pointer.y)}`;
    if (!planDrag) {
      planCanvas.toggleAttribute('data-point', Boolean(findPoint(pointer)));
      return;
    }
    if (planDrag.pointerId !== event.pointerId) return;
    planDrag.moved ||= Math.hypot(pointer.position.x - planDrag.start.x, pointer.position.y - planDrag.start.y) >= 3;
    if (!planDrag.moved) return;
    const reference = planDrag.reference;
    const point = reference && network.paths[reference.path].points[reference.index];
    planDrag.point = { x: pointer.x, y: pointer.y, z: point ? point.z : coordinateInputs[2].valueAsNumber };
    draw();
  });
  planCanvas.addEventListener('pointerup', (event) => {
    if (event.pointerId !== planDrag?.pointerId) return;
    const { reference, moved } = planDrag;
    planDrag = undefined;
    const { x, y } = planPointer(event);
    if (!reference) savePoint({ x, y, z: coordinateInputs[2].valueAsNumber });
    else if (moved) savePoint({ x, y, z: network.paths[reference.path].points[reference.index].z }, reference);
    else announce(`เลือกจุด ${pointName(reference.path, reference.index)} แล้ว`);
    draw();
  });
  planCanvas.addEventListener('lostpointercapture', () => {
    planDrag = undefined;
    draw();
  });
  planCanvas.addEventListener('pointerleave', () => { element('plan-position').textContent = ''; });

  function turn(azimuth, elevation) {
    orbit.azimuth = (orbit.azimuth + azimuth) % (Math.PI * 2);
    orbit.elevation = clamp(orbit.elevation + elevation, 0.08, 1.48);
    drawOrbit();
  }

  orbitCanvas.addEventListener('pointerdown', (event) => {
    if (event.button !== 0 || orbitDrag) return;
    orbitDrag = { pointerId: event.pointerId, x: event.clientX, y: event.clientY };
    orbitCanvas.setPointerCapture(event.pointerId);
  });
  orbitCanvas.addEventListener('pointermove', (event) => {
    if (event.pointerId !== orbitDrag?.pointerId) return;
    const { x, y } = orbitDrag;
    orbitDrag.x = event.clientX;
    orbitDrag.y = event.clientY;
    turn((event.clientX - x) * 0.01, (event.clientY - y) * 0.009);
  });
  orbitCanvas.addEventListener('lostpointercapture', () => { orbitDrag = undefined; });
  orbitCanvas.addEventListener('keydown', (event) => {
    const angles = { ArrowLeft: [-0.13, 0], ArrowRight: [0.13, 0], ArrowUp: [0, -0.13], ArrowDown: [0, 0.13] }[event.key];
    if (!angles) return;
    event.preventDefault();
    turn(...angles);
  });

  function zoom(view, multiplier, redraw) {
    view.zoom = clamp(view.zoom * multiplier, 0.25, 8);
    redraw();
  }

  for (const [prefix, redraw] of [['plan', drawPlan], ['orbit', drawOrbit]]) {
    const currentView = () => prefix === 'plan' ? planFrame : orbit;
    element(`${prefix}-zoom-out`).addEventListener('click', () => zoom(currentView(), 0.8, redraw));
    element(`${prefix}-zoom-in`).addEventListener('click', () => zoom(currentView(), 1.25, redraw));
  }
  element('plan-fit').addEventListener('click', fitPlan);
  dimensionToggle.addEventListener('change', drawOrbit);
  element('orbit-reset').addEventListener('click', () => {
    Object.assign(orbit, { azimuth: DEFAULT_AZIMUTH, elevation: DEFAULT_ELEVATION, zoom: 1 });
    drawOrbit();
  });

  coordinateForm.addEventListener('submit', (event) => {
    event.preventDefault();
    savePoint(pointFromForm());
  });
  updateButton.addEventListener('click', () => {
    if (selected && coordinateForm.reportValidity()) savePoint(pointFromForm(), selected);
  });
  branchButton.addEventListener('click', () => {
    if (branchButton.disabled) return;
    pendingBranch = selected;
    renderPathInput();
    renderBranchButton();
    draw();
    announce('วางจุดบนผังหรือกรอก X, Y, Z เพื่อเริ่มแขนง');
  });
  element('cancel-branch').addEventListener('click', () => {
    pendingBranch = undefined;
    renderPathInput();
    renderBranchButton();
    draw();
    announce('ยกเลิกแขนงใหม่แล้ว');
  });
  pathInput.addEventListener('change', () => {
    const path = Number(pathInput.value);
    if (!network.paths[path]) return;
    pendingBranch = undefined;
    activePath = path;
    const index = network.paths[path].points.length - 1;
    renderPathInput();
    selectPoint(index >= 0 ? { path, index } : null);
    announce(`กำลังเพิ่มจุดใน${pathName(path)}`);
  });
  diameterInput.addEventListener('change', () => {
    const diameter = diameterInput.valueAsNumber;
    if (!validDiameter(diameter)) {
      diameterInput.value = route.diameter;
      announce('เส้นผ่านศูนย์กลางต้องอยู่ระหว่าง 1 ถึง 10,000 มม.', true);
      return;
    }
    if (diameter === route.diameter) return;
    commit({ ...route, diameter }, selected, true);
    announce('อัปเดตเส้นผ่านศูนย์กลางแล้ว');
  });
  fittingInput.addEventListener('change', () => {
    if (fittingInput.disabled) return;
    const { path, index } = selected;
    const { x, y, z, fittingAngle: previousAngle } = network.paths[path].points[index];
    const fittingAngle = Number(fittingInput.value) || undefined;
    if (fittingAngle === previousAngle) return;

    const point = { x, y, z };
    if (fittingAngle !== undefined) point.fittingAngle = fittingAngle;
    commit(withUpdatedPoint(path, index, point), selected, true);
  });

  function restoreHistory(source, destination, messageText) {
    const previous = source.pop();
    if (!previous) return;
    destination.push({ route, selected, activePath });
    if (destination.length > 50) destination.shift();
    planDrag = undefined;
    pendingBranch = undefined;
    ({ route, selected, activePath } = previous);
    persist();
    renderRoute();
    fitPlan();
    announce(messageText);
  }
  undoButton.addEventListener('click', () => restoreHistory(history, future, 'ย้อนกลับการเปลี่ยนแปลงล่าสุดแล้ว'));
  redoButton.addEventListener('click', () => restoreHistory(future, history, 'ทำซ้ำการเปลี่ยนแปลงแล้ว'));

  document.addEventListener('keydown', (event) => {
    if (event.altKey || event.shiftKey || event.isComposing || event.repeat || event.defaultPrevented) return;
    const target = event.target;
    if (target instanceof Element && (target.closest('input, textarea, select') || target.isContentEditable)) return;
    const backspace = event.key === 'Backspace' && !event.ctrlKey && !event.metaKey;
    const shortcut = event.ctrlKey && !event.metaKey ? event.key.toLowerCase() : '';
    if (!backspace && shortcut !== 'z' && shortcut !== 'y') return;
    event.preventDefault();
    if (backspace || shortcut === 'z') undoButton.click();
    else redoButton.click();
  });

  const routeFile = element('route-file');
  let importSequence = 0;
  element('open-route').addEventListener('click', () => routeFile.click());
  routeFile.addEventListener('change', async () => {
    const [file] = routeFile.files;
    routeFile.value = '';
    if (!file) return;
    const sequence = ++importSequence;
    let next;
    try {
      if (file.size > 256 * 1024) throw new Error('File too large');
      next = parseRoute(await file.text());
    } catch {
      if (sequence === importSequence) announce('เปิดไฟล์ไม่ได้ กรุณาเลือกไฟล์ JSON แนวท่อจาก ScaleSketch', true);
      return;
    }
    if (sequence !== importSequence) return;
    pendingBranch = undefined;
    const index = next.points.length - 1;
    commit(next, index >= 0 ? { path: 0, index } : null, false, 0);
    fitPlan();
    announce('เปิดแนวท่อแล้ว กด “ย้อนกลับ” เพื่อกลับไปยังแนวท่อก่อนหน้า');
  });
  element('save-route').addEventListener('click', () => {
    const file = new Blob([JSON.stringify(route, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(file);
    const download = document.createElement('a');
    download.href = url;
    download.download = 'scalesketch-pipe-route.json';
    download.click();
    setTimeout(() => URL.revokeObjectURL(url), 1_000);
  });

  renderRoute();
  fitPlan();
  const observer = new ResizeObserver(draw);
  observer.observe(planCanvas);
  observer.observe(orbitCanvas);
}

if (typeof document !== 'undefined') start();
