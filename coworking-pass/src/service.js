// Lógica de fichaje. Sin HTTP: recibe db, adaptador Cobot, configuración y reloj inyectable.
import { priceDay, entryUnits, marginalOnEntry, computeBalance, trafficLight } from './pricing.js';
import { localParts, localToMs } from './time.js';

export function createService({ db, cobot, config, now = () => Date.now() }) {
  const { space, products } = config;
  const tz = space.timezone;
  const byId = Object.fromEntries(products.map((p) => [p.id, p]));

  const audit = (member, event, detail) =>
    db.prepare('INSERT INTO audit (at, member_id, event, detail) VALUES (?,?,?,?)')
      .run(now(), member, event, detail ? JSON.stringify(detail) : null);

  const matchProduct = (pass) =>
    products.find((p) => (p.cobotMatch || []).some((m) => m === pass.cobotName));

  // Cobot solo devuelve los pases SIN USAR: los caducados o consumidos desaparecen de la lista.
  // Por eso se guarda localmente cada pase visto; si no, los cargos pasados quedarían sin pase
  // que los cubra y el saldo saldría mal. Un pase que desaparece antes de caducar pierde lo que le quedaba.
  async function passesFor(memberId) {
    const today = localParts(now(), tz).day;
    let raw = null;
    try { raw = await cobot.listPasses(memberId); }
    catch (e) { audit(memberId, 'cobot_error', { error: String(e.message) }); } // en la puerta: se usa la caché
    if (raw) {
      const seen = new Set();
      const upsert = db.prepare(`INSERT INTO passes (id, member_id, cobot_name, product_id, units, valid_from, valid_until, first_seen, gone_at)
        VALUES (?,?,?,?,?,?,?,?,NULL) ON CONFLICT(id) DO UPDATE SET valid_until = excluded.valid_until, gone_at = NULL`);
      for (const p of raw) {
        const product = matchProduct(p);
        if (!product) { audit(memberId, 'unknown_product', { pass: p.id, name: p.cobotName }); continue; }
        seen.add(p.id);
        upsert.run(p.id, memberId, p.cobotName, product.id, (p.units ?? p.count ?? 1) * (product.unitsPerPass ?? 1), p.validFrom, p.validUntil, now());
      }
      for (const r of db.prepare('SELECT id FROM passes WHERE member_id = ? AND gone_at IS NULL').all(memberId)) {
        if (!seen.has(r.id)) db.prepare('UPDATE passes SET gone_at = ? WHERE id = ?').run(today, r.id);
      }
    }
    // Si lo borró la propia app (porque ya estaba gastado) conserva su vigencia: cubre sus cargos.
    // Si desapareció por otro motivo (lo quitó un admin, caducó), pierde lo que le quedaba.
    return db.prepare('SELECT * FROM passes WHERE member_id = ?').all(memberId).map((r) => ({
      id: r.id, productId: r.product_id, units: r.units, validFrom: r.valid_from,
      validUntil: r.gone_at && !r.deleted_by_app && prevDay(r.gone_at) < r.valid_until ? prevDay(r.gone_at) : r.valid_until,
    }));
  }

  const charges = (m) => db.prepare('SELECT day, units, product_id FROM day_charges WHERE member_id = ?').all(m);
  const visitsOf = (m, day) => db.prepare('SELECT * FROM visits WHERE member_id = ? AND day = ? ORDER BY check_in').all(m, day);
  const mins = (ms) => localParts(ms, tz).minutes;
  const closedIntervals = (vs) => vs.filter((v) => v.check_out).map((v) => ({ start: mins(v.check_in), end: mins(v.check_out) }));
  const openVisit = (m) => db.prepare('SELECT * FROM visits WHERE member_id = ? AND check_out IS NULL ORDER BY check_in DESC LIMIT 1').get(m);

  function recomputeDay(memberId, day, productId) {
    const prev = db.prepare('SELECT product_id FROM day_charges WHERE member_id = ? AND day = ?').get(memberId, day);
    const product = byId[prev?.product_id ?? productId];
    if (!product) return null;
    const vs = visitsOf(memberId, day);
    const intervals = closedIntervals(vs);
    const priced = priceDay(intervals, product);
    const open = vs.find((v) => !v.check_out);
    // Dentro: lo ya consumido + lo que cuesta la entrada actual (0 si su franja ya está pagada).
    const units = open ? Math.min(1, priced.units + marginalOnEntry(intervals, mins(open.check_in), product)) : priced.units;
    const stillOpen = !!open;
    db.prepare(`INSERT INTO day_charges (member_id, day, product_id, units, reason, updated_at) VALUES (?,?,?,?,?,?)
                ON CONFLICT(member_id, day) DO UPDATE SET units = excluded.units, reason = excluded.reason, updated_at = excluded.updated_at`)
      .run(memberId, day, product.id, units, stillOpen ? 'provisional (dentro)' : priced.reason, now());
    return { ...priced, units, product };
  }

  /**
   * Pone en cola el borrado en Cobot de los pases ya gastados del todo.
   * Solo cuenta días sin nadie dentro: el cargo provisional de quien está dentro aún puede bajar.
   */
  async function syncConsumed(memberId) {
    if (!space.cobotDeleteConsumedPasses || !cobot.deletePass) return 0;
    const today = localParts(now(), tz).day;
    const passes = await passesFor(memberId);
    const openDays = new Set(db.prepare('SELECT DISTINCT day FROM visits WHERE member_id = ? AND check_out IS NULL').all(memberId).map((r) => r.day));
    const final = charges(memberId).filter((c) => !openDays.has(c.day));
    const { perPass } = computeBalance(passes, final, today);
    const live = new Set(db.prepare('SELECT id FROM passes WHERE member_id = ? AND gone_at IS NULL AND deleted_by_app = 0').all(memberId).map((r) => r.id));
    const enqueue = db.prepare('INSERT OR IGNORE INTO cobot_outbox (pass_id, member_id, next_try, created_at) VALUES (?,?,?,?)');
    let n = 0;
    for (const p of perPass) {
      if (p.units > 0 && p.remaining <= 0 && live.has(p.id)) n += enqueue.run(p.id, memberId, now(), now()).changes;
    }
    return n;
  }

  /** Ejecuta la cola contra Cobot. Reintentos con espera creciente; tras 10 fallos queda en 'failed' para revisión. */
  async function processOutbox() {
    const rows = db.prepare("SELECT * FROM cobot_outbox WHERE status = 'pending' AND next_try <= ? ORDER BY created_at LIMIT 50").all(now());
    let ok = 0;
    for (const r of rows) {
      try {
        await cobot.deletePass(r.pass_id);
        db.prepare("UPDATE cobot_outbox SET status = 'done', done_at = ?, last_error = NULL WHERE pass_id = ?").run(now(), r.pass_id);
        db.prepare('UPDATE passes SET deleted_by_app = 1 WHERE id = ?').run(r.pass_id);
        audit(r.member_id, 'cobot_pass_deleted', { pass: r.pass_id });
        ok++;
      } catch (e) {
        const attempts = r.attempts + 1;
        db.prepare('UPDATE cobot_outbox SET attempts = ?, last_error = ?, next_try = ?, status = ? WHERE pass_id = ?')
          .run(attempts, String(e.message), now() + Math.min(3600_000, 60_000 * 2 ** attempts), attempts >= 10 ? 'failed' : 'pending', r.pass_id);
      }
    }
    return ok;
  }

  /** Aviso de Cobot (compra o retirada de pases): refresca la caché local de ese miembro. */
  async function refreshMember(memberId) {
    await passesFor(memberId);
    audit(memberId, 'cobot_webhook_refresh');
  }

  /** Cierra visitas abiertas de días pasados, o de hoy si ya pasó la hora de cierre. */
  function autoClose(memberId = null) {
    const today = localParts(now(), tz).day;
    const rows = memberId
      ? db.prepare('SELECT * FROM visits WHERE check_out IS NULL AND member_id = ?').all(memberId)
      : db.prepare('SELECT * FROM visits WHERE check_out IS NULL').all();
    let closed = 0;
    const touched = new Set();
    for (const v of rows) {
      const closeMs = localToMs(v.day, space.closeTime, tz);
      if (v.day < today || now() >= closeMs) {
        db.prepare('UPDATE visits SET check_out = ?, auto_closed = 1 WHERE id = ?').run(Math.max(closeMs, v.check_in), v.id);
        recomputeDay(v.member_id, v.day);
        touched.add(v.member_id);
        audit(v.member_id, 'auto_checkout', { visit: v.id, day: v.day });
        closed++;
      }
    }
    for (const m of touched) syncConsumed(m).catch((e) => audit(m, 'sync_error', { error: String(e.message) }));
    return closed;
  }

  async function status(memberId) {
    const today = localParts(now(), tz).day;
    const passes = await passesFor(memberId);
    const bal = computeBalance(passes, charges(memberId), today);
    const todayCharge = db.prepare('SELECT product_id, units FROM day_charges WHERE member_id = ? AND day = ?').get(memberId, today);
    const product = byId[todayCharge?.product_id ?? bal.nextPass?.productId];
    const need = product ? entryUnits(product) : 1;
    return { today, passes, ...bal, product, todayUnits: todayCharge?.units ?? 0, color: trafficLight(bal.remaining, need, space.warnThresholdDays) };
  }

  /** Un único QR: si no está dentro, entra; si está dentro, sale. */
  async function scan(memberId) {
    autoClose(memberId);
    const t = now();
    const { day: today, minutes } = localParts(t, tz);
    const open = openVisit(memberId);

    if (open) {
      const guardMs = (space.doubleScanGuardMinutes ?? 2) * 60_000;
      if (t - open.check_in < guardMs) {
        const s = await status(memberId);
        return { action: 'already_in', ...view(s), message: 'Ya estás dentro. Escanea de nuevo al salir.' };
      }
      db.prepare('UPDATE visits SET check_out = ? WHERE id = ?').run(t, open.id);
      const r = recomputeDay(memberId, open.day);
      audit(memberId, 'check_out', { visit: open.id, units: r?.units, reason: r?.reason });
      await syncConsumed(memberId);
      const s = await status(memberId);
      return { action: 'check_out', ...view(s), dayUnits: r?.units, reason: r?.reason, message: `Salida registrada. Consumo de hoy: ${fmtUnits(r?.units)}.` };
    }

    if (minutes < toM(space.openTime) || minutes >= toM(space.closeTime)) {
      const s = await status(memberId);
      return { action: 'closed', ...view(s), color: 'red', message: `Espacio cerrado (de ${space.openTime} a ${space.closeTime}).` };
    }

    const s = await status(memberId);
    if (!s.product) {
      audit(memberId, 'denied', { reason: 'no_pass' });
      return { action: 'denied', ...view(s), color: 'red', message: 'No tienes ningún bono o pase activo.' };
    }
    const alreadyCharged = s.todayUnits > 0;
    const need = marginalOnEntry(closedIntervals(visitsOf(memberId, today)), minutes, s.product);
    if (need > 0 && s.remaining < need) {
      audit(memberId, 'denied', { reason: 'no_balance', remaining: s.remaining, need });
      return { action: 'denied', ...view(s), color: 'red', message: alreadyCharged
        ? 'Tu franja pagada ya terminó y no te queda saldo para otra.' : 'No te quedan usos disponibles.' };
    }

    db.prepare('INSERT INTO visits (member_id, day, check_in) VALUES (?,?,?)').run(memberId, today, t);
    recomputeDay(memberId, today, s.product.id);
    audit(memberId, 'check_in', { product: s.product.id });
    const after = await status(memberId);
    const msg = need === 0 ? 'Bienvenido de nuevo. Esta franja ya está pagada: sin coste extra.'
      : alreadyCharged ? 'Bienvenido de nuevo. Se descuenta medio día más por la nueva franja.'
      : s.product.allowsHalfDay ? 'Entrada registrada. Se descuenta medio día; se ajusta al salir.' : 'Entrada registrada. Se descuenta 1 día.';
    return { action: 'check_in', ...view(after), message: msg };
  }

  return { scan, status, autoClose, recomputeDay, syncConsumed, processOutbox, refreshMember };
}

const prevDay = (d) => new Date(Date.parse(`${d}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10);
const toM = (hhmm) => { const [h, m] = hhmm.split(':').map(Number); return h * 60 + m; };
export const fmtUnits = (u) => (u === 0.5 ? 'medio día' : u === 1 ? '1 día' : `${u} días`);

function view(s) {
  return {
    color: s.color,
    remaining: s.remaining,
    halfDaysLeft: s.product?.allowsHalfDay ? Math.max(0, Math.floor(s.remaining * 2)) : null,
    productName: s.product?.name ?? null,
    overdraft: s.overdraft,
  };
}
