# Decisiones de producto y arquitectura

Registro de decisiones tomadas cuando la especificación no las resolvía (o cuando el entorno obligó a adaptarla).
Formato: fecha · decisión · motivo.

## D-001 · Next.js 16.3 en lugar de 15

La especificación pide "Next.js 15+". Se usa la última estable (16.3). Consecuencias:

- El antiguo `middleware.ts` se llama `proxy.ts` (runtime Node.js, no Edge).
- `params`, `searchParams`, `cookies()` y `headers()` son siempre asíncronos.
- `next lint` ya no existe: `pnpm lint` ejecuta la CLI de ESLint.

## D-002 · Tailwind v4 sin `tailwind.config`

Tailwind v4 se configura en CSS. Los design tokens viven como variables CSS en `app/globals.css`
y se exponen a Tailwind con `@theme inline` (p. ej. `bg-primary`, `text-ink-muted`, `rounded-lg`, `shadow-card`).
No hay `tailwind.config.ts`.

## D-003 · Botones `rounded-full`

Se elige `rounded-full` para todos los botones (primario, secundario, terciario) por coherencia con la estética aireada de la referencia.
Inputs y cards usan `rounded-xl` / `rounded-lg`.

## D-004 · Fuente Inter servida localmente

Se usa `@fontsource-variable/inter` con `next/font/local` en lugar de `next/font/google`.
Evita la dependencia de red en build y no envía IPs de visitantes a Google (RGPD).

## D-005 · Componentes shadcn/ui escritos a mano

Se sigue la API y el estilo de shadcn/ui (Radix vía el paquete `radix-ui`, `cva`, `cn`) pero los componentes se escriben
en `components/ui/` directamente, sin la CLI (el registro no es accesible desde el entorno de desarrollo). Son equivalentes y editables.

## D-006 · Rutas localizadas con carpetas en inglés

Las carpetas del App Router usan nombres en inglés (`pricing`, `how-it-works`, `verify`, `legal/[slug]`)
y `next-intl` traduce los pathnames: `/es/precios` ↔ `/en/pricing`, `/es/como-funciona` ↔ `/en/how-it-works`, `/es/verificar` ↔ `/en/verify`.
El área privada (`/app/**`) y la vista de firma (`/sign/[token]`) no se traducen en la URL. El prefijo de locale es siempre visible (`localePrefix: 'always'`).

## D-007 · Rama de trabajo y `main`

La especificación pide trabajar sobre `main`. El entorno de desarrollo asigna además la rama `claude/vibrant-curie-f8cckf`.
Se hace commit en esa rama y, al cerrar cada fase, se publica el mismo commit en `main` y en la rama asignada.

## D-008 · Playwright con Chromium preinstalado

`playwright.config.ts` acepta `PLAYWRIGHT_CHROMIUM_PATH` para usar un Chromium existente (imágenes de CI o sandbox sin descargas).
Sin la variable se usa el navegador gestionado por Playwright (`pnpm exec playwright install chromium`).

## D-009 · Mensatek inaccesible desde el entorno de desarrollo

La política de red del sandbox de desarrollo bloquea `api.mensatek.com`. La integración RFC 3161 se prueba contra una TSA de pruebas
generada localmente (mismo formato TSQ/TSR). Las credenciales reales solo viven en `.env.local` (ignorado) y en Vercel.
Cuando haya red, `pnpm tsx scripts/tsa-probe.ts` obtiene un TSR real para `tests/fixtures`.

## D-010 · Libro mayor de créditos

- El saldo nunca se guarda: se calcula sumando `credit_ledger` (append-only, protegido por trigger).
- `reserve` (−1) al enviar, `consume` (marcador 0) al firmar, `release` (+1) al rechazar/cancelar/expirar.
- Un único pool (`pack`): firmas de bienvenida (`trial_grant`) y de packs, sin caducidad. Las firmas mensuales se eliminaron
  en D-039 (la restricción `credit_ledger_pack_only` impide nuevas filas mensuales).
- Toda mutación pasa por funciones SQL `SECURITY DEFINER` con bloqueo de la fila del perfil (`FOR UPDATE`), invocables solo con service role.

## D-011 · Gating de envío: Plan Pro + créditos

_Sustituida por D-039._ Para enviar hacen falta el Plan Pro activo y créditos suficientes.

## D-012 · Tokens de firmante en tabla propia

`signers.token_hash` refleja el último token emitido, pero todos los tokens se guardan (solo su SHA-256) en `signer_access_tokens`.
Motivo: un recordatorio necesita un enlace nuevo (el token en claro no se guarda) y los enlaces de emails anteriores deben seguir
funcionando hasta la caducidad. En sobres secuenciales, el token del siguiente firmante se emite cuando le toca.

## D-013 · Artefactos firmados con `kind`

`signed_documents` guarda un registro por documento firmado (`kind = 'document'`) y uno por sobre para el certificado de evidencias
(`kind = 'evidence'`), cada uno con su propio sello de tiempo. Así el reintento de sellado trata ambos igual.

## D-014 · Estado del sobre durante el cierre

Cuando firma el último firmante se marca `all_signed_at` y se encola un job `close_envelope`. El sobre pasa a `completed`
solo cuando existen los PDF firmados y el certificado (el sellado de tiempo puede seguir pendiente y reintentarse).

## D-015 · Eliminación de cuenta

`delete_user_account` borra perfil, contactos, ledger, suscripción espejo, borradores y sobres no completados (con sus archivos).
Los sobres **completados** se desvinculan de la cuenta y se conservan durante el plazo de retención (art. 17.3.e RGPD: defensa
de reclamaciones), con los identificadores de red del remitente anonimizados. Se registra un hash del email en `deleted_accounts`.

## D-016 · Firmas de prueba configurables en BD

El trigger de alta lee `app_settings.trial_credits` (5 desde D-039, las firmas de bienvenida). Los textos usan
`PLAN.welcomeCredits` (`lib/config.ts`); ambos deben coincidir.

## D-017 · Supabase local sin Docker

Además del flujo oficial (`supabase start`), `pnpm stack:up` levanta GoTrue y PostgREST (binarios oficiales de GitHub),
un emulador del API de Storage y una pasarela con las mismas rutas que Kong, sobre un Postgres existente. Permite ejecutar
la app y los e2e en entornos sin Docker. `pnpm db:types` genera `types/database.ts` introspeccionando las migraciones.

## D-018 · Emails de Supabase Auth bilingües

Supabase no localiza plantillas por usuario; las plantillas de `supabase/templates` eligen idioma con `user_metadata.locale`
(Go templates). Enlazan a `/auth/confirm?token_hash=…` (flujo SSR recomendado).

## D-019 · Plantillas de email agrupadas

Las 9 plantillas pedidas se implementan en 4 componentes react-email con variantes (mismo diseño, menos duplicación):
`signer-invitation` (invitación y recordatorio), `envelope-notice` (visto, rechazado, caducado),
`envelope-completed` (remitente y firmante) y `account-notice` (bienvenida, pago fallido, pocas firmas).
Sin `RESEND_API_KEY` los emails se escriben en un buzón local (`EMAIL_OUTBOX_DIR`, por defecto `.local-stack/mail`), que usan los e2e.

## D-020 · Logo del remitente público por URL estable

El logo se guarda normalizado a PNG en el bucket privado `branding` y se sirve en `/api/branding/{userId}` (no es secreto).
Así los emails ya enviados no rompen la imagen al caducar una URL firmada.

## D-021 · Recordatorios manuales

"Recordar a pendientes" emite un token nuevo por firmante (los anteriores siguen válidos, D-012) y está limitado a uno por hora y firmante.

## D-022 · Subida directa a Storage con URL firmada

Los archivos (hasta 25 MB) no pasan por las funciones serverless (límite de 4,5 MB en Vercel): el servidor crea una URL de subida
firmada en `originals/{user}/{envelope}/uploads/…`, el navegador sube directamente y `finalizeUpload` valida (tipo real por
magic bytes, PDF sin JavaScript/XFA/cifrado), convierte imágenes/DOCX, calcula SHA-256 y mueve el archivo a su ruta definitiva.

## D-023 · Borrador creado con el primer archivo

`/app/send` no crea borradores vacíos: el borrador nace con la primera subida y la URL pasa a `/app/send/{id}` con
`history.replaceState` (sin remontar el wizard). El paso 2 se autoguarda (debounce 0,9 s) solo con firmantes completos.

## D-024 · Página de firmas siempre nueva

El PDF firmado añade siempre una **página de firmas** al final (con el tamaño de la última página) en lugar de intentar
dibujar sobre la última página: detectar espacio libre de forma fiable exige analizar el contenido y podría tapar texto.
Después va una página de resumen de evidencias con QR, y todas las páginas llevan el pie con el código de verificación.

## D-025 · `.tsr` fuera del PDF + sello PAdES opcional

Adjuntar el `.tsr` dentro del PDF cambiaría su hash (el sello es sobre esos bytes). El `.tsr` se descarga aparte (app y
`/verificar`) y es la evidencia legal principal. Opcionalmente (`PADES_DOC_TIMESTAMP=true`), antes de calcular el hash
final se incrusta un _document timestamp_ PAdES (`/DocTimeStamp`, `ETSI.RFC3161`) para que Adobe Reader muestre el sello
en el panel de firmas. Consume un sello adicional de la TSA por documento y, si falla, el cierre continúa sin él.

## D-026 · Fuentes estándar PDF (WinAnsi)

Los PDF usan Helvetica/Courier estándar (sin incrustar fuentes, PDFs ligeros y deterministas). Cubren español e inglés;
caracteres fuera de WinAnsi se transliteran (Ł→L, ś→s) o se sustituyen por "?" sin romper la generación.

## D-027 · pdf.js _legacy_ en el navegador

La build moderna de pdf.js v6 usa APIs JS muy recientes (p. ej. `Map.prototype.getOrInsertComputed`) ausentes en muchos
móviles. Se usa `pdfjs-dist/legacy`, con el worker empaquetado por Next (sin CDN).

## D-028 · TSA de pruebas local

Para desarrollo y e2e sin acceso a Mensatek, `TSA_PROVIDER=test` usa una TSA RFC 3161 implementada con pkijs y una clave
desechable (`tests/fixtures/tsa`). Sus tokens se verifican con OpenSSL pero no tienen valor legal.

## D-029 · Consentimiento y lectura

El botón "Continuar a la firma" se habilita cuando se llega al final de cada documento (evento `scrolled_to_end`) **o**
cuando el firmante marca "He leído el documento completo" (alternativa accesible si el scroll no se detecta).

## D-030 · Stripe dirigido por webhooks

El estado de la suscripción se refleja solo desde eventos `customer.subscription.*` (no se consulta la API en el webhook),
los packs se abonan en
`checkout.session.completed` / `async_payment_succeeded` con el catálogo `credit_packs` como fuente de verdad del nº de firmas.
Idempotencia doble: tabla `stripe_events` (por id de evento) y claves únicas del ledger (por payment intent).
Adaptado a la API `2026-08-26.dahlia` del SDK v22 (periodos en `items.data[].current_period_*`, suscripción en `invoice.parent`).

## D-031 · Packs sin suscripción y precios con IVA incluido

Los packs se pueden comprar sin suscripción. Todos los precios se crean con `tax_behavior: inclusive` y Stripe Tax
(`automatic_tax`), así el precio mostrado (9 €, 15 €, 49 €, 199 €) es el final para el cliente.

## D-032 · Stripe inaccesible en el entorno de desarrollo

La red del sandbox bloquea `api.stripe.com`. Checkout y Customer Portal no se han podido ejecutar aquí; el webhook se prueba
de extremo a extremo con eventos firmados localmente (`tests/e2e/stripe-webhook.spec.ts`). En un entorno con red, usar
`stripe listen --forward-to localhost:3000/api/stripe/webhook` y tarjetas de test.

## D-033 · CSP con nonce en la app y el firmante

`/app` y `/sign` (rutas con datos y la captura biométrica) usan una CSP estricta generada en `proxy.ts` por petición:
`script-src 'nonce-…' 'strict-dynamic'`, `frame-ancestors 'none'`, `connect-src` limitado a Supabase y Sentry. Las
páginas de marketing son estáticas (no pueden llevar nonce por petición) y usan una CSP base desde `next.config.ts` con
`'unsafe-inline'` solo para scripts. Las cookies de sesión de Supabase se emiten `HttpOnly`, `SameSite=Lax` y `Secure` en
producción (el cliente de navegador no las lee: toda la autenticación pasa por el servidor).

## D-034 · Sentry sin datos personales

Sentry solo se activa con `SENTRY_DSN`/`NEXT_PUBLIC_SENTRY_DSN`. Recogida de datos por defecto desactivada (sin IP, sin
cookies, sin cuerpos), y `beforeSend` elimina tokens de firmante de las URLs, cabeceras y breadcrumbs. Sin Session Replay.

## D-035 · Purga de biometría por cron

`/api/cron/retention` (diario) borra el JSON biométrico cifrado de las firmas de sobres cerrados hace más de
`BIOMETRIC_RETENTION_YEARS` (5 por defecto) y marca `biometric_purged_at`. El PDF firmado, el certificado de evidencias y
el `.tsr` se conservan (su hash sigue siendo verificable); el certificado ya incluye las métricas agregadas.

## D-036 · Crons en Supabase (`pg_cron` + `pg_net`) en lugar de Vercel Cron

Vercel Hobby solo permite crons diarios y los reintentos de sellado necesitan ejecutarse cada 5 minutos. Los cuatro
crons se programan en Postgres con `pg_cron` y cada ejecución hace un `GET` asíncrono con `pg_net` al endpoint
`/api/cron/*` de la app, con `Authorization: Bearer <CRON_SECRET>`. La lógica sigue en la app (emails, Mensatek,
Storage). La URL y el secreto viven en Supabase Vault, nunca en las migraciones. En bases sin estas extensiones
(tests SQL, stack local) la migración se omite. `vercel.json` ya no declara crons.

## D-037 · Firma presencial y código SMS de un solo uso

Opciones por firmante en el asistente de envío:

- **Firma presencial** (`signers.delivery = 'in_person'`): no se envía el enlace por email ni recordatorios. El remitente
  pulsa «Firmar ahora» en el envío; `start_in_person_signing` revoca los enlaces anteriores de ese firmante, emite uno
  nuevo y registra quién acogió la firma (`in_person_host`, evento `in_person_started`). El firmante firma en el
  dispositivo del remitente y recibe igualmente la copia firmada por email.
- **Código SMS** (`require_sms_otp` + `phone` en E.164): antes del trazo el firmante confirma un código de 6 cifras.
  Solo se guarda `SHA-256(token_hash:código)`; caduca a los 10 min, 5 intentos por código, 3 códigos cada 10 min y 10
  por firmante. `complete_signature` rechaza la firma si no hay confirmación en los últimos 30 min.
- El certificado de evidencias muestra el método (a distancia / presencial ante X) y la verificación SMS (móvil
  enmascarado y hora). Proveedor: Mensatek SMS API v5 por POST (credenciales en el cuerpo, nunca en la URL); en
  desarrollo y e2e, outbox en disco. Sin credenciales en producción la opción aparece desactivada. Los SMS no consumen
  firmas: se pagan con un saldo de SMS propio (ver D-038).

## D-038 · SMS de pago con saldo propio

- Cada código enviado a un firmante consume **1 SMS** de un saldo independiente de las firmas. Motivo: el coste del SMS
  es variable y proporcional al uso (reenvíos incluidos); meterlo en el precio de la firma encarecería a quien no lo usa.
- Catálogo único `credit_packs` con `kind in ('signatures','sms')`; packs 100/500/1000 SMS a 12/55/90 € IVA
  incl. (editables en la tabla y sincronizados con Stripe por `runStripeSetup`).
- Libro `sms_ledger` (append-only, igual que `credit_ledger`): `purchase` (único por `payment_ref`, idempotente frente a
  reintentos del webhook), `consume` (−1 por código, dentro de `request_signer_otp` con bloqueo por usuario),
  `refund` (si el proveedor falla al enviar) y `adjustment` (soporte). El saldo es siempre `sum(amount)`.
- Sin saldo, `request_signer_otp` falla con `sms_no_credits`: el firmante ve un aviso y el remitente recibe un email
  (máx. 1 por firmante y hora). El asistente muestra el saldo, desactiva el interruptor a 0 con enlace a
  `/app/billing#sms` y `sendEnvelope` rechaza el envío si hay más firmantes con SMS que SMS disponibles.
- Stripe: mismo Checkout de pago único que los packs de firmas (`metadata.kind = 'sms_pack'`); el webhook abona con
  `grant_sms_pack`. La configuración de Stripe (precios por `lookup_key`, portal y endpoint del webhook) puede lanzarse
  desde la app desplegada con `POST /api/admin/stripe-setup` (protegido con `CRON_SECRET`), sin CLI local.
  `STRIPE_PRICE_PRO_MONTHLY` pasa a ser opcional: si falta, el precio Pro se busca por su `lookup_key`.
- La cuenta de Stripe puede estar compartida con otros negocios. Todo objeto que crea DocuFirma lleva
  `metadata.app = 'docufirma'` y los precios usan `lookup_key` `docufirma_*`; el webhook responde 200 e ignora (sin
  guardar el payload) los eventos que no son de DocuFirma, para que Stripe no los reintente ni deshabilite el endpoint.

## D-039 · Plan Pro obligatorio, sin firmas mensuales, 5 firmas de bienvenida

- El Plan Pro (9 €/mes, IVA incl.) es **necesario para enviar** (`active`, `trialing` o `past_due` mientras Stripe reintenta
  el cobro). Se comprueba en servidor en `sendEnvelope` y en `sendDraftEnvelope`; el asistente muestra un diálogo para
  suscribirse y el área privada un aviso mientras no hay plan.
- **Ya no hay firmas mensuales**: se eliminan `grant_monthly_credits`, el pool mensual del saldo y la concesión en
  `invoice.paid` (el webhook ya no escucha ese evento). `get_available_credits` devuelve `total` y `reserved`.
- Cada cuenta recibe **5 firmas de bienvenida** una sola vez (sustituyen a las 3 de prueba); las cuentas existentes se
  completan hasta 5 con un ajuste. Después, las firmas se compran en packs que no caducan.
- Packs de SMS: 100 = 12 €, 500 = 55 €, 1000 = 90 € (0,12 / 0,11 / 0,09 € por SMS). La configuración de Stripe crea los
  precios nuevos, desactiva los anteriores y actualiza la descripción de los productos.

## D-040 · Recarga automática de firmas y SMS

- En Ajustes, por tipo (firmas / SMS): activar, mínimo (0–1000) y pack a comprar. Tabla `auto_recharge` (lectura propia
  por RLS; escritura solo desde el servidor).
- Disparo: tras cada envío (firmas) y tras cada código SMS o intento sin saldo (SMS), en `after()`.
  `claim_auto_recharge` decide en la BD (activo, pack del mismo tipo y activo, saldo ≤ mínimo) y marca el intento con un
  enfriamiento de 10 min, así una ráfaga de envíos nunca cobra dos veces.
- Cobro: factura de Stripe `off_session` con Stripe Tax (factura con IVA), con la tarjeta por defecto del cliente o la
  última guardada (las compras de packs guardan la tarjeta con `setup_future_usage = off_session`). Se abona al momento
  con referencia = id de factura (idempotente); si Stripe exige 3-D Secure, el cliente paga en la página de la factura y
  el webhook `invoice.paid` (metadata `auto_recharge = 1`) abona los créditos.
- Tarjeta rechazada o sin tarjeta: se anula la factura, se pausa la recarga y se avisa por email; los errores
  transitorios se reintentan tras el enfriamiento. Cada recarga correcta envía un email con el importe.

## D-041 · API pública v1 y webhooks (solo Plan Pro)

- REST en `/api/v1` (JSON, snake_case), documentada en `/es/desarrolladores` · `/en/developers` y en
  `/api/v1/openapi.json`. Enlace en el pie.
- Claves `df_live_…` creadas en Ajustes → API y webhooks: se muestran una vez; en BD solo el SHA-256 (`api_keys`, el
  hash no se concede a `authenticated`). Máx. 5 activas; revocables. Cada petición comprueba clave, Plan Pro activo
  (`subscription_required`, 403) y límite de 120 peticiones/min por clave (cabeceras `X-RateLimit-*`, 429 con
  `Retry-After`).
- Las operaciones reutilizan la lógica de la web (`lib/envelopes/operations.ts`, `sendDraftEnvelope`, `processUpload`):
  mismas validaciones, créditos, SMS y eventos. Documentos en línea (base64, ≤ 3 MB por el límite de 4,5 MB de Vercel)
  o subida directa con URL firmada de Storage (≤ 25 MB) + `complete`.
- Errores `{ error: { code, message, details } }` con códigos estables; `X-Request-Id` en cada respuesta.
- Webhooks: un endpoint por cuenta con secreto `dfwh_…` (no expuesto por RLS). Eventos `envelope.sent|signed|completed|
declined|expired|canceled` (+ `ping` de prueba), firmados con `DocuFirma-Signature: t=…,v1=HMAC-SHA256(t.body)`.
  Entrega en `after()` con 2 reintentos, sin seguir redirecciones y con protección SSRF (solo HTTPS a IP públicas,
  comprobado también al enviar). `WEBHOOK_ALLOW_PRIVATE=1` solo para desarrollo y e2e.

## D-042 · API de partners (CRM como noticrm): subcuentas gestionadas

- Una plataforma (p. ej. un CRM) integra DocuFirma como módulo. Cada cliente del CRM es una **cuenta DocuFirma propia**
  (subcuenta) que paga su Plan Pro y sus packs de prepago (firmas y SMS) con su propio cliente de Stripe; el partner no
  intermedia cobros.
- Alta del partner por el operador: `POST /api/admin/partners` (con `CRON_SECRET`) con `name` y `return_hosts`. Tabla
  `partners` sin acceso desde el navegador; clave `df_partner_…` guardada solo como SHA-256, rotable.
- `/api/partner/v1`: cuentas (crear idempotente por `external_id`, listar, ver, editar, borrar = borrado completo de la
  cuenta), enlaces de Checkout (suscripción o pack) y del portal de Stripe, recarga automática, catálogo de packs y un
  webhook único del partner. Las URLs de vuelta deben ser HTTPS a un dominio (o subdominio) de `return_hosts`.
- Actuar en nombre de una subcuenta: la misma API v1 con la clave del partner y `DocuFirma-Account: <id>`. Solo cuentas
  con `profiles.partner_id` = el partner (si no, 404); se exige el Plan Pro de la subcuenta igual que con su propia
  clave. Límite de 600 peticiones/min por partner.
- El webhook del partner recibe los eventos de sobre de todas sus subcuentas con `account: { id, external_id }`, más
  `account.updated` (suscripción, compras, recargas automáticas) para refrescar plan y saldos en el CRM.
- `envelopes.metadata` (≤ 20 claves, ≤ 4 KB) guarda referencias del CRM (p. ej. `quote_id`) y vuelve en la API y en
  los webhooks.
- Checkout embebido (`ui_mode: "embedded"` + `return_url`): sesión de Stripe `ui_mode: "embedded_page"` (API dahlia)
  con `redirect_on_completion: "if_required"`, sin `success_url`/`cancel_url`; responde `session_id`, `client_secret` y
  `publishable_key` (`STRIPE_PUBLISHABLE_KEY` o `NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY`, que debe ser del mismo modo
  live/test que `STRIPE_SECRET_KEY`; si falta o no coincide, 503 antes de crear la sesión). El marcador
  `{CHECKOUT_SESSION_ID}` se conserva literal. Mismos productos, metadata y webhook (`checkout.session.completed`).
  `GET /accounts/{id}/checkout/{session_id}` devuelve `open | complete | expired` solo para sesiones de esa cuenta.
