// Horário de parede de America/Bahia (UTC-3, sem horário de verão desde 2019).
export interface BahiaNow {
  y: number;
  mo: number;
  d: number;
  h: number;
  mi: number;
  s: number;
  /** 0 = domingo … 6 = sábado */
  wd: number;
  /** ms desde 1970 do "relógio de parede" tratado como UTC */
  wall: number;
  dateKey: string;
}

const fmt = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/Bahia',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hourCycle: 'h23',
});

export function bahiaNow(date: Date = new Date()): BahiaNow {
  const p: Record<string, string> = {};
  for (const part of fmt.formatToParts(date)) p[part.type] = part.value;
  const y = Number(p.year);
  const mo = Number(p.month);
  const d = Number(p.day);
  const h = Number(p.hour) % 24;
  const mi = Number(p.minute);
  const s = Number(p.second);
  const wall = Date.UTC(y, mo - 1, d, h, mi, s, date.getMilliseconds());
  const wd = new Date(Date.UTC(y, mo - 1, d)).getUTCDay();
  const dateKey = `${y}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
  return { y, mo, d, h, mi, s, wd, wall, dateKey };
}

export const pad2 = (n: number) => String(n).padStart(2, '0');

export function timeToMinutes(t: string): number {
  const [h, m] = t.split(':').map(Number);
  return h * 60 + (m || 0);
}

/** "2h48m", "48m", "35s" */
export function fmtCountdown(ms: number): string {
  const total = Math.max(0, Math.ceil(ms / 1000));
  if (total < 60) return `${total}s`;
  const mins = Math.ceil(total / 60);
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  if (h > 0) return `${h}h${pad2(m)}m`;
  return `${m}m`;
}
