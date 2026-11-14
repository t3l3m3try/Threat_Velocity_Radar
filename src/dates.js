/**
 * 'DD/MM/YYYY' → { day, month, year }, or null when the text is not in that
 * format or is not a real calendar date (31/02/2026, 05/13/2026).
 */
export function parseDate(text) {
  const match = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(text?.trim() ?? '');
  if (!match) return null;
  const [day, month, year] = match.slice(1).map(Number);
  const date = new Date(year, month - 1, day);
  const real = date.getFullYear() === year && date.getMonth() === month - 1 && date.getDate() === day;
  return real ? { day, month, year } : null;
}
