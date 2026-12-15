// next_open_ist (BD-42): "the next shift start within 7 days as an ISO timestamp with +05:30", e.g.
// 2026-12-15T18:30:00+05:30. The string already holds the IST wall-clock time, so it is read as text: no host
// time zone (CLAUDE.md §6) and no Intl locale data (its "pm" casing differs between ICU versions).
// Same IST day as `nowMs` -> "6:30 PM"; another day -> "Wed 16 Dec, 11:30 AM". Anything else is returned trimmed.
const SHAPE = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::\d{2})?\+05:30$/;
const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const IST_OFFSET_MS = 330 * 60_000;

/** YYYY-MM-DD of an instant in IST (IST has no daylight saving). */
function istDate(ms: number): string {
  return new Date(ms + IST_OFFSET_MS).toISOString().slice(0, 10);
}

export function formatNextOpenIst(raw: string, nowMs: number = Date.now()): string {
  const text = raw.trim();
  const m = SHAPE.exec(text);
  if (!m) return text;
  const [, y, mo, d, h, mi] = m.map(Number) as [number, number, number, number, number, number];
  const day = new Date(Date.UTC(y, mo - 1, d));
  if (mo < 1 || mo > 12 || h > 23 || mi > 59 || day.getUTCDate() !== d) return text;
  const time = `${h % 12 === 0 ? 12 : h % 12}:${String(mi).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`;
  if (text.slice(0, 10) === istDate(nowMs)) return time;
  return `${DAYS[day.getUTCDay()]} ${d} ${MONTHS[mo - 1]}, ${time}`;
}
