// Motor de consumo: funciones puras, sin E/S. Todo en minutos locales del día (0..1440).

export const toMin = (hhmm) => {
  const [h, m] = hhmm.split(':').map(Number);
  return h * 60 + m;
};

// Une intervalos solapados: [{start,end}] -> [{start,end}] ordenados y disjuntos.
export function mergeIntervals(intervals) {
  const sorted = intervals
    .filter((i) => i.end > i.start)
    .map((i) => ({ ...i }))
    .sort((a, b) => a.start - b.start);
  const out = [];
  for (const i of sorted) {
    const last = out[out.length - 1];
    if (last && i.start <= last.end) last.end = Math.max(last.end, i.end);
    else out.push(i);
  }
  return out;
}

const overlap = (a, b) => Math.max(0, Math.min(a.end, b.end) - Math.max(a.start, b.start));

/**
 * Calcula el consumo de UN día para UN miembro.
 * @param {Array<{start:number,end:number}>} intervals  visitas del día en minutos locales
 * @param {object} product  reglas del producto (ver config/products.json)
 * @returns {{units:number, minutes:number, bandsUsed:string[], reason:string}}
 *
 * Reglas, en orden:
 *  1. Sin visitas -> 0.
 *  2. Producto sin medio día -> 1 día.
 *  3. Estancia total <= shortStayMaxMinutes -> 0.5 aunque cruce franjas (el "bloqueo" de 2 h).
 *  4. Si no: 0.5 por cada franja usada más de courtesyMinutes (minutos de cortesía), tope 1 día.
 *  5. Estancia fuera de toda franja -> 0.5 (mínimo facturable).
 * Las visitas se agregan por día: salir a comer y volver no genera dos cobros.
 * Devuelve también `bought`: franjas ya pagadas, en las que se puede entrar y salir sin coste extra.
 */
export const courtesyOf = (product) => product.courtesyMinutes ?? product.bandToleranceMinutes ?? 0;

export function priceDay(intervals, product) {
  const merged = mergeIntervals(intervals);
  const bands = product.bands || [];
  if (merged.length === 0) return { units: 0, minutes: 0, bandsUsed: [], bought: [], reason: 'sin visitas' };

  const g = Math.max(1, product.granularityMinutes || 1);
  const rawMinutes = merged.reduce((s, i) => s + (i.end - i.start), 0);
  const minutes = Math.ceil(rawMinutes / g) * g;

  const tol = courtesyOf(product);
  const overlaps = bands.map((b) => {
    const band = { start: toMin(b.start), end: toMin(b.end) };
    return { name: b.name, overlap: merged.reduce((s, i) => s + overlap(i, band), 0) };
  });
  const bandsUsed = overlaps.filter((o) => o.overlap > tol).map((o) => o.name);
  const top = [...overlaps].sort((a, b) => b.overlap - a.overlap)[0];
  const halfBought = bandsUsed.length ? [bandsUsed.length === 1 ? bandsUsed[0] : top.name] : top?.overlap > 0 ? [top.name] : [];
  const all = bands.map((b) => b.name);

  if (!product.allowsHalfDay) return { units: 1, minutes, bandsUsed, bought: all, reason: 'producto de día completo' };

  if (product.shortStayMaxMinutes > 0 && minutes <= product.shortStayMaxMinutes) {
    return { units: 0.5, minutes, bandsUsed, bought: halfBought, reason: `estancia corta (<= ${product.shortStayMaxMinutes} min)` };
  }
  if (bandsUsed.length === 0) return { units: 0.5, minutes, bandsUsed, bought: halfBought, reason: 'mínimo medio día' };
  const units = Math.min(1, 0.5 * bandsUsed.length);
  return { units, minutes, bandsUsed, bought: units === 1 ? all : bandsUsed, reason: units === 1 ? 'dos franjas' : 'una franja' };
}

/**
 * Coste adicional de entrar ahora, dado lo ya consumido hoy (visitas cerradas).
 * Si la franja actual ya está pagada, entrar y salir no cuesta nada extra.
 */
export function marginalOnEntry(closedIntervals, entryMin, product) {
  if (!product.allowsHalfDay) return closedIntervals.length ? 0 : 1;
  const p = priceDay(closedIntervals, product);
  if (p.units === 0) return 0.5;
  if (p.units >= 1) return 0;
  const band = (product.bands || []).find((b) => entryMin >= toMin(b.start) && entryMin < toMin(b.end));
  if (!band || p.bought.includes(band.name)) return 0;
  return Math.min(0.5, 1 - p.units);
}

// Consumo provisional que se descuenta al entrar.
export const entryUnits = (product) => (product.allowsHalfDay ? 0.5 : 1);

/**
 * Saldo FIFO: reparte los cargos diarios sobre los pases por orden de caducidad.
 * Un pase caducado pierde su saldo sobrante. Lo que no cabe en ningún pase es descubierto.
 * @param {Array<{id,productId,units,validFrom,validUntil}>} passes  fechas 'YYYY-MM-DD'
 * @param {Array<{day,units}>} charges
 * @param {string} today 'YYYY-MM-DD'
 */
export function computeBalance(passes, charges, today) {
  const pool = passes
    .map((p) => ({ ...p, remaining: p.units }))
    .sort((a, b) => a.validUntil.localeCompare(b.validUntil) || a.validFrom.localeCompare(b.validFrom));
  let overdraft = 0;
  for (const c of [...charges].sort((a, b) => a.day.localeCompare(b.day))) {
    let due = c.units;
    for (const p of pool) {
      if (due <= 0) break;
      if (p.remaining <= 0 || c.day < p.validFrom || c.day > p.validUntil) continue;
      const take = Math.min(p.remaining, due);
      p.remaining -= take;
      due -= take;
    }
    overdraft += due;
  }
  const active = pool.filter((p) => today >= p.validFrom && today <= p.validUntil && p.remaining > 0);
  const remaining = active.reduce((s, p) => s + p.remaining, 0) - overdraft;
  return { remaining: round2(remaining), overdraft: round2(overdraft), nextPass: active[0] || null,
    perPass: pool.map((p) => ({ id: p.id, units: p.units, remaining: round2(p.remaining) })) };
}

/** Semáforo. warn = umbral en días (por defecto 3). */
export function trafficLight(remaining, needed, warn = 3) {
  if (remaining < needed || remaining <= 0) return 'red';
  if (remaining <= warn) return 'orange';
  return 'green';
}

const round2 = (n) => Math.round(n * 100) / 100;
