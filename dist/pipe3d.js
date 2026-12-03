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
const REVERSAL_COLOR = '#ffaba0';
const LENGTH_FORMAT = new Intl.NumberFormat('th-TH', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const COORD_FORMAT = new Intl.NumberFormat('th-TH', { maximumFractionDigits: 4 });

const clamp = (value, min, max) => Math.max(min, Math.min(max, value));
const difference = (a, b) => [b.x - a.x, b.y - a.y, b.z - a.z];
const length = (vector) => Math.hypot(...vector);
const distance = (a, b) => length(difference(a, b));
const samePoint = (a, b) => distance(a, b) < 1e-9;
const validCoordinate = (value) => Number.isFinite(value) && Math.abs(value) <= COORD_LIMIT;
const validDiameter = (value) => Number.isFinite(value) && value >= 1 && value <= 10_000;

export function measureRoute(points) {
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
    if (previousDirection) {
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

export function parseRoute(input) {
  const route = JSON.parse(input);
  if (route?.version !== 1 || !validDiameter(route.diameter) || !Array.isArray(route.points) || route.points.length > POINT_LIMIT) {
    throw new Error('Invalid route');
  }
  const points = route.points.map((point, index) => {
    if (!point || ![point.x, point.y, point.z].every(validCoordinate)) throw new Error('Invalid point');
    if (index && samePoint(route.points[index - 1], point)) throw new Error('Repeated adjacent point');
    const { x, y, z, fittingAngle } = point;
    if (fittingAngle === undefined) return { x, y, z };
    if (!FITTING_ANGLES.includes(fittingAngle)) throw new Error('Invalid fitting angle');
    return { x, y, z, fittingAngle };
  });
  return { version: 1, diameter: route.diameter, points };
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

function start() {
  const element = (id) => document.getElementById(id);
  const planCanvas = element('plan-canvas');
  const orbitCanvas = element('orbit-canvas');
  const coordinateForm = element('coordinate-form');
  const coordinateInputs = ['point-x', 'point-y', 'point-z'].map(element);
  const diameterInput = element('diameter');
  const fittingInput = element('fitting-angle');
  const fittingMessage = element('fitting-message');
  const updateButton = element('update-point');
  const undoButton = element('undo');
  const saveStatus = element('save-status');
  const message = element('route-message');
  const table = element('route-table');
  let route = { version: 1, diameter: 100, points: [] };
  const history = [];
  let metrics;
  let selected = -1;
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

  function selectPoint(index, keepDraft = false) {
    selected = index;
    const point = route.points[index];
    if (point && !keepDraft) coordinateInputs.forEach((input, axis) => { input.value = point[['x', 'y', 'z'][axis]]; });
    updateButton.disabled = !point;
    renderSelectedFitting();
    for (const row of table.rows) {
      const active = Number(row.dataset.index) === selected;
      row.toggleAttribute('data-selected', active);
      row.querySelector('button').setAttribute('aria-pressed', String(active));
    }
    draw();
  }

  function renderSelectedFitting() {
    const point = route.points[selected];
    const angle = metrics.bends.get(selected);
    const isBend = angle !== undefined;
    const fittingAngle = point?.fittingAngle;
    fittingInput.disabled = !isBend && fittingAngle === undefined;
    for (const option of fittingInput.options) {
      option.disabled = option.value !== '' && !isBend;
    }
    fittingInput.value = fittingAngle ?? '';
    element('fitting-label').textContent = point ? `ข้อต่อที่จุด ${selected + 1}` : 'ข้อต่อที่จุดดัด';

    let detail = 'เลือกจุดดัดในตารางหรือบนผัง';
    if (isBend) detail = `มุมเปลี่ยนทิศ 3D ${COORD_FORMAT.format(angle)}°`;
    else if (point) detail = metrics.reversals.has(selected) ? 'กลับทิศ 180°' : 'ไม่มีมุมดัด';

    const mismatch = metrics.mismatches.has(selected);
    fittingMessage.textContent = mismatch ? `${detail} · ข้อต่อไม่ตรงมุม` : detail;
    fittingMessage.toggleAttribute('data-error', mismatch);
  }

  function renderMaterials() {
    element('material-length').textContent = LENGTH_FORMAT.format(metrics.total);
    element('material-diameter').textContent = COORD_FORMAT.format(route.diameter);
    for (const angle of FITTING_ANGLES) element(`material-${angle}`).textContent = metrics.fittingCounts[angle];
    element('material-unclassified').textContent = metrics.unclassified.size;
    element('material-mismatches').textContent = metrics.mismatches.size;
    element('material-reversals').textContent = metrics.reversals.size;
  }

  function renderRoute(keepDraft = false) {
    metrics = measureRoute(route.points);
    element('total-length').textContent = LENGTH_FORMAT.format(metrics.total);
    element('bend-count').textContent = metrics.bendCount;
    element('reversal-count').hidden = !metrics.reversals.size;
    element('reversal-count').textContent = `กลับทิศ 180° ${metrics.reversals.size} จุด`;
    element('reversal-legend').hidden = !metrics.reversals.size;
    element('segment-count').textContent = metrics.lengths.length;
    element('empty').hidden = route.points.length > 0;
    undoButton.disabled = !history.length;
    diameterInput.value = route.diameter;
    renderMaterials();

    table.replaceChildren(...route.points.map((point, index) => {
      const row = document.createElement('tr');
      row.dataset.index = index;
      const pointButton = document.createElement('button');
      pointButton.type = 'button';
      pointButton.className = 'point-button';
      pointButton.textContent = index + 1;
      const angle = metrics.bends.get(index);
      let description = `เลือกจุด ${index + 1}`;
      if (angle !== undefined) description += ` เปลี่ยนทิศ ${COORD_FORMAT.format(angle)} องศา`;
      if (metrics.reversals.has(index)) description += ' กลับทิศ 180 องศา';
      pointButton.title = description;
      pointButton.setAttribute('aria-label', description);
      pointButton.classList.toggle('bend-number', angle !== undefined);
      pointButton.classList.toggle('reversal-number', metrics.reversals.has(index));
      pointButton.addEventListener('click', () => {
        selectPoint(index);
        announce(`เลือกจุด ${index + 1} แล้ว`);
      });
      row.insertCell().append(pointButton);
      for (const value of [point.x, point.y, point.z]) row.insertCell().textContent = COORD_FORMAT.format(value);
      row.insertCell().textContent = index ? LENGTH_FORMAT.format(metrics.lengths[index - 1]) : '–';
      const angleCell = row.insertCell();
      angleCell.textContent = angle !== undefined ? `${COORD_FORMAT.format(angle)}°` : metrics.reversals.has(index) ? '180°' : '–';
      if (metrics.mismatches.has(index)) {
        const marker = document.createElement('span');
        marker.className = 'mismatch-marker';
        marker.textContent = ' ⚠';
        marker.title = 'ข้อต่อไม่ตรงมุม';
        marker.setAttribute('aria-label', marker.title);
        angleCell.append(marker);
      }
      return row;
    }));
    selectPoint(selected, keepDraft);
  }

  function commit(next, index = selected, keepDraft = false) {
    const pointsChanged = next.points !== route.points;
    history.push({ route, selected });
    if (history.length > 50) history.shift();
    route = next;
    selected = index;
    persist();
    if (pointsChanged) {
      planDrag = undefined;
      renderRoute(keepDraft);
    } else {
      renderMaterials();
      undoButton.disabled = false;
      drawOrbit();
    }
  }

  function markerColor(index) {
    if (metrics.bends.has(index)) return GOLD;
    return metrics.reversals.has(index) ? REVERSAL_COLOR : ACCENT;
  }

  function ensurePointInView(point) {
    const bounds = planCanvas.getBoundingClientRect();
    if (!bounds.width || !bounds.height) return;
    const view = planProjection(bounds.width, bounds.height);
    const position = view.project(point);
    if (position.x < 12 || position.x > bounds.width - 12 || position.y < 12 || position.y > bounds.height - 12) fitPlan();
  }

  function savePoint(point, index = route.points.length) {
    if (![point.x, point.y, point.z].every(validCoordinate)) {
      announce('กรอกพิกัด X, Y และ Z ระหว่าง −100,000 ถึง 100,000 เมตร', true);
      return;
    }
    if (index >= POINT_LIMIT) {
      announce('แนวท่อมีจุดครบ 1,000 จุดแล้ว', true);
      return;
    }
    const before = route.points[index - 1];
    const after = route.points[index + 1];
    if ((before && samePoint(before, point)) || (after && samePoint(after, point))) {
      announce('พิกัดซ้ำกับจุดติดกัน กรุณาระบุพิกัดหรือระดับ Z ใหม่', true);
      return;
    }
    const existing = route.points[index];
    if (existing && samePoint(existing, point)) return;
    const points = route.points.slice();
    points[index] = { ...existing, ...point };
    commit({ ...route, points }, index);
    ensurePointInView(point);
    announce(`${existing ? 'แก้ไข' : 'เพิ่ม'}จุด ${index + 1} แล้ว`);
  }

  function pointFromForm() {
    const [x, y, z] = coordinateInputs.map((input) => input.valueAsNumber);
    return { x, y, z };
  }

  function fitPlan() {
    const [minX, maxX] = extent(route.points, 'x');
    const [minY, maxY] = extent(route.points, 'y');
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

    const points = route.points.map((point, index) => project(index === planDrag?.index && planDrag.moved ? planDrag.point : point));
    for (let index = 1; index < points.length; index++) stroke(context, points[index - 1], points[index], ACCENT, 3);
    points.forEach((point, index) => {
      const color = markerColor(index);
      if (selected === index) circle(context, point, 10, '#d9f6f3');
      circle(context, point, 7, '#091724');
      circle(context, point, 4.5, color);
      const text = `${index + 1}`;
      const labelX = point.x + 10;
      const labelY = point.y - 8;
      context.fillStyle = '#091724';
      context.fillRect(labelX - 2, labelY - 11, context.measureText(text).width + 4, 14);
      label(context, text, labelX, labelY, color);
    });
    if (planDrag?.index === -1 && planDrag.moved) {
      const preview = project(planDrag.point);
      if (points.length) stroke(context, points.at(-1), preview, '#416f72', 2);
      circle(context, preview, 5, ACCENT);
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

  function drawPipe(context, a, b, diameter) {
    const projectedLength = Math.hypot(b.x - a.x, b.y - a.y);
    if (projectedLength < 1e-3) {
      circle(context, a, diameter / 2, '#37857d');
      return;
    }
    const normalX = (a.y - b.y) / projectedLength * diameter / 2;
    const normalY = (b.x - a.x) / projectedLength * diameter / 2;
    const gradient = context.createLinearGradient(a.x - normalX, a.y - normalY, a.x + normalX, a.y + normalY);
    gradient.addColorStop(0, '#1d574f');
    gradient.addColorStop(0.27, '#398f87');
    gradient.addColorStop(0.48, '#a0ede4');
    gradient.addColorStop(0.65, '#52bcae');
    gradient.addColorStop(1, '#235951');
    context.lineCap = 'round';
    stroke(context, a, b, '#0b302d', diameter + 2);
    stroke(context, a, b, gradient, diameter);
    context.lineCap = 'butt';
  }

  function drawOrbit() {
    const surface = prepareCanvas(orbitCanvas);
    if (!surface) return;
    const { context, width, height } = surface;
    const points = route.points.map((point, index) => index === planDrag?.index && planDrag.moved ? planDrag.point : point);
    const { frame, scale, project } = orbitProjection(points, width, height);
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

    const positions = points.map(project);
    const feet = points.map((point) => ground(point.x, point.y));
    context.setLineDash([3, 4]);
    for (let index = 0; index < positions.length; index++) stroke(context, feet[index], positions[index], '#476279');
    for (let index = 1; index < feet.length; index++) stroke(context, feet[index - 1], feet[index], '#37566a', 2);
    context.setLineDash([]);

    const visualDiameter = Math.max(5, route.diameter / 1_000 * scale);
    const segments = positions.slice(1).map((to, index) => ({ from: positions[index], to }));
    segments.sort((a, b) => b.from.depth + b.to.depth - a.from.depth - a.to.depth);
    for (const { from, to } of segments) drawPipe(context, from, to, visualDiameter);

    const markers = positions.map((point, index) => ({ point, index }));
    markers.sort((a, b) => b.point.depth - a.point.depth);
    for (const { point, index } of markers) {
      if (index === selected) circle(context, point, 8, '#d9f6f3');
      circle(context, point, 5.5, '#112a39');
      circle(context, point, 3.5, markerColor(index));
      label(context, `${index + 1}`, point.x + 10, point.y - 8);
    }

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
    if (route.points[selected]) {
      const point = view.project(route.points[selected]);
      if (Math.hypot(point.x - position.x, point.y - position.y) <= 10) return selected;
    }
    return route.points.findLastIndex((point) => {
      const pixel = view.project(point);
      return Math.hypot(pixel.x - position.x, pixel.y - position.y) <= 10;
    });
  }

  planCanvas.addEventListener('pointerdown', (event) => {
    if (event.button !== 0 || planDrag) return;
    const pointer = planPointer(event);
    const index = findPoint(pointer);
    if (index >= 0) selectPoint(index);
    planDrag = { pointerId: event.pointerId, index, start: pointer.position, moved: false };
    planCanvas.setPointerCapture(event.pointerId);
  });
  planCanvas.addEventListener('pointermove', (event) => {
    const pointer = planPointer(event);
    element('plan-position').textContent = `X ${COORD_FORMAT.format(pointer.x)}  Y ${COORD_FORMAT.format(pointer.y)}`;
    if (!planDrag) {
      planCanvas.toggleAttribute('data-point', findPoint(pointer) >= 0);
      return;
    }
    if (planDrag.pointerId !== event.pointerId) return;
    planDrag.moved ||= Math.hypot(pointer.position.x - planDrag.start.x, pointer.position.y - planDrag.start.y) >= 3;
    if (!planDrag.moved) return;
    const point = route.points[planDrag.index];
    planDrag.point = { x: pointer.x, y: pointer.y, z: point ? point.z : coordinateInputs[2].valueAsNumber };
    draw();
  });
  planCanvas.addEventListener('pointerup', (event) => {
    if (event.pointerId !== planDrag?.pointerId) return;
    const { index, moved } = planDrag;
    planDrag = undefined;
    const { x, y } = planPointer(event);
    if (index === -1) savePoint({ x, y, z: coordinateInputs[2].valueAsNumber });
    else if (moved) savePoint({ x, y, z: route.points[index].z }, index);
    else announce(`เลือกจุด ${index + 1} แล้ว`);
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
  element('orbit-reset').addEventListener('click', () => {
    Object.assign(orbit, { azimuth: DEFAULT_AZIMUTH, elevation: DEFAULT_ELEVATION, zoom: 1 });
    drawOrbit();
  });

  coordinateForm.addEventListener('submit', (event) => {
    event.preventDefault();
    savePoint(pointFromForm());
  });
  updateButton.addEventListener('click', () => {
    if (coordinateForm.reportValidity()) savePoint(pointFromForm(), selected);
  });
  diameterInput.addEventListener('change', () => {
    const diameter = diameterInput.valueAsNumber;
    if (!validDiameter(diameter)) {
      diameterInput.value = route.diameter;
      announce('เส้นผ่านศูนย์กลางต้องอยู่ระหว่าง 1 ถึง 10,000 มม.', true);
      return;
    }
    if (diameter === route.diameter) return;
    commit({ ...route, diameter });
    announce('อัปเดตเส้นผ่านศูนย์กลางแล้ว');
  });
  fittingInput.addEventListener('change', () => {
    const points = route.points.slice();
    const { x, y, z, fittingAngle: previousAngle } = points[selected];
    const fittingAngle = Number(fittingInput.value) || undefined;
    if (fittingAngle === previousAngle) return;

    const point = { x, y, z };
    if (fittingAngle !== undefined) point.fittingAngle = fittingAngle;
    points[selected] = point;
    commit({ ...route, points }, selected, true);
  });

  undoButton.addEventListener('click', () => {
    const previous = history.pop();
    if (!previous) return;
    planDrag = undefined;
    ({ route, selected } = previous);
    persist();
    renderRoute();
    fitPlan();
    announce('ย้อนกลับการเปลี่ยนแปลงล่าสุดแล้ว');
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
    commit(next, next.points.length - 1);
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
