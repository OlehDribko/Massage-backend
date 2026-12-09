# Пробний запуск на Koyeb Free (етап 1)

**Мета:** перевірити, що поточний застосунок без змін коду працює на Koyeb Free з окремою тестовою БД Neon: старт, health, каталог, засинання й пробудження браузерним запитом, одне бронювання, лист клієнту й лист студії через 30 хв.

**Межі:**
- образ staging `2f87a512e58e60781a089af196ee6e1b83776edb` без змін;
- окремий проєкт Neon (не staging-БД); міграції — лише на ньому;
- листи — лише на тестові адреси (allowlist), маркетинг вимкнено;
- AWS staging працює далі, в AWS нічого не змінюється;
- без Cloudflare Worker, KV і самозапитів для утримання сервера активним.

Контактів власниці й адрес у цьому файлі немає: усі значення — плейсхолдери `<…>`.

## 1. Образ

| | Значення |
|---|---|
| Коміт | `2f87a512e58e60781a089af196ee6e1b83776edb` (`develop`, CI зелений) |
| API в ECR | `massage/booking-api@sha256:1bd246ef8284d4d27f850a029a05534ed783129e5d3d90e669b4f627aaaaf1a8` |
| Міграції в ECR | `massage/booking-migrate@sha256:f2c3595dc5d49bb99b38440c66109e7ad4fb492c56d5e18dee7757b550468189` |
| API в GHCR | `ghcr.io/olehdribko/massage-booking-api:2f87a512e58e60781a089af196ee6e1b83776edb`, той самий digest |

- Workflow [`GHCR copy`](../.github/workflows/ghcr-copy.yml) копіює образ API з ECR у GHCR **без перебудови**: `skopeo copy --preserve-digests`, після копіювання перевіряє digest і платформу `linux/amd64`.
  - Запуск лише вручну на `develop`.
  - ECR читається роллю публікації (вона довіряє лише `develop`).
  - У GHCR пише `GITHUB_TOKEN` з `packages: write`, тож довгостроковий токен для публікації не потрібен.
- Образ міграцій у GHCR не копіюється: міграції запускаються локально з ECR (розділ 3).
- **Видимість пакета** ([документація GitHub](https://docs.github.com/en/packages/learn-github-packages/configuring-a-packages-access-control-and-visibility)):
  - новий пакет — **private**;
  - щоб Koyeb міг тягнути приватний образ, потрібен **personal access token (classic)** з `read:packages`, бо інших токенів GHCR не приймає ([container registry](https://docs.github.com/en/packages/working-with-a-github-packages-registry/working-with-the-container-registry));
  - якщо зробити пакет **public**, токен не потрібен: публічні образи тягнуться анонімно й безкоштовно. Але повернути пакет у private вже неможливо.
  - В образі лише код публічного репозиторію і production-залежності: `.env*`, `infra`, тести й `.git` виключено в `.dockerignore`, секрети при збиранні не передаються.
  - **Рішення власниці:** public — без токена, або private — classic PAT `read:packages` зі строком 7 днів, який зберігається лише в registry-секреті Koyeb і відкликається після тесту.

## 2. Тестова БД у Neon (дії власниці)

1. Новий **проєкт** (не гілка staging): назва `massage-koyeb-trial`, регіон **AWS Europe Central 1 (Frankfurt)**, Postgres **17** (як у CI), БД `neondb`. Окремий проєкт має власну квоту 100 CU-год на місяць ([Neon plans](https://neon.com/docs/introduction/plans)).
2. **SQL Editor** від імені власника проєкту. Паролі згенерувати в менеджері паролів, у чат не надсилати. Ролі як у [`10-booking-roles.sh`](../docker/postgres/init/10-booking-roles.sh); роль, створена через SQL, не входить до `neon_superuser`:
   ```sql
   CREATE ROLE booking_migrator LOGIN PASSWORD '<пароль 1>' NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
   CREATE ROLE booking_app LOGIN PASSWORD '<пароль 2>' NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
   REVOKE ALL ON DATABASE neondb FROM PUBLIC;
   GRANT CONNECT ON DATABASE neondb TO booking_migrator, booking_app;
   REVOKE CREATE ON SCHEMA public FROM PUBLIC;
   GRANT USAGE, CREATE ON SCHEMA public TO booking_migrator;
   GRANT USAGE ON SCHEMA public TO booking_app;
   ```
3. **Рядки підключення:**
   - `booking_migrator` — **direct** endpoint (без `-pooler`), бо Prisma migrate використовує advisory lock;
   - `booking_app` — pooled або direct;
   - в обох лишити `sslmode=require`, а `channel_binding=require` **прибрати**: застосунок приймає лише `prefer` або `disable` ([`database-url.ts`](../services/booking/src/shared/database/database-url.ts)).
4. Повідомити в чат лише **ID endpoint** (`ep-…`). Це не секрет; за ним перевіряється, що міграції йдуть у тестову БД.

## 3. Міграції — лише на тестовій БД

Файл `~/massage-trial/migrate.env` з правами `600`, поза репозиторієм; заповнює власниця:
```
MIGRATION_DATABASE_URL=<рядок booking_migrator, direct endpoint>
MIGRATION_DATABASE_SSL_MODE=verify-full
BOOKING_RUNTIME_ROLE=booking_app
```

Запуск: значення не виводяться, хост звіряється з ID endpoint тестового проєкту, інакше відмова.
```sh
TRIAL_ENDPOINT=ep-…            # з чату, крок 2.4
ENV_FILE=~/massage-trial/migrate.env
host="$(sed -nE 's#^MIGRATION_DATABASE_URL=postgres(ql)?://[^@]+@([^/:?]+).*#\2#p' "$ENV_FILE")"
case "$host" in
  "$TRIAL_ENDPOINT".*) ;;                       # direct endpoint тестового проєкту
  *) echo "STOP: не тестова БД або pooler"; exit 1 ;;
esac
REG=<AWS_ACCOUNT_ID>.dkr.ecr.eu-west-3.amazonaws.com
aws ecr get-login-password --region eu-west-3 --profile massage | docker login --username AWS --password-stdin "$REG"
docker run --rm --platform linux/amd64 --env-file "$ENV_FILE" \
  "$REG/massage/booking-migrate@sha256:f2c3595dc5d49bb99b38440c66109e7ad4fb492c56d5e18dee7757b550468189"
```

- **Очікування:** код виходу 0, у лозі — застосовані міграції та видача прав `booking_app`. Каталог (35 послуг) створюється міграціями.
- **Повторний запуск безпечний:** `migrate deploy` нових міграцій не знайде.
- **ECR:** лише читання образу.

## 4. Сервіс Koyeb

| Параметр | Значення |
|---|---|
| App / Service | `massage-trial` / `booking-api`, тип `web` |
| Instance / регіон | **Free** / **Frankfurt** (`fra`) |
| Образ | `ghcr.io/olehdribko/massage-booking-api:2f87a512e58e60781a089af196ee6e1b83776edb`. Якщо пакет private — registry-секрет `ghcr-trial` |
| Порт / маршрут | `3001` HTTP / `/` → `3001` |
| Health check | HTTP `GET /health/live` (без БД) на `3001`; grace 30 с, interval 60 с, restart limit 3, timeout 5 с ([health checks](https://www.koyeb.com/docs/run-and-scale/health-checks)) |
| Масштаб і сон | 1 екземпляр; Free засинає через 1 год без трафіку, змінити не можна ([scale-to-zero](https://www.koyeb.com/docs/run-and-scale/scale-to-zero)) |

**Змінні середовища.** Секрети — лише посиланням `{{ secret.NAME }}`.

| Група | Змінні |
|---|---|
| Загальні | `NODE_ENV=production`, `PORT=3001`, `LOG_LEVEL=info`, `APP_VERSION=2f87a512e58e60781a089af196ee6e1b83776edb`, `SHUTDOWN_TIMEOUT_MS=10000`, `READINESS_TIMEOUT_MS=2000`, `ENABLE_LEGACY_USER_ROUTES=false`, `ENABLE_API_DOCS=false` |
| БД | `DATABASE_URL={{ secret.TRIAL_DATABASE_URL }}`, `DATABASE_SSL_MODE=verify-full`, `DATABASE_POOL_MAX=5` |
| Firebase | `REQUIRE_FIREBASE_AUTH=true`, `FIREBASE_PROJECT_ID=<проєкт staging>`, `FIREBASE_CREDENTIALS=service-account-json`, `FIREBASE_SERVICE_ACCOUNT_JSON={{ secret.TRIAL_FIREBASE_SERVICE_ACCOUNT }}` |
| URL і CORS | `FRONTEND_URL=<https-адреса preview фронтенду>`, `CORS_ALLOWED_ORIGINS=<та сама адреса>`, `CORS_ALLOWED_ORIGIN_PATTERNS=` (порожньо) |
| Листи | `ENABLE_BOOKING_NOTIFICATIONS=true`, `NOTIFICATIONS_ENVIRONMENT=staging`, `NOTIFICATION_STUDIO_EMAIL=<тестова скринька «студії»>`, `NOTIFICATION_RECIPIENT_ALLOWLIST=<тестова скринька «клієнта»>,<тестова скринька «студії»>`, `EMAIL_FROM_NAME=<як на staging>`, `EMAIL_FROM_EMAIL=<підтверджений відправник Brevo>`, `BREVO_API_KEY={{ secret.TRIAL_BREVO_API_KEY }}` |
| Маркетинг | `ENABLE_MARKETING_SUBSCRIPTION=false`, `MARKETING_RECIPIENT_ALLOWLIST=<ті самі дві тестові адреси>` |
| **Не задавати** | `NOTIFICATIONS_ALLOW_ANY_RECIPIENT`, `MIGRATION_DATABASE_URL`, `ACTION_TOKEN_SECRET`, `PUBLIC_API_URL`, `STUDIO_*` |

### Перевірка обох allowlist (за кодом `2f87a51`)

- **Сповіщення** ([`notifications/config.ts`](../services/booking/src/notifications/config.ts)):
  - поза `production` API **не стартує** без `NOTIFICATION_RECIPIENT_ALLOWLIST` або `NOTIFICATIONS_ALLOW_ANY_RECIPIENT`;
  - разом обидві змінні теж не допускаються;
  - листи на адреси поза списком отримують `skipped` (`test_environment`) і не надсилаються.

  Тому `NOTIFICATIONS_ENVIRONMENT=staging` обов'язкове: з `production` список заборонено. Студійна скринька має бути в списку, інакше лист студії буде пропущено.
- **Маркетинг** ([`config/config.ts`](../services/booking/src/config/config.ts), `loadMarketingAllowlist`):
  - **увага: поза production список необов'язковий.** Якщо маркетинг увімкнено без списку, маркетингові листи підуть будь-кому;
  - у пробному запуску маркетинг **вимкнено** (`ENABLE_MARKETING_SUBSCRIPTION=false`): модуль не створюється й листів не надсилає. Поки маркетинг вимкнено, `MARKETING_RECIPIENT_ALLOWLIST` не читається взагалі. Задаємо його тими самими тестовими адресами, щоб випадкове ввімкнення маркетингу не відкрило розсилку всім.
- Інших шляхів надсилання немає: старі маршрути `/api/users` вимкнено, а листи бронювань і сертифікатів ідуть через Notifications з allowlist.
- **Перевірка після старту:** стартовий лог має показати `notificationsEnvironment: "staging"`, `notificationsAllowlistSize: 2`, `notificationsAllowAnyRecipient: false`, `marketingEnabled: false`.

### Секрети Koyeb і як їх вносити

| Секрет Koyeb | Звідки |
|---|---|
| `TRIAL_DATABASE_URL` | Рядок `booking_app` тестового проєкту Neon |
| `TRIAL_FIREBASE_SERVICE_ACCOUNT` | **Новий** ключ сервісного акаунта Firebase staging; видалити після тесту |
| `TRIAL_BREVO_API_KEY` | **Окремий** API-ключ Brevo `koyeb-trial`; відкликати після тесту |
| `ghcr-trial` (лише якщо пакет private) | Classic PAT `read:packages`, строк 7 днів |

- **Як вносити:** власниця вставляє значення з менеджера паролів у Koyeb → Secrets ([secrets](https://www.koyeb.com/docs/reference/secrets)), не через чат.
- **Через CLI:** `koyeb secrets create NAME --value-from-stdin < file`, з файлу з правами `600`, який потім видалити. Значення не потрапляє в аргументи команди й історію shell.
- **Чому нові ключі, а не наявні з SSM:** так AWS не чіпаємо, а після тесту доступ легко відкликати.

## 5. Перший тест: лише три перевірки

**Правило:** протягом тестів 2–3 до сервісу ходимо лише за протоколом. Жодних моніторів, вкладок, що оновлюються, чи запитів до `/health/ready`.

Час фіксуємо в UTC. Окремо записуємо:
- **`accepted`** — лист прийняв Brevo: `acceptedAt` з `GET /api/admin/bookings/:id`;
- **`delivered`** — подія в журналі Brevo (Transactional → Logs);
- **отримання** — власниця бачить лист у скриньці; записати папку (Вхідні або Спам) і час отримання з заголовка.

**Тест 1. Старт, health, каталог**
1. Розгортання в Koyeb. Записати: час старту розгортання, час статусу `Healthy`, рядок стартового логу (`starting booking service`) з перевіркою allowlist.
2. `curl --http1.1 -sS -o /dev/null -w '%{http_code} connect=%{time_connect} ttfb=%{time_starttransfer} total=%{time_total}\n' https://<app>.koyeb.app/health/live` — очікуємо `200` (`/live` версії не повертає).
3. Один раз `GET /health/ready` (будить Neon) → `200` і `version` = `2f87a512…`.
4. `GET /api/services` → `200`, 35 послуг.

**Тест 2. Одне засинання й пробудження браузером**
1. Після тесту 1 — ≥ 65 хв без запитів. Статус сервісу в Koyeb (deployments) має стати сплячим; записати час, коли видно сон.
2. Звичайний браузер, preview фронтенду, сторінка з каталогом. У DevTools → Network записати:
   - протокол (`h2`/`h3`/`http/1.1`);
   - статус і тривалість першого запиту до API;
   - чи завантажились дані **без ручного оновлення сторінки**.
3. Записати з логу Koyeb: час старту процесу та перших запитів.
4. **Якщо браузерний запит не будить сервіс** (Koyeb: HTTP/2 не будить), це блокер. Зберегти помилку й скриншот Network, далі не йти.

**Тест 3. Одне бронювання, лист клієнту, лист студії через 30 хв**
1. **Підготовка, до T0:**
   - тестовий користувач входить через preview (`/api/me/sync`);
   - призначення ролі адміністратора — `node dist/admin/assign-role.js … --apply` з образу API і `DATABASE_URL` тестової БД, локально, з файлу `600`;
   - графік на тестовий день — через адмін-API.
2. **T0:** одне бронювання з тестовим клієнтом. Записати час запиту, час відповіді і `notification` у відповіді.
3. **Лист клієнту:**
   - очікування: `accepted` ≤ 60 с після T0;
   - записати `acceptedAt`, подію `delivered` у Brevo і час отримання.
4. **Лист студії:**
   - до T0+30 — **жодних запитів** до API;
   - о T0+30…T0+35 один раз відкрити `GET /api/admin/bookings/:id`;
   - очікування: `studio.acceptedAt` між T0+30:00 і T0+32:00, і екземпляр не спав до T0+30.
   - записати `delivered` і час отримання.
5. **Засинання після тесту:** перевірити, що сервіс заснув після ≈ T0+35+60 хв. Сон Neon — у журналі compute у консолі Neon.

### Журнал результатів

| # | Крок | Очікування | Факт (UTC) | Тривалість | Результат | Помилки / примітки |
|---|---|---|---|---|---|---|
| 1.1 | Розгортання → Healthy | ≤ 3 хв | | | | |
| 1.2 | `/health/live` | 200 | | | | |
| 1.3 | `/health/ready` | 200, версія 2f87a51 | | | | |
| 1.4 | `/api/services` | 200, 35 | | | | |
| 2.1 | Сон помічено | ≤ 70 хв після останнього запиту | | | | |
| 2.2 | Пробудження браузером | дані без оновлення; ≤ 20 с | | | | протокол: |
| 3.1 | Бронювання | 201 ≤ 2 с (у «теплому» стані) | | | | |
| 3.2 | Клієнт: accepted / delivered / отримано | ≤ 60 с / є / є | | | | папка: |
| 3.3 | Студія: accepted / delivered / отримано | T0+30…32 хв / є / є | | | | папка: |
| 3.4 | Сон після тесту; сон Neon | є / є | | | | |

**Критерії успіху етапу 1:**
- усі рядки виконано без помилок 5xx;
- браузерний запит будить сервіс;
- обидва листи `accepted` у строк і фактично отримані;
- жодного листа поза allowlist;
- у простої сервіс і Neon сплять.

## 6. Після тесту

- Koyeb: зупинити (pause) або видалити сервіс.
- Відкликати ключ Brevo `koyeb-trial`, ключ Firebase і PAT (якщо був).
- Видалити секрети в Koyeb.
- Тестовий проєкт Neon лишити до рішення про етап 2 або видалити.
- Локальні файли `~/massage-trial/*.env` видалити.
