// Utilidades de zona horaria sin dependencias (Intl).
export function localParts(ms, tz) {
  const f = new Intl.DateTimeFormat('en-CA', {
    timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
  });
  const p = Object.fromEntries(f.formatToParts(new Date(ms)).map((x) => [x.type, x.value]));
  return { day: `${p.year}-${p.month}-${p.day}`, minutes: Number(p.hour) * 60 + Number(p.minute), seconds: Number(p.second) };
}

// Hora local 'HH:MM' de un día 'YYYY-MM-DD' en tz -> epoch ms (resuelve el cambio de hora).
export function localToMs(day, hhmm, tz) {
  const [y, mo, d] = day.split('-').map(Number);
  const [h, mi] = hhmm.split(':').map(Number);
  const target = Date.UTC(y, mo - 1, d, h, mi);
  let guess = target;
  for (let i = 0; i < 3; i++) {
    const lp = localParts(guess, tz);
    const [ly, lmo, ld] = lp.day.split('-').map(Number);
    const asUtc = Date.UTC(ly, lmo - 1, ld, Math.floor(lp.minutes / 60), lp.minutes % 60);
    guess += target - asUtc;
  }
  return guess;
}

export const msToLocalMin = (ms, tz) => localParts(ms, tz).minutes;
