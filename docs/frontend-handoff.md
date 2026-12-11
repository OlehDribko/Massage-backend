# Передача frontend: календар адміністратора, бронювання, підписка, заявки на сертифікати

Інструкція для frontend (`my-app`) за контрактами `develop` після PR #45–#51 (2026-11-11).

## Де контракт

- **`docs/openapi.json`** — актуальний OpenAPI 3.1 цього репозиторію. Згенерований з коду (`services/booking/src/openapi/document.ts`, схеми — `src/openapi/schemas.ts` і ті самі Zod-схеми, що валідують запити). Тест `services/booking/test/openapi-snapshot.test.ts` у CI падає, якщо файл розійшовся з кодом; оновлення: `npm run openapi:export -w services/booking`.
- **Живий `/openapi.json` і `/docs`** вмикаються лише `ENABLE_API_DOCS=true`; на staging вимкнено. До деплою `develop` staging може віддавати старішу версію API — перевіряйте версію в `GET /health/ready` (`version` = commit SHA).
- Детально: [booking.md](booking.md) (бронювання, графік, закриття дат, блоки зайнятості), [notifications.md](notifications.md) (листи й статуси), [auth-and-profiles.md](auth-and-profiles.md) (профіль, підписка).

## Стан розгортання

Перевіряйте фактичну версію staging у `GET /health/ready` (`version` = commit SHA) — staging може відставати від `develop`.

- З 2026-11-11 на staging розгорнуто `841f4ee`: листи про бронювання й маркетинг **увімкнені**, але лише для погоджених тестових адрес (інші → `skipped` / `403 TEST_RECIPIENT_NOT_ALLOWED`).
- Пряма підписка підтвердженого користувача (`outcome: "subscribed"` / `"already_subscribed"`) — у `develop` після PR про пряму підписку; до її деплою staging відповідає за старим правилом (`202 confirmation_sent` і для підтвердженого email).
- Заявки на сертифікати (`/api/gift-card-requests`, `/api/admin/gift-card-requests`) — у `develop` після PR #55 і #54; до деплою й міграції staging відповідає `404 NOT_FOUND`.
- Блоки зайнятості (`/api/admin/schedule/blocks`, поле `blocks` у `GET /api/admin/schedule/days`) — у гілці `feature/schedule-blocks`; до злиття, деплою й міграції `20261116120000_schedule_blocks` staging їх не має (`404 NOT_FOUND`, у днях немає `blocks`).
- Видалення облікового запису (`DELETE /api/me`), знімок контактів у записах (`client.deleted` в адмінці) і `deadlines` у клієнтському записі — у гілці `feature/account-deletion`; до злиття, деплою й міграції `20261130120000_account_deletion_contact_snapshots` staging їх не має (`DELETE /api/me` → `404 NOT_FOUND`, полів немає). Контракт — розділ «Видалення облікового запису» нижче.
- Інтерфейс має коректно працювати і з вимкненими функціями: `booking.notification` = `null`, `notifications` = `[]`, `marketingAvailable` = `false`, маршрути маркетингу → `404`.

## Інструкція для frontend-агента

```text
Задача для frontend (my-app, Next.js). Реалізуй UI за контрактами backend Massage-backend
Джерело контракту — docs/openapi.json у репозиторії Massage-backend (гілка develop; OpenAPI 3.1, згенерований з коду; CI перевіряє,
що файл збігається з кодом). Живий {API}/openapi.json на staging вимкнено (ENABLE_API_DOCS=false) або він може бути старішим за develop —
на нього не покладайся. Нових полів і маршрутів не вигадуй; якщо чогось бракує — зупинись і напиши, чого саме.
Усі адмін-маршрути: Authorization: Bearer <Firebase ID token> верифікованого адміністратора; 401 AUTH_REQUIRED/…, 403 FORBIDDEN.
Дати — YYYY-MM-DD за Europe/Paris; час — "HH:MM"; моменти — ISO UTC. Помилки: { message, code, …деталі на верхньому рівні }.
503 CALENDAR_BUSY { retryAfterSeconds } + заголовок Retry-After → повтор пізніше. 400 VALIDATION_FAILED { errors: [{ field, message }] }.
Кожна відповідь API має заголовок X-Request-Id (доступний скрипту з дозволеного origin): показуй/додавай його до звіту про збій
(розділ «Звіт про збій і X-Request-Id» нижче). Сам його не генеруй і не надсилай: сервер ігнорує ID з запиту.

1. Календар адміністратора: тиждень / місяць (до 62 дат за запит)
GET /api/admin/schedule/days?from=2027-03-01&to=2027-03-31 → 200
{ "timeZone": "Europe/Paris", "days": [
  { "date": "2027-03-10", "weekday": 3, "closed": false, "source": "weekly",
    "intervals": [{ "start": "09:00", "end": "20:30" }],
    "closure": { "closedAt": "2027-03-01T08:00:00.000Z" },
    "effective": { "open": false, "intervals": [] },
    "blocks": [] } ] }
- closed / source / intervals = графік дати (виняток "exception" або тижневе правило "weekly") — до нього дата повернеться після відкриття.
- closure ≠ null = дата закрита для нових бронювань і перенесень (наявні записи лишаються).
- effective = робочі інтервали з урахуванням закриття: effective.open=false і [] — дата закрита або без робочих годин.
  Це НЕ вільні години: зайнятість і доступні початки визначає лише API доступності
  (GET /api/services/{serviceId}/availability?from&to — слоти для послуги); не вираховуй їх із effective і бронювань.
Показуй: «закрито» — за closure; «вихідний за графіком» — за closed; робочі години дня — effective.intervals.
Не виводь закриття з closed і робочі години з intervals (це графік без урахування закриття).
У календарі адміністратора робочі інтервали (effective), блоки (blocks, п. 2a) і бронювання (п. нижче) — окремі шари; не віднімай одне від іншого.

GET /api/admin/bookings?from=2027-03-01&to=2027-03-31 → 200 { "from", "to", "timeZone", "bookings": [AdminBooking] }
(одна дата: ?date=2027-03-02 → { "date", "timeZone", "bookings" }; date разом із from/to → 400). Усі статуси, за startsAt.
AdminBooking: { id, status: "confirmed"|"cancelled", phase: "upcoming"|"in_progress"|"finished"|"cancelled", timeZone, startsAt, endsAt,
  service: { id, name, durationMinutes, priceCents, regularPriceCents, salePriceCents, currency }, payment: "on_site", cancellation: { by, at, reason } | null,
  allowedActions: { reschedule, cancel }, history: [...], createdAt,
  client: { profileId, name, email, phone }, notifications: [AdminNotification] }
Групуй бронювання за датою startsAt у Europe/Paris і показуй на днях календаря, зокрема на закритих.

2. Вибір кількох дат, закриття й відкриття (1–62 різні дати, атомарно; повтор безпечний)
POST /api/admin/schedule/closures { "dates": ["2027-03-10", "2027-03-11"] } → 200
{ "timeZone": "Europe/Paris", "days": [ScheduleDay…], "bookings": [
  { "bookingId": "…", "date": "2027-03-10", "startsAt": "2027-03-10T09:00:00.000Z", "endsAt": "2027-03-10T10:00:00.000Z", "serviceName": "Massage 60" } ] }
- bookings — чинні записи цих дат, вони НЕ скасовані: покажи адміністратору список («ці клієнти мають записи — повідомте їх»), з посиланням на запис.
- Автоматичного скасування немає; скасування — лише окремою дією POST /api/admin/bookings/{id}/cancel { "reason"?: "…" } → { booking, changed }.
POST /api/admin/schedule/closures/reopen { "dates": [...] } → 200 { "timeZone", "days" } — прибирає лише закриття; після відкриття дата може лишатися без годин (effective.open=false), якщо її графік неробочий — так і покажи.
Зміна годин: PUT /api/admin/schedule/days { "days": [ { "date", "intervals": [{start,end}] } | { "date", "closed": true } | { "date", "useWeekly": true } ], "keepBookings"?: true }
→ 200 { timeZone, days, bookings } або 409 SCHEDULE_CONFLICT { conflicts: [{ bookingId, startsAt, endsAt, serviceName }] } (нічого не змінено).
Закриття (closures) і «вихідний» (PUT days closed:true) — різні дії: перша не чіпає записів і конфліктів не перевіряє, друга при записах спершу дає 409.

2b. Зміна годин, коли на цей час уже є записи (з 2026-12-11) — ДВА КРОКИ, однаково для чотирьох запитів:
  PUT /api/admin/schedule/weekly { intervals, keepBookings? }        → 200 { timeZone, weekly, exceptions, bookings }
  PUT /api/admin/schedule/days { days, keepBookings? }               → 200 { timeZone, days, bookings }
  PUT /api/admin/schedule/exceptions/{date} { closed: true | intervals, keepBookings? } → 200 { date, closed, intervals, bookings }
  DELETE /api/admin/schedule/exceptions/{date}?keepBookings=true      → 200 { date, removed, bookings }  (лише параметр запиту, тіла немає;
                                                                        інше значення, ніж true/false → 400 VALIDATION_FAILED)
  Крок 1: запит без прапорця. Якщо записи опиняться поза годинами → 409 SCHEDULE_CONFLICT { conflicts }, нічого не збережено.
          Покажи список («ці записи лишаться поза годинами — клієнтів треба повідомити») і кнопку «Зберегти все одно».
  Крок 2: той самий запит із keepBookings: true → 200, графік збережено;
          bookings: [{ bookingId, date, startsAt, endsAt, serviceName }] — записи поза годинами (як у closures), з посиланням на запис.
  bookings у успішній відповіді цих чотирьох запитів є ЗАВЖДИ: порожній масив, коли таких записів немає.
  Записи не змінюються (статус, час, ціна), листів клієнтам немає. Вони видні в календарі адміністратора; клієнт може їх скасувати
  чи перенести на робочий час, адміністратор — скасувати. Нові години діють одразу: на неробочий час слотів немає.
  Запис, уже залишений поза годинами, при кожній наступній зміні тієї самої дати знову з'являється в 409 і в bookings.

2a. Блоки зайнятості (ручно зайнятий час: особиста зустріч, навчання) — лише адміністратор
Блок = { id, title, note|null, start: "2027-03-03T14:00", end: "2027-03-03T15:00", startsAt, endsAt, createdAt, updatedAt }.
start/end — місцевий час Europe/Paris БЕЗ зсуву (YYYY-MM-DDTHH:MM), хвилини кратні 5; end "…T24:00" = наступна північ
(у відповіді — наступна дата T00:00). startsAt/endsAt — ті самі межі в UTC. Відображай блок за start/end.
GET /api/admin/schedule/days → кожен день має blocks: [Блок] — блоки, що перетинають дату (блок через північ — на обох датах).
  effective.intervals лишається робочими годинами; блоки — окремий шар (не вирізай їх з годин).
GET /api/admin/schedule/blocks?from=2027-03-01&to=2027-03-31 → 200 { timeZone, blocks: [Блок] } (обидві дати обов'язкові, до 62 дат).
POST /api/admin/schedule/blocks + заголовок Idempotency-Key (як для бронювання: новий ключ на кожне рішення «створити блок»,
  той самий ключ+тіло для повтору після тайм-ауту чи 503) { "title": "…" (1–100), "note"?: "…" (до 500), "start", "end" }
  → 201 { timeZone, block }; повтор → 200 + Idempotent-Replayed: true (блок у поточному стані);
  інше тіло з тим самим ключем → 422 IDEMPOTENCY_KEY_REUSED; повтор після видалення блоку → 410 BLOCK_DELETED (блок НЕ відновлюється).
GET /api/admin/schedule/blocks/{id} → 200 { timeZone, block } | 404 BLOCK_NOT_FOUND.
PATCH /api/admin/schedule/blocks/{id} { title?, note? (null — прибрати), start?, end? } (хоча б одне поле) → 200 { timeZone, block, changed }.
DELETE /api/admin/schedule/blocks/{id} → 200 { id, deleted: true|false } (жорстке видалення; повтор — deleted: false).
Правила (перевіряє сервер; у формі лише підказки): start і end — одна місцева дата, end щонайпізніше T24:00 (повертається як наступна дата T00:00),
  щонайменше 15 хв; end має бути в майбутньому; start щонайпізніше сьогодні + 365 днів. PATCH перевіряє підсумкові межі навіть при зміні лише назви
  чи примітки → минулий блок лише читається й видаляється (у формі зроби його тільки для читання, з кнопкою «Видалити»);
  блок тримає перерву 15 хв з кожного боку: 14:00–15:00 → попередній сеанс до 13:45, наступний з 15:15; блоки можуть перетинатися.
  У дні переходу часу місцевий час, якого немає (весна 02:00–02:55) або який двічі (осінь 02:00–02:55) → 400 VALIDATION_FAILED з полем start/end.
Помилки: 400 VALIDATION_FAILED { errors: [{ field: ["start"|"end"|"title"|…], message }] };
  409 BLOCK_CONFLICT { conflicts: [{ bookingId, startsAt, endsAt, serviceName }] } — блок зачіпає підтверджені записи (з перервою),
  нічого не записано: покажи список записів, як для SCHEDULE_CONFLICT; 503 CALENDAR_BUSY → повтор (для POST — з тим самим ключем).
Клієнт блоків не бачить: у доступності просто менше слотів; бронювання на зайнятий час → 409 SLOT_UNAVAILABLE reason "taken".
Блоки не створюють листів і подій.

3. Результат створення, перенесення, скасування (клієнт)
POST /api/bookings (заголовок Idempotency-Key: 8–128 символів [A-Za-z0-9_-]) { serviceId, startsAt }
Ключ = один намір забронювати: створи новий ключ, коли користувач вирішує записатися (вибрав послугу й час і натиснув «Записатися»).
Повтор того самого запиту після тайм-ауту, мережевої помилки, 503 CALENDAR_BUSY чи невідомого результату — з ТИМ САМИМ ключем і тим самим тілом
(збережи пару ключ+тіло до отримання відповіді). Новий ключ — лише для нового наміру (інший час, інша послуга, новий запис після скасування).
Інше тіло з тим самим ключем → 422 IDEMPOTENCY_KEY_REUSED.
→ 201 { booking } ; повтор з тим самим ключем → 200 { booking } + Idempotent-Replayed: true (той самий запис, не дубль).
POST /api/bookings/{id}/reschedule { startsAt } → 200 { booking, changed } ; POST /api/bookings/{id}/cancel {} → 200 { booking, changed }.
Помилки: 409 SLOT_UNAVAILABLE { reason: "too_soon"|"beyond_horizon"|"outside_schedule"|"taken" } (закрита дата → outside_schedule),
409 RESCHEDULE_WINDOW_CLOSED, 409 BOOKING_NOT_ACTIVE, 409 CANCELLATION_WINDOW_CLOSED, 403 BOOKING_NOT_READY { blockers }.
Правило часу (з 2026-11-30): новий старт — щонайменше за 2 РОБОЧІ години (робочі інтервали графіка мінус блоки й закриті дати;
ніч, вихідні й перерви не рахуються), а не за 12 год. Тобто ввечері найраніший час — наступного робочого дня (зараз 18:00 при зміні до 19:00 → завтра 10:00).
Доступність (GET /api/services/{id}/availability) уже це враховує: показуй лише її слоти й не рахуй межу на frontend.
Перенесення — те саме правило: поки до запису щонайменше 2 робочі години (як для нового запису на той самий час); остання мить — booking.deadlines.rescheduleUntil (включно).
Стан бронювання й стан листа — різні поля: успіх операції показуй за booking.status/changed, ніколи не за листом.
booking.notification = { event: "created"|"rescheduled"|"cancelled", status, reason } | null (null — листи вимкнені на сервері; нічого не показуй).
status: pending|sending → «Лист надсилається»; accepted → «Лист із деталями надіслано» (прийнято поштовим провайдером, не «доставлено»);
failed → «…підтверджено, але лист не вдалося надіслати. Деталі — у кабінеті»; interrupted → «Лист затримується»; skipped → нічого.
Адміністратору: booking.notifications[] (від найстаріших) { event, occurredAt, client: R, studio: R }, R = { status, reason, attempts, lastAttemptAt, acceptedAt };
studio.reason "scheduled" = лист студії чекає 30 хв після зміни; "superseded" = замінено новішою зміною; "unchanged" = перенесли й повернули.

4. Маркетингова підписка
Профіль (GET /api/me, POST /api/me/sync, PATCH /api/me): { profile, bookingReadiness, marketing, marketingAvailable }.
marketingAvailable відомий лише з завантаженого профілю: useAuth() → profile.status === 'ready' → profile.data.marketingAvailable.
Окремого запиту заради прапорця немає й не додавай.
- profile ready і marketingAvailable=false → не показуй чекбокс реєстрації, кнопку підписки в кабінеті й форму розсилки.
- profile ready і true → показуй.
- Профіль ще не завантажений (status 'idle'/'loading'), анонімний вхід не завершився або не вдався ('error'), користувача немає:
  це НЕ «вимкнено». Публічну форму показуй як зараз і покладайся на відповідь API:
  404 NOT_FOUND → наявне «L’inscription à la newsletter n’est pas encore ouverte.»; 403 TEST_RECIPIENT_NOT_ALLOWED → «Adresse non autorisée sur l’environnement de test.»
  (успіх не показуй). Чекбокс реєстрації й кнопку кабінету показуй лише при ready + true (вони потребують профілю).
- marketing = null, поки email не підтверджено → «Статус з'явиться після підтвердження email». Інакше:
  subscribed=false & pendingConfirmation=false → «не підписані» (кнопка «Підписатися»);
  pendingConfirmation=true → «очікує підтвердження за посиланням з листа» (кнопки «Надіслати лист ще раз» і «Відписатися»);
  subscribed=true → «підписані» (кнопка «Відписатися»).
Текст згоди й версія — MARKETING_CONSENT (version "2026-11-30.fr.1") поряд з кожним чекбоксом/кнопкою; чекбокс за замовчуванням не відмічений; сам по собі підписку не вмикає.
Підтверджена ідентичність = profile ready, profile.data.profile.authState === "registered" і profile.data.profile.emailVerified === true
(сервер перевіряє те саме за Firebase-токеном; frontend лише вибирає маршрут, нічого не «доводить» тілом запиту).

Вибір маршруту:
- Кабінет: завжди POST /api/me/marketing/subscription (адреси в тілі немає — лише власна адреса з токена).
- Головна сторінка (форма розсилки):
  - підтверджена ідентичність і адреса у формі = власна profile.data.profile.email (або форма показує лише кнопку «Підписатися з <email>»)
    → POST /api/me/marketing/subscription — підписка активна одразу;
  - гість, немає/не завантажено профіль, email не підтверджено, або введено ІНШУ адресу → публічний POST /api/marketing/subscriptions
    (підтвердження через лист). Ніколи не надсилай Bearer-маршрут для чужої адреси — його й неможливо: адреси в тілі немає.

POST /api/me/marketing/subscription { "consentTextVersion": "2026-11-30.fr.1" }:
- 200 { "outcome": "subscribed", "welcomeEmail": "sent"|"not_sent"|"unknown", "marketing": MarketingStatus } — підтверджений email, підписка АКТИВНА:
  «Vous êtes inscrit·e». welcomeEmail ≠ "sent" — підписка все одно активна; можна тихо додати «l’e-mail de bienvenue n’a pas pu être envoyé», без помилки підписки.
- 200 { "outcome": "already_subscribed", "marketing" } — уже була активна; нового листа немає.
- 202 { "outcome": "confirmation_sent" } — email не підтверджено: «перевірте пошту, підтвердіть за посиланням»;
  202 { "outcome": "no_action", "retryAfterSeconds"? } — лист уже надіслано нещодавно (повторно через N с) або результат невідомий.
- 403 REGISTERED_ACCOUNT_REQUIRED (гість), 403 TEST_RECIPIENT_NOT_ALLOWED (тестове середовище: адреса не в списку, нічого не змінено й не надіслано),
  409 CONSENT_TEXT_OUTDATED { currentConsentTextVersion }, 503 CONFIRMATION_EMAIL_NOT_SENT { retryAfterSeconds } (лише непідтверджений email), 404 — маркетинг вимкнено.
Після 200 онови статус із поля marketing (або GET /api/me). Не називай активну підписку «лист надіслано».

Реєстрація: POST /api/me/sync { "marketingOptIn": true, "marketingConsentTextVersion": "2026-11-30.fr.1" } (лише якщо чекбокс відмічено)
→ 200 профіль (поле marketing уже з новим станом) + "marketingOptIn": { "outcome", "welcomeEmail"?, "currentConsentTextVersion" }, outcome:
  "subscribed" (підтверджений email, наприклад Google: активна одразу; welcomeEmail як вище) | "already_subscribed" |
  "confirmation_sent" (непідтверджений email: перевірте пошту) | "no_action" (наприклад, раніше відписався — чекбокс сам не поновлює, лише кнопка) |
  "delivery_failed" | "unavailable" | "consent_text_outdated" | "failed" | "test_recipient_not_allowed" (успіх не показуй).
Синхронізація успішна за будь-якого outcome. Звичайний sync без marketingOptIn, вхід і підтвердження email ніколи не підписують.
Відписка: DELETE /api/me/marketing/subscription → 200 профіль (403 EMAIL_NOT_VERIFIED до підтвердження email); нова підписка після неї — та сама кнопка.
Публічна форма: POST /api/marketing/subscriptions { email, consentTextVersion } → 202 { code: "SUBSCRIPTION_REQUESTED" } (однакова відповідь для будь-якої адреси,
підписка — лише після посилання з листа); 403 TEST_RECIPIENT_NOT_ALLOWED; 409 CONSENT_TEXT_OUTDATED; 503 CONFIRMATION_EMAIL_NOT_SENT { retryAfterSeconds }; 404 — маркетинг вимкнено.
Сторінки посилань /marketing/confirm?token= і /unsubscribe?token= уже є — не змінюй їх шляхів.

5. Заявка на подарунковий сертифікат (carte cadeau) — ручне опрацювання студією, без онлайн-оплати
Показуй форму лише клієнту з profile ready і bookingReadiness.ready === true (ті самі вимоги, що й для бронювання: зареєстрований,
підтверджений email, ім'я, телефон). Гостю / непідтвердженому — пояснення й посилання на кабінет. Сервер перевіряє те саме.
POST /api/gift-card-requests (Bearer; заголовок Idempotency-Key: 8–128 символів [A-Za-z0-9_-], один ключ = одна заявка, яку клієнт вирішив надіслати;
повтор після тайм-ауту / мережевої помилки / 503 — з ТИМ САМИМ ключем і тілом; новий ключ — лише для нової заявки)
{ "amountCents": 15000, "description": "…" (необов'язково, ≤ 1000 символів), "preferredContactChannel": "email"|"phone"|"whatsapp" }
- Сума — ціле число євроцентів > 0 (поле вводу в євро → центи без float-похибок); фіксованих номіналів і меж немає. Валюту не надсилай (EUR — сервер).
- Email, ім'я й телефон НЕ надсилай (будь-яке зайве поле → 400): сервер бере email з токена, ім'я й телефон — з профілю.
  Покажи їх у формі з профілю лише для інформації («Nous vous contacterons à …»), з посиланням на редагування профілю.
- whatsapp — лише бажаний спосіб зв'язку; ніяких WhatsApp-посилань чи інтеграцій.
→ 201 { giftCardRequest: { id, number, status: "new", amountCents, currency, description, preferredContactChannel, createdAt, notification } };
  повтор з тим самим ключем → 200 + Idempotent-Replayed: true (та сама заявка, без нового листа).
Успіх показуй за 201/200 і status, НЕ за notification: «Demande n° {number} envoyée. Nous vous contacterons pour la suite.»
notification = стан листа АДМІНІСТРАТОРУ { status, reason } | null — клієнту зазвичай не показуй (null — листи вимкнені на сервері);
failed не означає, що заявка не прийнята. Клієнт листа не отримує.
Помилки: 403 GIFT_CARD_REQUEST_NOT_READY { blockers } (ті самі коди, що BOOKING_NOT_READY, плюс phone_invalid:
  збережений у профілі телефон не проходить чинну перевірку формату → покажи «Le numéro de téléphone de votre profil n’est pas valide»
  і посилання на редагування профілю (PATCH /api/me { phone } у міжнародному форматі +33…); після виправлення — повтор заявки з тим самим ключем.
  Телефон перевіряється лише за форматом, SMS-підтвердження немає: ніде не називай його «підтвердженим» / «vérifié»);
400 VALIDATION_FAILED { errors } (amountCents / description / preferredContactChannel); 422 IDEMPOTENCY_KEY_REUSED;
429 GIFT_CARD_REQUEST_LIMIT_REACHED { retryAfterSeconds } + Retry-After (щонайбільше 5 заявок за 24 год) → «Réessayez plus tard»;
503 GIFT_CARD_REQUEST_BUSY { retryAfterSeconds } → повтор з тим самим ключем.
Клієнтського списку чи редагування заявок немає й не додавай.

Адміністратор (верифікований admin):
GET /api/admin/gift-card-requests?page=1&pageSize=20&status=new&createdFrom=2027-03-01&createdTo=2027-03-31
→ { timeZone, page, pageSize, total, giftCardRequests: [AdminGiftCardRequest] } — від нових до старих; фільтри необов'язкові;
дати — локальні Europe/Paris, включно; pageSize 1–100; сторінок = ceil(total / pageSize).
GET /api/admin/gift-card-requests/{id} → { giftCardRequest } (404 GIFT_CARD_REQUEST_NOT_FOUND).
AdminGiftCardRequest = поля вище + client { profileId, name, email, phone } (знімок на момент подання; телефон НЕ підтверджений — так і підписуй),
updatedAt, allowedStatuses, history [{ fromStatus (null = подання), toStatus, at, by { profileId, role, name, email } }],
notification { status, reason, attempts, lastAttemptAt, acceptedAt } | null — стан листа адміністратору (accepted = прийнято Brevo, не «доставлено»).
PATCH /api/admin/gift-card-requests/{id}/status { "status": "in_progress"|"completed"|"cancelled"|"new" } → { giftCardRequest, changed }.
Кнопки — лише з allowedStatuses: new → in_progress / completed / cancelled; in_progress → completed / cancelled;
completed → in_progress і cancelled → in_progress («Rouvrir» — виправити помилкове завершення чи закриття; у new повернути не можна).
completed = «опрацювання завершено вручну», НЕ «оплачено» чи «сертифікат видано системою».
cancelled = закрита (помилкова / дубль / відкликана), лишається в списку. Кожна зміна, зокрема повернення, — запис в history;
нової заявки й листа вона не створює. Той самий статус → changed: false.
409 GIFT_CARD_STATUS_TRANSITION_NOT_ALLOWED { from, to, allowed } → онови заявку (GET) і покажи актуальний стан.
Видалення й редагування заявок немає.

Перевірка: unit-тести відображення станів; не покладайся на фіктивні дані замість контрактів; не вмикай маркетинг/листи на staging.
```

## Видалення облікового запису, знімок контактів, дедлайни (гілка `feature/account-deletion`)

```text
1. Клієнт видаляє свій обліковий запис: DELETE /api/me (Authorization: Bearer <ID token>; тіла немає).
   Кнопку показуй лише зареєстрованому клієнту (profile.authState = "registered", role = "client"), з підтвердженням.
   204 → firebase signOut(), очистити локальний стан, повідомлення про видалення.
   409 ACCOUNT_DELETION_BLOCKED { activeBookings: [{ id, startsAt, endsAt, serviceName, phase: "upcoming"|"in_progress" }],
       openGiftCardRequests: [{ id, status: "new"|"in_progress", createdAt }] } → нічого не змінено; покажи список
       (записи можна скасувати самому, якщо allowedActions.cancel; сеанс, що триває, і заявки — чекати / звернутися до студії).
   403 ACCOUNT_DELETION_FORBIDDEN → гість або адміністратор: цим шляхом не видаляється.
   502 ACCOUNT_DELETION_FAILED → «Не вдалося видалити обліковий запис. Спробуйте ще раз»; повтор того самого запиту довершує видалення.
   503 ACCOUNT_DELETION_BUSY { retryAfterSeconds } → повтор пізніше.
   401 (INVALID_TOKEN) після успішного видалення — старий токен уже недійсний: трактуй як «уже видалено», signOut().
   403 ACCOUNT_DELETED на будь-якому маршруті (зокрема POST /api/me/sync) → обліковий запис видалено: signOut(), не повторювати.
   Підписка на розсилку при видаленні НЕ змінюється (відписка — за посиланням у листі); так і напиши в тексті підтвердження.
2. Адмінка: AdminBooking.client = { profileId, name, email, phone, deleted } — контакти зі знімка на момент бронювання
   (не поточний профіль). deleted: true → позначка «обліковий запис видалено». Через 2 роки після видалення name/email/phone = null.
   AdminGiftCardRequest.client.name/email/phone і description можуть бути null (після того самого строку).
3. Клієнтський запис: booking.deadlines = { rescheduleUntil, cancelUntil } (ISO UTC або null для скасованого).
   rescheduleUntil — остання мить, коли перенесення ще можливе, ВКЛЮЧНО (можна, поки now <= rescheduleUntil), за робочим часом:
   напр. запис у вівторок 09:00 → «до понеділка 17:00»; запис у вівторок 11:00 → «до вівторка 09:00».
   Він може змінитися, якщо студія змінить графік чи додасть блок: бери значення з останньої відповіді.
   «Перенести до …» — включно; «Скасувати до …» — ТЕПЕР ТА САМА МИТЬ (cancelUntil = rescheduleUntil), теж включно.
   Скасування клієнтом (з 2026-12-11): менш ніж за 2 робочі години до сеансу клієнт не може ні перенести, ні скасувати онлайн.
   allowedActions.cancel = allowedActions.reschedule; після межі обидва false, POST …/cancel → 409 CANCELLATION_WINDOW_CLOSED
   (код той самий, що й раніше для «сеанс почався»; новий не додано). Після межі показуй:
   «Перенесення чи скасування вже недоступні — зв'яжіться з масажисткою» і контакти з конфігурації сайту.
   Адміністратор скасовує, як і раніше, до початку сеансу. Доступність кнопок і далі лише з allowedActions.
```

## Дарувальник необов'язковий (гілка `feature/gift-card-optional-sender`)

```
POST /api/admin/gift-cards: sender необов'язковий — відсутній, null, {} чи лише порожні рядки = без дарувальника.
  Якщо є: firstName?, lastName?, email? — кожне необов'язкове, "" = відсутнє. recipient — як і раніше, обов'язковий.
GiftCard.sender: null | { firstName: string|null, lastName: string|null, email: string|null }
  sender = null і personalDataErasedAt = null → дарувальника не вказано; personalDataErasedAt ≠ null → дані стерто.
emails.sender = null, якщо листа дарувальнику не було (немає e-mail або він збігається з отримувачевим).
POST /api/admin/gift-cards/{id}/resend:
  { to: "sender" } без e-mail дарувальника → 409 GIFT_CARD_SENDER_EMAIL_MISSING (ключ не витрачено);
  { to: "both" } без нього → лише лист отримувачу. Кнопку «дарувальнику» можна ховати, коли sender?.email == null.
```

## Листи клієнту про записи й «Demande reçue» (гілка `feature/client-booking-emails`)

```
API не змінюється. Листи клієнту про записи — у новій розкладці (тексти ті самі).
Після POST /api/gift-card-requests клієнт отримує лист «Votre demande de carte cadeau est bien reçue» (один раз на заявку).
У тексті підтвердження на сайті можна написати, що лист-підтвердження надіслано на e-mail.
```

## Видача подарункових карт і нові листи (гілка `feature/email-layout-gift-cards`)

```
Адмінка, лише admin. Повний опис — docs/gift-card-requests.md, розділ 10.
POST /api/admin/gift-cards + Idempotency-Key (новий ключ на кожну карту)
  { kind: "service", serviceId } | { kind: "amount", amountCents },
  serialNumber (1–40: літери/цифри/-/ /пробіл), sender { firstName, lastName, email }, recipient { … },
  issuedOn? (YYYY-MM-DD, за замовч. сьогодні), validUntil? (за замовч. +6 міс.), giftCardRequestId?
  → 201 { giftCard }; повтор → 200 + Idempotent-Replayed.
  400 VALIDATION_FAILED { errors[].field }, 404 SERVICE_NOT_FOUND, 409 GIFT_CARD_SERIAL_TAKEN (без урахування регістру), 422 IDEMPOTENCY_KEY_REUSED.
GET /api/admin/gift-cards?page=&pageSize= → { page, pageSize, total, giftCards } (новіші першими)
GET /api/admin/gift-cards/{id} → { giftCard } | 404 GIFT_CARD_NOT_FOUND
POST /api/admin/gift-cards/{id}/resend + Idempotency-Key { to: "sender"|"recipient"|"both" } → { giftCard, changed }
GiftCard = { id, serialNumber, kind, service: { id, name, durationMinutes } | null, amountCents | null,
  sender | null, recipient | null, issuedOn, validUntil, giftCardRequestId, createdByProfileId, createdAt, personalDataErasedAt,
  emails: { sender: State | null, recipient: State } }   State = { status: "pending"|"sent"|"failed", reason, requestedAt }
  emails.sender = null, коли e-mail однакові (надсилається один лист — отримувачу).
  sender/recipient = null і personalDataErasedAt ≠ null — дані стерто через 12 міс. після validUntil: показуй «дані видалено»;
  resend такої карти → 409 GIFT_CARD_DATA_ERASED.
Кампанії: нове необов'язкове поле offerTitle (≤ 80) у POST/PATCH і відповідях — заголовок картки акції
  (назва масажу чи категорії; null → «Offre de saison»). CampaignOffer має serviceDescription.
Кнопка листа акції веде на /reserver#sec-promotions — потрібен якір блоку «Promotions en cours».
Кнопки листів підписки й карти — на /reserver. Картинки листів — FRONTEND_URL/email/*.
```

## Розсилка сезонних пропозицій (гілка `feature/seasonal-campaigns`)

```
Адмінка, лише admin; маршрути існують лише з маркетингом (інакше 404). Повний опис — docs/marketing-campaigns.md.
GET  /api/admin/marketing-campaigns → { dailyLimit, usedToday, campaigns: [Campaign] }
Campaign = { id, subject, intro, status: "draft"|"sending"|"sent"|"cancelled"|"stopped_no_offers", saleIds, offers: [CampaignOffer],
             recipientsTotal, stats: { queued, sent, failed, skipped }, createdAt, launchedAt, finishedAt, … }
CampaignOffer = { saleId, serviceName, durationMinutes, regularPriceCents, salePriceCents, startsOn, endsOn, … } — лише акції, що не завершились.
POST /api/admin/marketing-campaigns { subject (1 рядок, ≤150), intro (≤2000, порожній рядок = новий абзац), saleIds (1–30) } → 201 { campaign } (чернетка)
PATCH /api/admin/marketing-campaigns/{id} — лише чернетка (інакше 409 CAMPAIGN_NOT_DRAFT)
GET  /api/admin/marketing-campaigns/{id}/preview → { subject, html, text, headers, offers } — показуй html у <iframe sandbox>
POST /api/admin/marketing-campaigns/{id}/test → { sentTo } — лист на e-mail адміна; 409 CAMPAIGN_SENDER_DETAILS_MISSING { missingSettings }
POST /api/admin/marketing-campaigns/{id}/launch → { campaign } — ОДИН раз (підтвердження на frontend; повтор → 409 CAMPAIGN_NOT_DRAFT,
     дублікатів не буде); 409 CAMPAIGN_NO_OFFERS / CAMPAIGN_SENDER_DETAILS_MISSING / CAMPAIGN_SENDING_UNAVAILABLE
POST /api/admin/marketing-campaigns/{id}/cancel → { campaign } — решта черги не надсилається; 409 CAMPAIGN_ALREADY_FINISHED
Ліміт: dailyLimit листів на добу (Париж) для всіх кампаній разом; решта — наступного дня автоматично. Показуй прогрес зі stats.
Лист французькою, заголовок «Offre de saison», кнопка «Réserver», посилання відписки на наявну сторінку /unsubscribe?token=.
```

## Сезонні акції («Offre de saison»; гілка `feature/seasonal-sales`)

```
Правило (власник, 2026-12-01): ЦІНА ФІКСУЄТЬСЯ В МОМЕНТ ЗАПИСУ. Якщо на момент запису існує акція послуги, що покриває
дату візиту (startsAt), запис отримує акційну ціну, інакше звичайну. Пізніші зміни акцій і перенесення ціну запису не змінюють.
Акція — нижча ціна одного варіанту послуги на період дат Europe/Paris включно (00:00 першого дня — 24:00 останнього).
startsAt акції, створеної в день її початку, = момент створення; фронтенд показує лише дату.
(Те саме для PATCH startsOn → сьогодні.) Ціна слотів за startsAt <= слот < endsAt від цього не змінюється.
Скасована сьогодні акція не блокує нову «з сьогодні»: 409 SALE_OVERLAP лише за перетину в майбутній частині періоду.

1. Каталог (публічний): GET /api/services, GET /api/services/{id}
   Як і раніше: priceCents (звичайна), effectivePriceCents / salePriceCents / saleEndsAt — для моменту «зараз».
   Нове: sales: [{ salePriceCents, startsAt, endsAt }] — діючі й майбутні акції варіанту в межах горизонту (сьогодні + 45 днів), за startsAt.
   Ціна вибраного слоту = salePriceCents акції, де startsAt <= слот < endsAt; інакше priceCents. Підпис — «Offre de saison» (назви акції немає).
   Тобто на кроці вибору дня/часу показуй ціну саме цього дня, а не effectivePriceCents. Остаточну ціну дає відповідь створення запису.

2. Запис клієнта й адмінки: booking.service = { id, name, durationMinutes, priceCents, regularPriceCents, salePriceCents, currency }
   priceCents — ціна візиту (зафіксована під час запису); salePriceCents ≠ null → показуй regularPriceCents перекресленою і «Offre de saison».
   Ціна не змінюється ні після перенесення, ні після змін акції. Записи до цього релізу: regularPriceCents = priceCents, salePriceCents = null.

3. Адмінка акцій (лише admin):
   GET /api/admin/services → { timeZone, services: [{ id, name, durationMinutes, priceCents, currency, sales: [AdminSale] }] }
   AdminSale = { id, serviceId, salePriceCents, startsOn, endsOn, startsAt, endsAt, status: "scheduled"|"active"|"finished",
                 endedEarlyAt, createdByProfileId, updatedByProfileId, createdAt, updatedAt }
   POST /api/admin/service-sales + Idempotency-Key { startsOn, endsOn, items: [{ serviceId, salePriceCents }] } → 201 { timeZone, sales }
     Усе або нічого. 400 VALIDATION_FAILED: errors[].field = ["items", i, "serviceId"|"salePriceCents"], ["startsOn"] або ["endsOn"] — підсвічуй поле/рядок.
     409 SALE_OVERLAP: saleConflicts: [{ itemIndex, serviceId, serviceName, sale: { id, salePriceCents, startsOn, endsOn, … } }]
       → «Акція вже діє, спочатку скасуйте попередню».
     Ключ — один на пакет; повтор після тайм-ауту з тим самим ключем і тілом → 200 + Idempotent-Replayed.
   status "scheduled" (ще не почалася): PATCH /api/admin/service-sales/{id} { salePriceCents?, startsOn?, endsOn? } → 200 { timeZone, sale, changed }
                                         DELETE /api/admin/service-sales/{id} → 200 { id, deleted: true }
   status "active": змінювати й видаляти не можна (409 SALE_ALREADY_STARTED); лише «Скасувати акцію»:
                    POST /api/admin/service-sales/{id}/end → 200 { timeZone, sale } (крок підтвердження — на frontend; наявні записи зберігають ціну)
   status "finished": лише перегляд.
   Перевірки: startsOn ≥ сьогодні (Париж), startsOn ≤ endsOn, 0 < salePriceCents < звичайна ціна (цілі центи), послуга не архівна.
   503 SALE_BUSY { retryAfterSeconds } → повтор.
4. Подарунковий сертифікат: сума заявки довільна (amountCents); якщо підставляєш ціну послуги — effectivePriceCents (ціна зараз).
```

## Звіт про збій і X-Request-Id

**Де взяти ID.** Кожна відповідь, яку сформував Express, має заголовок `X-Request-Id` (UUID від сервера). Це стосується і успіху, і помилок `4xx`/`5xx`, і preflight-запитів. Для дозволених origin його відкрито через `Access-Control-Expose-Headers` (разом із `Retry-After` та `Idempotent-Replayed`), тож у браузері: `response.headers.get("X-Request-Id")`. Для інших origin заголовок теж приходить, але скрипт його не прочитає. ID з запиту сервер не бере: його не треба генерувати чи надсилати.

**Що додати до звіту про збій:**
- `X-Request-Id`;
- час (UTC), метод і шлях **без query**;
- HTTP-статус і `code` з тіла відповіді, `retryAfterSeconds`, якщо є.

Не додавайте ID token, cookies, тіло запиту, query-параметри, email, телефон та інші персональні дані.

**Пошук у CloudWatch** (staging, `eu-west-3`). Логи API — група `/ecs/massage-staging/booking-api`, JSON-рядки. Logs Insights:

```
fields @timestamp, level, msg, method, path, status, durationMs, error.code, error.sqlState
| filter requestId = "<X-Request-Id>"
| sort @timestamp asc
```

Те саме з CLI (лише читання; часове вікно в мілісекундах):

```
aws logs filter-log-events --profile massage --region eu-west-3 \
  --log-group-name /ecs/massage-staging/booking-api \
  --start-time <ms> --filter-pattern '{ $.requestId = "<X-Request-Id>" }' \
  --query 'events[].message' --output text
```

Для одного запиту знайдеться запис `request completed` (метод, шлях, статус, тривалість). Для `5xx` до нього додається діагностичний запис з тим самим `requestId` і `status`: `request failed with server error` або `unhandled error`. У ньому є тип помилки, безпечний код і стек, без повідомлень.

**Якщо `X-Request-Id` немає:**
- **Відповідь не дійшла до Express.** Її сформував API Gateway (наприклад, `503`/`500` без JSON від API, throttling `429`, задача не запущена), або запит обірвався в мережі. Тоді шукайте за часом, методом і шляхом в access-логах API Gateway: група `/apigateway/massage-staging/booking-api`, поля `requestId`, `httpMethod`, `path`, `status`, `integrationError`. В інструментах розробника браузера (вкладка Network) у такій відповіді видно заголовок `apigw-requestid`, який збігається з `requestId` в access-лозі.
- **Браузер не дав доступу до заголовків.** Сторінка відкрита з origin поза списком CORS, або відповідь без CORS-заголовків (відповідь API Gateway). Тоді `fetch` падає з `TypeError`, і статус та заголовки скрипту недоступні. До звіту додайте origin сторінки, час, метод і шлях. ID, якщо він є, видно у вкладці Network.
