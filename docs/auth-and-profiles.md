# Автентифікація, профілі та права доступу

Перший функціональний етап: Firebase Authentication, власні профілі користувачів у PostgreSQL (Neon) і серверні перевірки прав. Бронювання, графік, каталог послуг, оплата, SMS, AI, зображення й листи про записи (модуль Notifications) сюди **не входять**.

## 1. Розподіл відповідальності

| Що | Хто відповідає | Де зберігається |
|---|---|---|
| Підтвердження особи: вхід Google, email + пароль, анонімна сесія гостя | Firebase Authentication | Firebase |
| Паролі, підтвердження email, відновлення пароля, зміна email | Firebase (клієнтський SDK і стандартні листи Firebase) | Firebase |
| Блокування акаунта (`disabled`), відкликання сесій | Firebase; backend перевіряє на кожному запиті | Firebase |
| Власний стабільний ID користувача, роль, ім'я, телефон | Backend | `UserProfile` у PostgreSQL |
| Копія email і `emailVerified` | Backend, **лише з перевіреного ID-токена** | `UserProfile` |
| Згода на маркетингові листи | Backend, окремо від акаунтів | `MarketingSubscription` |
| Рішення «можна / не можна» для бізнес-операцій | Backend (`src/modules/access`) | — |

**Firebase UID — зовнішній ідентифікатор.** Він зберігається в `UserProfile.firebaseUid` (унікальний) і ніколи не повертається клієнту. Майбутні бронювання посилатимуться на `UserProfile.id` (UUID).

**Анонімність — стан автентифікації, роль — атрибут авторизації.** Гість завжди `client`. База даних забороняє анонімному профілю мати роль `admin` (constraint `UserProfile_admin_not_anonymous`).

**Гостьовий ID не ідентифікує людину.** Одна людина може мати кілька анонімних сесій (інший браузер, очищені дані), а один пристрій можуть ділити кілька людей. Анонімний профіль не можна вважати унікальним клієнтом ні для обліку, ні для лімітів.

## 2. Аудит legacy-реалізації та що з нею зроблено

До цього етапу існував модуль `/api/users/*` (за прапорцем `ENABLE_LEGACY_USER_ROUTES`, вимкнений на staging):

| Елемент | Рішення | Причина |
|---|---|---|
| Реєстрація з паролем (`POST /api/users`), `passwordHash`, bcrypt | **Видалено код і залежність**; колонку `User.passwordHash` збережено | Два механізми входу заборонені; паролі тепер лише у Firebase. Дані не видаляються без окремого рішення |
| Власні JWT для підтвердження email і скидання пароля (`/verify-email`, `/resend-verification`, `/forgot-password`, `/reset-password`) | **Видалено** | Не можна мати власні токени паралельно з Firebase |
| `User.emailVerified`, `emailVerificationSentAt`, `status` | Код більше не використовує; дані збережено | Для переходу (див. нижче) |
| Підписка / відписка на розсилку (`/subscribe`, `/unsubscribe`) | **Адаптовано** в окремий модуль `/api/marketing` | Див. розділ 7 |
| JWT-сервіс дій (`jsonwebtoken`, `ACTION_TOKEN_SECRET`) | **Адаптовано**: лише для маркетингових посилань, лише HS256 | Посилання підтвердження й відписки в листах підписки |
| `User.marketingConsent` | Код не читає; **не переноситься** | Не є доказом підтвердженої згоди (див. нижче) |
| Brevo-клієнт, шаблони листів | **Адаптовано**: лише листи підписки | Службові листи акаунта шле Firebase |
| `ENABLE_LEGACY_USER_ROUTES` | `false` або відсутність приймаються й ігноруються; `true` — помилка запуску | Staging task definition досі передає `false` |

**Знайдені проблеми legacy-маршрутів підписки (виправлено в новому модулі):**
- **Перелічення адрес:** різні відповіді (`409 already subscribed`, «pending», «success») показували, чи відома адреса і чи вона підписана. Тепер відповідь завжди однакова: `202 SUBSCRIPTION_REQUESTED`.
- **Підписка без згоди власника адреси:** для вже підтвердженого email будь-хто міг увімкнути розсилку одним запитом. Тепер згода з'являється лише після переходу за посиланням із листа (double opt-in).
- **500 при відписці:** `unsubscribe` з токеном неіснуючого користувача падав на `P2025` і давав 500. Тепер відповідь та сама, що для існуючого.
- **Повторне використання посилань:** legacy-токен `email_verify` діяв 7 днів і міг повторно підтверджувати. Тепер посилання підтвердження одноразове (nonce у БД), а після відписки старе посилання підтвердження не підпише адресу знову.
- **Підтвердження email як згода:** у legacy-реєстрації `marketingConsent` з чекбокса ставав «підтвердженим» разом із підтвердженням email акаунта. Тепер підтвердження email у Firebase і підтвердження маркетингової підписки — різні дії.
- **Підписка змішувалась з акаунтом:** запис підписника створював `User` зі статусом `subscribed`, а підтвердження підписки ставило `emailVerified` акаунта. Тепер підписка — окрема таблиця, яка не створює й не змінює профілів.

**Що поза цим етапом (описано, не реалізовано):** масова розсилка запитів підписки на різні адреси (рядок на адресу й одна спроба на 10 хв на адресу; загальний ліміт — лише throttling API Gateway). Для захисту потрібен CAPTCHA або Firebase App Check — окреме завдання разом із frontend.

### Наявні користувачі (legacy `User`)

- Таблиця `User` лишається без змін; код її не читає.
- **Профілі не прив'язуються до Firebase за збігом email.** Людина з legacy-акаунтом реєструється у Firebase заново (Google або email + пароль); з'являється новий `UserProfile`, не пов'язаний з `User`.
- **Маркетингова згода не переноситься.** У legacy-даних немає доказу підтвердженої згоди: `marketingConsent` міг стати `true` без підтвердження (підписка вже перевіреної адреси), а `emailVerified` доводить лише робочу адресу. Legacy-підписники мають підписатися знову (форма або чекбокс). Старі посилання відписки з legacy-листів відповідають нейтрально `200 UNSUBSCRIBED` і нічого не змінюють. Перевірено інтеграційним тестом (legacy-рядки до міграції → `MarketingSubscription` порожня).
- Видалення `User` (разом із `passwordHash`) — окреме рішення після переходу. Пропозиція: після запуску production і перевірки, що ніхто не потребує даних, очистити `passwordHash` окремою міграцією, а таблицю видалити пізніше.

## 3. Модулі коду

| Файл | Призначення |
|---|---|
| `src/modules/auth/identity.ts` | Контракт `IdentityProvider` / `VerifiedIdentity`. Бізнес-код залежить лише від нього |
| `src/integrations/firebase/firebase-identity-provider.ts` | Єдине місце, де використовується Firebase Admin SDK |
| `src/http/auth/authenticate.ts` | Middleware `Authorization: Bearer <ID token>` |
| `src/modules/profiles/*` | Профіль: синхронізація з токена, читання, зміна власних полів, телефон |
| `src/modules/access/policies.ts` | Правила: готовність до бронювання, адміністрування, скасування, перенесення |
| `src/modules/access/require-access.ts` | Guards `requireProfile`, `requireBookingClient`, `requireAdmin` для маршрутів бронювань і адміністрування ([docs/booking.md](booking.md)) |
| `src/modules/profiles/role-assignment.ts`, `src/admin/assign-role.ts` | Призначення ролі власником (команда, не HTTP) |
| `src/modules/marketing/*` | Підписка на розсилку |

**Перевірка токена.** `verifyIdToken(token, checkRevoked = true)` Firebase Admin SDK (14.5.0) на кожному запиті:
- підпис RS256 ключами Google (кешуються SDK), `exp`, `iat`, `auth_time`;
- `aud` = `FIREBASE_PROJECT_ID`, `iss` = `https://securetoken.google.com/<project>` — токен іншого проєкту (наприклад, staging у production) відхиляється;
- запит до Firebase Auth за записом користувача: заблокований (`disabled`) → `403 ACCOUNT_DISABLED`; токен виданий раніше за відкликання сесій → `401 SESSION_REVOKED`.

Політика: перевірка відкликання на **кожному** автентифікованому запиті (додатковий виклик до Firebase, до сотні мілісекунд). Для навантаження цього застосунку це прийнятно; блокування діє одразу, а не через годину. Якщо Firebase недоступний → `503 AUTH_UNAVAILABLE` (з `Retry-After`), а не пропуск запиту.

Власної криптографії немає: підпис і claims перевіряє SDK, а backend лише валідує потрібні claims Zod-схемою й зіставляє коди помилок SDK.

## 4. Контракт API

Базова адреса staging: `STAGING_API_BASE_URL` (HTTPS API Gateway). Усі відповіді — JSON; `/api/me*` відповідають з `Cache-Control: no-store`.

### Автентифікація

```
Authorization: Bearer <Firebase ID token>
```

Токен — лише в заголовку (не в URL, не в cookie). Backend не створює власних сесій і cookie: єдиний механізм сесії — Firebase.

| Ситуація | Статус | `code` | Що робить frontend |
|---|---|---|---|
| Немає заголовка | 401 | `AUTH_REQUIRED` | Увійти (або створити анонімну сесію) |
| Пошкоджений, підроблений токен, інший проєкт, видалений користувач | 401 | `INVALID_TOKEN` | `getIdToken(true)` і повторити один раз; далі — вийти |
| Прострочений токен | 401 | `TOKEN_EXPIRED` | `getIdToken(true)` і повторити один раз |
| Сесії відкликано | 401 | `SESSION_REVOKED` | `signOut()`, попросити увійти знову |
| Акаунт заблоковано | 403 | `ACCOUNT_DISABLED` | `signOut()`, показати повідомлення; повторні спроби марні |
| Firebase недоступний | 503 | `AUTH_UNAVAILABLE` | Повторити після `Retry-After` |

### `POST /api/me/sync`

Створює профіль, якщо його немає, і оновлює з токена `email`, `emailVerified`, `authState`, `signInProvider`. Ідемпотентний; безпечний при паралельних викликах. Старіший токен не перезаписує дані новішого: умова входить в сам `UPDATE`, тож діє й під час гонки запитів.

**Записує в БД лише за зміни:** новий профіль, новіший токен або той самий час токена з іншими даними. Повторні запити з тим самим токеном — одне читання без запису. Те саме стосується синхронізації профілю в guards бізнес-маршрутів (`/api/bookings`, `/api/admin`). Перевірка токена (зокрема відкликання, `checkRevoked`) виконується на кожному запиті як і раніше.

Викликати: після входу, після прив'язки анонімної сесії до Google / email, після підтвердження email (разом із `getIdToken(true)`), після зміни email.

Тіло необов'язкове (`{}` або без тіла). Єдине, що в ньому можна передати, — чекбокс маркетингової підписки при завершенні реєстрації:

| Поле | Значення |
|---|---|
| `marketingOptIn` | `true` — запустити підтвердження підписки (лист із посиланням); відсутнє або `false` — нічого не змінює (не створює згоди й **не відписує** чинного підписника) |
| `marketingConsentTextVersion` | Обов'язкове при `marketingOptIn: true`: версія тексту згоди, показаного біля чекбокса (зараз `2026-11-30.fr.1`) |

`marketingOptIn: true` діє **щонайбільше один раз на адресу**: повторні й паралельні синхронізації не надсилають нових листів, а після відписки (або вже наданої колись згоди) нічого не роблять — для повторної підписки є окрема явна дія. Статус підписки від самого параметра не стає `true`.

```http
POST /api/me/sync
Authorization: Bearer eyJhbGciOi...
Content-Type: application/json

{ "marketingOptIn": true, "marketingConsentTextVersion": "2026-11-30.fr.1" }
```

```json
{
  "profile": {
    "id": "6f0d7c9e-3b8a-4a52-9d55-1f2e3c4b5a69",
    "role": "client",
    "authState": "registered",
    "name": "Léa Martin",
    "email": "lea@example.com",
    "emailVerified": false,
    "phone": null,
    "signInProvider": "password",
    "createdAt": "2026-10-27T10:00:00.000Z",
    "updatedAt": "2026-10-27T10:00:00.000Z"
  },
  "bookingReadiness": {
    "ready": false,
    "blockers": ["email_not_verified", "phone_missing"]
  },
  "marketing": null,
  "marketingAvailable": true,
  "marketingOptIn": {
    "outcome": "confirmation_sent",
    "currentConsentTextVersion": "2026-11-30.fr.1"
  }
}
```

`marketingOptIn` є у відповіді лише якщо його передали як `true`. Синхронізація профілю успішна за будь-якого `outcome`:

| `outcome` | Значення |
|---|---|
| `subscribed` | Email підтверджено (за токеном): підписка **активна одразу**, без посилання; `welcomeEmail` (`sent` / `not_sent` / `unknown`) — чи прийнято інформаційний лист; підписка активна в будь-якому разі |
| `already_subscribed` | Email підтверджено, підписка вже була активна; нового листа немає |
| `confirmation_sent` | Email **не** підтверджено: лист підтвердження передано провайдеру (це не гарантія доставки в скриньку); підписка стане активною після посилання |
| `delivery_failed` | Провайдер **точно не прийняв** лист. Відмова чи помилка конфігурації: нічого не змінено, профіль створено; можна повторити (наступний `sync` з чекбоксом або явна дія). **429 (обмеження частоти Brevo):** листа немає, але повторне надсилання на цю адресу заблоковано до `Retry-After` Brevo, хоч би яким довгим він був (раніше строку спроб немає); без нього або з нульовим чи нечитабельним значенням — на звичайні 10 хв; повтори до того відповідають `no_action` і Brevo не викликають |
| `no_action` | Чекбокс після попередньої згоди чи відписки (сам по собі ніколи не поновлює підписку — для цього явна кнопка), або нічого не потрібно чи не дозволено: вже підписано, лист уже надсилали, або колись була відписка/згода. Навмисно не розрізняється. Так само — коли результат надсилання **невідомий** (тайм-аут, мережа, 5xx): лист міг бути прийнятий, тому заявка й 10-хвилинний інтервал зберігаються, а повтор у цей час другого листа не надсилає |
| `unavailable` | Маркетинг вимкнений, або сесія без email (гість — використовує публічну форму) |
| `consent_text_outdated` | Показано іншу версію тексту; нічого не записано; актуальна — у `currentConsentTextVersion` |
| `failed` | Неочікувана помилка сервера (у логах без секретів); нічого не обіцяно |

**`marketing`** — статус підписки email профілю (джерело істини — `MarketingSubscription`). `null`, поки email відсутній або не підтверджений у Firebase (щоб ніхто не дізнався статус чужої адреси, вказавши її без підтвердження):

```json
"marketing": {
  "subscribed": true,
  "pendingConfirmation": false,
  "consentGivenAt": "2026-10-28T10:12:00.000Z",
  "consentSource": "signup_checkbox",
  "consentTextVersion": "2026-11-30.fr.1",
  "unsubscribedAt": null
}
```

Три стани для інтерфейсу: «не підписаний» — `subscribed: false, pendingConfirmation: false`; «очікує підтвердження» — `pendingConfirmation: true` (лист надіслано, посилання ще не відкрито; повторний лист — `POST /api/me/marketing/subscription`, з обмеженням `retryAfterSeconds`); «підписаний» — `subscribed: true`. Відписка — `DELETE /api/me/marketing/subscription` (і зі стану «очікує»). Сам чекбокс підписку не вмикає: лише посилання з листа.

**`marketingAvailable`** — чи пропонує цей сервер маркетингову підписку взагалі (`ENABLE_MARKETING_SUBSCRIPTION=true`). Це доступність **функції**, а не підписка користувача. `false`: frontend не показує чекбокс реєстрації, кнопку підписки в кабінеті й публічну форму (маршрути `/api/marketing/*` і `POST /api/me/marketing/subscription` відповідають `404`). Відписка через `DELETE /api/me/marketing/subscription` працює завжди.

**Користувач із непідтвердженим email** (email + пароль до переходу за посиланням Firebase): `marketingAvailable` як для всіх, `marketing: null`. Чекбокс під час реєстрації (`marketingOptIn: true`) чи `POST /api/me/marketing/subscription` надсилають лист підтвердження підписки на адресу з токена; підписка стає активною лише після переходу за посиланням з цього листа (воно саме доводить володіння адресою). Статус у профілі з'явиться після підтвердження email у Firebase і наступного `sync` (новий токен). Відписка з кабінету до підтвердження email недоступна (`403 EMAIL_NOT_VERIFIED`) — лише за посиланням з листа.

`name` нового профілю береться з токена (ім'я Google), якщо воно проходить правила імені; інакше `null`.

### `GET /api/me`

Той самий формат. `404 PROFILE_NOT_FOUND`, якщо `sync` ще не викликали.

### `PATCH /api/me`

Лише власні поля `name` і `phone`; `null` очищає поле.

```json
{ "name": "Léa Martin", "phone": "+33 6 12 34 56 78" }
```

- `name`: 1–80 символів, літери (будь-якої мови), пробіли, `'`, `.`, `-`.
- `phone`: міжнародний формат із `+`; зберігається в E.164 (`+33612345678`) після перевірки повними метаданими libphonenumber. Національний формат без `+` відхиляється (країна не вгадується). **Телефон не підтверджується** (SMS немає), не використовується для входу чи відновлення доступу.
- Будь-яке інше поле (`email`, `role`, `emailVerified`, `id`, `firebaseUid`, `isAnonymous`, ...) → `400 VALIDATION_FAILED`, нічого не змінюється.
- Email змінюється лише через Firebase (`verifyBeforeUpdateEmail`); новий email потрапить у профіль на наступному `sync` після підтвердження.

### `POST /api/me/marketing/subscription` — явна (повторна) підписка

Для зареєстрованого акаунта з email, зокрема **після відписки** (це нова явна дія користувача, новий цикл згоди). Адреса — лише власна адреса користувача з перевіреного Firebase-токена; у тілі запиту адреси немає (зайві поля → `400`). `email_verified` перевіряє сервер за токеном, а не за тілом запиту.

- **Email підтверджено** (погоджено 2026-11-11): підписка активна **одразу**, без листа з посиланням. `200 {"outcome":"subscribed","welcomeEmail":"sent","marketing":{…"subscribed":true…}}` і інформаційний лист «Inscription confirmée» з кнопкою відписки. Заявка, що очікувала підтвердження, стає активною підпискою, а її посилання більше нічого не змінює. Повтор для активної підписки → `200 {"outcome":"already_subscribed","marketing":{…}}`, без нового листа. Паралельні запити активують підписку один раз і надсилають один лист. Помилка інформаційного листа підписку не скасовує: `welcomeEmail: "not_sent"` (провайдер не прийняв) або `"unknown"` (тайм-аут — лист міг піти).
- **Email не підтверджено:** double opt-in, як раніше — статус стане `true` лише після посилання з листа:

```http
POST /api/me/marketing/subscription
Authorization: Bearer eyJhbGciOi...
Content-Type: application/json

{ "consentTextVersion": "2026-11-30.fr.1" }
```

→ підтверджений email: `200` (вище); непідтверджений: `202 {"outcome":"confirmation_sent"}`; `202 {"outcome":"no_action","retryAfterSeconds":412}` — лист надіслано менше 10 хв тому, кнопку «надіслати ще раз» можна активувати через вказану кількість секунд; `202 {"outcome":"no_action"}` без `retryAfterSeconds` — уже підписано; `503 CONFIRMATION_EMAIL_NOT_SENT` — лист не відправлено, нічого не змінено; `409 CONSENT_TEXT_OUTDATED` (з `currentConsentTextVersion`); `403 REGISTERED_ACCOUNT_REQUIRED` для гостя; `403 TEST_RECIPIENT_NOT_ALLOWED` — тестове середовище, адреса не в `MARKETING_RECIPIENT_ALLOWLIST` (нічого не надіслано). Маршрут існує лише при `ENABLE_MARKETING_SUBSCRIPTION=true`.

#### Відновлення незавершеної підписки

**Надсилання маркетингових листів (Brevo).** Лист надсилається всередині HTTP-запиту: один виклик Brevo без вбудованих повторів SDK, тайм-аут виклику — 10 с. Це межа **лише виклику Brevo**, а не всього HTTP-запиту (до нього додаються БД, Firebase і мережа). Кожен лист має ключ ідемпотентності Brevo: для запиту на підтвердження — від підписки й поточного `nonce`, для листа «підписку підтверджено» — від підписки й `nonce` підтвердженого посилання. Повтор тієї самої операції має той самий ключ, а нова законна подія (новий запит після інтервалу, повторна підписка після відписки) — новий. Класифікацію помилок Brevo спільно використовують маркетинг і Notifications (`src/integrations/brevo`).

Синхронізації (`sync` з чекбоксом) ніколи не надсилають лист повторно. Для відновлення є одна явна операція з обмеженням частоти: `POST /api/me/marketing/subscription` для зареєстрованого користувача, `POST /api/marketing/subscriptions` для гостя. Не більше одного листа на адресу за 10 хв (`CONFIRMATION_COOLDOWN_MS`); новий лист робить попереднє посилання недійсним.

| Що сталося | Що бачить frontend | Що робити |
|---|---|---|
| Лист не вдалося відправити | `marketingOptIn.outcome: "delivery_failed"` або `503 CONFIRMATION_EMAIL_NOT_SENT` (`retryAfterSeconds` = заголовок `Retry-After`: після 429 — фактичний залишок блокування адреси, інакше 60); `pendingConfirmation: false` | Кнопка «Надіслати ще раз». Відмова чи помилка конфігурації нічого не записує й ліміт не витрачає. Після 429 ліміт діє до кінця блокування: наступні запити — `no_action` з `retryAfterSeconds` (для власника адреси), без звернення до Brevo |
| Результат надсилання невідомий (тайм-аут, 5xx) | `outcome: "no_action"` (для власника — з `retryAfterSeconds`); `pendingConfirmation: true` | Як «лист загубився»: «Надіслати ще раз» після інтервалу. Другого листа в межах інтервалу немає |
| Посилання прострочене (7 днів) або вже замінене | `400 INVALID_ACTION_TOKEN` на сторінці підтвердження; `pendingConfirmation: true` | Запропонувати «Надіслати нове посилання» (явна операція; ліміт до того часу вже минув) |
| Лист загубився | `pendingConfirmation: true` | «Надіслати ще раз»: у межах 10 хв — `no_action` з `retryAfterSeconds`, після — новий лист |

Тести: `test/marketing-account.test.ts` (опис «recovering an unfinished subscription»), `test/marketing.test.ts` (ліміт і заміна посилання у формі), `test/integration/marketing.test.ts` (ті самі правила в PostgreSQL).

### `DELETE /api/me/marketing/subscription` — відписка

Лише для підтвердженого email (`403 EMAIL_NOT_VERIFIED` інакше). Ідемпотентно; працює й при вимкненій розсилці. → `200` з профілем, де `marketing.subscribed: false` і `unsubscribedAt`. Службові листи не зачіпає.

### `POST /api/me/sessions/revoke`

Вихід на всіх пристроях: відкликає refresh-токени користувача у Firebase. → `204`. З наступного запиту всі видані до цього ID-токени отримують `401 SESSION_REVOKED`. Після виклику frontend робить `signOut()`.

### `DELETE /api/me` — видалення облікового запису

Клієнт видаляє власний обліковий запис; тіла немає. → `204`. Відмови: `403 ACCOUNT_DELETION_FORBIDDEN` (гість, адміністратор), `409 ACCOUNT_DELETION_BLOCKED` (є незавершений запис або відкрита заявка на сертифікат), `502 ACCOUNT_DELETION_FAILED` (збій Firebase, повторити). Подробиці — розділ 14.

### Готовність до бронювання

`bookingReadiness.blockers` (у стабільному порядку):

| Значення | Що означає |
|---|---|
| `not_a_client` | Роль `admin`: адміністратор не бронює для себе |
| `anonymous_session` | Гість: потрібен вхід через Google або email |
| `email_not_verified` | Email не підтверджений у Firebase |
| `name_missing` | Немає імені |
| `phone_missing` | Немає телефону |

Це підказка для інтерфейсу. Маршрути бронювання (`POST /api/bookings`, перенесення) перевіряють те саме на сервері (`requireBookingClient`, з синхронізацією профілю з поточного токена) і відповідають `403 BOOKING_NOT_READY` з тим самим списком `blockers`.

### Права бізнес-маршрутів (`src/modules/access/policies.ts`)

Застосовуються маршрутами каталогу, графіка й бронювань — див. [docs/booking.md](booking.md).

| Дія | Хто може |
|---|---|
| Бронювати для себе | Клієнт без жодного blocker |
| Керувати послугами й графіком | `admin`, не анонімний, з підтвердженим email |
| Отримувати повідомлення про записи | Той самий адміністратор |
| Скасувати запис | Клієнт-власник запису або адміністратор |
| Перенести запис | Лише клієнт-власник, готовий до бронювання. Адміністратор **не** переносить чужі записи |

### Маркетингова підписка (`/api/marketing`, лише при `ENABLE_MARKETING_SUBSCRIPTION=true`)

Розсилка сезонних пропозицій підтвердженим підписникам, відписка в один клік (`POST /api/marketing/subscriptions/unsubscribe/one-click`, RFC 8058) — [marketing-campaigns.md](marketing-campaigns.md).

Публічні маршрути без автентифікації. Нічого не створюють і не змінюють у профілях.

| Запит | Відповідь |
|---|---|
| `POST /api/marketing/subscriptions` `{"email":"a@example.com","consentTextVersion":"2026-11-30.fr.1"}` | `202 {"code":"SUBSCRIPTION_REQUESTED", ...}` — однаково для нової, очікуючої й уже підписаної адреси (повторна підписка після відписки — так само, це явна дія). `503 CONFIRMATION_EMAIL_NOT_SENT`, якщо лист не вдалося відправити (без неправдивого «надіслано»); `409 CONSENT_TEXT_OUTDATED` |
| `POST /api/marketing/subscriptions/confirm` `{"token":"..."}` | `200 SUBSCRIBED` / `ALREADY_SUBSCRIBED`; використане, замінене, прострочене посилання чи посилання після відписки → `400 INVALID_ACTION_TOKEN` |
| `POST /api/marketing/subscriptions/unsubscribe` `{"token":"..."}` | `200 UNSUBSCRIBED` (ідемпотентно, також для невідомої підписки); пошкоджений токен → `400 INVALID_ACTION_TOKEN` |

Посилання в листах: `${FRONTEND_URL}/marketing/confirm?token=...` (7 днів, одноразове) і `${FRONTEND_URL}/unsubscribe?token=...` (1 рік). Frontend бере `token` з URL і надсилає його в тілі POST.

### Модель маркетингової згоди

Одне джерело істини — рядок `MarketingSubscription` на адресу email (не на профіль, тож підписка гостя переживає втрату анонімної сесії й з'являється в профілі після реєстрації з тією самою підтвердженою адресою).

| Поле | Значення |
|---|---|
| `subscribed` | **Авторитетний статус.** `false` за замовчуванням; `true` після підтвердження посилання або одразу після явного запиту зареєстрованого користувача з підтвердженим email (власна адреса); `false` після відписки |
| `consentGivenAt`, `consentSource`, `consentTextVersion` | Доказ останньої згоди: коли, звідки (`signup_checkbox`, `subscription_form`, `account_request`), яка версія тексту — у момент підтвердження посилання або прямої активації. Лишаються після відписки як історія |
| `unsubscribedAt` | Дата останньої відписки; очищається при новій підтвердженій згоді |
| `confirmationNonce`, `confirmationSource`, `confirmationTextVersion` | Незавершений запит на підписку (одноразове посилання й те, на що погодилися) |
| `confirmationSentAt` | **Мітка обмеження повторного надсилання** (наступна спроба — після неї + 10 хв). Зазвичай це час передачі останнього листа провайдеру. Після 429 її ставлять так, щоб обмеження скінчилося в момент `Retry-After`: тоді листа не надсилали (`confirmationNonce` порожній), а дата може бути в майбутньому. **Не підтверджує фактичного надсилання** і ніде не показується як дата листа; API віддає лише `retryAfterSeconds` |

Обмеження БД: `subscribed = true` неможливий без дати, джерела й версії згоди; незавершений запит завжди має джерело й версію; email у нижньому регістрі. Legacy `User.marketingConsent` — не статус підписки: код його не читає.

Версія тексту згоди — константа `MARKETING_CONSENT_TEXT_VERSION` у `src/modules/marketing/consent.ts`. Зміна тексту = нова версія одночасно в backend і frontend.

#### Версії тексту згоди

Текст показує frontend; французький — основний, інші мови — переклади на frontend. Backend зберігає лише версію разом зі згодою.

| Версія | Чинна | Текст (FR, основний) |
|---|---|---|
| `2026-11-30.fr.1` | **з 2026-11-30 (поточна)** | «Nous vous enverrons nos actualités et nos offres par e-mail. Désinscription possible à tout moment.» (UK з макета: «Надсилатимемо новини й пропозиції на вашу електронну пошту. Відписатися можна будь-коли.») |
| `2026-10-28.fr.1` | до 2026-11-30 | Попередній текст; саме формулювання зберігалося лише на frontend (див. історію frontend-репозиторію) |

Після розгортання нової версії:
- запит зі старою версією (`2026-10-28.fr.1`) у `POST /api/me/marketing/subscription` і `POST /api/marketing/subscriptions` отримує `409 CONSENT_TEXT_OUTDATED` з `currentConsentTextVersion: "2026-11-30.fr.1"`; у `POST /api/me/sync` з `marketingOptIn: true` синхронізація успішна, а `marketingOptIn = { outcome: "consent_text_outdated", currentConsentTextVersion: "2026-11-30.fr.1" }`. Нічого не записується;
- збережені згоди з `consentTextVersion = "2026-10-28.fr.1"` лишаються як є — це історія згоди;
- посилання підтвердження, запитане до зміни й підтверджене після неї, зберігає версію, на яку людина погодилася (`2026-10-28.fr.1`): це правдивий доказ, нова згода не вигадується.

## 5. Інструкція для frontend

Firebase Web SDK **10.6.0 або новіший** (з увімкненим захистом від перелічення email старіші версії не можуть прив'язати email/пароль до анонімного користувача). Конфігурація Firebase для web (`apiKey`, `authDomain`, `projectId`, `appId`) не є секретом; для staging і production вона різна.

1. **Сесія лише за потреби** (frontend massage #99, з 2026-12-11; раніше — анонімна сесія для кожного відвідувача). Анонімна сесія створюється не під час завантаження сайту, а лише тоді, коли вона справді потрібна:
   - бронювання;
   - вхід і реєстрація;
   - кабінет;
   - адмінка;
   - подарункова карта;
   - підписка члена.

   Відвідувач, який лише переглядає публічні сторінки, сесії не отримує і `POST /api/me/sync` не викликає: публічні маршрути (каталог, доступність, публічна підписка) токена не потребують.

   **Збережена сесія** відновлюється як і раніше — у фоні під час завантаження, якщо браузер уже бачив акаунт (гостьовий чи зареєстрований); тоді `onAuthStateChanged` викликає `sync`.

   **Порядок той самий**, змінюється лише момент запуску: коли сценарій із переліку вище потребує сесії, спершу дочекатися відновлення збереженої сесії, і лише якщо сесії немає зовсім — створити анонімну (інакше зареєстрований користувач на мить «немає» і отримає анонімну сесію замість своєї):
   ```ts
   // Під час завантаження: лише відновлення збереженої сесії, без signInAnonymously.
   onAuthStateChanged(auth, async (user) => {
     if (user !== null) {
       await api("POST", "/api/me/sync");       // профіль гостя або клієнта; без тіла
     }
   });

   // Коли сценарій потребує сесії (бронювання, вхід, кабінет, адмінка, сертифікат, підписка члена):
   async function ensureSession(): Promise<User> {
     await auth.authStateReady();               // Firebase відновив збережену сесію (Web SDK ≥ 10)
     if (auth.currentUser === null) {
       await signInAnonymously(auth);           // гість; onAuthStateChanged викличе sync
     }
     return auth.currentUser;
   }
   ```
   - Відповідь `sync` уже містить профіль: **не викликайте `GET /api/me` одразу після неї** — це другий запит до Firebase і до БД з тим самим результатом.
   - Зареєстрований акаунт ніколи не замінюється анонімним: `signInAnonymously` викликається тільки при `currentUser === null`.
   - Після `signOut()` наступна потреба в сесії створить **нового** гостя (інший UID, інший профіль).
   - Публічні сторінки й `/health/*` не потребують токена; backend не перевіряє токен на публічних маршрутах навіть якщо він є. Токен потрібен лише для `/api/me*`.
   - Гість бачить публічну інформацію, може підписатися на розсилку через публічну форму, але бронювати не може (`anonymous_session`).

2. **Кожен запит до API:**
   ```ts
   const token = await auth.currentUser.getIdToken();   // SDK сам оновлює токен за ~5 хв до закінчення
   fetch(url, { headers: { Authorization: `Bearer ${token}` } });
   ```
   На `401 TOKEN_EXPIRED` або `INVALID_TOKEN`: `getIdToken(true)` і один повтор. Лише HTTPS.

3. **Перехід гостя до акаунта** (той самий Firebase UID → той самий профіль, з іменем і телефоном):
   - Google: `linkWithPopup(auth.currentUser, new GoogleAuthProvider())`;
   - email + пароль: `linkWithCredential(auth.currentUser, EmailAuthProvider.credential(email, password))`, **потім одразу** `signInWithEmailAndPassword(auth, email, password)` (той самий UID). Додавання пароля Firebase вважає зміною акаунта й відкликає попередні сесії; токен, повернений прив'язкою, зберігає час анонімного входу, тож backend відхиляє його як `SESSION_REVOKED` (так поводиться Auth Emulator; **поза емулятором не перевірено** — [сценарій](firebase-staging-checklist.md), частина A, рядок `info A2a`; повторний вхід коректний в обох випадках);
   - потім `POST /api/me/sync` (з чекбоксом розсилки, якщо це завершення реєстрації — крок 4).

   Загальне правило: на `401 SESSION_REVOKED` одразу після прив'язки або зміни пароля — повторний вхід (`signInWithEmailAndPassword` / `reauthenticateWithCredential`), а не вихід.

   Якщо Firebase повертає `auth/credential-already-in-use` або `auth/email-already-in-use`, облікові дані належать іншому акаунту. Не зливати автоматично: запропонувати «Увійти в існуючий акаунт» (`signInWithCredential` / `signInWithPopup`) і потім `sync`. Дані гостьового профілю (ім'я, телефон) не переносяться в існуючий акаунт; backend ніколи не об'єднує профілі за email.

4. **Завершення реєстрації з чекбоксом розсилки.** Чекбокс необов'язковий і за замовчуванням вимкнений. Після першого входу (email + пароль: `createUserWithEmailAndPassword` або прив'язка гостя, потім `sendEmailVerification(user)`; Google: `signInWithPopup` / `linkWithPopup`) — один виклик:
   ```ts
   await api("POST", "/api/me/sync", marketingChecked
     ? { marketingOptIn: true, marketingConsentTextVersion: "2026-11-30.fr.1" }
     : {});
   ```
   - `outcome: "confirmation_sent"` → «Перевірте пошту, щоб підтвердити підписку» (не «ви підписані»);
   - `delivery_failed` → «Не вдалося надіслати лист підтвердження підписки; спробуйте пізніше в профілі» (реєстрація при цьому успішна);
   - `consent_text_outdated` → оновити текст і запропонувати знову.

   Подальші `sync` надсилайте **без** `marketingOptIn`. Підписка стане активною лише після посилання з листа, а `profile.marketing` показується після підтвердження email у Firebase.

5. **Підтвердження email** (стандартний лист Firebase): після переходу за посиланням — `await user.reload(); await user.getIdToken(true);` і `POST /api/me/sync`. До цього профіль показує `email_not_verified`.

6. **Відновлення пароля:** `sendPasswordResetEmail(auth, email)` (стандартний лист Firebase). Скидання пароля відкликає сесії: на інших пристроях буде `SESSION_REVOKED`.

7. **Зміна email:** `verifyBeforeUpdateEmail(user, newEmail)`; після підтвердження — повторний вхід, `getIdToken(true)` і `sync`. Поле `email` у `PATCH /api/me` не приймається.

8. **Вихід:**
   - **На цьому пристрої:** `signOut(auth)`. Локальні токени видаляються; вже виданий ID-токен формально діє до закінчення (≤ 1 год), але frontend його більше не використовує.
   - **На всіх пристроях:** `POST /api/me/sessions/revoke`, потім `signOut(auth)`. Усі refresh-токени відкликано; backend одразу відхиляє всі раніше видані ID-токени.
   - Після виходу frontend **не** створює анонімну сесію одразу: лише коли вона знадобиться (крок 1) — і це вже **інший** гість.

9. **Заблокований користувач** (`403 ACCOUNT_DISABLED`): `signOut(auth)` і повідомлення «Акаунт заблоковано». Firebase також не видасть новий токен.

10. **Підписка в профілі:** показувати `profile.marketing.subscribed`. «Відписатися» — `DELETE /api/me/marketing/subscription`; «Підписатися знову» і «Надіслати лист ще раз» (коли `marketing.pendingConfirmation: true`) — `POST /api/me/marketing/subscription` з `consentTextVersion` (лише явна дія користувача); `retryAfterSeconds` у відповіді — скільки чекати до наступного листа. Сторінка `/marketing/confirm` на `400 INVALID_ACTION_TOKEN` пропонує надіслати нове посилання.

11. **Готовність до бронювання:** показувати форму доповнення профілю за `bookingReadiness.blockers`; телефон просити в міжнародному форматі (`+33 …`). Рішення завжди за сервером.

## 6. Листи

**Обрано стандартні листи Firebase** (підтвердження email, скидання пароля, підтвердження зміни email), які надсилає клієнтський SDK.

Чому зараз так:
- немає власних токенів підтвердження/відновлення — Firebase сам генерує, обмежує й перевіряє посилання;
- обмеження частоти й захист від перелічення email — на боці Firebase;
- backend не потребує прав на генерацію action links;
- наявний Brevo-компонент був прив'язаний до legacy-акаунтів і в поточному вигляді — не сервіс повідомлень.

Обмеження: текст і вигляд листів — шаблони Firebase (налаштовуються в консолі: мова, ім'я відправника, тема; власний домен відправника — через налаштування SMTP/домену у Firebase). Пізніше можна перейти на `generateEmailVerificationLink` / `generatePasswordResetLink` Admin SDK з доставкою своїм провайдером — ті самі посилання Firebase, без власних токенів. Це окреме завдання (потрібні rate limiting і захист від перелічення на нашому боці).

Brevo використовується лише для листів маркетингової підписки.

## 7. Firebase-проєкти: staging і production

Два **окремі** Firebase-проєкти. Staging — `massage-fr` (створено; Google, Email/Password і Anonymous увімкнено, вхід за посиланням з email вимкнено). Production — окремий проєкт, ще не створено. Окремі проєкти — окремі користувачі, ключі, налаштування. Токен staging відхиляється production-бекендом і навпаки (`aud`/`iss`), а службовий ключ іншого проєкту не пройде перевірку конфігурації (`project_id` ≠ `FIREBASE_PROJECT_ID`).

Кроки для кожного проєкту (робить власник у консолі Firebase):

1. **Створити проєкт** у [console.firebase.google.com](https://console.firebase.google.com) (Google Analytics не потрібен).
2. **Authentication → Get started → Sign-in method:** увімкнути **Email/Password** (без «Email link»), **Google** (вказати support email) і **Anonymous**.
3. **Authentication → Settings:**
   - *User account linking:* «Link accounts that use the same email» (один акаунт на email, значення за замовчуванням);
   - *User actions → Email enumeration protection*: має бути увімкнено (для проєктів, створених після 15.09.2023, — за замовчуванням);
   - *Authorized domains:* лише домени frontend цього середовища (і `localhost` лише у staging);
   - *Password policy* — за бажанням.
4. **Authentication → Templates:** мова (французька), ім'я відправника, тексти листів підтвердження, скидання пароля і зміни email; *Action URL* — сторінка frontend цього середовища, якщо обробляєте дії самі.
5. **Project settings → General → Your apps → Web app:** зареєструвати web-застосунок; конфігурацію передати frontend (не секрет).
6. **Службовий акаунт для backend** (Google Cloud Console того самого проєкту → IAM & Admin → Service Accounts):
   - створити окремий акаунт, наприклад `booking-api@<project>.iam.gserviceaccount.com`;
   - надати роль **Firebase Authentication Admin** (`roles/firebaseauth.admin`) — у ній є `firebaseauth.users.get` (перевірка блокування/відкликання) і `firebaseauth.users.update` (відкликання сесій). Не використовувати автоматичний `firebase-adminsdk-…` з ширшими правами;
   - створити JSON-ключ (Keys → Add key → JSON) і одразу покласти в SSM (розділ 8), не зберігаючи у файлах репозиторію.
7. **Тариф:** Spark (безкоштовний) достатній для цих функцій; Identity Platform не потрібен. Не змінювати тариф без окремого рішення.

## 8. Конфігурація backend

| Змінна | Обов'язково | Опис |
|---|---|---|
| `REQUIRE_FIREBASE_AUTH` | ні (`false`) | Режим обов'язкової авторизації для функціонального деплою: при `true` відсутній `FIREBASE_PROJECT_ID` — помилка запуску (`FIREBASE_PROJECT_ID: required when REQUIRE_FIREBASE_AUTH=true`), а не мовчазний запуск без `/api/me`. Без мережевих викликів |
| `FIREBASE_PROJECT_ID` | для `/api/me` | ID Firebase-проєкту середовища. Без неї (і без `REQUIRE_FIREBASE_AUTH`) маршрутів `/api/me` немає (fail closed) |
| `FIREBASE_CREDENTIALS` | так, разом з project id | `service-account-json` (рекомендовано зараз), `application-default` (ADC / Workload Identity Federation), `none` — лише з емулятором |
| `FIREBASE_SERVICE_ACCOUNT_JSON` | при `service-account-json` | **Секрет.** Вміст JSON-ключа; `project_id` має дорівнювати `FIREBASE_PROJECT_ID`. У логи й помилки не потрапляє |
| `FIREBASE_AUTH_EMULATOR_HOST` | ні | Лише локально й у CI: тільки при `NODE_ENV≠production`, тільки з `demo-` проєктом і без облікових даних. При `NODE_ENV=production` — **помилка запуску** (емулятор приймає непідписані токени) |
| `ENABLE_MARKETING_SUBSCRIPTION` | ні (`false`) | Вмикає `/api/marketing`; тоді обов'язкові `BREVO_API_KEY`, `EMAIL_FROM_NAME`, `EMAIL_FROM_EMAIL`, `ACTION_TOKEN_SECRET` (≥ 32 символи), `FRONTEND_URL` |
| `MARKETING_RECIPIENT_ALLOWLIST` | ні (лише тестові середовища) | Список адрес через кому. Задано — маркетингові листи (запит підтвердження й лист «підписку підтверджено») лише на ці адреси; для інших — `403 TEST_RECIPIENT_NOT_ALLOWED` (форма й кабінет) або `marketingOptIn.outcome: "test_recipient_not_allowed"` (чекбокс у `sync`): нічого не записано, Brevo не викликано, успіху не показано. Активну підписку й відписку обмеження не зачіпає; якщо адресу прибрали зі списку до підтвердження, підписка стане активною, а лист «підтверджено» не піде. У production не задається (разом із `NOTIFICATIONS_ENVIRONMENT=production` — помилка запуску); staging задає його з Terraform, крім `allow_any_recipient = true` (2026-12-02) |
| `FRONTEND_URL` | ні | База посилань у листах підписки. Для CORS — лише коли обидва списки нижче порожні (тоді дозволено лише її origin) |
| `CORS_ALLOWED_ORIGINS` | ні | Точні origin-и для CORS через кому, до 20. Невалідний запис — помилка запуску з назвою змінної й номером запису, без значення (`CORS_ALLOWED_ORIGINS[1]: must be an exact origin …`) |
| `CORS_ALLOWED_ORIGIN_PATTERNS` | ні | Шаблони preview-деплоїв свого проєкту, через кому, до 10: `^https://…$`, усі крапки екрановані, без `\|` і `,`. Приклад: `^https://massage-e9zb-[a-z0-9]+-olehdrs-projects\.vercel\.app$` |

**CORS** (`src/http/cors.ts`):
- Origin, якого немає в списку й який не збігається з шаблоном, не отримує CORS-заголовків, тож браузер заблокує відповідь. Сервер при цьому не відповідає 500. Запити без `Origin` (curl, сервер Next.js) працюють як завжди.
- Preflight дозволяє методи `GET, HEAD, PUT, PATCH, POST, DELETE` і заголовки `Authorization`, `Content-Type`, `Idempotency-Key`; відповідь кешується браузером на 10 хв (`Access-Control-Max-Age: 600`).
- `Access-Control-Expose-Headers: Retry-After, Idempotent-Replayed` — frontend читає `Retry-After` у `503 CALENDAR_BUSY` / `AUTH_UNAVAILABLE`.
- Cookies не використовуються (токен у `Authorization`), тому `Access-Control-Allow-Credentials` не надсилається.
- CORS-заголовки є й у відповідях з помилками (middleware стоїть перед маршрутами й обробником помилок).

### Admin SDK в AWS (staging), безпечне підключення

**Зараз (рекомендовано): JSON-ключ у SSM, як і рядки підключення до БД.**
1. Покласти JSON-ключ у SSM так, щоб вміст не потрапив у термінал, історію чи Git; локальний файл видаляється лише після підтвердженого запису:
   ```bash
   export AWS_PROFILE=massage AWS_REGION=eu-west-3
   PARAM=/massage-staging/booking/firebase-service-account
   KEY="$(ls -t ~/Downloads/massage-fr-*.json | head -1)"; chmod 600 "$KEY"
   # Перевірка файлу без виводу вмісту.
   jq -e '.type == "service_account" and .project_id == "massage-fr"
          and .client_email == "booking-api-staging@massage-fr.iam.gserviceaccount.com"
          and (.private_key | startswith("-----BEGIN PRIVATE KEY-----"))' "$KEY" >/dev/null && echo "file ok"
   # Запис (без --overwrite: наявний параметр не перезапишеться).
   aws ssm put-parameter --name "$PARAM" --type SecureString --tier Standard \
     --value "file://$KEY" --query Version --output text --no-cli-pager
   # Метадані без розшифрування.
   aws ssm get-parameter --name "$PARAM" --query 'Parameter.{Type:Type,Version:Version,Modified:LastModifiedDate}' --no-cli-pager
   # Звірка вмісту за SHA-256: значення йде лише в pipe, виводиться "match" або "MISMATCH".
   L="$(shasum -a 256 < "$KEY" | cut -c1-64)"
   R="$(aws ssm get-parameter --name "$PARAM" --with-decryption --query Parameter.Value --output text | perl -pe 'chomp if eof' | shasum -a 256 | cut -c1-64)"
   [ "$L" = "$R" ] && echo match || echo MISMATCH
   # Видалення файлу — лише після match.
   [ "$L" = "$R" ] && rm "$KEY" && echo deleted; unset L R KEY
   ```
   Для ротації — `put-parameter` з `--overwrite`. Ключ ~2,4 KB — вміщується в Standard (4 KB).
2. Task definition API: `environment` — `REQUIRE_FIREBASE_AUTH=true`, `FIREBASE_PROJECT_ID=<staging project>`, `FIREBASE_CREDENTIALS=service-account-json`; `secrets` — `FIREBASE_SERVICE_ACCOUNT_JSON` з ARN параметра.
3. Execution role API: `ssm:GetParameters` і на цей параметр.
4. Egress 443 у SG API вже дозволено (`api_https`).
5. Ротація: новий ключ → `put-parameter --overwrite` → новий деплой → видалити старий ключ у Google Cloud.

Ці зміни внесено в Terraform staging (`infra/environments/staging/ecs.tf`, `ecs_iam.tf`, змінна `firebase_project_id`, за замовчуванням `massage-fr`), але **ще не застосовано**. Порядок: спершу SSM-параметр, потім `apply`. Інакше наступна задача API не стартує: ECS не знайде секрет. Ключ отримує лише execution role API; задача міграції його не бачить.

**Пізніше (без довгоживучого ключа): Workload Identity Federation AWS → Google Cloud** з `FIREBASE_CREDENTIALS=application-default` і конфігурацією `external_account` у `GOOGLE_APPLICATION_CREDENTIALS`. Для ECS Fargate облікові дані задачі надходять через container credentials endpoint, а не IMDS; підтримку цього шляху в google-auth-library треба перевірити окремо. Не перевірено в цьому етапі.

## 9. Первинне призначення адміністратора

HTTP-маршруту для зміни ролі немає; профіль не може отримати `admin` через реєстрацію чи `PATCH`. Роль змінює власник командою `src/admin/assign-role.ts` (у образі — `dist/admin/assign-role.js`).

Умови для `admin`: профіль існує, не анонімний, email підтверджений (за останньою синхронізацією), і email збігається з `--email` (захист від помилки в ID). Без `--apply` — сухий прогін.

1. Майбутній адміністратор входить у frontend (Google або email + пароль), підтверджує email і робить `POST /api/me/sync`; повідомляє власнику свій `profile.id` з `GET /api/me`.
2. Власник запускає команду в мережі staging, використовуючи вже наявний секрет БД (рядок підключення не потрапляє в термінал):
   ```sh
   aws ecs run-task --cluster massage-staging \
     --task-definition "$(aws ecs describe-services --cluster massage-staging --services booking-api --query 'services[0].taskDefinition' --output text)" \
     --launch-type FARGATE \
     --network-configuration "awsvpcConfiguration={subnets=[<public subnet>],securityGroups=[<sg massage-staging-api>],assignPublicIp=ENABLED}" \
     --overrides '{"containerOverrides":[{"name":"booking-api","command":["node","dist/admin/assign-role.js","--profile-id","<uuid>","--email","<email>","--role","admin"]}]}'
   ```
   Переглянути лог задачі (`/ecs/massage-staging/booking-api`, повідомлення `dry run: nothing changed`), потім повторити з `"--apply"`.
3. Коди виходу: `0` — виконано / сухий прогін, `2` — відмовлено (`profile_not_found`, `email_mismatch`, `anonymous_session`, `email_not_verified`), `1` — помилка конфігурації або БД.
   Повідомлення в лозі по черзі: `role assignment started` (`dryRun`), `database connected` (`connectMs`), далі одне з `dry run: nothing changed (add --apply)` / `role assignment done` / `role assignment refused` (`reason`) / `role assignment failed`. Помилка містить `stage` (`connect` — з'єднання з БД, `transaction` — читання профілю й зміна ролі), `cause` і `causeText` (фіксований безпечний текст, напр. `connect_timeout`, `authentication_failed`, `transaction_start_timeout`), `prismaCode` і `sqlState`, якщо є. Тексти помилок драйвера й Prisma не логуються.
   Сплячий Neon прокидається на першому з'єднанні: команда спершу з'єднується (до 15 с), а вже потім відкриває транзакцію (`maxWait`/`timeout` 15 с). Типові для Prisma 2 с на старт транзакції включали відкриття з'єднання, тож на холодній БД перший запуск падав з `P2028` («Unable to start a transaction in the given time»).
4. Зняти роль: та сама команда з `--role client`.

Лог містить лише `profileId`, стару й нову роль. Альтернатива — запуск локально з тимчасовим env-файлом `DATABASE_URL` (як для перевірки ролей Neon), але ECS-варіант не виводить секрет за межі AWS.

## 10. Застосування міграції та перевірка staging (майбутній порядок)

Нічого з цього в межах етапу не виконано.

1. Злиття PR у `develop`; CI зелений.
2. Firebase-проєкт staging і службовий ключ (розділ 7) — власник.
3. SSM-параметр ключа й зміни Terraform для task definition та execution role (розділ 8) → `terraform plan` → погоджений `apply` (лише нова ревізія task definition і IAM).
4. `ECR publish` для нового коміту.
5. `Staging deploy` з `run_migrations=true`: міграція `20261027120000_firebase_profiles_and_marketing` створює `UserProfile`, `MarketingSubscription`, enum-и й обмеження; раннер видає `booking_app` DML на нові таблиці. Legacy `User` не змінюється.
6. Перевірки через HTTPS — два різні рівні, один не замінює інший:

   | Перевірка | Хто і коли | Що доводить | Чого **не** доводить |
   |---|---|---|---|
   | `GET /api/me` **без токена** → `401 AUTH_REQUIRED` з `WWW-Authenticate: Bearer` | Автоматично, кожен деплой: workflow `Staging deploy`, крок «Check authentication over HTTPS» (вхід `verify_auth`, за замовчуванням `true`; `false` — лише для відкату на образ без автентифікації) | Задеплоєно образ з auth-маршрутами, і вони вимагають токен. Разом із `REQUIRE_FIREBASE_AUTH=true` — що конфігурацію Firebase задано й вона синтаксично коректна (інакше процес не стартує: немає параметра SSM, не JSON, чужий `project_id`) | Що токени Firebase приймаються, що службовий ключ і роль IAM правильні, що профіль створюється і читається. Firebase цим запитом не викликається; health checks теж ніколи не звертаються до Firebase. Тому **відкликаний ключ або відсутня роль IAM не роблять задачу unhealthy і не викликають відкат ECS**: їх видно лише з авторизованого запиту (`503 AUTH_UNAVAILABLE`) |
   | Запит зі **справжнім Firebase ID token** staging-проєкту: `POST /api/me/sync`, потім `GET /api/me` → `200` з профілем | Вручну, після першого деплою з Firebase і після змін ключа/IAM: [сценарій](firebase-staging-checklist.md), частина A (Firebase REST, `curl`, `jq`) — під час інтеграції frontend; **ще не виконано** | Підпис і `aud`/`iss` реального проєкту; доступ Admin SDK до Firebase (перевірка блокування й відкликання викликає `getUser` службовим акаунтом); створення профілю в БД і його читання | — |

   **Інтеграцію Firebase зі справжнім токеном ще не перевірено**: перший короткий запуск staging обмежується автоматичними перевірками деплою. Частина A сценарію перевіряє також email/пароль, прив'язку гостя, профіль і відкликання сесій. **Реальний вхід Google, листи Firebase, маркетинг і права адміністратора ще не перевірено** — частина B, разом з інтеграцією frontend.
7. Пауза staging (`desired_count=0`), як в `infra/staging-deploy.md`.

## 11. Що перевірено і де

| Сценарій | Модульні тести (без мережі) | Auth Emulator + PostgreSQL | Потребує реального Firebase |
|---|---|---|---|
| Відсутній / пошкоджений токен, неправильна схема, завеликий токен | так | так | — |
| Підроблений підпис, непідписаний токен, custom token, інший `aud`/`iss` | так (реальний SDK у production-режимі) | інший проєкт — так | підпис справжнім ключем Google — ні |
| Прострочений токен | мапінг | так | — |
| Заблокований користувач, відкликані сесії, видалений користувач | мапінг | так | — |
| Анонімний гість, прив'язка до email/пароля і Google зі збереженням профілю | — | так (фейковий Google емулятора); після прив'язки пароля — повторний вхід | **реальний вхід Google не перевірено**; поведінку `auth_time` після прив'язки пароля перевірити на staging |
| Облікові дані вже належать іншому акаунту, відсутність злиття | — | так | — |
| Непідтверджений email, оновлення після підтвердження, старий токен не відкочує | так | так | реальні листи Firebase не перевірено |
| Телефон: нормалізація, відмова для некоректного | так | constraint БД | — |
| Чужий профіль, призначення собі `admin`, привілейовані поля | так | так (і через `PATCH`) | — |
| Ідемпотентність і конкурентне створення профілю | in-memory | 25 паралельних запитів, один рядок | — |
| Команда призначення ролі | — | так (усі відмови й `--apply`) | — |
| Підписка: double opt-in, нейтральні відповіді, одноразові посилання, доказ згоди, обмеження БД | так | так | реальні листи Brevo не перевірено |
| Чекбокс при реєстрації (email/пароль і Google), без чекбокса, повторні й паралельні `sync`, відписка й подальший `sync`, повторна підписка лише явною дією, помилка відправки | так | так (email/пароль, Google, паралельні) | — |
| Відновлення: помилка доставки, прострочене й загублене посилання; явне повторне надсилання з лімітом і `retryAfterSeconds` | так | правила ліміту й заміни посилання в PostgreSQL | реальна доставка Brevo — [сценарій](firebase-staging-checklist.md), частина B |
| `emailVerified` не дає згоди; legacy-згоди не переносяться | так | так | — |
| Публічні маршрути й health без токена, без викликів Firebase; `REQUIRE_FIREBASE_AUTH` | так | — | — |
| Перевірка автентифікації в деплої (`check-auth.sh`, без токена) | тести скрипта | — | на staging — при наступному деплої |
| Інтеграція зі справжнім Firebase (токен staging-проєкту, ключ, IAM) | — | — | [сценарій](firebase-staging-checklist.md): частини A і B — під час інтеграції frontend; **ще не перевірено** |
| Секрети й токени не потрапляють у відповіді й логи | так | так | — |

Локально: `npm run emulator:auth -w @massage/booking` (firebase-tools 15.34.1 через `npx`, Java не потрібна), потім `FIREBASE_AUTH_EMULATOR_HOST=127.0.0.1:9099 npm run test:integration`. CI запускає емулятор у job `integration`.

## 12. Вразливості залежностей (аудит 2026-10-28)

`npm audit` показував 11 записів (1 critical, 9 high, 1 moderate). Усі були й до цього етапу; закрито сумісними оновленнями без `--force` і видаленням невикористаної залежності. Зараз `npm audit`: **0**.

| Пакет | Звідки | У runtime-образі | Застосовність до наших маршрутів | Рішення |
|---|---|---|---|---|
| `axios` 1.19.0 (high) | пряма залежність, у коді **не використовувалась** | так | ні (код не робить запитів через axios) | видалено з залежностей |
| `follow-redirects` (high) | через axios | так | ні | зник разом з axios |
| `body-parser` 2.3.0 (high, DoS через стиснене тіло) | express | так | **так**: `express.json()` розпаковує gzip/deflate тіла на публічних маршрутах | 2.4.0, обов'язково до staging |
| `zod` 4.4.3 (high, пам'ять на великих колекціях) | пряма | так | частково: схем-масивів з вводу немає, тіло ≤ 16 kB | 4.6.7 |
| `proxy-addr` 2.0.7 (critical, IPv4-mapped IPv6 у trust subnet) | express | так | ні: `trust proxy` не налаштовано | 2.0.8 |
| `qs` 6.15.3 (moderate, DoS) | express / body-parser | так | ні: query-парсер Express 5 «simple», urlencoded-тіл немає | 6.17.0 |
| `prisma`, `@prisma/config`, `deepmerge-ts`, `fast-uri`, `mysql2` (high) | Prisma CLI (у migrate-образі й, як peer `@prisma/client`, у runtime-дереві) | так, але лише CLI | ні: CLI працює з довіреною конфігурацією в задачі міграцій; `mysql2` не використовується (PostgreSQL) | `prisma`, `@prisma/client`, `@prisma/adapter-pg` 7.10.1 (узгоджено) |

Перевірка після оновлення: lint, typecheck, unit, інтеграційні (міграції з нуля, перехід зі старих прав, автентифікація, підписка), smoke-тест образів; `prisma migrate diff` — без відмінностей. `qs` 6.17.0 і `body-parser` 2.4.0 опубліковані нещодавно (27 і 22 жовтня) тими самими супровідниками; npm обрав їх як мінімальні сумісні виправлення.

Install-скрипти: дозволено лише `prisma`/`@prisma/engines` 7.10.1, `esbuild`, `fsevents`; `@firebase/util` і `protobufjs` явно заборонено (`allowScripts` у кореневому `package.json`) — для роботи сервера вони не потрібні.

## 13. Відкладені рішення

- **Автоматичний запуск purge** (розділ 14, «Запуск»): зараз лише вручну; розклад налаштуємо пізніше, ймовірно на іншому хостингу.
- **Зображення.** Не реалізуються (рішення 2026-11-01): фото послуг зберігає frontend, провайдер зображень не потрібен ([docs/booking.md](booking.md), «Каталог послуг»).
- CAPTCHA / App Check для публічних форм (підписка, реєстрація).
- Брендовані листи Firebase-дій через модуль Notifications (листи про записи вже реалізовано — [docs/notifications.md](notifications.md)).
- Workload Identity Federation замість JSON-ключа.
- Видалення legacy-таблиці `User` і `passwordHash`.

## 14. Видалення облікового запису і строк зберігання (2026-11-30)

Код: `src/modules/profiles/account-deletion.ts`, `deleted-identity.ts`, `retention-purge.ts`, команда `src/admin/purge-deleted-profiles.ts`. Міграція `20261130120000_account_deletion_contact_snapshots`. Тести: `test/integration/account-deletion.test.ts`.

### `DELETE /api/me`

| Відповідь | Коли |
|---|---|
| `204` | Обліковий запис видалено. Так само, коли попередній виклик уже очистив профіль, але не видалив користувача Firebase |
| `401` | Немає токена (`AUTH_REQUIRED`); токен недійсний (`INVALID_TOKEN`) — зокрема **після** повного видалення: користувача Firebase уже немає. Frontend трактує це як «уже видалено» і робить `signOut()` |
| `403 ACCOUNT_DELETION_FORBIDDEN` | Анонімний гість; роль `admin` (обліковий запис адміністратора цим шляхом не видаляється взагалі) |
| `409 ACCOUNT_DELETION_BLOCKED` | Є запис зі `status = confirmed` і `endsAt > now` (майбутній або той, що триває), або заявка на сертифікат зі статусом `new` / `in_progress`. Нічого не змінено й не скасовано |
| `502 ACCOUNT_DELETION_FAILED` | Профіль у БД уже очищено, але Firebase не видалив користувача. Повторити той самий запит: він завершить видалення |
| `503 ACCOUNT_DELETION_BUSY` | Рядок профілю заблоковано довше 5 с (паралельний запис); повторити через `retryAfterSeconds` |

Приклад `409` (поля помилки — на верхньому рівні тіла, як `blockers` чи `conflicts` в інших помилках):
```json
{
  "message": "The account has active bookings or open gift card requests",
  "code": "ACCOUNT_DELETION_BLOCKED",
  "activeBookings": [
    { "id": "8f0c2b1e-…", "startsAt": "2027-03-02T08:00:00.000Z", "endsAt": "2027-03-02T09:00:00.000Z", "serviceName": "Massage 60", "phase": "upcoming" }
  ],
  "openGiftCardRequests": [
    { "id": "5b6c7d8e-…", "status": "in_progress", "createdAt": "2027-03-01T07:00:00.000Z" }
  ]
}
```
`phase` — `upcoming` або `in_progress`. Обидва масиви присутні завжди, один із них може бути порожнім. Порядок: записи — від найранішого, заявки — від найстарішої.

**Що відбувається при успіху** (одна транзакція, потім Firebase):
1. Рядок профілю блокується `FOR UPDATE`, далі перевіряються заборони.
2. Профіль очищається: `name`, `email`, `phoneE164` = `null`, `emailVerified = false`, `deletedAt = now`. `firebaseUid` замінюється на `deleted:<SHA-256 старого uid>`: унікальне значення, не справжній uid. Рядок не видаляється, бо на нього посилаються записи й заявки (`onDelete: Restrict`). CHECK `UserProfile_deleted_cleared` гарантує, що видалений профіль не має контактів, має роль `client` і заглушку uid.
3. Записи (зі знімком контактів, [booking.md](booking.md), «Знімок контактів клієнта») і заявки на сертифікати не змінюються. Адмін бачить їх в історії, у записів — `client.deleted: true`.
4. `MarketingSubscription` цієї адреси **не змінюється**: підписана людина лишається підписаною й відписується за посиланням у листі.
5. Після коміту — `auth.deleteUser(uid)` (Admin SDK). Разом із користувачем зникають пароль і прив'язка до Google. `auth/user-not-found` вважається успіхом. Наступна реєстрація з тією самою адресою чи Google — новий користувач Firebase, новий uid і **новий окремий профіль** без старої історії.

**Повтори й збої:**
- Firebase не видалив користувача (`502`). Його токени ще дійсні, але:
  - `POST /api/me/sync` і всі маршрути, що синхронізують профіль (записи, заявки, адмінка, відписка), відповідають `403 ACCOUNT_DELETED`;
  - `GET`/`PATCH /api/me` — теж `403 ACCOUNT_DELETED`;
  - профіль для старого uid не створюється й не відновлюється: sync знаходить заглушку `deleted:<hash>` і зупиняється. Перевірка заглушки виконується лише тоді, коли профілю за uid немає, тож звичайний sync лишається одним читанням.
- Повторний `DELETE /api/me` з тим самим токеном знаходить заглушку, повторює лише `deleteUser` і відповідає `204`.
- Два паралельні виклики дають `204` + `204` (або `204` + `401`, якщо другий прийшов уже після видалення користувача Firebase).
- Відомий залишковий ризик: процес зупинився між комітом і `deleteUser`, і клієнт більше не повторив запит. Тоді користувач Firebase лишається. Профіль уже очищено й до нього не прив'язати, але вхід у Firebase працює, і sync отримує `403 ACCOUNT_DELETED`. Хеш у заглушці не дає відновити uid, тож довершити це автоматично неможливо. У лозі є `account deletion incomplete: Firebase user not removed` з `profileId`. Користувача видаляють вручну в консолі Firebase за адресою, яку назве клієнт.

**Конкурентність.** Створення запису блокує рядок профілю `FOR KEY SHARE` у транзакції календаря, створення заявки — `FOR UPDATE`. Обидва відмовляють видаленому профілю (`403 ACCOUNT_DELETED`). Запис, створений паралельно в іншій вкладці, або комітиться першим (тоді видалення бачить його й повертає `409`), або чекає й отримує відмову. Обидва порядки перевірено тестами з утриманням блокувань.

**Логи:** `account deleted` / `account deletion incomplete…` лише з `requestId`, `profileId` і результатом кроку БД (`deleted`, `already_deleted`, `no_profile`). Без uid, e-mail та імен.

### Строк зберігання

Через **731 день** (не менше 2 календарних років) після `deletedAt` персональні дані з історії знеособлюються:

| Таблиця | Поля → `null` | Що лишається |
|---|---|---|
| `Booking` (записи клієнта) | `clientName`, `clientEmail`, `clientPhoneE164`, `cancellationReason` (вільний текст адміністратора, може описувати клієнта) | дата, послуга, ціна, статус, хто й коли скасував, `BookingTimeChange` |
| `GiftCardRequest` (його заявки) | `clientName`, `clientEmail`, `clientPhone`, `description` (вільний текст, може містити імена й телефони) | сума, канал зв'язку, статус, `GiftCardRequestStatusChange` |
| `OutboxEvent.payload` подій цих записів і заявок | `client.name`, `client.email`, `client.phone`; `cancellation.reason` (події записів); `description` (подія заявки). Значення стають JSON `null`, ключі лишаються | `id`, `type`, `schemaVersion`, `aggregateId`, `occurredAt`, `position`, `bookingId`/`requestId`, `client.profileId`, `actor`, дати, послуга, ціна, сума, статус |
| `NotificationDelivery` (листи **клієнту** про ці записи) | `recipientEmail` (колонка вже nullable: так позначали лист без адреси, тож знеособлене значення не потрібне) | статус, спроби, коди результату, `providerMessageId`, дати. Листи студії (`recipientRole = studio`, адреса студії) не змінюються |

Профіль уже очищено під час видалення. Події й листи знаходяться через `aggregateId` записів і заявок клієнта, а не через знімок, який очищується.

**Листи, що ще надсилаються, не чіпаються.** Подія, у якої є доставка `pending` чи `in_progress`, і такі доставки лишаються до наступного запуску: обробник читає payload під час надсилання, а контракт події заявки вимагає контактів. Зі строком 731 день цього не буває (повтори закінчуються за години). Очищена подія запису й надалі проходить контракт обробника (`client.*` там nullable); очищена подія заявки — ні, але її вже ніхто не читає.

**Інші місця з контактами клієнта (перевірено):**
- `UserProfile` — очищується одразу під час видалення;
- `MarketingSubscription` (e-mail і доказ згоди) — **не змінюється** ні видаленням, ні purge: це окрема згода з власним життєвим циклом (відписка за посиланням або в кабінеті до видалення);
- legacy `User` — не пов'язана з профілями, код її не пише; рішення про видалення таблиці — розділ 13;
- `ScheduleBlock.title` / `note` — вільний текст адміністратора, не пов'язаний із клієнтом: автоматично не очищується;
- `NotificationEvent.reasonCode`, `NotificationDelivery.lastErrorCode` / `resultCode` — лише коди;
- логів у БД немає; логи застосунку (CloudWatch) не містять контактів (лише id і коди);
- поза БД: Brevo зберігає надіслані листи й журнали за правилами акаунта; користувача Firebase видаляє `DELETE /api/me`.

`purgeExpiredDeletedProfiles(prisma, now, { retentionDays?, dryRun? })`:
- ідемпотентна: пише лише рядки, де ще є що очищати, тож повторний чи паралельний запуск нічого не ламає й повертає `0`;
- не чіпає невидалених профілів і профілів, видалених пізніше за `cutoff`;
- `dryRun` рахує, що буде змінено, нічого не змінюючи;
- усе в одній транзакції;
- повертає `{ cutoff, expiredProfiles, bookings, giftCardRequests, outboxEvents, notificationDeliveries }`.

**Команда** (той самий образ API, роль `booking_app`, як `assign-role`):
```sh
# Також стирає імена й e-mail виданих подарункових карт через 12 місяців після validUntil (docs/gift-card-requests.md).
node dist/admin/purge-deleted-profiles.js           # сухий прогін: лише лічильники
node dist/admin/purge-deleted-profiles.js --apply   # очищення
```
- Параметр — `DELETED_ACCOUNT_RETENTION_DAYS`: ціле число 1–3650, за замовчуванням `731`.
- Коди виходу: `0` — виконано або сухий прогін, `1` — помилка конфігурації чи БД.
- Лог містить лише лічильники й `cutoff`: `retention purge started` → `database connected` → `retention purge done` / `dry run: nothing changed (add --apply)` / `retention purge failed` (`stage`, `cause`).

### Запуск: вручну раз на тиждень або раз на місяць

Автоматичного розкладу **немає** і в цьому релізі не налаштовується (налаштуємо пізніше, ймовірно на іншому хостингу). Власник запускає команду вручну **раз на тиждень або раз на місяць**, як `assign-role` (розділ 9):

```sh
aws ecs run-task --cluster massage-staging \
  --task-definition "$(aws ecs describe-services --cluster massage-staging --services booking-api --query 'services[0].taskDefinition' --output text)" \
  --launch-type FARGATE \
  --network-configuration "awsvpcConfiguration={subnets=[<public subnet>],securityGroups=[<sg massage-staging-api>],assignPublicIp=ENABLED}" \
  --overrides '{"containerOverrides":[{"name":"booking-api","command":["node","dist/admin/purge-deleted-profiles.js"]}]}'
```

1. Сухий прогін (як вище): у лозі задачі (`/ecs/massage-staging/booking-api`) — `dry run: nothing changed (add --apply)` з лічильниками.
2. Якщо лічильники очікувані — та сама команда з `"command":["node","dist/admin/purge-deleted-profiles.js","--apply"]`; у лозі `retention purge done`.

Рідший запуск нічого не втрачає: критерій — `deletedAt ≤ now − строк`, тож наступний запуск очистить усе прострочене (запізнення — до тижня чи місяця понад строк). Задача використовує ті самі секрети, що й API (`DATABASE_URL` з SSM); Firebase і Brevo не викликає. Фонового механізму немає: кожен запуск — одне з'єднання з БД і кілька запитів в одній транзакції; Neon прокидається лише на час ручного запуску.

Для майбутнього автоматичного запуску (будь-який хостинг) потрібні: щоденний або щотижневий виклик цієї команди з `--apply`, без власних повторів (наступний запуск надолужить), опис за правилом [AGENTS.md](../AGENTS.md) у тому PR.

