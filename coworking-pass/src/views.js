// Plantillas HTML. Móvil primero, sin dependencias salvo la librería QR del kiosco.
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

const COLORS = {
  green:   { bg: '#0f7a3d', label: 'Acceso permitido' },
  orange:  { bg: '#c25e00', label: 'Te quedan pocos usos' },
  red:     { bg: '#b3261e', label: 'Sin acceso' },
  neutral: { bg: '#2f3640', label: '' },
};

const page = (title, body, bg = '#2f3640') => `<!doctype html><html lang="es"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex">
<title>${esc(title)}</title><style>
*{box-sizing:border-box}body{margin:0;min-height:100vh;font-family:system-ui,-apple-system,sans-serif;background:${bg};color:#fff;
display:flex;flex-direction:column;align-items:center;justify-content:center;text-align:center;padding:24px 16px}
h1{font-size:1.6rem;margin:.25rem 0}.big{font-size:4.5rem;font-weight:800;line-height:1;margin:.5rem 0}
.sub{opacity:.9;font-size:1.05rem}.card{background:rgba(0,0,0,.18);border-radius:16px;padding:16px 20px;margin-top:20px;max-width:420px;width:100%}
small{opacity:.75}a{color:#fff}table{border-collapse:collapse;width:100%;font-size:.9rem}td,th{padding:6px 8px;border-bottom:1px solid #444;text-align:left}
</style></head><body>${body}</body></html>`;

const fmtDays = (n) => (Number.isInteger(n) ? String(n) : n.toFixed(1).replace('.', ','));

export function renderResult(r, config) {
  const c = COLORS[r.color] || COLORS.neutral;
  const verb = { check_in: 'Entrada', check_out: 'Salida', already_in: 'Ya estás dentro', denied: 'Acceso denegado', closed: 'Cerrado', status: 'Saldo' }[r.action] || '';
  const halves = r.halfDaysLeft != null ? `<div class="sub">(${r.halfDaysLeft} medios días)</div>` : '';
  const time = new Date().toLocaleTimeString('es-ES', { hour: '2-digit', minute: '2-digit', timeZone: config.space.timezone });
  return page(verb, `
    <div class="sub">${esc(verb)} · ${time}</div>
    <h1>${esc(c.label)}</h1>
    <div class="big">${fmtDays(Math.max(0, r.remaining ?? 0))}</div>
    <div class="sub">${r.remaining === 1 ? 'día disponible' : 'días disponibles'}</div>${halves}
    <div class="card"><div>${esc(r.message)}</div>
    ${r.productName ? `<small>${esc(r.productName)}</small>` : ''}
    ${r.overdraft > 0 ? `<div><small>Consumo pendiente de regularizar: ${fmtDays(r.overdraft)} días</small></div>` : ''}</div>
    <p><small><a href="/me">Ver saldo</a> · <a href="/auth/forget">Desvincular este móvil</a></small></p>`, c.bg);
}

export const renderMessage = (title, html, color = 'neutral') =>
  page(title, `<h1>${esc(title)}</h1><div class="card">${html}</div>`, (COLORS[color] || COLORS.neutral).bg);

export function renderKiosk(ttl) {
  return page('Fichaje', `
    <h1>Escanea para entrar o salir</h1>
    <div id="qr" style="background:#fff;padding:20px;border-radius:16px;margin:20px"></div>
    <div class="sub">Abre la cámara del móvil y apunta al código</div>
    <small id="t"></small>
    <script src="https://cdnjs.cloudflare.com/ajax/libs/qrcodejs/1.0.0/qrcode.min.js"></script>
    <script>
      const el = document.getElementById('qr'); const key = new URLSearchParams(location.search).get('key');
      let qr;
      async function tick(){
        try{
          const r = await fetch('/kiosk/code?key='+encodeURIComponent(key)); const {url} = await r.json();
          el.innerHTML=''; qr = new QRCode(el,{text:url,width:360,height:360,correctLevel:QRCode.CorrectLevel.M});
          document.getElementById('t').textContent = 'Actualizado ' + new Date().toLocaleTimeString('es-ES');
        }catch(e){ document.getElementById('t').textContent='Sin conexión, reintentando…'; }
      }
      tick(); ${ttl ? `setInterval(tick, ${ttl * 1000});` : ''}
    </script>`, '#1e272e');
}

export function renderAdmin(rows, from, key, tz, cobot = { outbox: [], failed: [] }) {
  const t = (ms) => (ms ? new Date(ms).toLocaleTimeString('es-ES', { hour: '2-digit', minute: '2-digit', timeZone: tz }) : '–');
  return page('Consumos', `<div style="max-width:900px;width:100%;text-align:left">
    <h1>Consumos desde ${esc(from)}</h1>
    <p>Cobot (pases gastados a borrar): ${['pending', 'done', 'failed'].map((st) => `${st === 'pending' ? 'pendientes' : st === 'done' ? 'borrados' : 'fallidos'} ${cobot.outbox.find((o) => o.status === st)?.n ?? 0}`).join(' · ')}</p>
    ${cobot.failed.length ? `<table><tr><th>Pase</th><th>ID miembro</th><th>Intentos</th><th>Error</th></tr>${cobot.failed.map((f) => `<tr><td>${esc(f.pass_id)}</td><td>${esc(f.member_id)}</td><td>${f.attempts}</td><td>${esc(f.last_error)}</td></tr>`).join('')}</table>` : ''}
    <p><a href="/admin/export.csv?key=${encodeURIComponent(key)}&from=${esc(from)}">Exportar CSV</a></p>
    <table><tr><th>Día</th><th>ID miembro</th><th>Producto</th><th>Entrada</th><th>Salida</th><th>Consumo</th><th>Motivo</th></tr>
    ${rows.map((r) => `<tr><td>${esc(r.day)}</td><td>${esc(r.member_id)}</td><td>${esc(r.product_id)}</td><td>${t(r.first_in)}</td>
      <td>${t(r.last_out)}${r.auto ? ' (auto)' : ''}</td><td>${r.units}</td><td>${esc(r.reason)}</td></tr>`).join('')}
    </table></div>`, '#1e272e');
}
