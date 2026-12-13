export const CALENDAR_URL = 'https://tradingeconomics.com/united-states/calendar';
export const BIQUOTE_URL = 'https://biquote.io/docs/#calendar';
export const CALENDAR_REFRESH_MS = 15 * 60_000;
export const CALENDAR_MAX_AGE_MS = 6 * 60 * 60_000;

export function calendarApiUrl(now = Date.now()) {
  const date = stamp => new Date(stamp).toISOString().slice(0, 10);
  return 'https://api.tradingeconomics.com/calendar/country/united%20states/' +
    date(now) + '/' + date(now + 8 * 24 * 60 * 60_000) + '?importance=3';
}

function eventUrl(path) {
  return /^\/united-states\/[a-z0-9-]+$/.test(path) ? 'https://tradingeconomics.com' + path : CALENDAR_URL;
}

export function parseCalendarApi(rows) {
  if (!Array.isArray(rows)) throw new Error('Unrecognized calendar data');
  const events = new Map();
  for (const row of rows) {
    if (row?.Country?.toLowerCase() !== 'united states' || Number(row.Importance) !== 3) continue;
    const id = String(row.CalendarId ?? '');
    const date = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z?$/.test(row.Date) ? row.Date : '';
    const at = Date.parse(date.endsWith('Z') ? date : date + 'Z');
    const name = typeof row.Event === 'string' && row.Event.trim().slice(0, 140);
    if (!id || !name || !Number.isFinite(at)) throw new Error('Unrecognized high-impact calendar row');
    events.set(id, { id, name, day: date.slice(0, 10), at: String(row.DateSpan) === '0' ? at : null, url: eventUrl(row.URL) });
  }
  return [...events.values()];
}

export function biquoteCalendarUrl(now = Date.now()) {
  const day = 24 * 60 * 60_000;
  const query = new URLSearchParams({
    countries: 'US',
    importance: 'high',
    from: new Date(now - day).toISOString(),
    to: new Date(now + 8 * day).toISOString(),
    limit: '200'
  });
  return 'https://biquote.io/api/calendar?' + query;
}

export function parseBiquoteCalendar(rows) {
  if (!Array.isArray(rows)) throw new Error('Unrecognized Biquote calendar data');
  const events = new Map();
  for (const row of rows) {
    if (row?.countryCode !== 'US' || row.importance !== 'high') continue;
    const id = typeof row.id === 'string' && row.id;
    const name = typeof row.name === 'string' && row.name.trim().slice(0, 140);
    const date = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/.test(row.time) ? row.time : '';
    const at = Date.parse(date);
    if (!id || !name || !Number.isFinite(at)) throw new Error('Unrecognized high-impact Biquote row');
    const url = URL.canParse(row.sourceUrl) ? new URL(row.sourceUrl) : null;
    const link = url?.protocol === 'https:' && !url.username && !url.password ? url.href : BIQUOTE_URL;
    events.set(id, { id, name, day: date.slice(0, 10), at: row.timeMode === 'exact' ? at : null, url: link });
  }
  return [...events.values()];
}
