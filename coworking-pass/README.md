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
| `bands` | franjas (ej. mañana 09–14, tarde 14–19). Cada franja tocada = 0,5; tope 1 día |
| `shortStayMaxMinutes` | estancias ≤ este total cuestan 0,5 aunque crucen franjas (ej. 120) |
| `courtesyMinutes` | **minutos de cortesía**: invadir otra franja hasta este tiempo no la cobra (15 por defecto). Vale por delante y por detrás |
| `granularityMinutes` | módulo mínimo de medición (1 = por minuto) |
| `cobotMatch` | nombre o id de plan del pase en Cobot que activa estas reglas |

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

Producción: `BASE_URL` (https), `COBOT_SUBDOMAIN`, `COBOT_CLIENT_ID`, `COBOT_CLIENT_SECRET`, `COBOT_SPACE_TOKEN`, `DB_PATH`.

Rutas: `/kiosk?key=` (pantalla QR), `/scan` (destino del QR), `/me` (saldo), `/admin?key=` y `/admin/export.csv?key=&from=YYYY-MM-DD`.

## Pendiente: verificar la API de Cobot
`src/cobot.js` es el único punto de contacto con Cobot. Las URLs y campos (OAuth, `/api/user`, pases de la membresía) están **sin verificar** contra dev.cobot.me y se pueden sobrescribir por entorno (`COBOT_*_URL`, `COBOT_SCOPE`). Cobot devuelve nombre y email en `/user`; el adaptador extrae solo el id de membresía y descarta el resto en memoria.
