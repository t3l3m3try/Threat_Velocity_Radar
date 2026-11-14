/**
 * The radar's dataset: two CSV files in the project's data/ folder, bundled
 * by Vite as text. Saving either file reloads the page in dev.
 *
 *   data/threat_actors.csv   id,type
 *   data/incidents.csv       id,date,threat_actor,impact,sophistication
 *                            (date DD/MM/YYYY; one actor per incident; impact and
 *                            sophistication are optional scores from 0 to 100)
 */
import actorsCsv from '../data/threat_actors.csv?raw';
import incidentsCsv from '../data/incidents.csv?raw';
import { parseDate } from './dates';

/** Parses CSV text with a header row into objects keyed by column name. */
function parseCsv(text) {
  const rows = [];
  let row = [];
  let field = '';
  let quoted = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') { field += '"'; i++; }
      else if (ch === '"') quoted = false;
      else field += ch;
    } else if (ch === '"') {
      quoted = true;
    } else if (ch === ',') {
      row.push(field);
      field = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else {
      field += ch;
    }
  }
  if (field || row.length) {
    row.push(field);
    rows.push(row);
  }

  const [header = [], ...records] = rows.filter(r => r.some(cell => cell.trim()));
  const keys = header.map(h => h.trim());
  return records.map(r => Object.fromEntries(keys.map((k, i) => [k, (r[i] ?? '').trim()])));
}

/** A 0–100 score, or null when the cell is blank or not a valid score. */
const toScore = (value = '') => {
  const n = value.trim() === '' ? NaN : Number(value);
  return n >= 0 && n <= 100 ? n : null;
};

const incidentRows = parseCsv(incidentsCsv);

export const dataset = {
  threatActors: parseCsv(actorsCsv).map(({ id, type }) => ({ id, type })),
  incidents: incidentRows.map(({ id, date, threat_actor: actor, impact, sophistication }) => ({
    id,
    date,
    actor,
    impact: toScore(impact),
    sophistication: toScore(sophistication),
  })),
};

// The CSVs are edited by hand, so point out rows the radar will skip or misfile
{
  const known = new Set(dataset.threatActors.map(a => a.id));
  const repeated = (ids) => {
    const seen = new Set();
    const again = new Set();
    for (const id of ids) (seen.has(id) ? again : seen).add(id);
    return [...again];
  };

  // The radar works in whole months, so "future" means after the current month
  const today = new Date();
  const thisMonth = today.getFullYear() * 12 + today.getMonth();
  const badDates = [];
  const futureDates = [];
  for (const { id, date } of dataset.incidents) {
    const parsed = parseDate(date);
    if (!parsed) badDates.push(id);
    else if (parsed.year * 12 + parsed.month - 1 > thisMonth) futureDates.push(id);
  }

  const noActor = dataset.incidents.filter(i => !i.actor).map(i => i.id);
  const unknownActors = [...new Set(dataset.incidents.map(i => i.actor).filter(a => a && !known.has(a)))];
  const repeatedIncidents = repeated(dataset.incidents.map(i => i.id));
  const repeatedActors = repeated(dataset.threatActors.map(a => a.id));
  if (badDates.length) console.warn('incidents.csv: dates that are not real DD/MM/YYYY dates (skipped):', badDates);
  if (futureDates.length) console.warn('incidents.csv: dates after the current month (not counted until then):', futureDates);
  if (repeatedIncidents.length) console.warn('incidents.csv: incident ids used more than once (every row is still counted):', repeatedIncidents);
  if (repeatedActors.length) console.warn("threat_actors.csv: actors listed more than once (the last row's type is used):", repeatedActors);
  if (noActor.length) console.warn('incidents.csv: incidents without a threat_actor (skipped):', noActor);
  const badScores = incidentRows
    .filter(r => [r.impact, r.sophistication].some(v => v && toScore(v) === null))
    .map(r => r.id);
  if (badScores.length) console.warn('incidents.csv: impact/sophistication not 0–100 (treated as unscored):', badScores);
  if (unknownActors.length) console.warn('incidents.csv: actors missing from threat_actors.csv (shown as "Unknown"):', unknownActors);
}
