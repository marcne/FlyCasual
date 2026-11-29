// Da de alta en Cobot los avisos de compra/retirada de pases. Ejecutar una vez tras desplegar:
//   COBOT_SUBDOMAIN=… COBOT_SPACE_TOKEN=… COBOT_WEBHOOK_SECRET=… BASE_URL=https://… node src/cobot-subscribe.js
// El token necesita el scope write_subscriptions.
const { COBOT_SUBDOMAIN: sub, COBOT_SPACE_TOKEN: token, COBOT_WEBHOOK_SECRET: secret, BASE_URL: base } = process.env;
if (!sub || !token || !secret || !base?.startsWith('https://')) {
  console.error('Faltan COBOT_SUBDOMAIN, COBOT_SPACE_TOKEN, COBOT_WEBHOOK_SECRET o BASE_URL (https)');
  process.exit(1);
}
const callback = `${base}/cobot/webhook/${secret}`;
for (const event of ['membership_added_time_passes', 'membership_removed_time_passes']) {
  const r = await fetch(`https://${sub}.cobot.me/api/subscriptions`, {
    method: 'POST',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: JSON.stringify({ event, callback_url: callback }),
  });
  console.log(event, r.status === 201 ? 'creado' : r.status === 409 ? 'ya existía' : `error ${r.status}: ${await r.text()}`);
}
