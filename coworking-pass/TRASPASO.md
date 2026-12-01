# Traspaso de coworking-pass (sesión en la nube, actualizado 01-12-2026)

Documento para continuar el trabajo en otra sesión. Complementa el README; no lo repite salvo donde hace falta. No contiene claves ni contraseñas.

## 1. Lo que Marc pidió (resumen fiel de su enunciado)

- App para un coworking que controle el uso de **bonos y pases de día**.
- Conectar con **Cobot**, que es quien factura (https://dev.cobot.me).
- De Cobot **solo se extrae el ID de miembro y el producto flexible comprado**. "En ningún momento extrae data como nombre, datos personales o empresa".
- El usuario llega al espacio y **escanea un QR desde el navegador del móvil**. Hay que resolver cómo se identifica quién escanea.
- El sistema anota que el ID ha entrado y el consumo del producto o bono.
- Muestra en pantalla **cuántos usos le quedan** y un color: **verde, naranja, rojo** según pueda o no acceder. **Naranja para 3 accesos o menos**.
- Si el producto permite **medios días**: al entrar resta medio día. Al salir (vuelve a escanear; "puede ser un QR distinto si facilita la operativa") se comprueba la hora y se ajusta el consumo añadiendo un segundo uso si corresponde.
- **Si no ficha salida**, se marca salida a la **hora de cierre** y el consumo se calcula con esa hora como la correcta.
- Si Cobot no permite controlar medios días, se hace una **tabla propia** con esa funcionalidad.
- **Módulo mínimo de consumo de 1 minuto**, pero las franjas mínimas las marca cada producto.
- **Franjas de uso**, ejemplo: mañana (medio día) de 9 a 14 y tarde de 14 a 19. Quien use el espacio de 13:50 a 14:10 sería un día completo por tocar dos franjas...
- ...pero se añade un **mínimo de horas que lo bloquea**: "si consume hasta 2 horas aunque esté en dos franjas de uso solo se le cobra 1 medio día".

## 2. Decisiones de Marc tras la primera versión (sus respuestas, punto por punto)

1. "**Cobot no registra**". No se usa el fichaje (check-in) de Cobot; esta app es la única fuente del consumo.
2. "**Ok**". Acepta que el ID de membresía más las horas de entrada y salida siguen siendo dato personal según el RGPD (hay que informar a los miembros y fijar cuánto se guardan).
3. "**Es su obligación fichar**". Se mantiene la salida automática a la hora de cierre aunque cobre día completo a quien olvida fichar.
4. "**Añade un campo minutos de cortesía**". Hecho: `courtesyMinutes`, puesto en 15 (valor que propuse yo; Marc no dio cifra).
5. "**Cuando alguien compra una franja horaria puede entrar y salir sin que se le cobre nada extra**". Hecho: volver a entrar en una franja ya pagada no cuesta nada, aunque no le quede saldo. Entrar en una franja nueva cuesta medio día más y se deniega si no hay saldo.

## 2 bis. Decisiones del 29-11 por la tarde

Contexto que dio Marc: el espacio tiene problemas para que los pases de Cobot funcionen bien, y dificultades para configurar medios días y horas. "Todo pasa por integrar con unify" (UniFi) y el espacio no lo hará salvo que sea más fácil que el QR.

Plan de Marc: "manejar todo en la app que estamos creando: quién y cuándo entra, comunicarle a Cobot los consumos y que las compras se hagan allí para evitar tener datos confidenciales o restringirlo al máximo".

- Le dije que UniFi **no** es más fácil que el QR para medir consumo: suele registrar solo entradas (sin salida no hay ajuste de medio día), obliga a dar de alta a cada miembro con nombre y credencial en otro sistema, y requiere hardware. Solo tendría sentido combinado (QR verde → la app abre la puerta) si ya hubiera UniFi Access instalado.
- **¿Hay UniFi Access instalado?** "No". Descartado.
- **¿Borrar en Cobot los pases ya gastados?** "Ok". Implementado (ver README, "Consumos de vuelta a Cobot").
- **¿Bonos de horas?** "Hoy no, quizá en el futuro". No implementado; sería un tipo de producto nuevo que consume por minutos.
- Pendiente de decidir: crear un cargo puntual en Cobot si alguien gasta más de lo que tiene (habría que fijar precio). También el campo personalizado con el saldo exacto ("6,5 días") en la membresía, que propuse como complemento y no se ha implementado.

## 3. Cómo quedó resuelto (lo esencial)

- **Identificación**: login OAuth con Cobot la primera vez. Se guarda solo el ID de membresía y un hash del token de una cookie de 1 año en el móvil. Luego basta escanear.
- **Un único QR** para entrar y salir. Escanear dos veces en menos de 2 minutos no cuenta como salida.
- **QR rotativo cada 30 s** en una tablet en la entrada (`/kiosk?key=`). Impide fichar desde casa con una foto. Desactivable (`REQUIRE_ROTATING_QR=false`) para usar un QR impreso.
- **Reglas de cobro por día** (`src/pricing.js`, funciones puras), en este orden:
  1. Producto sin medio día: 1 día.
  2. Estancia total del día de 2 horas o menos (`shortStayMaxMinutes: 120`): medio día aunque cruce franjas.
  3. Si no, medio día por cada franja usada más de los minutos de cortesía, con tope de 1 día.
  4. Estancia fuera de franjas: mínimo medio día.
  Las visitas se suman por día: salir a comer y volver no cobra dos veces.
- **Saldo**: se gastan primero los pases que caducan antes; lo que sobra de un pase caducado se pierde.
- **Colores**: verde con más de 3 días; naranja con 3 o menos; rojo sin saldo o sin acceso. "3 accesos" lo interpreté como **3 días**, y en productos de medio día se muestran además los medios días restantes. **No confirmado por Marc.**
- **Textos de pantalla** (en `src/views.js` y `src/service.js`): "Acceso permitido", "Te quedan pocos usos", "Sin acceso", "Entrada registrada. Se descuenta medio día; se ajusta al salir.", "Esta franja ya está pagada: sin coste extra", "Tu franja pagada ya terminó y no te queda saldo para otra", "Espacio cerrado (de 08:00 a 19:00)", "Ya estás dentro. Escanea de nuevo al salir."
- **Horario por defecto** (`config/products.json`): apertura 08:00, cierre 19:00, zona Europe/Madrid. Son valores míos, **no confirmados por Marc**.

## 4. Pendiente

- **Pregunta abierta sin respuesta**: el tope de 2 horas hoy suma todas las visitas del día. Quien viene de 9:00 a 9:30 y de 18:00 a 18:30 paga solo medio día aunque use dos franjas distintas. ¿Lo quiere así, o el tope debe valer solo para una estancia seguida que cruza de franja?
- **Confirmar** el umbral naranja (días o accesos), el horario de apertura y cierre, y los 15 minutos de cortesía.
- **Cobot real**: nada probado todavía. Falta:
  - El **subdominio** del espacio (`xxx.cobot.me`). No lo sé.
  - Los **nombres exactos de los productos flexibles** en Cobot, para rellenar `cobotMatch`. No los sé; los de `config/products.json` ("Bono 10 días", "Pase de día") son de ejemplo.
  - **Registrar la app** en https://dev.cobot.me/oauth2_clients. Scopes: `read_user` para el login de miembros y, para el token de admin, `read_time_passes write_time_passes write_subscriptions`. Marc decidió no registrar aún. «Main Application URL» rechazó localhost; propuesta: `https://example.com` y `https://example.com/auth/callback` solo para obtener el token de prueba de admin.
  - Con el token de prueba: llamar a `time_passes/unused` de un miembro de prueba y comprobar los campos reales.
- **Publicación**: nunca se habló de servidor ni de dominio. Requisitos: Node 22.13 o superior, HTTPS (cookie segura y OAuth), disco persistente para SQLite (`DB_PATH`) y una única instancia (hay un barrido cada 5 min para los cierres automáticos). Para probar el login desde el móvil sin desplegar, un túnel HTTPS (cloudflared o ngrok).
- **Repositorio**: el código está en `marcne/FlyCasual`, un proyecto de Unity sin relación, porque era el único disponible en la sesión. Conviene moverlo a un repositorio propio.
- **Avisar a los miembros**: en Cobot seguirán viendo sus pases como "sin usar" aunque la app haya descontado consumo. No afecta a la facturación.
- **Ajustes desde una interfaz**: hoy solo se cambian a mano en `config/products.json` y hay que reiniciar el servidor.

## 5. Página para ver pantallas y tocar ajustes

**No hice ninguna página (artifact) y no hay enlace.** La idea que propongo:

1. **Simulador como artifact** para decidir reglas sin servidor:
   - Editor por producto: franjas, `courtesyMinutes`, `shortStayMaxMinutes`, `allowsHalfDay`, `granularityMinutes`, `cobotMatch`, más horario y umbral naranja.
   - Introducir una o varias estancias en un día y ver el cobro, el motivo y la pantalla de color resultante.
   - Botón para copiar el `products.json` generado.
   - Debe reutilizar `src/pricing.js` tal cual; si se reescribe, simulador y app acabarán cobrando distinto.
   - Mostrar como ejemplos los casos ya probados: 13:50 a 14:10 → medio día; 9:00 a 14:15 con 15 min → medio día; 9:00 a 14:16 → día completo; 13:00 a 15:01 → día completo; mañana y vuelta por la tarde → día completo; reentrada en franja pagada → sin coste.
2. **Edición en producción dentro de la app** (`/admin/settings`, protegido con `ADMIN_KEY`, guardado en SQLite con historial). Un artifact no llega a la base de datos de la app. Cambiar una regla no debe recalcular días ya cerrados (`day_charges` ya guarda las unidades). Mejor después de validar Cobot.

## 6. Lo comprobado en dev.cobot.me (29-11-2026)

- OAuth: `https://www.cobot.me/oauth/authorize` y `https://www.cobot.me/oauth/access_token`. **Los tokens no caducan.** Al registrar la app, Cobot crea un token de prueba del usuario que la registra.
- Si el espacio usa dominio propio, la documentación recomienda autorizar en `https://<subdominio>.cobot.me/oauth/authorize` para no obligar a iniciar sesión otra vez. **No implementado.**
- `GET https://www.cobot.me/api/user` (scope `read_user`) devuelve `id`, `email` y `memberships[]` con `id` y `space_subdomain`. La app se queda solo con el `id` de la membresía del espacio y descarta el email. Cobot pide no usar el email como identificador.
- El discovery de OpenID (`/.well-known/openid-configuration`) solo ofrece `openid email profile`, y eso no da el ID de membresía. Por eso se usa `read_user`.
- **Los time passes solo existen en la API 1** (no en la API 2).
  - `GET https://<sub>.cobot.me/api/memberships/:id/time_passes/unused` (admin, scope `read_time_passes`).
  - Variante para el propio miembro: `/api/membership/time_passes/unused`.
  - Cada registro es **un pase**: `id`, `name`, `created_at`, `expires_at` (null si lo compró el miembro; con fecha si viene incluido en el plan cada semana o mes), `used_at`, `timespans` / `parsed_timespans` (horas o duración en que vale el pase, por ejemplo "9-5pm" o "1h").
  - Fechas con formato `"2010/01/01 00:00:00 +0000"`.
- **Consecuencia de diseño**: Cobot solo lista los pases **no usados**; los caducados desaparecen. Por eso la app guarda su propia copia de cada pase visto (tabla `passes`). Un pase que desaparece antes de caducar pierde lo que le quedaba. Si Cobot no responde en la puerta, se usa el último saldo conocido.
- Avisos (webhooks): existen `membership_added_time_passes` (compra, asignación por admin o pases incluidos en el plan) y `membership_removed_time_passes` (retirada por admin). El cuerpo es solo `{"url": ".../api/memberships/<id>"}`. Alta con `POST /api/subscriptions` (scope `write_subscriptions`); 409 si ya existe.
- `DELETE /api/time_passes/:id` (scope `write_time_passes`) borra un pase. Es lo que usa la app para devolver el consumo a Cobot.
- Cargos puntuales: `POST /api/memberships/:id/charges` (scope `write_charges`). Útil si algún día se cobra el consumo por encima del saldo.
- Campos personalizados por membresía (`read_custom_fields` / `write_custom_fields`). Útil para mostrar al equipo el saldo exacto.
- **Riesgo**: Cobot tiene fichaje propio (`POST /api/memberships/:id/work_sessions`, o `/api/check_ins` con credenciales) que **gasta un pase automáticamente**. Si alguien del equipo ficha desde Cobot, ese pase desaparece sin pasar por la app y el consumo se descuenta dos veces. Regla: no usar nunca el fichaje de Cobot.
- **Idea no implementada**: los pases de Cobot ya traen `timespans`. Si en Cobot se vendieran pases de "mañana 9-14" y "tarde 14-19", podrían leerse de ahí en lugar de configurarlos a mano. No lo propuse a Marc.

## 7. Estado del código

- Rama `claude/ecstatic-darwin-q8kogi`, carpeta `coworking-pass/`. Node 22.13 o superior, sin dependencias. `npm test`: 40 pruebas en verde.
- `src/cobot.js` es el único punto de contacto con Cobot; las URL y el scope se pueden cambiar por variables de entorno (`COBOT_*`).
- Entorno en la nube creado para esta sesión: "coworking-pass", con acceso a `www.cobot.me`, `dev.cobot.me` y `api.cobot.me`. Para llamar al espacio real hay que añadir `<subdominio>.cobot.me`.
- La sesión del Mac ya probó el recorrido completo en modo `mock` (verde, naranja, rojo, salida, doble escaneo, QR caducado, `/kiosk` y `/admin`) sin incidencias.

## 8. Últimos pasos (30-11 y 01-12)

- **Hetzner**: Marc pidió "contrata una cuenta para esta aplicación. Yo te confirmaré el precio". Esta sesión no tiene acceso a su Chrome, así que nada está contratado. Falta, por parte de Marc: crear la cuenta (alta, pago y verificación los hace él), un proyecto "coworking-pass", un token de API de lectura y escritura (entregarlo por formulario seguro, nunca en el chat), confirmar el precio y decidir dominio o subdominio. Después: crear el servidor solo con su OK explícito, Caddy para HTTPS, cortafuegos y copia diaria de la base de datos.
- **Normas de interacción**: Marc señaló que me las estaba saltando. Fallos reconocidos: respuestas demasiado largas, cierres ofreciendo más cosas, soltar un plan entero en vez de preguntar cuando faltaban datos (cifra, dominio, cuenta) y usar rayas en textos en español. Las rayas se quitaron del código y la documentación (commit f0548f2). Las normas guardadas en su Mac no eran legibles desde la nube: aplicarlas en la sesión local.
- **Código**: sin cambios funcionales desde entonces. 40 pruebas en verde.

## 9. Primer paso en local

1. `git fetch origin claude/ecstatic-darwin-q8kogi && git checkout claude/ecstatic-darwin-q8kogi`, luego `cd coworking-pass && npm test && npm run dev`.
2. Leer las normas de interacción del Mac antes de responder nada.
3. Pedir a Marc, de una en una: subdominio de Cobot, nombres exactos de los productos, y si sigue adelante con Hetzner.
