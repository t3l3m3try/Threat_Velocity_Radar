import { useRef, useEffect, useLayoutEffect, useMemo, useState, useCallback } from 'react';
import { Radar, Search, ChevronDown, X } from 'lucide-react';
import { parseDate } from '../dates';

// ─────────────────────────────────────────────────────────────────────────────
// Scoring
// ─────────────────────────────────────────────────────────────────────────────

// Exponential decay with a 6-month half-life
const HALF_LIFE_MONTHS = 6;
const LAMBDA = Math.LN2 / HALF_LIFE_MONTHS;

// The trend compares raw incident counts in two equal windows: the last 6
// months (including the current one) against the 6 before. Raw counts, not
// decayed weights: decaying inside the windows would make perfectly steady
// activity look like acceleration.
const TREND_WINDOW_MONTHS = 6;

// A change within ±25% counts as stable
const STABLE_BAND = 0.25;

// A difference of a single incident is noise, not a trend: the two windows
// must differ by at least this many incidents before an actor counts as
// accelerating or decelerating, or has its score raised or lowered for it.
const MIN_TREND_DIFFERENCE = 2;

// Severity: impact and sophistication are 0–100 scores per incident. An
// incident's severity is 0.6 × impact + 0.4 × sophistication (impact counts
// more: it is the harm done; sophistication says more about capability).
// A missing score counts as NEUTRAL_SCORE.
//
// Severity weights each incident's contribution to the frequency, from 0.5
// (severity 0) to 1.5 (severity 100); an average incident (50) weighs 1, so
// the ring thresholds keep their meaning. The trend still uses plain counts:
// severity moves an actor in or out but never changes which way it is heading.
const IMPACT_SHARE = 0.6;
const SOPHISTICATION_SHARE = 0.4;
const NEUTRAL_SCORE = 50;
const incidentSeverity = ({ impact, sophistication }) =>
  IMPACT_SHARE * (impact ?? NEUTRAL_SCORE) + SOPHISTICATION_SHARE * (sophistication ?? NEUTRAL_SCORE);
const severityWeight = (incident) => 0.5 + incidentSeverity(incident) / 100;

// Months of score history drawn as an actor's path when it is selected
const HISTORY_MONTHS = 24;

// Months of history shown in the incidents-per-month chart
const SPARK_MONTHS = 24;

// ─────────────────────────────────────────────────────────────────────────────
// Display
// ─────────────────────────────────────────────────────────────────────────────

const ACTOR_TYPE_COLORS = {
  'Advanced Actors': '#ff3366',
  'Cyber Criminals': '#ffbb00',
  'Hacktivists':     '#00e5ff',
};
const DEFAULT_COLOR = '#b05cff';
const colorFor = (type) => ACTOR_TYPE_COLORS[type] || DEFAULT_COLOR;

// Each actor is a marker in its type colour. Accelerating and decelerating
// actors are long triangles pointing along the radius where they are heading:
// toward the centre or away from it. Stable actors are an upright square:
// holding position, pointing nowhere.
const TRENDS = [
  { key: 'accelerating', label: 'Accelerating', color: '#00ff66' },
  { key: 'stable',       label: 'Stable',       color: '#94a3b8' },
  { key: 'decelerating', label: 'Decelerating', color: '#ff3333' },
];
const TREND_BY_KEY = Object.fromEntries(TRENDS.map(t => [t.key, t]));

const TOP_N_OPTIONS = [10, 20, 30, 50, 'All'];
const MAX_PER_TYPE = 50;

// Radar size: as large as the space allows, keeping a small edge padding and
// room for the sector badges outside the rim. When badges outside would shrink
// the radar below PILLS_OUTSIDE_MIN_SHARE of its size without them (narrow
// space, or the details panel open), they move just inside the rim instead; on
// a radar smaller than PILLS_INSIDE_MIN_RADIUS they would cover too much, so
// they are hidden and the coloured Type filters serve as the legend.
const EDGE_PAD = 12;
const PILL_OFFSET = 25;          // badge distance outside the outer ring
const PILL_INSET = 16;           // badge distance inside the rim when it doesn't fit outside
const PILLS_OUTSIDE_MIN_SHARE = 0.8;
const PILLS_INSIDE_MIN_RADIUS = 180;
const MIN_RADAR_RADIUS = 60;
// Markers grow or shrink with the radar so they stay in proportion
const MARKER_SCALE_REFERENCE = 260;  // radius at which markers have their nominal size
const MARKER_SCALE_RANGE = [0.85, 1.4];
// Rings use fixed thresholds on the velocity score, so a ring means the same
// thing whatever the other actors are doing. For reference, an actor with a
// steady rate over the past year, active this month, scores about
// 7 × incidents per month (1 per quarter ≈ 2.3, 1/month ≈ 6.9, 2/month ≈ 13.7).
// Acceleration can at most double a score; deceleration at most halves it.
const RINGS = [
  { label: 'CRITICAL', min: 12 },  // ≈ 2+ incidents a month
  { label: 'HIGH',     min: 6 },   // ≈ 1 a month
  { label: 'MEDIUM',   min: 2 },   // ≈ 1 a quarter
  { label: 'LOW',      min: 0 },
];
const RING_LABELS = RINGS.map(r => r.label);
// Scores at or above SCORE_CENTRE sit at the centre; at or below SCORE_FLOOR, on the outer edge
const SCORE_CENTRE = 48;
const SCORE_FLOOR = 0.1;
// Keep even the hottest actor just off the centre point
const MIN_RADIUS = 10;
// Hover picks up a dot within this many px of its edge
const HIT_RADIUS = 6;

// Throttle to ~24 FPS to save battery
const FRAME_INTERVAL = 1000 / 24;

// Sweep: one revolution every 20 s, like a radar scope. Markers behave like
// phosphor echoes: dim at rest, flaring to full brightness as the line passes,
// then decaying exponentially (time constant PHOSPHOR_DECAY radians ≈ 5 s).
const SWEEP_PERIOD_MS = 20000;
const SWEEP_TRAIL = 1.0;        // afterglow wedge behind the line (radians)
const PHOSPHOR_DECAY = 1.6;
const ECHO_REST = 0.45;         // marker brightness long after the sweep
const MARKER_GLOW = 16;         // glow radius (px) as the line crosses a marker
const LABEL_RGB = [148, 163, 184];

// Marker spacing (px): markers keep (e1 + e2) × DOT_SPACING + DOT_GAP apart,
// where e is how far each marker reaches from its centre
const DOT_SPACING = 1.15;
const DOT_GAP = 4;
const RELAX_ITERATIONS = 60;

// Triangle proportions, as multiples of the marker size. Long and narrow so
// the point is unmistakable: about twice as long as it is wide.
const TRIANGLE_TIP = 1.9;    // tip distance ahead of the centre point
const TRIANGLE_BACK = 0.9;   // base distance behind the centre point
const TRIANGLE_HALF = 0.75;  // half the base width

// Stable square half side, as a multiple of the marker size: about the same
// area as a triangle of the same size
const SQUARE_HALF = 0.75;

// Label distances tried beyond the dot edge (px); farther ones get a leader line
const LABEL_REACHES = [3, 12, 22];

// Canvas text follows the same rule as the CSS --fs-* tokens in index.css:
// base size × clamp(1, vmin / 700, 1.5), so the radar's words grow with the
// window together with the rest of the interface.
const TEXT_SCALE_REFERENCE = 700;
const TEXT_SCALE_MAX = 1.5;
const textScale = () =>
  Math.min(TEXT_SCALE_MAX, Math.max(1, Math.min(window.innerWidth, window.innerHeight) / TEXT_SCALE_REFERENCE));

/** Canvas fonts and line heights at a given text scale (base sizes in px). */
function typography(scale) {
  const px = (base) => Math.round(base * scale * 10) / 10;
  const font = (base, weight = '') => `${weight}${px(base)}px Inter, sans-serif`;
  return {
    ring: font(10),           ringSize: px(10),
    pill: font(12, 'bold '),  pillSize: px(12),
    label: font(11),          labelHeight: px(13),
    focus: font(13, 'bold '),
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// Helpers
// ─────────────────────────────────────────────────────────────────────────────

/**
 * 'DD/MM/YYYY' → absolute month index (year * 12 + month), or null when it is
 * not a real date. The day only has to be valid; it is otherwise ignored.
 */
function parseMonth(dateStr) {
  const date = parseDate(dateStr);
  return date ? date.year * 12 + (date.month - 1) : null;
}

function formatMonth(monthIndex) {
  return new Date(Math.floor(monthIndex / 12), monthIndex % 12, 1)
    .toLocaleDateString('en-GB', { month: 'short', year: 'numeric' });
}

function formatMonthsAgo(months) {
  if (months <= 0) return 'Current month';
  if (months < 12) return `${months}mo ago`;
  const years = Math.floor(months / 12);
  const remaining = months % 12;
  return remaining === 0 ? `${years}y ago` : `${years}y ${remaining}mo ago`;
}

function classifyTrend(change) {
  if (change > STABLE_BAND) return 'accelerating';
  if (change < -STABLE_BAND) return 'decelerating';
  return 'stable';
}

/** Stable pseudo-random fraction in [0, 1) derived from a string. */
function hashFraction(str) {
  // FNV-1a, then a murmur3 finaliser so short strings still cover the full range
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) h = Math.imul(h ^ str.charCodeAt(i), 0x01000193);
  h = Math.imul(h ^ (h >>> 16), 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

/**
 * null means "no filter". The first click isolates one value; removing the
 * last value clears the filter again.
 */
function toggleFilter(prev, value) {
  if (!prev) return new Set([value]);
  const next = new Set(prev);
  if (next.has(value)) next.delete(value);
  else next.add(value);
  return next.size ? next : null;
}

// ─────────────────────────────────────────────────────────────────────────────
// Velocity model
// ─────────────────────────────────────────────────────────────────────────────

const average = (values) => (values.length ? values.reduce((a, b) => a + b, 0) / values.length : null);
const currentMonth = () => {
  const today = new Date();
  return today.getFullYear() * 12 + today.getMonth();
};

/**
 * Scores one actor as of `nowMonth`, using only its incidents up to that
 * month. Used for the current radar and, month by month, for its history.
 */
function scoreActor(actorIncidents, nowMonth) {
  let firstMonth = Infinity;
  let lastMonth = -Infinity;
  let weightedFrequency = 0;
  let recentCount = 0;
  let olderCount = 0;
  let count = 0;
  // Incidents per month, oldest first; the last slot is nowMonth
  const monthly = new Array(SPARK_MONTHS).fill(0);
  // Last 12 months, for the severity averages
  const recent = [];

  for (const inc of actorIncidents) {
    const monthsAgo = nowMonth - inc.month;
    if (monthsAgo < 0) continue;
    count++;
    firstMonth = Math.min(firstMonth, inc.month);
    lastMonth = Math.max(lastMonth, inc.month);
    // Each incident contributes severity weight × e^(-λ · monthsAgo)
    weightedFrequency += severityWeight(inc) * Math.exp(-LAMBDA * monthsAgo);
    if (monthsAgo < TREND_WINDOW_MONTHS) recentCount++;
    else if (monthsAgo < TREND_WINDOW_MONTHS * 2) olderCount++;
    if (monthsAgo < TREND_WINDOW_MONTHS * 2) recent.push(inc);
    if (monthsAgo < SPARK_MONTHS) monthly[SPARK_MONTHS - 1 - monthsAgo]++;
  }
  if (lastMonth === -Infinity) return null;

  // Relative change of the last 6 months vs the 6 before. A difference too
  // small to be a trend counts as no change. Activity after an empty prior
  // window counts as +100%: the actor is new if it has no earlier history at
  // all, and returning if it was active before going quiet.
  const countDelta = recentCount - olderCount;
  const significant = Math.abs(countDelta) >= MIN_TREND_DIFFERENCE;
  const fromNothing = significant && olderCount === 0;
  const isNew = fromNothing && count === recentCount;
  const isReturning = fromNothing && count > recentCount;
  let change = 0;
  if (significant) change = olderCount > 0 ? countDelta / olderCount : 1;

  // 0.5 (decelerating) … 2.0 (accelerating)
  const changeMultiplier = Math.max(0.5, Math.min(2.0, 1 + change * 0.5));

  // Hard decay with no floor, so long-quiet actors genuinely drop off
  const monthsSinceLast = nowMonth - lastMonth;
  const recencyFactor = Math.exp(-monthsSinceLast / 12);

  const scored = (key) => recent.map(i => i[key]).filter(v => v !== null);
  return {
    totalCount: count,
    // Incidents per month over the actor's active span, both end months included
    frequency: count / (lastMonth - firstMonth + 1),
    // Average severity of the last 12 months' incidents (null if none)
    severity: average(recent.map(incidentSeverity)),
    avgImpact: average(scored('impact')),
    avgSophistication: average(scored('sophistication')),
    trend: classifyTrend(change),
    change,
    countDelta,
    isNew,
    isReturning,
    recentCount,
    olderCount,
    monthly,
    firstMonth,
    lastMonth,
    monthsSinceLast,
    recencyFactor,
    velocityScore: weightedFrequency * changeMultiplier * recencyFactor,
  };
}

function computeActorVelocity({ incidents = [], threatActors = [] } = {}) {
  if (!incidents.length || !threatActors.length) return [];

  const typeById = new Map(threatActors.map(a => [a.id, a.type || 'Unknown']));

  const incidentsByActor = new Map();
  for (const inc of incidents) {
    const month = parseMonth(inc.date);
    if (month === null || !inc.actor) continue;
    if (!incidentsByActor.has(inc.actor)) incidentsByActor.set(inc.actor, []);
    incidentsByActor.get(inc.actor).push({ ...inc, month });
  }

  const nowMonth = currentMonth();
  const results = [];
  for (const [id, actorIncidents] of incidentsByActor) {
    const score = scoreActor(actorIncidents, nowMonth);
    if (!score) continue;
    // Newest first for the details list ('DD/MM/YYYY' → YYYYMMDD)
    const dateKey = (d) => d.split('/').reverse().map(n => n.padStart(2, '0')).join('');
    actorIncidents.sort((a, b) => dateKey(b.date).localeCompare(dateKey(a.date)));
    results.push({ id, type: typeById.get(id) || 'Unknown', incidents: actorIncidents, ...score });
  }

  return results.sort((a, b) => b.velocityScore - a.velocityScore);
}

/** The actor's velocity score at the end of each of the last HISTORY_MONTHS months, oldest first. */
function scoreHistory(actor) {
  const nowMonth = currentMonth();
  return Array.from({ length: HISTORY_MONTHS + 1 }, (_, k) => {
    const monthsAgo = HISTORY_MONTHS - k;
    const score = scoreActor(actor.incidents, nowMonth - monthsAgo);
    return { monthsAgo, score: score ? score.velocityScore : null };
  });
}

// ─────────────────────────────────────────────────────────────────────────────
// Layout (pixel coordinates relative to the radar centre)
// ─────────────────────────────────────────────────────────────────────────────

let measureCtx = null;
function measureText(text, font) {
  measureCtx ??= document.createElement('canvas').getContext('2d');
  measureCtx.font = font;
  return measureCtx.measureText(text).width;
}

const boxOverlap = (a, b) =>
  Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x)) *
  Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));

/** Phosphor echo: 1 as the sweep line crosses `angle`, decaying exponentially behind it. */
function echoIntensity(angle, sweepAngle) {
  const lag = (((sweepAngle - angle) % (Math.PI * 2)) + Math.PI * 2) % (Math.PI * 2);
  return Math.exp(-lag / PHOSPHOR_DECAY);
}

/** Blend an [r, g, b] colour toward white by t (0 … 1). */
const towardWhite = ([r, g, b], t) =>
  `rgb(${Math.round(r + (255 - r) * t)}, ${Math.round(g + (255 - g) * t)}, ${Math.round(b + (255 - b) * t)})`;

const ringIndex = (score) => RINGS.findIndex(r => score >= r.min);
const ringFor = (score) => RINGS[ringIndex(score)].label;
// The score at each band edge, from the centre outward
const RING_EDGES = [SCORE_CENTRE, ...RINGS.slice(0, -1).map(r => r.min), SCORE_FLOOR];

/**
 * Each ring is a fixed score band of equal width. Inside a band the position
 * is log-scaled between the band's thresholds, so order within a ring is kept.
 */
function scoreToRadius(score, maxR) {
  const band = maxR / RINGS.length;
  const s = Math.max(score, SCORE_FLOOR);
  const ring = ringIndex(s);
  const hi = RING_EDGES[ring];
  const lo = RING_EDGES[ring + 1];
  // 1 at the inner edge of the band (score ≥ hi), 0 at the outer edge (score = lo)
  const t = Math.min(1, Math.max(0, Math.log(s / lo) / Math.log(hi / lo)));
  return Math.max(MIN_RADIUS, (ring + 1 - t) * band);
}

/**
 * The largest radar that fits the canvas, with its sector badges. Each badge
 * sits PILL_OFFSET outside the rim along its sector's middle, aligned away
 * from the centre, so its far edge reaches |cos|·(r + offset) + width
 * horizontally and |sin|·(r + offset) + height vertically; solving each for r
 * gives the radius that keeps every badge on the canvas.
 */
function radarGeometry(width, height, sectors) {
  const cx = width / 2;
  const cy = height / 2;
  const text = typography(textScale());
  const plain = Math.min(cx, cy) - EDGE_PAD;

  let withPills = plain;
  if (sectors.length > 1) {
    for (const sector of sectors) {
      const w = measureText(sector.type.toUpperCase(), text.pill);
      const cos = Math.abs(Math.cos(sector.midAngle));
      const sin = Math.abs(Math.sin(sector.midAngle));
      // Matches layoutSectorPills: side-aligned beyond 0.3, centred otherwise; 8/6 px padding
      const reachX = cos > 0.3 ? w + 8 : w / 2 + 8;
      const reachY = sin > 0.3 ? text.pillSize + 6 : text.pillSize / 2 + 6;
      if (cos > 0.01) withPills = Math.min(withPills, (cx - EDGE_PAD - reachX) / cos - PILL_OFFSET);
      if (sin > 0.01) withPills = Math.min(withPills, (cy - EDGE_PAD - reachY) / sin - PILL_OFFSET);
    }
  }

  const outside = withPills >= plain * PILLS_OUTSIDE_MIN_SHARE;
  const maxR = Math.max(MIN_RADAR_RADIUS, outside ? withPills : plain);
  const pills = outside ? 'outside' : maxR >= PILLS_INSIDE_MIN_RADIUS ? 'inside' : 'hidden';
  const [lo, hi] = MARKER_SCALE_RANGE;
  const markerScale = Math.min(hi, Math.max(lo, maxR / MARKER_SCALE_REFERENCE));
  return { width, height, cx, cy, maxR, pills, markerScale, text };
}

function buildSectors(types) {
  const sectorAngle = (Math.PI * 2) / Math.max(types.length, 1);
  const top = -Math.PI / 2;
  return types.map((type, i) => ({
    type,
    startAngle: top + i * sectorAngle,
    endAngle: top + (i + 1) * sectorAngle,
    midAngle: top + (i + 0.5) * sectorAngle,
  }));
}

/**
 * Sector name pills: just outside the outer ring, aligned away from the
 * centre, or centred just inside the rim when there is no room outside.
 */
function layoutSectorPills(sectors, { maxR, pills, text: fonts }) {
  if (sectors.length < 2 || pills === 'hidden') return [];
  const pillsOutside = pills === 'outside';
  return sectors.map(sector => {
    const text = sector.type.toUpperCase();
    const w = measureText(text, fonts.pill);
    const h = fonts.pillSize;
    const cos = Math.cos(sector.midAngle);
    const sin = Math.sin(sector.midAngle);
    const distance = pillsOutside ? maxR + PILL_OFFSET : maxR - PILL_INSET;
    const x = cos * distance;
    const y = sin * distance;
    const alignX = !pillsOutside ? 'center' : cos > 0.3 ? 'left' : cos < -0.3 ? 'right' : 'center';
    const alignY = !pillsOutside ? 'middle' : sin > 0.3 ? 'top' : sin < -0.3 ? 'bottom' : 'middle';
    const left = alignX === 'left' ? x : alignX === 'right' ? x - w : x - w / 2;
    const top = alignY === 'top' ? y : alignY === 'bottom' ? y - h : y - h / 2;
    return {
      text, x, y, alignX, alignY,
      color: colorFor(sector.type),
      box: { x: left - 8, y: top - 6, w: w + 16, h: h + 12 },
    };
  });
}

/**
 * Marker size, chosen with the Size switch:
 * - severity: the average impact/sophistication of the last 12 months'
 *   incidents. Distance already blends severity into the score; size tells
 *   apart two actors at the same distance, the bigger being the more severe.
 *   Unscored actors get the middle size.
 * - incidents: total incident count on a square-root scale relative to the
 *   actor with the most incidents, so small counts stay distinguishable.
 * The minimum keeps even the smallest triangles clearly pointed.
 */
const MARKER_MIN = 4;
const MARKER_MAX = 9;
const SIZE_MODES = [
  { key: 'severity',  label: 'Severity',  legend: 'Size = severity (impact & sophistication)' },
  { key: 'incidents', label: 'Incidents', legend: 'Size = number of incidents' },
];
const SIZE_MODE_STORAGE_KEY = 'threat-velocity-radar:size-mode';

function markerSize(actor, { sizeBy, maxIncidents }) {
  const share = sizeBy === 'incidents'
    ? Math.sqrt(actor.totalCount / Math.max(1, maxIncidents))
    : (actor.severity ?? NEUTRAL_SCORE) / 100;
  return MARKER_MIN + (MARKER_MAX - MARKER_MIN) * share;
}

/** The remembered size mode; storage can be unavailable (private mode, blocked). */
function readSizeMode() {
  try {
    const saved = localStorage.getItem(SIZE_MODE_STORAGE_KEY);
    return SIZE_MODES.some(m => m.key === saved) ? saved : SIZE_MODES[0].key;
  } catch {
    return SIZE_MODES[0].key;
  }
}

/** How far the marker reaches from its centre point. */
const markerExtent = (trend, size) => size * (trend === 'stable' ? SQUARE_HALF * Math.SQRT2 : TRIANGLE_TIP);

/**
 * Radius comes from the velocity score (see scoreToRadius), log-scaled inside
 * the actor's ring. Angles split each sector into equal slots,
 * assigned in hash order (stable, and unrelated to velocity) with a little
 * jitter, so every sector is used across its full width.
 */
function layoutDots(actors, sectors, { maxR, markerScale }, sizing) {
  const dots = [];

  for (const { type, startAngle, endAngle } of sectors) {
    const members = actors
      .filter(a => a.type === type)
      .map(actor => ({ actor, hash: hashFraction(actor.id) }))
      .sort((a, b) => a.hash - b.hash);

    const padding = (endAngle - startAngle) * 0.08;
    const slot = (endAngle - startAngle - 2 * padding) / Math.max(members.length, 1);

    members.forEach(({ actor, hash }, k) => {
      const size = markerSize(actor, sizing) * markerScale;
      const jitter = ((hash * 997) % 1 - 0.5) * 0.5;
      const angle = startAngle + padding + (k + 0.5 + jitter) * slot;
      const r = scoreToRadius(actor.velocityScore, maxR);
      const ring = ringIndex(actor.velocityScore);
      const band = maxR / RINGS.length;
      dots.push({
        actor,
        size,
        extent: markerExtent(actor.trend, size),
        // Spreading must never move a marker into a neighbouring ring
        rMin: Math.max(MIN_RADIUS, ring * band),
        rMax: (ring + 1) * band,
        sectorStart: startAngle,
        sectorEnd: endAngle,
        r,
        x: Math.cos(angle) * r,
        y: Math.sin(angle) * r,
      });
    });
  }

  relaxDots(dots);
  dots.forEach(d => { d.angle = Math.atan2(d.y, d.x); });
  return dots;
}

/** Box covering a marker, used to keep labels off it. */
const markBox = (dot) => ({ owner: dot, x: dot.x - dot.extent, y: dot.y - dot.extent, w: dot.extent * 2, h: dot.extent * 2 });

/** Push overlapping dots apart while keeping radial distance and sector bounds. */
function relaxDots(dots) {
  for (let iter = 0; iter < RELAX_ITERATIONS; iter++) {
    for (let i = 0; i < dots.length; i++) {
      const p = dots[i];

      for (let j = i + 1; j < dots.length; j++) {
        const q = dots[j];
        const minDist = (p.extent + q.extent) * DOT_SPACING + DOT_GAP;
        const dx = q.x - p.x;
        const dy = q.y - p.y;
        const dist = Math.hypot(dx, dy);
        if (dist < minDist && dist > 0.01) {
          const push = (minDist - dist) / 2;
          const nx = dx / dist;
          const ny = dy / dist;
          p.x -= nx * push;
          p.y -= ny * push;
          q.x += nx * push;
          q.y += ny * push;
        }
      }

      const dist = Math.hypot(p.x, p.y);
      if (dist <= 0.01) continue;

      // Pull halfway back to the velocity radius, staying inside the actor's ring
      const target = Math.min(p.rMax, Math.max(p.rMin, dist * 0.5 + p.r * 0.5));
      p.x *= target / dist;
      p.y *= target / dist;

      // Keep the whole dot inside its sector, clear of the spoke lines
      const span = p.sectorEnd - p.sectorStart;
      const inset = Math.min(span / 2, (p.extent + 2) / Math.max(p.r, 1));
      let relative = (Math.atan2(p.y, p.x) - p.sectorStart) % (Math.PI * 2);
      if (relative < 0) relative += Math.PI * 2;
      if (relative < inset || relative > span - inset) {
        const outside = relative > span - inset && relative < span / 2 + Math.PI;
        const angle = outside ? p.sectorEnd - inset : p.sectorStart + inset;
        p.x = Math.cos(angle) * p.r;
        p.y = Math.sin(angle) * p.r;
      }
    }
  }
}

// Candidate label directions, tried closest-to-outward first
const LABEL_DIRECTIONS = Array.from({ length: 8 }, (_, i) => (i * Math.PI) / 4);

/**
 * Greedy label placement, most important actors first, so every actor gets a
 * name. Each label tries the eight positions around its dot, nearest first,
 * then the same positions further out (drawn with a leader line). It takes
 * the first spot clear of other labels, markers, sector pills and the
 * canvas edge; if none is clear it takes the least crowded one.
 */
function placeLabels(dots, obstacles, { cx, cy, text }) {
  const marks = dots.map(markBox);
  const taken = [...obstacles];

  const byImportance = [...dots].sort((a, b) => b.actor.velocityScore - a.actor.velocityScore);
  for (const dot of byImportance) {
    const w = measureText(dot.actor.id, text.label);
    const h = text.labelHeight;
    const outward = dot.r > 1 ? Math.atan2(dot.y, dot.x) : 0;
    const directions = [...LABEL_DIRECTIONS].sort((a, b) => angleDistance(a, outward) - angleDistance(b, outward));

    const candidates = LABEL_REACHES.flatMap(reach => directions.map(angle => ({ reach, angle })));

    let best = null;
    for (const { reach, angle } of candidates) {
      const ax = Math.cos(angle);
      const ay = Math.sin(angle);
      const ex = dot.x + ax * (dot.extent + reach);
      const ey = dot.y + ay * (dot.extent + reach);
      const x = ex - (ax > 0.3 ? 0 : ax < -0.3 ? w : w / 2);
      const y = ey - (ay > 0.3 ? 0 : ay < -0.3 ? h : h / 2);
      const box = { x, y, w, h };

      const labelHits = taken.reduce((sum, t) => sum + boxOverlap(box, t), 0);
      const dotHits = marks.reduce((sum, m) => sum + (m.owner === dot ? 0 : boxOverlap(box, m)), 0);
      const onCanvas = x >= -cx && y >= -cy && x + w <= cx && y + h <= cy;
      const score = labelHits * 10 + dotHits + (onCanvas ? 0 : 1e6);

      if (!best || score < best.score) {
        best = { box, score, leader: reach > LABEL_REACHES[0] ? { ax, ay, ex, ey } : null };
      }
      if (score === 0) break;
    }

    dot.label = { ...best.box, leader: best.leader };
    taken.push(best.box);
  }
}

function angleDistance(a, b) {
  const d = Math.abs(a - b) % (Math.PI * 2);
  return d > Math.PI ? Math.PI * 2 - d : d;
}

/**
 * Ring captions sit on the horizontal axis, right-aligned just inside their
 * ring line. A caption wider than its band is skipped (on a small radar the
 * innermost bands are too narrow); the tooltip and panel name the ring anyway.
 */
function ringCaptions(maxR, text) {
  const band = maxR / RING_LABELS.length;
  const h = text.ringSize + 2;
  return RING_LABELS
    .map((label, i) => {
      const w = measureText(label, text.ring);
      const right = band * (i + 1) - 4;
      return { label, right, box: { x: right - w, y: -h / 2, w, h }, fits: w + 8 <= band };
    })
    .filter(c => c.fits);
}

function layoutScene(actors, sectors, width, height, sizing) {
  const geometry = radarGeometry(width, height, sectors);
  const pills = layoutSectorPills(sectors, geometry);
  const captions = ringCaptions(geometry.maxR, geometry.text);
  const dots = layoutDots(actors, sectors, geometry, sizing);
  placeLabels(dots, [...pills.map(p => p.box), ...captions.map(c => c.box)], geometry);
  return { geometry, sectors, pills, captions, dots };
}

/**
 * The selected actor's path over the last HISTORY_MONTHS months: where its
 * score placed it at the end of each month. The path fans out sideways inside
 * the sector (older = further from the marker) so movement in and out reads as
 * a curve rather than a line on top of itself, and it ends at the marker.
 */
function layoutPath(layout, selectedId, history) {
  const dot = history && layout.dots.find(d => d.actor.id === selectedId);
  if (!dot) return null;
  const span = dot.sectorEnd - dot.sectorStart;
  const relative = (((dot.angle - dot.sectorStart) % (Math.PI * 2)) + Math.PI * 2) % (Math.PI * 2);
  const towardMiddle = relative < span / 2 ? 1 : -1;
  const spread = Math.min(0.6, span * 0.42);

  const points = history
    .filter(h => h.score !== null)
    .map(({ monthsAgo, score }) => {
      if (monthsAgo === 0) return { x: dot.x, y: dot.y, monthsAgo };
      const angle = dot.angle + towardMiddle * spread * (monthsAgo / HISTORY_MONTHS);
      const r = scoreToRadius(score, layout.geometry.maxR);
      return { x: Math.cos(angle) * r, y: Math.sin(angle) * r, monthsAgo };
    });
  return { points, color: colorFor(dot.actor.type) };
}

// ─────────────────────────────────────────────────────────────────────────────
// Canvas drawing
// ─────────────────────────────────────────────────────────────────────────────

// The grid, sector pills and ring captions only change with the layout, so
// each layout draws them once to an offscreen canvas, which is then copied
// onto the radar every frame.
const gridLayers = new WeakMap();

function gridLayer(layout, dpr, pixelWidth, pixelHeight) {
  const cached = gridLayers.get(layout);
  if (cached?.dpr === dpr) return cached.canvas;
  const { cx, cy, maxR } = layout.geometry;
  const canvas = document.createElement('canvas');
  canvas.width = pixelWidth;
  canvas.height = pixelHeight;
  const ctx = canvas.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.translate(cx, cy);
  drawGrid(ctx, layout, maxR);
  gridLayers.set(layout, { canvas, dpr });
  return canvas;
}

/**
 * Draws one frame. `time` drives the sweep; pass null for a still radar (no
 * sweep, every marker at full brightness), used when motion is reduced.
 */
function drawRadar(ctx, canvas, scene, time) {
  const { layout } = scene;
  const { geometry } = layout;
  const dpr = window.devicePixelRatio || 1;
  const pixelWidth = Math.round(geometry.width * dpr);
  const pixelHeight = Math.round(geometry.height * dpr);
  if (!pixelWidth || !pixelHeight) return;
  // Resizing reallocates the backing store, so only do it when the size changes
  if (canvas.width !== pixelWidth || canvas.height !== pixelHeight) {
    canvas.width = pixelWidth;
    canvas.height = pixelHeight;
  }
  const sweepAngle = time === null ? null : ((time / SWEEP_PERIOD_MS) * Math.PI * 2) % (Math.PI * 2);

  ctx.save();
  // The grid layer is copied pixel for pixel
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, pixelWidth, pixelHeight);
  ctx.drawImage(gridLayer(layout, dpr, pixelWidth, pixelHeight), 0, 0);
  // Everything below draws relative to the radar centre
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.translate(geometry.cx, geometry.cy);
  if (sweepAngle !== null) drawSweep(ctx, sweepAngle, geometry.maxR);
  drawPath(ctx, scene);
  drawDots(ctx, scene, sweepAngle, time);
  drawLabels(ctx, scene, sweepAngle);
  ctx.restore();
}

function drawGrid(ctx, { sectors, pills, captions, geometry: { text } }, maxR) {
  const multiSector = sectors.length > 1;

  // Subtle sector tint
  if (multiSector) {
    ctx.save();
    ctx.globalAlpha = 0.05;
    for (const sector of sectors) {
      ctx.beginPath();
      ctx.moveTo(0, 0);
      ctx.arc(0, 0, maxR, sector.startAngle, sector.endAngle);
      ctx.closePath();
      ctx.fillStyle = colorFor(sector.type);
      ctx.fill();
    }
    ctx.restore();
  }

  // Rings and their captions
  ctx.lineWidth = 1;
  RING_LABELS.forEach((label, i) => {
    ctx.beginPath();
    ctx.arc(0, 0, (maxR / RING_LABELS.length) * (i + 1), 0, Math.PI * 2);
    ctx.strokeStyle = `rgba(30, 41, 59, ${0.4 + i * 0.1})`;
    ctx.stroke();
  });
  ctx.save();
  ctx.font = text.ring;
  ctx.textAlign = 'right';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = '#334155';
  for (const caption of captions) ctx.fillText(caption.label, caption.right, 0);
  ctx.restore();

  if (!multiSector) {
    // Plain crosshair for a single sector
    ctx.beginPath();
    ctx.moveTo(-maxR, 0);
    ctx.lineTo(maxR, 0);
    ctx.moveTo(0, -maxR);
    ctx.lineTo(0, maxR);
    ctx.strokeStyle = 'rgba(30, 41, 59, 0.3)';
    ctx.stroke();
    return;
  }

  // Dashed spokes
  ctx.strokeStyle = 'rgba(30, 41, 59, 0.4)';
  ctx.setLineDash([4, 4]);
  for (const sector of sectors) {
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.lineTo(Math.cos(sector.startAngle) * maxR, Math.sin(sector.startAngle) * maxR);
    ctx.stroke();
  }
  ctx.setLineDash([]);

  // Sector pills
  ctx.font = text.pill;
  for (const pill of pills) {
    ctx.beginPath();
    ctx.roundRect(pill.box.x, pill.box.y, pill.box.w, pill.box.h, 4);
    ctx.fillStyle = '#0f172a';
    ctx.fill();
    ctx.strokeStyle = pill.color;
    ctx.stroke();

    ctx.save();
    ctx.fillStyle = pill.color;
    ctx.textAlign = pill.alignX;
    ctx.textBaseline = pill.alignY;
    ctx.fillText(pill.text, pill.x, pill.y);
    ctx.restore();
  }
}

function drawSweep(ctx, angle, maxR) {
  // Afterglow wedge: brightest at the line, fading to nothing SWEEP_TRAIL behind it
  const trail = SWEEP_TRAIL / (Math.PI * 2);
  const gradient = ctx.createConicGradient(angle - SWEEP_TRAIL, 0, 0);
  gradient.addColorStop(0, 'rgba(0, 255, 102, 0)');
  gradient.addColorStop(trail * 0.7, 'rgba(0, 255, 102, 0.05)');
  gradient.addColorStop(trail, 'rgba(0, 255, 102, 0.16)');
  gradient.addColorStop(Math.min(1, trail + 0.001), 'rgba(0, 255, 102, 0)');
  gradient.addColorStop(1, 'rgba(0, 255, 102, 0)');
  ctx.beginPath();
  ctx.moveTo(0, 0);
  ctx.arc(0, 0, maxR, angle - SWEEP_TRAIL, angle);
  ctx.closePath();
  ctx.fillStyle = gradient;
  ctx.fill();

  // Leading line with a soft glow
  ctx.beginPath();
  ctx.moveTo(0, 0);
  ctx.lineTo(Math.cos(angle) * maxR, Math.sin(angle) * maxR);
  ctx.strokeStyle = 'rgba(0, 255, 102, 0.6)';
  ctx.lineWidth = 1.5;
  ctx.shadowColor = '#00ff66';
  ctx.shadowBlur = 8;
  ctx.stroke();
  ctx.shadowBlur = 0;

  ctx.beginPath();
  ctx.arc(0, 0, 3, 0, Math.PI * 2);
  ctx.fillStyle = '#00ff66';
  ctx.fill();
}

/**
 * Traces the marker path. Accelerating/decelerating actors get a long triangle
 * whose tip points at the centre or away from it; stable actors get an
 * upright square, the same way up wherever it sits.
 */
function traceMarker(ctx, x, y, size, trend) {
  ctx.beginPath();
  if (trend === 'stable') {
    const half = size * SQUARE_HALF;
    ctx.rect(x - half, y - half, half * 2, half * 2);
    return;
  }
  const dist = Math.hypot(x, y);
  const [ox, oy] = dist > 1 ? [x / dist, y / dist] : [0, -1];
  const [ux, uy] = trend === 'accelerating' ? [-ox, -oy] : [ox, oy];
  const backX = x - ux * size * TRIANGLE_BACK;
  const backY = y - uy * size * TRIANGLE_BACK;
  const half = size * TRIANGLE_HALF;
  ctx.moveTo(x + ux * size * TRIANGLE_TIP, y + uy * size * TRIANGLE_TIP);
  ctx.lineTo(backX - uy * half, backY + ux * half);
  ctx.lineTo(backX + uy * half, backY - ux * half);
  ctx.closePath();
}

/**
 * Hovered, searched and selected actors stand out; while searching or while an
 * actor is selected, every other actor fades back.
 */
function emphasis(actorId, { hoveredId, searchMatchId, selectedId, isSearching }) {
  const focused = actorId === hoveredId || actorId === searchMatchId || actorId === selectedId;
  return { focused, dimmed: !focused && (isSearching || selectedId !== null) };
}

/** The selected actor's path (see layoutPath), fading with age. */
function drawPath(ctx, { layout, path }) {
  if (!path) return;
  const { points, color } = path;
  const age = (p) => 0.2 + 0.7 * (1 - p.monthsAgo / HISTORY_MONTHS);

  ctx.lineWidth = 1.5;
  ctx.strokeStyle = color;
  for (let i = 1; i < points.length; i++) {
    ctx.globalAlpha = age(points[i]);
    ctx.beginPath();
    ctx.moveTo(points[i - 1].x, points[i - 1].y);
    ctx.lineTo(points[i].x, points[i].y);
    ctx.stroke();
  }

  ctx.font = layout.geometry.text.ring;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'bottom';
  for (const p of points) {
    if (p.monthsAgo === 0) continue;
    ctx.globalAlpha = age(p);
    ctx.beginPath();
    ctx.arc(p.x, p.y, 2.5, 0, Math.PI * 2);
    ctx.fillStyle = color;
    ctx.fill();
    if (p.monthsAgo % 6 === 0) {
      ctx.fillStyle = '#cbd5e1';
      ctx.fillText(`${p.monthsAgo} mo`, p.x, p.y - 5);
    }
  }
  ctx.globalAlpha = 1;
}

function drawDots(ctx, scene, sweepAngle, time) {
  const { layout, searchMatchId, selectedId } = scene;
  // A still radar has no sweep: no echoes, every marker at full brightness
  const animated = sweepAngle !== null;
  for (const { actor, x, y, size, angle } of layout.dots) {
    const color = colorFor(actor.type);
    const { focused, dimmed } = emphasis(actor.id, scene);
    const echo = animated ? echoIntensity(angle, sweepAngle) : 0;
    // The flare is sharper than the decay: white-hot only right behind the line
    const flare = echo ** 3;
    const markSize = size * (focused ? 1.25 : 1);
    const extent = markerExtent(actor.trend, markSize);
    const brightness = focused || !animated ? 1 : ECHO_REST + (1 - ECHO_REST) * echo;
    ctx.globalAlpha = dimmed ? 0.2 : brightness;

    // Type colour, glowing and washed toward white while the echo is fresh.
    // A glow under half a pixel can't be seen but still costs a shadow pass.
    traceMarker(ctx, x, y, markSize, actor.trend);
    ctx.fillStyle = color;
    const glow = dimmed ? 0 : MARKER_GLOW * flare;
    if (glow >= 0.5) {
      ctx.shadowColor = color;
      ctx.shadowBlur = glow;
    }
    ctx.fill();
    ctx.shadowBlur = 0;
    if (!dimmed && flare > 0.01) {
      ctx.fillStyle = `rgba(255, 255, 255, ${0.55 * flare})`;
      ctx.fill();
    }
    ctx.strokeStyle = '#080c14';
    ctx.lineWidth = 1;
    ctx.lineJoin = 'round';
    ctx.stroke();
    ctx.globalAlpha = dimmed ? 0.2 : 1;

    // Focus ring: green and breathing for a search match, white when
    // selected or hovered
    if (focused) {
      const isMatch = actor.id === searchMatchId;
      ctx.beginPath();
      ctx.arc(x, y, extent + 4 + (isMatch && animated ? Math.sin(time * 0.0024) * 2 : 0), 0, Math.PI * 2);
      ctx.strokeStyle = isMatch ? '#00ff66' : actor.id === selectedId ? '#ffffff' : 'rgba(255, 255, 255, 0.7)';
      ctx.lineWidth = isMatch || actor.id === selectedId ? 2 : 1.5;
      ctx.stroke();
    }
  }
  ctx.globalAlpha = 1;
}

/**
 * Every actor is named. Labels pushed away from their dot get a thin leader
 * line; the hovered/matched label is drawn last with a backdrop.
 */
function drawLabels(ctx, scene, sweepAngle) {
  const { layout } = scene;
  const { text } = layout.geometry;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';

  // Focused labels are drawn last, on a backdrop, so they sit on top
  const focusDots = [];
  ctx.font = text.label;
  for (const dot of layout.dots) {
    const { focused, dimmed } = emphasis(dot.actor.id, scene);
    const { leader } = dot.label;
    if (leader) {
      ctx.beginPath();
      ctx.moveTo(dot.x + leader.ax * (dot.extent + 2), dot.y + leader.ay * (dot.extent + 2));
      ctx.lineTo(leader.ex, leader.ey);
      ctx.strokeStyle = dimmed ? 'rgba(51, 65, 85, 0.4)' : 'rgba(148, 163, 184, 0.45)';
      ctx.lineWidth = 1;
      ctx.stroke();
    }
    if (focused) { focusDots.push(dot); continue; }
    const flare = sweepAngle === null ? 0 : echoIntensity(dot.angle, sweepAngle) ** 3;
    drawLabel(ctx, dot, dimmed ? '#334155' : towardWhite(LABEL_RGB, flare));
  }

  ctx.font = text.focus;
  for (const dot of focusDots) {
    const { label } = dot;
    const w = measureText(dot.actor.id, text.focus);
    ctx.beginPath();
    ctx.roundRect(label.x - 4, label.y - 3, w + 8, label.h + 6, 4);
    ctx.fillStyle = 'rgba(8, 12, 20, 0.85)';
    ctx.fill();
    drawLabel(ctx, dot, '#ffffff');
  }
}

/** Draws the actor's name in the current font. */
function drawLabel(ctx, { actor, label }, color) {
  ctx.fillStyle = color;
  ctx.fillText(actor.id, label.x, label.y + label.h / 2);
}

// ─────────────────────────────────────────────────────────────────────────────
// Legend icon
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Same encoding as the canvas. The faint crosshair on the left stands for the
 * radar centre; the triangle points at it (accelerating) or away from it
 * (decelerating). Stable is an upright square.
 */
function TrendIcon({ trend, color }) {
  const centre = <path d="M2 3v4M0 5h4" stroke={color} strokeWidth="1" opacity="0.5" />;
  return (
    <svg className="velocity-trend-icon" width="24" height="10" viewBox="0 0 24 10" aria-hidden="true">
      {trend === 'accelerating' && <>{centre}<polygon points="7,5 21,1.5 21,8.5" fill={color} /></>}
      {trend === 'decelerating' && <>{centre}<polygon points="22,5 8,1.5 8,8.5" fill={color} /></>}
      {trend === 'stable' && <>{centre}<rect x="10" y="1.5" width="7" height="7" fill={color} /></>}
    </svg>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// Formatting
// ─────────────────────────────────────────────────────────────────────────────

const formatScore = (value) => (value === null ? '—' : `${Math.round(value)} / 100`);
const recencyColor = (factor) => (factor > 0.5 ? '#00ff66' : factor > 0.2 ? '#ffbb00' : '#ff3333');

function formatChange(actor) {
  if (actor.isNew) return 'New';
  if (actor.isReturning) return 'Returning';
  if (!actor.recentCount && !actor.olderCount) return 'No activity';
  // Too small a difference to call a trend: show the count, not a percentage
  if (actor.countDelta !== 0 && Math.abs(actor.countDelta) < MIN_TREND_DIFFERENCE) {
    const n = actor.countDelta;
    return `${n > 0 ? '+' : ''}${n} incident${Math.abs(n) === 1 ? '' : 's'}`;
  }
  return `${actor.change > 0 ? '+' : ''}${Math.round(actor.change * 100)}%`;
}

// ─────────────────────────────────────────────────────────────────────────────
// Incident sparkline
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Incidents per month over the last 24 months. The two windows the trend
 * compares are shaded: the prior 6 months in grey, the last 6 in the trend
 * colour. Bars outside the windows are dimmed.
 */
function IncidentSparkline({ actor }) {
  const W = 200;
  const H = 36;
  const barW = W / SPARK_MONTHS;
  const max = Math.max(1, ...actor.monthly);
  const priorStart = SPARK_MONTHS - TREND_WINDOW_MONTHS * 2;
  const recentStart = SPARK_MONTHS - TREND_WINDOW_MONTHS;
  const trend = TREND_BY_KEY[actor.trend];
  const color = colorFor(actor.type);
  const pct = (i) => `${(i / SPARK_MONTHS) * 100}%`;
  const windowWidth = pct(TREND_WINDOW_MONTHS);

  const change = formatChange(actor);

  return (
    <div className="velocity-spark">
      <div className="velocity-spark-title">Incidents / month · last 24 mo</div>
      <svg
        className="velocity-sparkline"
        viewBox={`0 0 ${W} ${H}`}
        preserveAspectRatio="none"
        role="img"
        aria-label={`Monthly incidents, last 24 months: ${actor.monthly.join(', ')}`}
      >
        <rect x={priorStart * barW} y="0" width={TREND_WINDOW_MONTHS * barW} height={H} fill="#94a3b8" opacity="0.16" />
        <rect x={recentStart * barW} y="0" width={TREND_WINDOW_MONTHS * barW} height={H} fill={trend.color} opacity="0.14" />
        {actor.monthly.map((n, i) => n > 0 && (
          <rect
            key={i}
            x={i * barW + 1}
            y={H - Math.max(2, (n / max) * (H - 4))}
            width={barW - 2}
            height={Math.max(2, (n / max) * (H - 4))}
            fill={color}
            opacity={i >= priorStart ? 1 : 0.4}
          />
        ))}
        <line x1="0" y1={H - 0.5} x2={W} y2={H - 0.5} stroke="#334155" strokeWidth="1" />
      </svg>
      <div className="velocity-spark-axis">
        <span style={{ left: 0 }}>24 mo ago</span>
        <span className="velocity-spark-window" style={{ left: pct(priorStart), width: windowWidth }}>prior 6</span>
        <span className="velocity-spark-window" style={{ left: pct(recentStart), width: windowWidth, color: trend.color }}>last 6</span>
      </div>
      <div className="velocity-spark-summary">
        <span>{actor.olderCount} → <strong style={{ color: trend.color }}>{actor.recentCount}</strong> incidents</span>
        <strong style={{ color: trend.color }}>{change}</strong>
      </div>
    </div>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// Details panel
// ─────────────────────────────────────────────────────────────────────────────

/**
 * The actor's score over the last 24 months on the same scale as the radar:
 * each band is a ring, CRITICAL at the top.
 */
function ScoreHistoryChart({ history, color }) {
  const W = 260;
  const H = 96;
  const band = H / RINGS.length;
  const x = (monthsAgo) => (1 - monthsAgo / HISTORY_MONTHS) * W;
  let d = '';
  let pen = false;
  for (const { monthsAgo, score } of history) {
    if (score === null) { pen = false; continue; }
    d += `${pen ? 'L' : 'M'}${x(monthsAgo).toFixed(1)},${scoreToRadius(score, H).toFixed(1)}`;
    pen = true;
  }
  const now = history[history.length - 1];
  return (
    <>
      <svg className="velocity-history" viewBox={`0 0 ${W} ${H}`} role="img" aria-label="Velocity score over the last 24 months">
        {RINGS.map((ring, i) => (
          <g key={ring.label}>
            <rect x="0" y={i * band} width={W} height={band} fill={i % 2 ? '#0f172a' : '#131c2e'} />
            <text x="4" y={i * band + 10} className="velocity-history-band">{ring.label}</text>
          </g>
        ))}
        <path d={d} fill="none" stroke={color} strokeWidth="1.5" strokeLinejoin="round" />
        {now.score !== null && <circle cx={W} cy={scoreToRadius(now.score, H)} r="3.5" fill={color} />}
      </svg>
      <div className="velocity-spark-axis">
        <span style={{ left: 0 }}>24 mo ago</span>
        <span style={{ right: 0 }}>now</span>
      </div>
    </>
  );
}

function ActorDetails({ actor, history, onClose }) {
  const color = colorFor(actor.type);
  const trend = TREND_BY_KEY[actor.trend];
  const rows = [
    ['Ring', ringFor(actor.velocityScore)],
    ['Velocity score', actor.velocityScore.toFixed(2), '#00ff66'],
    ['Trend', <><TrendIcon trend={actor.trend} color={trend.color} />{trend.label} ({formatChange(actor)})</>, trend.color],
    ['Severity (12 mo)', formatScore(actor.severity)],
    ['Avg impact (12 mo)', formatScore(actor.avgImpact)],
    ['Avg sophistication (12 mo)', formatScore(actor.avgSophistication)],
    ['Incidents', `${actor.totalCount} total · ${actor.recentCount} in last 6 mo`],
    ['First seen', formatMonth(actor.firstMonth)],
    ['Last active', `${formatMonth(actor.lastMonth)} · ${formatMonthsAgo(actor.monthsSinceLast)}`],
    ['Frequency', `${actor.frequency.toFixed(2)}/mo`],
    ['Recency factor', `${(actor.recencyFactor * 100).toFixed(0)}%`, recencyColor(actor.recencyFactor)],
  ];
  const cell = (v) => (v === null ? '—' : Math.round(v));

  return (
    <aside className="velocity-details" aria-label={`Details for ${actor.id}`}>
      <div className="velocity-details-head">
        <div>
          <div className="velocity-tooltip-name">{actor.id}</div>
          <div className="velocity-tooltip-type" style={{ color }}>{actor.type}</div>
        </div>
        <button className="velocity-details-close" onClick={onClose} aria-label="Close details" title="Close (Esc)">
          <X size={14} />
        </button>
      </div>

      {rows.map(([label, value, valueColor]) => (
        <div key={label} className="velocity-tooltip-row">
          <span>{label}</span>
          <span className="velocity-tooltip-val" style={valueColor ? { color: valueColor } : undefined}>{value}</span>
        </div>
      ))}

      <div className="velocity-spark">
        <div className="velocity-spark-title">Position · last 24 months</div>
        <ScoreHistoryChart history={history} color={color} />
      </div>

      <IncidentSparkline actor={actor} />

      <div className="velocity-spark">
        <div className="velocity-spark-title">Incidents ({actor.incidents.length})</div>
        <table className="velocity-incidents">
          <thead>
            <tr><th>ID</th><th>Date</th><th>Imp.</th><th>Soph.</th><th>Sev.</th></tr>
          </thead>
          <tbody>
            {actor.incidents.map(inc => (
              <tr key={inc.id}>
                <td>{inc.id}</td>
                <td>{inc.date}</td>
                <td>{cell(inc.impact)}</td>
                <td>{cell(inc.sophistication)}</td>
                <td>{inc.impact === null && inc.sophistication === null ? '—' : Math.round(incidentSeverity(inc))}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </aside>
  );
}

/** Small and large triangle: the size key shown on the radar. */
function SizeKeyIcon() {
  return (
    <svg className="velocity-trend-icon" width="26" height="12" viewBox="0 0 26 12" aria-hidden="true">
      <polygon points="1,8 7,6 7,10" fill="#94a3b8" />
      <polygon points="11,6 25,1 25,11" fill="#94a3b8" />
    </svg>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// Component
// ─────────────────────────────────────────────────────────────────────────────

const REDUCED_MOTION_QUERY = '(prefers-reduced-motion: reduce)';

/** True while the system asks for reduced motion. */
function usePrefersReducedMotion() {
  const [reduced, setReduced] = useState(() => window.matchMedia(REDUCED_MOTION_QUERY).matches);
  useEffect(() => {
    const query = window.matchMedia(REDUCED_MOTION_QUERY);
    const onChange = () => setReduced(query.matches);
    query.addEventListener('change', onChange);
    return () => query.removeEventListener('change', onChange);
  }, []);
  return reduced;
}

export default function ThreatVelocityRadar({ data }) {
  const canvasRef = useRef(null);
  const sceneRef = useRef(null);
  const tooltipRef = useRef(null);
  const pointerRef = useRef({ x: 0, y: 0 });
  const reducedMotion = usePrefersReducedMotion();
  const [size, setSize] = useState({ width: 0, height: 0 });
  const [hoveredId, setHoveredId] = useState(null);
  const [selectedId, setSelectedId] = useState(null);
  const [sizeBy, setSizeBy] = useState(readSizeMode);

  // Filters (null = no filter)
  const [topN, setTopN] = useState(10);
  const [activeTypes, setActiveTypes] = useState(null);
  const [activeTrends, setActiveTrends] = useState(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [showTopNDropdown, setShowTopNDropdown] = useState(false);

  const actorVelocity = useMemo(() => computeActorVelocity(data), [data]);

  const typeCounts = useMemo(() => {
    const counts = new Map();
    actorVelocity.forEach(a => counts.set(a.type, (counts.get(a.type) || 0) + 1));
    return counts;
  }, [actorVelocity]);

  const availableTypes = useMemo(() => [...typeCounts.keys()].sort(), [typeCounts]);

  const sectors = useMemo(
    () => buildSectors(activeTypes ? availableTypes.filter(t => activeTypes.has(t)) : availableTypes),
    [availableTypes, activeTypes]
  );

  // Already sorted by velocity, descending
  const filteredActors = useMemo(
    () => actorVelocity.filter(a =>
      (!activeTypes || activeTypes.has(a.type)) && (!activeTrends || activeTrends.has(a.trend))
    ),
    [actorVelocity, activeTypes, activeTrends]
  );

  // Top-N applies per actor type
  const limit = topN === 'All' ? MAX_PER_TYPE : topN;
  const displayedActors = useMemo(() => {
    const byType = new Map();
    filteredActors.forEach(a => {
      if (!byType.has(a.type)) byType.set(a.type, []);
      byType.get(a.type).push(a);
    });
    return [...byType.keys()].sort().flatMap(type => byType.get(type).slice(0, limit));
  }, [filteredActors, limit]);

  // Incident counts are scaled against all actors, so sizes don't jump with filters
  const maxIncidents = useMemo(() => Math.max(1, ...actorVelocity.map(a => a.totalCount)), [actorVelocity]);

  useEffect(() => {
    try { localStorage.setItem(SIZE_MODE_STORAGE_KEY, sizeBy); } catch { /* not persisted; fine */ }
  }, [sizeBy]);

  // Pixel layout, recomputed only when the data, filters or canvas size change
  const layout = useMemo(
    () => (size.width ? layoutScene(displayedActors, sectors, size.width, size.height, { sizeBy, maxIncidents }) : null),
    [displayedActors, sectors, size, sizeBy, maxIncidents]
  );

  const isSearching = searchQuery.trim().length > 0;
  const searchMatchId = useMemo(() => {
    if (!isSearching) return null;
    const q = searchQuery.trim().toLowerCase();
    return displayedActors.find(a => a.id.toLowerCase().includes(q))?.id ?? null;
  }, [isSearching, searchQuery, displayedActors]);

  const trendCounts = useMemo(() => {
    const counts = Object.fromEntries(TRENDS.map(t => [t.key, 0]));
    actorVelocity.forEach(a => { counts[a.trend]++; });
    return counts;
  }, [actorVelocity]);
  const topActor = filteredActors[0];

  // The selection closes by itself if filters hide the actor
  const selectedActor = useMemo(
    () => displayedActors.find(a => a.id === selectedId) ?? null,
    [displayedActors, selectedId]
  );
  const history = useMemo(() => (selectedActor ? scoreHistory(selectedActor) : null), [selectedActor]);
  const path = useMemo(
    () => (layout && selectedActor ? layoutPath(layout, selectedActor.id, history) : null),
    [layout, selectedActor, history]
  );

  // The tooltip shows the hovered actor, if the filters still display it
  const hoveredActor = useMemo(
    () => displayedActors.find(a => a.id === hoveredId) ?? null,
    [displayedActors, hoveredId]
  );

  // The animation loop reads the latest scene from a ref, so hover and filter
  // changes don't restart it (which would reset the sweep). With reduced
  // motion there is no loop: the radar is drawn once, still, on every change.
  useEffect(() => {
    sceneRef.current = layout && {
      layout, hoveredId, searchMatchId, isSearching, path,
      selectedId: selectedActor?.id ?? null,
    };
    if (reducedMotion && sceneRef.current) {
      const canvas = canvasRef.current;
      drawRadar(canvas.getContext('2d'), canvas, sceneRef.current, null);
    }
  }, [layout, hoveredId, searchMatchId, isSearching, selectedActor, path, reducedMotion]);

  useEffect(() => {
    const canvas = canvasRef.current;
    const observer = new ResizeObserver(([entry]) => {
      const { width, height } = entry.contentRect;
      setSize(prev => (prev.width === width && prev.height === height ? prev : { width, height }));
    });
    observer.observe(canvas);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    if (reducedMotion) return;
    const canvas = canvasRef.current;
    const ctx = canvas.getContext('2d');
    let lastTime = performance.now();
    let rafId;

    const tick = (time) => {
      rafId = requestAnimationFrame(tick);
      const elapsed = time - lastTime;
      if (elapsed < FRAME_INTERVAL || !sceneRef.current) return;
      lastTime = time - (elapsed % FRAME_INTERVAL);
      drawRadar(ctx, canvas, sceneRef.current, time);
    };

    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
  }, [reducedMotion]);

  /** The actor whose marker edge is nearest the pointer, within HIT_RADIUS. */
  const actorAt = useCallback((e) => {
    const rect = canvasRef.current.getBoundingClientRect();
    const mouseX = e.clientX - rect.left;
    const mouseY = e.clientY - rect.top;
    let nearest = null;
    let nearestDist = HIT_RADIUS;
    if (layout) {
      const { cx, cy } = layout.geometry;
      for (const dot of layout.dots) {
        const dist = Math.hypot(mouseX - (cx + dot.x), mouseY - (cy + dot.y)) - dot.extent;
        if (dist < nearestDist) {
          nearest = dot.actor;
          nearestDist = dist;
        }
      }
    }
    return { actor: nearest, mouseX, mouseY };
  }, [layout]);

  // The tooltip follows the pointer without re-rendering: its position is
  // written straight to the element, beside the pointer and inside the radar.
  // Its height depends on its content, so it is measured each time.
  const positionTooltip = useCallback(() => {
    const el = tooltipRef.current;
    if (!el) return;
    const { x, y } = pointerRef.current;
    const maxTop = el.parentElement.clientHeight - el.offsetHeight - 8;
    const maxLeft = el.parentElement.clientWidth - el.offsetWidth - 8;
    el.style.top = `${Math.max(8, Math.min(y - 10, maxTop))}px`;
    el.style.left = `${Math.max(8, Math.min(x + 16, maxLeft))}px`;
  }, []);

  // Only a change of hovered actor re-renders; moving over the same one doesn't
  const handleMouseMove = useCallback((e) => {
    const { actor, mouseX, mouseY } = actorAt(e);
    canvasRef.current.style.cursor = actor ? 'pointer' : 'default';
    pointerRef.current = { x: mouseX, y: mouseY };
    setHoveredId(actor?.id ?? null);
    positionTooltip();
  }, [actorAt, positionTooltip]);

  // Place the tooltip as soon as it appears or its content changes
  useLayoutEffect(positionTooltip, [hoveredActor, positionTooltip]);

  // Click an actor to open its details; click it again or empty space to close
  const handleClick = useCallback((e) => {
    const { actor } = actorAt(e);
    setSelectedId(prev => (actor && actor.id !== prev ? actor.id : null));
  }, [actorAt]);

  useEffect(() => {
    if (!selectedActor) return;
    const onKey = (e) => { if (e.key === 'Escape') setSelectedId(null); };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [selectedActor]);

  const handleMouseLeave = useCallback(() => setHoveredId(null), []);

  // Close the Top-N dropdown on any outside click
  useEffect(() => {
    if (!showTopNDropdown) return;
    const close = () => setShowTopNDropdown(false);
    document.addEventListener('click', close);
    return () => document.removeEventListener('click', close);
  }, [showTopNDropdown]);

  return (
    <div className="panel velocity-radar-widget">
      <div className="velocity-radar-header">
        <h3 className="panel-title">
          <Radar size={16} /> THREAT VELOCITY RADAR
        </h3>
        <div className="velocity-radar-stats">
          {topActor && (
            <div className="velocity-stat-card velocity-stat-top">
              <span className="velocity-stat-value">{topActor.id}</span>
              <span className="velocity-stat-label">{'⚡'} Highest Velocity</span>
            </div>
          )}
          <div className="velocity-stat-card velocity-stat-showing">
            <span className="velocity-stat-value">
              {displayedActors.length}
              <span className="velocity-stat-total">/{filteredActors.length}</span>
            </span>
            <span className="velocity-stat-label">Showing / Total</span>
          </div>
        </div>
      </div>

      <div className="velocity-filter-bar">
        <div className="velocity-filter-group">
          <span className="velocity-filter-label">Type:</span>
          {availableTypes.map(type => {
            const isActive = !activeTypes || activeTypes.has(type);
            const color = colorFor(type);
            return (
              <button
                key={type}
                className={`velocity-filter-pill ${isActive ? 'active' : ''}`}
                style={{ '--pill-color': color, borderColor: isActive ? color : 'transparent' }}
                onClick={() => setActiveTypes(prev => toggleFilter(prev, type))}
              >
                <span className="velocity-filter-pill-dot" style={{ backgroundColor: color, opacity: isActive ? 1 : 0.3 }} />
                {type}
                <span className="velocity-filter-count">{typeCounts.get(type)}</span>
              </button>
            );
          })}
        </div>

        <div className="velocity-filter-group">
          <span className="velocity-filter-label">Trend:</span>
          {TRENDS.map(t => {
            const isActive = !activeTrends || activeTrends.has(t.key);
            return (
              <button
                key={t.key}
                className={`velocity-filter-pill ${isActive ? 'active' : ''}`}
                style={{ '--pill-color': t.color, borderColor: isActive ? t.color : 'transparent' }}
                onClick={() => setActiveTrends(prev => toggleFilter(prev, t.key))}
              >
                <TrendIcon trend={t.key} color={t.color} />
                {t.label}
                <span className="velocity-filter-count">{trendCounts[t.key]}</span>
              </button>
            );
          })}
        </div>

        <div className="velocity-filter-right">
          <div className="velocity-filter-group">
            <span className="velocity-filter-label" id="velocity-size-label">Size:</span>
            <div className="velocity-size-switch" role="radiogroup" aria-labelledby="velocity-size-label">
              {SIZE_MODES.map(mode => (
                <button
                  key={mode.key}
                  role="radio"
                  aria-checked={sizeBy === mode.key}
                  className={`velocity-size-option ${sizeBy === mode.key ? 'active' : ''}`}
                  onClick={() => setSizeBy(mode.key)}
                >
                  {mode.label}
                </button>
              ))}
            </div>
          </div>

          <div className="velocity-search-wrap">
            <Search size={13} className="velocity-search-icon" />
            <input
              type="text"
              className="velocity-search-input"
              placeholder="Search actor..."
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
            />
          </div>

          <div className="velocity-topn-wrap">
            <button
              className="velocity-topn-btn"
              onClick={(e) => { e.stopPropagation(); setShowTopNDropdown(open => !open); }}
            >
              Top {limit} <ChevronDown size={12} />
            </button>
            {showTopNDropdown && (
              <div className="velocity-topn-dropdown">
                {TOP_N_OPTIONS.map(n => (
                  <button
                    key={n}
                    className={`velocity-topn-option ${topN === n ? 'active' : ''}`}
                    onClick={() => setTopN(n)}
                  >
                    {n === 'All' ? `All (max ${MAX_PER_TYPE})` : `Top ${n}`}
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>

      <div className="velocity-radar-body">
        <div className="velocity-radar-stage">
          <canvas
            ref={canvasRef}
            className="velocity-radar-canvas"
            onMouseMove={handleMouseMove}
            onMouseLeave={handleMouseLeave}
            onClick={handleClick}
          />

          <div className="velocity-radar-key">
            <span className="velocity-key-item"><SizeKeyIcon /> {SIZE_MODES.find(m => m.key === sizeBy).legend}</span>
            <span className="velocity-key-item">Click an actor for details and its 24-month path</span>
          </div>

          {hoveredActor && (
            <div ref={tooltipRef} className="velocity-radar-tooltip">
              <div className="velocity-tooltip-name">{hoveredActor.id}</div>
              <div className="velocity-tooltip-type" style={{ color: colorFor(hoveredActor.type) }}>
                {hoveredActor.type}
              </div>
              {[
                ['Ring', ringFor(hoveredActor.velocityScore)],
                ['Velocity Score', hoveredActor.velocityScore.toFixed(2), '#00ff66'],
                ['Trend', <><TrendIcon trend={hoveredActor.trend} color={TREND_BY_KEY[hoveredActor.trend].color} />{TREND_BY_KEY[hoveredActor.trend].label} ({formatChange(hoveredActor)})</>, TREND_BY_KEY[hoveredActor.trend].color],
                ['Severity (12 mo)', formatScore(hoveredActor.severity)],
                ['Incidents', hoveredActor.totalCount],
              ].map(([label, value, color]) => (
                <div key={label} className="velocity-tooltip-row">
                  <span>{label}</span>
                  <span className="velocity-tooltip-val" style={color ? { color } : undefined}>{value}</span>
                </div>
              ))}
              <div className="velocity-tooltip-hint">Click for details</div>
            </div>
          )}
        </div>

        {selectedActor && (
          <ActorDetails actor={selectedActor} history={history} onClose={() => setSelectedId(null)} />
        )}
      </div>
    </div>
  );
}
