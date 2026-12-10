// IST wall clock from epoch ms, via an explicit 'Asia/Kolkata' zone (CLAUDE.md §6) — never the host TZ.
// Calendar arithmetic on 'YYYY-MM-DD' strings is done in UTC, where it has no DST or host-TZ effects.

export interface IstNow { dateIst: string; prevDateIst: string; dayOfWeek: number; hour: number; minute: number; epochMs: number }

const FMT = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
});
const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

export function parseDateIst(dateIst: string): number {
  const m = DATE_RE.exec(dateIst);
  if (!m) throw new RangeError(`bad IST date ${dateIst}`);
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const t = Date.UTC(y, mo - 1, d);
  const back = new Date(t);
  if (back.getUTCFullYear() !== y || back.getUTCMonth() !== mo - 1 || back.getUTCDate() !== d) throw new RangeError(`bad IST date ${dateIst}`);
  return t;
}
export const addDaysIst = (dateIst: string, days: number): string => new Date(parseDateIst(dateIst) + days * 86_400_000).toISOString().slice(0, 10);
export const dayOfWeekIst = (dateIst: string): number => new Date(parseDateIst(dateIst)).getUTCDay();

export function istClock(epochMs: number): IstNow {
  if (!Number.isSafeInteger(epochMs)) throw new RangeError(`bad epochMs ${epochMs}`);
  const p = Object.fromEntries(FMT.formatToParts(new Date(epochMs)).map((x) => [x.type, x.value]));
  const dateIst = `${p.year}-${p.month}-${p.day}`;
  return { dateIst, prevDateIst: addDaysIst(dateIst, -1), dayOfWeek: dayOfWeekIst(dateIst), hour: Number(p.hour), minute: Number(p.minute), epochMs };
}
