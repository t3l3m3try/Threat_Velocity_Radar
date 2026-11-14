/**
 * Synthetic test-data generator for the Threat Velocity Radar.
 *
 * Writes the radar's local dataset (see src/dataset.js):
 *   data/threat_actors.csv   id,type
 *   data/incidents.csv       id,date,threat_actor,impact,sophistication
 *                            (DD/MM/YYYY; one actor per incident; scores 0–100, optional)
 *
 * Dates are relative to the current month so every trend class is always
 * represented. Output is deterministic for a given seed and month.
 *
 * Usage: npm run test-data [-- --seed 42]
 */
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname  = path.dirname(__filename);
const DATA_DIR = path.join(__dirname, '..', 'data');

const args = process.argv.slice(2);
const seedIdx = args.indexOf('--seed');
const SEED = seedIdx !== -1 ? parseInt(args[seedIdx + 1], 10) || 42 : 42;

// Mulberry32 — small seeded PRNG so the dataset is reproducible
function makeRng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const rand = makeRng(SEED);
const randInt = (min, max) => min + Math.floor(rand() * (max - min + 1));

// ─────────────────────────────────────────────────────────────────────────────
// Activity profiles: each returns a list of "months ago" values (0 = current)
// ─────────────────────────────────────────────────────────────────────────────

const PROFILES = {
  // Heavy in last 6 months, light in the 6 before → accelerating
  accelerating: () => [
    ...Array.from({ length: randInt(6, 16) }, () => randInt(0, 5)),
    ...Array.from({ length: randInt(1, 4) }, () => randInt(6, 11)),
  ],
  // Only active recently, nothing older → new & accelerating
  emerging: () => Array.from({ length: randInt(2, 8) }, () => randInt(0, 4)),
  // About one incident a month for a year → stable (change within ±25%)
  steady: () => [
    ...Array.from({ length: 12 }, (_, i) => i),
    ...Array.from({ length: randInt(0, 1) }, () => randInt(0, 11)),
  ],
  // Heavy 6–12 months ago, little since → decelerating
  decelerating: () => [
    ...Array.from({ length: randInt(6, 14) }, () => randInt(6, 11)),
    ...Array.from({ length: randInt(0, 2) }, () => randInt(2, 5)),
  ],
  // Long history with one recent incident → usually decelerating, far out
  veteran: () => [
    randInt(0, 11),
    ...Array.from({ length: randInt(5, 20) }, () => randInt(12, 60)),
  ],
  // A handful of scattered incidents over several years → any trend
  sporadic: () => Array.from({ length: randInt(1, 4) }, () => randInt(0, 60)),
};

// ─────────────────────────────────────────────────────────────────────────────
// Real, publicly reported group names (short forms) so the radar looks
// familiar. Their incidents and trends below are SYNTHETIC — they say nothing
// about the groups' actual activity. 'Ransomware' has no dedicated colour in
// the radar, so it exercises the DEFAULT_COLOR fallback.
// ─────────────────────────────────────────────────────────────────────────────

const ACTOR_TYPES = {
  'Advanced Actors': ['APT28', 'APT29', 'APT41', 'Lazarus', 'Turla', 'Kimsuky'],
  'Cyber Criminals': ['FIN7', 'FIN11', 'TA505', 'TA577', 'Evil Corp'],
  'Hacktivists':     ['KillNet', 'NoName057', 'GhostSec', 'SiegedSec', 'IT Army'],
  'Ransomware':      ['LockBit', 'Akira', 'Cl0p', 'BlackCat'],
};

// Plausible severity per actor type, as [min, max] on the 0–100 scale
const SEVERITY = {
  'Advanced Actors': { impact: [40, 95], sophistication: [70, 100] },
  'Cyber Criminals': { impact: [30, 80], sophistication: [35, 75] },
  'Hacktivists':     { impact: [5, 45],  sophistication: [5, 35] },
  'Ransomware':      { impact: [55, 100], sophistication: [50, 85] },
};
// Share of incidents left unscored, to exercise the optional columns
const UNSCORED_RATE = 0.05;

// Profiles are dealt round-robin across all actors so every one appears and
// each actor type gets a mix
const PROFILE_ORDER = ['accelerating', 'decelerating', 'steady', 'veteran', 'emerging', 'sporadic'];

// Every actor has at least one incident in the last 12 months
const ACTIVE_WINDOW_MONTHS = 12;
let profileIndex = 0;

// ─────────────────────────────────────────────────────────────────────────────
// Build dataset
// ─────────────────────────────────────────────────────────────────────────────

const now = new Date();
const pad = (n) => String(n).padStart(2, '0');

function monthsAgoToDate(monthsAgo) {
  const d = new Date(now.getFullYear(), now.getMonth() - monthsAgo, 1);
  // Day is ignored by the radar; keep it within the past for the current month
  const maxDay = monthsAgo === 0 ? now.getDate() : 28;
  return { day: randInt(1, maxDay), month: d.getMonth() + 1, year: d.getFullYear() };
}

const threatActors = [];
const actorEvents = []; // [{ actorId, monthsAgo }]

Object.entries(ACTOR_TYPES).forEach(([type, names]) => {
  for (const id of names) {
    const profile = PROFILE_ORDER[profileIndex++ % PROFILE_ORDER.length];
    threatActors.push({ id, type });
    const months = PROFILES[profile]();
    if (!months.some(m => m < ACTIVE_WINDOW_MONTHS)) months.push(randInt(0, ACTIVE_WINDOW_MONTHS - 1));
    months.forEach(monthsAgo => actorEvents.push({ actorId: id, monthsAgo }));
  }
});

// One incident per event, each attributed to a single actor
const typeById = new Map(threatActors.map(a => [a.id, a.type]));
const score = ([min, max]) => (rand() < UNSCORED_RATE ? '' : String(randInt(min, max)));
const incidents = actorEvents.map(({ actorId, monthsAgo }) => {
  const severity = SEVERITY[typeById.get(actorId)];
  return {
    ...monthsAgoToDate(monthsAgo),
    actor: actorId,
    impact: score(severity.impact),
    sophistication: score(severity.sophistication),
  };
});

incidents.sort((a, b) => (a.year - b.year) || (a.month - b.month) || (a.day - b.day));

// Quote a CSV field only when it needs it
const csvField = (value) => (/[",\n\r]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value);
const toCsv = (header, rows) => [header, ...rows].map(r => r.map(csvField).join(',')).join('\n') + '\n';

const actorRows = threatActors.map(({ id, type }) => [id, type]);
const incidentRows = incidents.map((inc, i) => [
  `TEST-INC-${String(i + 1).padStart(5, '0')}`,
  `${pad(inc.day)}/${pad(inc.month)}/${inc.year}`,
  inc.actor,
  inc.impact,
  inc.sophistication,
]);

fs.mkdirSync(DATA_DIR, { recursive: true });
fs.writeFileSync(path.join(DATA_DIR, 'threat_actors.csv'), toCsv(['id', 'type'], actorRows));
fs.writeFileSync(path.join(DATA_DIR, 'incidents.csv'), toCsv(['id', 'date', 'threat_actor', 'impact', 'sophistication'], incidentRows));

console.log(
  `🧪 Generated ${incidentRows.length} test incidents for ${actorRows.length} actors ` +
  `(seed ${SEED}) → data/threat_actors.csv, data/incidents.csv`
);
