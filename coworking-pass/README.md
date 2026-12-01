# coworking-pass

Control de bonos y pases de día con fichaje por QR. Cobot factura; esta app solo controla el consumo.

## Qué hace
- El miembro escanea un QR en la entrada con la cámara del móvil (sin app). **El mismo QR sirve para entrar y salir.**
- La primera vez inicia sesión con Cobot (OAuth). Se guarda únicamente el **ID de membresía** y una cookie de dispositivo de 1 año. A partir de ahí, escanear y listo.
- Entrada: descuenta medio día (o 1 día si el producto no admite medios días). Salida: recalcula el día con las reglas del producto.
- Sin salida fichada: se cierra a la hora de cierre y se recalcula con esa hora.
- Pantalla verde (> 3 días), naranja (≤ 3) o roja (sin saldo o sin acceso). El umbral se configura.

## Reglas de consumo (`config/products.json`, por producto)
| Campo | Efecto |
|---|---|
| `allowsHalfDay` | `false` = siempre 1 día |
| `bands` | franjas (ej. mañana de 9 a 14, tarde de 14 a 19). Cada franja tocada = 0,5; tope 1 día |
| `shortStayMaxMinutes` | estancias ≤ este total cuestan 0,5 aunque crucen franjas (ej. 120) |
| `courtesyMinutes` | **minutos de cortesía**: invadir otra franja hasta este tiempo no la cobra (15 por defecto). Vale por delante y por detrás |
| `granularityMinutes` | módulo mínimo de medición (1 = por minuto) |
| `cobotMatch` | nombre exacto del time pass en Cobot que activa estas reglas |

Las visitas se agregan **por día**. Una franja pagada permite entrar y salir las veces que haga falta sin coste extra; solo se cobra medio día más al entrar en una franja nueva. Si no queda saldo, se puede seguir entrando en la franja pagada pero no en una nueva.

Cobot no registra fichajes: esta app es la única fuente del consumo. Quien no ficha salida se cierra a la hora de cierre (fichar es obligación del miembro).
El saldo se reparte FIFO por caducidad de los pases; el saldo de un pase caducado se pierde.

## Seguridad e identidad
- **QR rotativo** (cada 30 s) en una pantalla en la entrada (`/kiosk?key=…`): impide fichar desde casa con una foto del QR. Se puede desactivar con `REQUIRE_ROTATING_QR=false` y usar un QR impreso apuntando a `/scan`.
- Doble escaneo en < 2 min no cuenta como salida.
- La cookie guarda un token aleatorio; en la base de datos solo está su hash.

## Puesta en marcha
```bash
# Node >= 22.13, sin dependencias
npm test
APP_SECRET=$(openssl rand -base64 48) KIOSK_KEY=… ADMIN_KEY=… COBOT_MODE=mock npm start
```
En modo `mock` el login pide un ID (`m-demo-1`, `m-demo-2`, `m-demo-3`, ver `data/mock-passes.json`).

Producción: `BASE_URL` (https), `COBOT_SUBDOMAIN`, `COBOT_CLIENT_ID`, `COBOT_CLIENT_SECRET`, `COBOT_SPACE_TOKEN` (scopes `read_time_passes write_time_passes write_subscriptions`), `COBOT_WEBHOOK_SECRET`, `DB_PATH`.

Rutas: `/kiosk?key=` (pantalla QR), `/scan` (destino del QR), `/me` (saldo), `/admin?key=` y `/admin/export.csv?key=&from=YYYY-MM-DD`.

## Integración con Cobot (API 1, verificada en dev.cobot.me)
| Uso | Endpoint | Scope | Token |
|---|---|---|---|
| Identificar al miembro (una vez por móvil) | `GET https://www.cobot.me/api/user` | `read_user` | el del miembro (OAuth), se descarta tras usarlo |
| Leer sus pases | `GET https://<sub>.cobot.me/api/memberships/:id/time_passes/unused` | `read_time_passes` | uno de admin del espacio (`COBOT_SPACE_TOKEN`) |
| Borrar los pases ya gastados | `DELETE https://<sub>.cobot.me/api/time_passes/:id` | `write_time_passes` | el de admin |
| Recibir avisos de compra o retirada de pases | `POST https://<sub>.cobot.me/api/subscriptions` (una vez, `node src/cobot-subscribe.js`) | `write_subscriptions` | el de admin |

**Reparto de papeles.** Cobot es la tienda: allí se compra y se factura. La app decide quién entra, cuándo y cuánto consume. En Cobot los bonos se configuran como time passes **sin restricción horaria** (1 pase = 1 día); los medios días y franjas solo existen en la app. **Nunca se usa el fichaje de Cobot**: gasta un pase entero por día, elige él cuál y no admite dos fichajes el mismo día.

**Consumos de vuelta a Cobot.** Cuando un pase queda gastado del todo (por ejemplo, dos medios días), la app lo borra en Cobot, así el miembro ve allí sus días enteros restantes. Solo cuenta días sin nadie dentro. Los borrados van a una cola que se reintenta con espera creciente; tras 10 fallos quedan como "fallidos" en `/admin`. Se desactiva con `"cobotDeleteConsumedPasses": false`. Borrar un pase en Cobot no se puede deshacer (la factura de la compra se mantiene).

**Avisos de Cobot.** `POST /cobot/webhook/<COBOT_WEBHOOK_SECRET>`. Cobot no firma los avisos, por eso el secreto va en la ruta. El cuerpo solo trae la URL de la membresía; la app refresca sus pases.

- Cobot devuelve email en `/api/user`; el adaptador (`src/cobot.js`) se queda solo con el `id` de la membresía de `COBOT_SUBDOMAIN`.
- Cada time pass es un registro (1 pase = 1 día). Cobot solo lista los **no usados**: los caducados desaparecen. Por eso la app guarda una copia local de cada pase visto (tabla `passes`), o los consumos pasados quedarían sin pase que los cubra.
- Si Cobot no responde en la puerta, se usa el último saldo conocido.
- Registro de la app: https://dev.cobot.me/oauth2_clients, con `redirect_uri` = `<BASE_URL>/auth/callback`.
