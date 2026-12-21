# Заявки на подарункові сертифікати (cartes cadeaux)

Зареєстрований клієнт подає заявку на сертифікат, а студія опрацьовує її вручну: зв'язується з клієнтом, домовляється про оплату й передає сертифікат. Система лише зберігає заявку, одразу повідомляє адміністратора листом і веде статус з історією.

**Поза межами системи:** онлайн-оплата, генерація кодів сертифікатів, облік їх використання, WhatsApp-інтеграція, листи клієнту, листи про зміну статусу, frontend.

**Стан.** Реалізовано в `develop` (PR про заявки) і перевірено з PostgreSQL і фейковим поштовим провайдером. Міграцію `20261112120000_gift_card_requests` на Neon не застосовано, на staging не розгорнуто, реальних листів не надсилалося.

## 1. Модуль

`services/booking/src/modules/gift-cards` — окремий модуль моноліту ([architecture.md](architecture.md)):

| Файл | Зміст |
|---|---|
| `gift-card.schema.ts` | Валідація тіла, статуси, дозволені переходи |
| `gift-card.service.ts` | Створення (ідемпотентність, ліміт), список, деталі, зміна статусу |
| `gift-card.events.ts` | Подія outbox `gift_card_request.created` (продюсер) |
| `gift-card.view.ts`, `gift-card.routes.ts` | Відповіді API й маршрути |

- **Без календаря.** Заявка не займає час масажиста: модуль не бере глобальний advisory lock календаря й не залежить від правил графіка. З `schedule/zoned-time.ts` береться лише перетворення локальної дати на момент для фільтра списку.
- **Готовність профілю** — та сама функція `bookingReadiness` (`modules/access/policies.ts`), що й для бронювання. Guard `requireGiftCardClient` відповідає власним кодом `GIFT_CARD_REQUEST_NOT_READY` з тими самими `blockers`.
- **Ідемпотентність** — та сама перевірка заголовка, що й для бронювань (`shared/http/idempotency-key.ts`).
- **Лист адміністратору** — наявний модуль Notifications ([notifications.md](notifications.md), розділ 13): та сама черга доставок, Brevo, allowlist і повтори. Окремого worker, cron чи опитування БД немає.

## 2. Хто може подати заявку

Лише клієнт, готовий до бронювання. Усе перевіряє сервер на кожен запит:
- дійсний Firebase ID token (`401` без нього);
- роль `client`, не анонімна сесія;
- підтверджений email;
- заповнені ім'я й телефон.

Інакше `403 GIFT_CARD_REQUEST_NOT_READY { blockers }`. Можливі `blockers`: `anonymous_session`, `email_not_verified`, `name_missing`, `phone_missing`, `not_a_client`. Додатковий `phone_invalid` з'являється, якщо збережений телефон уже не проходить чинні правила формату (`profiles/phone.ts`): користувач має виправити телефон у профілі (`PATCH /api/me`) і повторити заявку. Гість заявку подати не може; адміністратор теж (`not_a_client`).

**Контакти не приймаються з тіла.** Email береться з перевіреної ідентичності: профіль копіює його лише з Firebase ID token. Ім'я й телефон беруться з профілю. Тіло запиту строге, тож поля `email`, `name`, `phone`, `currency` чи будь-які інші дають `400 VALIDATION_FAILED`. Телефон перевірено лише за форматом. SMS-верифікації немає, і телефон ніде не називається підтвердженим (у листі: «Téléphone (non vérifié)»).

## 3. Створення: `POST /api/gift-card-requests`

Заголовок `Idempotency-Key` (8–128 символів `[A-Za-z0-9_-]`) обов'язковий.

```json
{ "amountCents": 15000, "description": "Pour l’anniversaire de ma sœur", "preferredContactChannel": "whatsapp" }
```

| Поле | Правила |
|---|---|
| `amountCents` | Ціле число центів > 0, не більше 2 147 483 647 (межа колонки `INTEGER`). Нуль, від'ємні, дробові значення, рядки й `null` → `400`. Фіксованих номіналів і бізнес-мінімуму чи максимуму немає |
| `description` | Необов'язкове. Обрізається з країв, **не більше 1000 символів**. Порожнє, з самих пробілів або `null` зберігається як `null`. Керівні символи заборонені, крім переносу рядка й табуляції |
| `preferredContactChannel` | `email`, `phone` або `whatsapp`. Це лише бажаний спосіб ручного зв'язку; інтеграції WhatsApp немає |

Валюту `EUR` визначає сервер.

**Відповідь** `201 { giftCardRequest }`:

```json
{ "id": "…", "number": 42, "status": "new", "amountCents": 15000, "currency": "EUR",
  "description": "…", "preferredContactChannel": "whatsapp", "createdAt": "…",
  "notification": { "status": "pending", "reason": null } }
```

- `number` — короткий **відображуваний** номер для людей (n° 42), той самий у листі адміністратору. Це не механізм доступу: заявку завжди адресує `id`, а доступ визначає роль.
- `notification` — стан **листа адміністратору**: `pending` / `sending` / `accepted` / `failed` / `skipped` / `interrupted`. Він окремий від `status`: помилка листа не скасовує заявку. `accepted` означає «прийнято Brevo», а не «доставлено». Причини — ті самі, що бачить клієнт для своїх листів про бронювання (`retry_scheduled`, `test_environment`, `not_sent`, …). `null` означає, що листи на сервері вимкнено.
- Контактів у відповіді клієнту немає: це його власні дані.

**Повтори** (як для бронювань):
- той самий ключ і те саме тіло → `200`, `Idempotent-Replayed: true`, та сама заявка; нової заявки й листа немає;
- той самий ключ з іншим тілом → `422 IDEMPOTENCY_KEY_REUSED`;
- ключі окремі для кожного клієнта.

**Паралельні запити** одного клієнта виконуються по черзі: транзакція бере блокування рядка його профілю (`SELECT … FOR UPDATE`), а не глобальне. Останній захист — унікальний індекс `(clientProfileId, idempotencyKey)`: якщо він спрацює, повертається заявка-переможець.

**Обмеження частоти** (погоджено 2026-11-12). Підтверджений email не захищає від частих запитів. Глобальний throttling API Gateway (2 rps, burst 10) не змінювався; спільного механізму обмеження на рівні користувача в коді не було. Тому діє мінімальне обмеження на клієнта: **не більше 5 нових заявок за рухомі 24 години**.
- Вікно — `(зараз − 24 год, зараз]`: заявка перестає рахуватися рівно через 24 год після свого `createdAt`.
- Відмова — `429 GIFT_CARD_REQUEST_LIMIT_REACHED { retryAfterSeconds }` і заголовок `Retry-After`. Значення — секунди до моменту, коли найстаріша заявка вікна з нього вийде (округлено вгору, мінімум 1).
- Повтор уже створеної заявки з тим самим `Idempotency-Key` і тілом повертає її (`200`) навіть після досягнення ліміту й ліміт не витрачає: такий повтор перевіряється до ліміту.
- Ліміт рахується з таблиці заявок у транзакції під блокуванням профілю, тому паралельні запити, зокрема на різних інстансах, його не обходять.
- Фонових процесів немає. Значення задане в `DEFAULT_GIFT_CARD_LIMITS` (`gift-card.service.ts`).

Інші відповіді: `503 GIFT_CARD_REQUEST_BUSY { retryAfterSeconds: 2 }` (рядок клієнта чи заявки або з'єднання з БД не отримано за 5 с, наприклад, коли Neon прокидається; нічого не записано, повтор з тим самим ключем безпечний). Транзакція, що перевищила свій ліміт (15 с), чи інший збій БД — `500` без деталей, як у календарі ([booking.md](booking.md), розділ 4) і стандартні `401` / `403` / `400 INVALID_JSON`.

## 4. Зберігання

Міграція `20261112120000_gift_card_requests`:

| Таблиця | Зміст |
|---|---|
| `GiftCardRequest` | `id`, `number` (serial, унікальний), `clientProfileId` → `UserProfile`, **знімок** `clientName` / `clientEmail` / `clientPhone`, `amountCents`, `currency`, `description`, `preferredContactChannel`, `status`, `idempotencyKey`, `requestFingerprint`, `createdAt`, `updatedAt` |
| `GiftCardRequestStatusChange` | Історія: `fromStatus` (`null` — подання), `toStatus`, `changedByProfileId` → `UserProfile`, `changedByRole`, `changedAt` |

- Контакти копіюються на момент подання. Пізніша зміна профілю їх не переписує (перевірено тестом).
- Видалення облікового запису клієнта заявок не змінює. Відкрита заявка (`new`, `in_progress`) взагалі не дає видалити обліковий запис ([auth-and-profiles.md](auth-and-profiles.md), розділ 14).
- Через 2 роки після видалення облікового запису контакти (`clientName`, `clientEmail`, `clientPhone`) і `description` (вільний текст, може містити персональні дані) стають `null`. Сума, статус, дати й історія лишаються. Тому з міграції `20261130120000_account_deletion_contact_snapshots` ці колонки nullable. CHECK `GiftCardRequest_contacts_present` вимагає, щоб усі три контакти були заповнені або всі `null`. Адмінський вигляд після очищення віддає `client.name/email/phone: null`.
- CHECK-обмеження БД: сума > 0, валюта `EUR`, опис 1–1000 символів або `NULL`, формат ключа ідемпотентності, перехід в історії справді змінює статус.
- Видалення заявок і редагування клієнтом не передбачено. Зв'язки з профілем — `ON DELETE RESTRICT`.
- Заявка, її перший запис історії та подія outbox для листа зберігаються **в одній транзакції**.

## 5. Адміністративний API

Лише верифікований адміністратор (`authenticate` + `requireAdmin`, як решта `/api/admin`). Клієнт і гість отримують `403 FORBIDDEN`, без токена — `401`. Клієнтських маршрутів читання заявок немає.

**`GET /api/admin/gift-card-requests`** — від нових до старих (`createdAt`, потім `number`).
- Пагінація: `page` від 1 (за замовчуванням 1), `pageSize` 1–100 (за замовчуванням 20); `total` — кількість за фільтрами на всіх сторінках.
- Фільтри: `status` і `createdFrom` / `createdTo`. Дати — локальні `YYYY-MM-DD` за Europe/Paris, межі включно; можна задати одну з них.
- Невідомі параметри й неправильні значення → `400 VALIDATION_FAILED`.

```json
{ "timeZone": "Europe/Paris", "page": 1, "pageSize": 20, "total": 1, "giftCardRequests": [AdminGiftCardRequest] }
```

**`GET /api/admin/gift-card-requests/{requestId}`** → `{ giftCardRequest: AdminGiftCardRequest }`. Невідомий або неправильний id → `404 GIFT_CARD_REQUEST_NOT_FOUND`.

`AdminGiftCardRequest` — поля клієнтської відповіді, плюс:
- `client { profileId, name, email, phone }` — знімок;
- `updatedAt`;
- `allowedStatuses` — підказка для UI;
- `history[] { fromStatus, toStatus, at, by { profileId, role, name, email } }`. У `by` — поточні ім'я й email того, хто змінив статус;
- `notification` — стан листа адміністратору: `{ status, reason, attempts, lastAttemptAt, acceptedAt }` з адмінськими причинами, як у `AdminNotification`; `null`, якщо листи вимкнено.

**`PATCH /api/admin/gift-card-requests/{requestId}/status`** `{ "status": "in_progress" }` → `{ giftCardRequest, changed }`.

| Із | Дозволено |
|---|---|
| `new` | `in_progress`, `completed`, `cancelled` |
| `in_progress` | `completed`, `cancelled` |
| `completed` | `in_progress` (виправлення помилкового завершення) |
| `cancelled` | `in_progress` (відновлення помилково закритої) |

- `completed` — ручне опрацювання завершено. Це **не** підтвердження оплати й не видача сертифіката системою.
- `cancelled` — закрити помилкову, дубльовану чи відкликану заявку; вона лишається в списку й історії.
- Повернення в `new` не передбачено. Кожне повернення в `in_progress` — звичайний запис історії з часом і адміністратором; нової заявки, події чи листа воно не створює.
- Повторне встановлення поточного статусу → `200`, `changed: false`, без нового запису в історії.
- Недозволений перехід → `409 GIFT_CARD_STATUS_TRANSITION_NOT_ALLOWED { from, to, allowed }`.
- Рядок заявки блокується на час зміни, тож паралельні зміни застосовуються по черзі.
- Листів зміна статусу не надсилає.


## 6. Лист адміністратору

- **Коли:** одразу після створення заявки. API будить відправника після транзакції, а доставка має строк «зараз»; правило 30 хвилин для бронювань сюди не переноситься. Відповідь клієнту листа не чекає.
- **Кому:** `NOTIFICATION_STUDIO_EMAIL`. На staging діє `NOTIFICATION_RECIPIENT_ALLOWLIST`: якщо адреси немає в списку, лист отримує видимий стан `skipped` / `test_environment`.
- **Зміст** — французькою, у спільному фірмовому макеті (`src/notifications/gift-card-template.ts`). Тема: «Demande de carte cadeau n° 42 : 150,00 €». У тілі:
  - номер заявки й сума в EUR;
  - ім'я, email, «Téléphone (non vérifié)»;
  - бажаний канал і опис клієнта, якщо його заповнено;
  - дата подання за Europe/Paris;
  - примітка, що онлайн-оплати й автоматичної видачі немає.
- **Безпека:**
  - усі значення, зокрема опис, екрануються в HTML і зводяться до одного рядка;
  - посилань у листі немає;
  - у технічних логах лише id, коди й статуси, без контактів і опису (перевірено тестом).
- **Надійність:**
  - помилка Brevo не скасовує й не змінює заявку: статус лишається, а `notification` показує `failed` з причиною;
  - до 3 спроб за правилами Notifications; ключ ідемпотентності Brevo — id доставки;
  - повторне подання з тим самим ключем не створює ні події, ні листа (`dedupeKey` події унікальний).
- Листа клієнту й листів про зміну статусу немає.

### Лист клієнту «Demande reçue» (Figma 810:7293, 2026-12-02)

Після заявки клієнт отримує один лист на підтверджену адресу з особи (знімок `clientEmail` заявки).
- **Тема:** «Votre demande de carte cadeau est bien reçue».
- **Вміст:** надзаголовок «Demande reçue», заголовок «Merci ! ✨», вступ «Votre demande de carte cadeau a bien été reçue.», текст «Votre praticienne vous contactera prochainement pour vous indiquer les prochaines étapes.», виділений рядок «Rien à faire de votre côté pour le moment.».
- **Оформлення:** без кнопки, з підписом і підвалом з контактами, без речення про відписку.

**Як надсилається:**
- Окрема подія outbox `gift_card_request.received`, одна на заявку (`dedupeKey`), у тій самій транзакції, що й заявка. Повтор запиту з тим самим ключем нової події не пише.
- Доставка — `recipientRole = client`, `bookingId` = id заявки. На staging діє allowlist.
- Окремий тип події, а не другий одержувач `gift_card_request.created`, бо старіша версія обробника вже обробляє `created` і надіслала б клієнту лист студії. Новий тип вона пропускає.
- Міграція `20261204120000_gift_card_request_received` розширює CHECK типів outbox і доставок.
- Стан у `notification` заявки — і далі стан листа студії.
- Строк зберігання видалених акаунтів очищає e-mail у payload і доставці цієї події так само, як для події студії.

## 7. Конфігурація

Нових змінних немає. **`ENABLE_BOOKING_NOTIFICATIONS` тепер керує також листом про заявку на сертифікат.** Назву свідомо не змінено. Лист працює, коли прапорець `true`, з тією самою адресою студії, allowlist і ключем Brevo, що й для бронювань. Якщо прапорець вимкнено, заявки працюють, `notification` = `null`, а події чекають в outbox. Після вмикання їх надішле перший прохід, так само як накопичені листи бронювань.

## 8. Фонова активність і витрати

Нових фонових механізмів немає:
- лист іде тим самим проходом Notifications, який будить запит;
- без заявок немає ні таймерів, ні звернень до БД;
- обмеження частоти рахується в запиті;
- повтори листа — наявні: щонайбільше 3 спроби;
- зупинка — `ENABLE_BOOKING_NOTIFICATIONS=false`.

Кожна заявка дає одну транзакцію й щонайбільше 3 виклики Brevo, лише в разі збоїв.

## 9. Сумісність

- **Міграція** не лише додає дві таблиці й два enum, а й **змінює CHECK-обмеження наявних таблиць**: `OutboxEvent_type_known`, `OutboxEvent_aggregate_type` і `NotificationDelivery_event_type`. Кожне видаляється й створюється заново (DROP + ADD у транзакції міграції) у ширшій формі, що додатково дозволяє `gift_card_request.created`. Наявні рядки під них підпадають: перевірка `ADD CONSTRAINT` проходить. Даних міграція не змінює. `ALTER TABLE` бере короткий ексклюзивний lock на `OutboxEvent` і `NotificationDelivery` (таблиці малі).
- **Стара версія API на новій схемі** працює як раніше. Нових таблиць вона не знає, а подій заявок не пише.
- **Версії обробника** ([notifications.md](notifications.md), розділ 13). Розгорнутий зараз `734c672` позначив би подію заявки `invalid`, і лист пропав би. Тому до цього PR розгортається **PR #55**: його процес обробляє лише події бронювань, а подію заявки лишає незапланованою для процесу, що її знає. Перевірено тестом «versions of the sender» у `test/integration/gift-card-requests.test.ts`.
- **Порядок розгортання:**
  1. PR #55 → публікація образу → деплой без міграцій; переконатися, що активна лише ця ревізія;
  2. цей PR → міграція `20261112120000_gift_card_requests` → деплой;
  3. смоук: одна заявка тестовим клієнтом → лист на адресу з allowlist.
- **Відкат.** Після появи першої заявки — лише на ревізію PR #55 або новішу: заявки тоді недоступні (`404`), а їхні листи чекають повернення цього релізу. На `734c672` і старіші образи відкат **небезпечний**. Міграцію відкочувати не потрібно.
- **Колонка `NotificationDelivery.bookingId`** для подій заявок містить id заявки. Колонку не перейменовано: старіші версії Prisma Client її читають. Id — UUID, тож ланцюжки доставок бронювань і заявок не змішуються.
- **API бронювань не змінився:** ті самі маршрути, коди й поля. `Idempotency-Key` тепер перевіряє спільна функція з тими самими кодами.

## 10. Видача карти адміністратором (`/api/admin/gift-cards`, 2026-12-02)

Карту продають поза сайтом (оплат і кодів на сайті немає). Адміністратор вносить дані, а система надсилає карту листом тому, хто дарує, і тому, хто отримує. Код — `src/modules/gift-cards/issued/`, лист — `src/notifications/gift-card-issued-template.ts`.

**Модель `GiftCard`** (міграція `20261203120000_email_layout_gift_cards`):

| Поле | Значення |
|---|---|
| `serialNumber` | Як ввів адмін (обрізаний), 1–40 символів: літери, цифри, `-`, `/`, пробіл. Унікальний без урахування регістру (`serialKey` = нижній регістр, унікальний ключ БД) → `409 GIFT_CARD_SERIAL_TAKEN` |
| `kind` | `service`: `serviceId` (рядок `Service` = масаж + тривалість, не архівний) і знімок `serviceName`, `durationMinutes`. `amount`: `amountCents` (> 0, цілі центи) |
| `recipient*` | Ім'я, прізвище (1–80) того, хто отримує, — обов'язкові. E-mail (нижній регістр) — **необов'язковий** з 2026-12-21 (рішення власниці, макет адмінки «Подарункові сертифікати»: картка йде покупцю, він сам її передає). Потрібна хоча б одна адреса — покупця чи отримувача: інакше `400` на `sender.email`; у базі це стежить CHECK `GiftCard_people` (міграція `20261221120000_gift_card_recipient_email_optional`). Листи картки без адреси отримувача — окремий тип `gift_card.sent_to_giver` (лише покупцю), який попередні релізи пропускають |
| `sender*` | Дарувальник — **необов'язковий** (рішення власниці 2026-12-02). Кожне з полів — ім'я, прізвище (1–80), e-mail — можна не вказувати; `""` і пробіли означають те саме, що відсутнє поле. `sender` відсутній, `null`, `{}` чи з порожніх рядків → дарувальника немає (`sender: null` у відповіді). E-mail може збігатися з отримувачевим |
| | Обидва стираються через 12 місяців після `validUntil` (див. «Строк зберігання» нижче). `personalDataErasedAt` відрізняє стерті дані від анонімного дарувальника |
| `personalDataErasedAt` | Коли імена й e-mail стерто; `NULL`, поки збережені |
| `issuedOn`, `validUntil` | Локальні дати Europe/Paris. `issuedOn` — за замовчуванням сьогодні; `validUntil` — за замовчуванням `issuedOn` + 6 календарних місяців, а якщо такого дня немає — останній день місяця (31 серпня → 28/29 лютого). Не раніше `issuedOn` |
| `giftCardRequestId` | Необов'язково: заявка, за якою видано карту (має існувати) |
| `createdByProfileId`, `createdAt` | Хто й коли |

`GiftCardWriteRequest` зберігає `Idempotency-Key` видачі й повторного надсилання: адмін, ключ, операція й SHA-256 тіла. Імен і e-mail там немає.

**API** (лише admin):

| Запит | Відповідь |
|---|---|
| `POST /api/admin/gift-cards` + `Idempotency-Key` | `201 { giftCard }`. Повтор з тим самим ключем і тілом → `200` + `Idempotent-Replayed: true`, нових листів немає. Той самий ключ з іншим тілом → `422 IDEMPOTENCY_KEY_REUSED`. Помилки: `400 VALIDATION_FAILED` з `errors[].field`, `404 SERVICE_NOT_FOUND`, `409 GIFT_CARD_SERIAL_TAKEN` |
| `GET /api/admin/gift-cards?page=&pageSize=` | `200 { page, pageSize, total, giftCards }` — від новіших; пагінація як у заявок |
| `GET /api/admin/gift-cards/:id` | `200 { giftCard }` або `404 GIFT_CARD_NOT_FOUND` |
| `POST /api/admin/gift-cards/:id/resend` + `Idempotency-Key` `{ "to": "sender" \| "recipient" \| "both" }` | `200 { giftCard, changed }`. Повтор → `changed: false`, нових листів немає. Карта зі стертими даними — `409 GIFT_CARD_DATA_ERASED`. `to: "sender"` без e-mail дарувальника — `409 GIFT_CARD_SENDER_EMAIL_MISSING` (нічого не записано, ключ не витрачено); `both` без нього — лише лист отримувачу. `to: "recipient"` без e-mail отримувача — `409 GIFT_CARD_RECIPIENT_EMAIL_MISSING`; `both` без нього — лише лист покупцю |

Тіло видачі:
```json
{ "kind": "service", "serviceId": "…", "serialNumber": "CC-2026-0004",
  "sender": { "firstName": "Marie", "lastName": "Dupont", "email": "marie@example.com" },
  "recipient": { "firstName": "Paul", "lastName": "Martin", "email": "paul@example.com" },
  "issuedOn": "2026-12-02", "validUntil": "2027-06-02", "giftCardRequestId": "…" }
```
Для карти на суму — `"kind": "amount", "amountCents": 12000` замість `serviceId`. `issuedOn`, `validUntil` і `giftCardRequestId` необов'язкові.

`giftCard.emails = { sender, recipient }` показує стан останнього листа кожному:
- `{ status: "pending" | "sent" | "failed", reason, requestedAt }`;
- `pending` — у черзі чи на повторі, а також коли листи на сервері вимкнено;
- `sent` — прийнято Brevo;
- `failed` — не надіслано, з кодом у `reason` (напр. `recipient_not_allowed` на staging);
- `sender: null` — коли листа дарувальнику немає: його e-mail не вказано або він збігається з отримувачевим.

**Листи** — події outbox `gift_card.sent` (агрегат `gift_card`, по одній на одержувача), записані в тій самій транзакції, що й карта чи повторне надсилання. Їх надсилає наявний обробник Notifications, з наявним allowlist тестових адрес.
- Якщо e-mail збігаються або e-mail дарувальника не вказано, надсилається один лист — варіант для отримувача.
- Без імені дарувальника лист отримувачу дарувальника не згадує взагалі: тема «Une carte cadeau pour vous», вступ «Bonjour {ім'я}, un moment de détente vous est offert.», без рядка «offert par …» на карті. Неповне ім'я (лише ім'я чи прізвище) — як вказано. Лист дарувальнику без імені — «Bonjour, merci pour votre confiance !».
- Доставка має `recipientRole = client`, а `bookingId` містить id карти.
- Вигляд листів — [notifications.md](notifications.md), розділ 15.

**Сумісність.** Міграція розширює CHECK `OutboxEvent_type_known`, `OutboxEvent_aggregate_type` і `NotificationDelivery_event_type` на `gift_card.issued` (DROP + ADD). Старіша версія обробника таких подій не бере: вона планує лише типи, які знає. Видача доступна лише в новій версії API.

**Необов'язковий дарувальник (2026-12-02).** Міграція `20261205120000_gift_card_optional_sender` послаблює `GiftCard_people` (поля дарувальника необов'язкові, поки дані не стерто) і додає тип `gift_card.sent`. Новий тип замість `gift_card.issued` — бо версія до цієї обробляє `gift_card.issued` лише з повним дарувальником: під час розгортання вона позначила б подію без нього `invalid`, і лист пропав би. Новий тип вона пропускає. Ця версія читає обидва типи: події `gift_card.issued`, що лишились у черзі, надсилаються, а стан листів і строк зберігання враховують обидва. Перевірено тестом «versions» у `test/integration/gift-cards-issued.test.ts`.

### Строк зберігання (рішення власника 2026-12-02)

Через **12 місяців після `validUntil`** (з наступного дня після `validUntil` + 12 календарних місяців за Парижем; кінець місяця обрізається, як у PostgreSQL та API) стираються:
- `senderFirstName`, `senderLastName`, `senderEmail`, `recipientFirstName`, `recipientLastName`, `recipientEmail` → `NULL`; виставляється `personalDataErasedAt`;
- копії в `OutboxEvent.payload` подій `gift_card.issued` і `gift_card.sent`: `sender` і `recipient` → JSON `null`. Події, лист яких ще надсилається, лишаються до наступного запуску;
- `NotificationDelivery.recipientEmail` цих листів → `NULL`.

Лишаються номер, вид, послуга чи сума, дати, хто й коли видав, стан листів. API повертає `sender: null`, `recipient: null` і `personalDataErasedAt`; адмінка показує «дані видалено». Перевірка БД `GiftCard_people` допускає або дані (отримувач — усі три поля, дарувальник — будь-які з трьох), або жодного поля разом з `personalDataErasedAt`.

Запускається тією самою ручною командою, що й строк зберігання видалених акаунтів ([auth-and-profiles.md](auth-and-profiles.md), розділ 14): `node dist/admin/purge-deleted-profiles.js [--apply]`. У лозі є лічильники `giftCards`, `giftCardOutboxEvents`, `giftCardDeliveries`. Функція `purgeExpiredGiftCards` ідемпотентна; сухий прогін рахує, що буде змінено.
