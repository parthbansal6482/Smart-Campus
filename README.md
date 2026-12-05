# Smart Campus Management System

A unified smart campus platform connecting students, faculty, cafeteria staff, medical responders, and administrators through **ONE Mobile App**, **ONE Web Dashboard**, and a **Modular Backend**.

## Architecture & Structure

```
smart-campus/
├── backend/            # Express + TypeScript + PostgreSQL (Prisma) + Socket.io
│   └── src/modules/
│       ├── classroom/       # Room booking & HVAC/AV facility automation
│       ├── medical-help/    # Emergency dispatch, medicine store, consultations
│       ├── cafeteria/       # Menu catalog (veg/non-veg), order tokens, kitchen queue
│       ├── auth/            # Shared login/signup, JWT tokens
│       └── users/           # Shared user accounts & role management
│
├── web-dashboard/      # ONE React App for all staff and admin roles
│   └── src/
│       ├── layouts/         # Shared dashboard shell with role-filtered sidebar
│       └── pages/           # Overview (Admin), Classroom, Medical Help, Cafeteria
│
└── mobile-app/         # ONE Expo React Native App (SDK 57) for Students & Faculty
    └── src/
        ├── navigation/      # 5 Bottom Tabs: Home, Classrooms, Medical, Cafeteria, Profile
        └── components/      # Floating Emergency SOS Action Button
```

---

## Role-Based Dashboard Matrix

| Role | Accessible Dashboard Modules |
|---|---|
| **`ADMIN`** | Full access to all modules + Cross-module overview & analytics |
| **`CAFETERIA_STAFF`** | Cafeteria section (Live kitchen queue, Menu catalog, Sales) |
| **`MEDICAL_STAFF`** | Medical Help section (Ambulance dispatches, Pharmacy stock, Orders, Consultations) |
| **`AMBULANCE_RESPONDER`** | Medical Help section (Live emergency dispatches) |
| **`FACULTY`** | Classroom module & emergency dispatch button |
| **`STUDENT`** | Mobile App user |

---

## Quick Start

### 1. Backend Setup
```bash
cd backend
npm install
cp .env.example .env
# Set DATABASE_URL and DIRECT_URL (Supabase or local PostgreSQL)
npx prisma db push
npm run db:seed
npm run dev
# Server runs on http://localhost:5001
```

### 2. Web Dashboard Setup (Staff & Admin)
```bash
cd web-dashboard
npm install
npm run dev
# Dashboard runs on http://localhost:5173
```

### 3. Mobile App Setup (Students & Faculty)
```bash
cd mobile-app
npm install --legacy-peer-deps
npm start
# Runs on Expo SDK 57 (Compatible with Expo Go app)
```

## Run the backend on a homelab

Copy this checkout to the server and run these commands from the repository root. The stack uses Docker Compose v2.24 or newer and runs the backend, PostgreSQL, and a one-time Prisma migration service.

```bash
cp .env.homelab.example .env
openssl rand -hex 32
openssl rand -hex 48
```

Put the generated values in `POSTGRES_PASSWORD` and `JWT_SECRET`, respectively. Set `APP_BASE_URL` to the address the clients will use. Set `CLIENT_URL` to the dashboard URL and `CORS_ORIGINS` to the comma-separated browser origins that should be allowed to connect. If you use a reverse proxy, forward HTTP and WebSocket traffic to port 5001. You can set `BACKEND_PORT=127.0.0.1:5001` when the proxy runs on the same host.

```bash
docker compose up -d --build --wait
docker compose ps
curl http://localhost:5001/health
```

The API runs on port 5001 by default. PostgreSQL and local uploads each have a named volume. The migration service runs before the API starts. The database starts empty, so register an account through the mobile app. To give that first account admin access, open `docker compose exec db psql -U smartcampus -d smartcampus` and run the following statement with the registered email, then sign in again.

```sql
UPDATE users SET role = 'ADMIN' WHERE email = 'your-registered-email@example.com';
```

Configure SMTP or Supabase Auth in `backend/.env` to deliver verification emails. Room bookings and cafeteria orders require verified accounts. Use `backend/.env.example` as a reference for email and optional S3-compatible storage. Compose supplies the database URLs and server settings. Keep the database password stable after the first boot because PostgreSQL uses it to initialize the volume.

Copy each client's `.env.example` to `.env` in its own folder and point the client to the server. For example, with `APP_BASE_URL=http://homelab.local:5001`:

| Client | REST API | Socket.IO |
| --- | --- | --- |
| Web dashboard | `VITE_API_BASE_URL=http://homelab.local:5001/api/v1` | `VITE_SOCKET_URL=http://homelab.local:5001` |
| Mobile app | `EXPO_PUBLIC_API_URL=http://homelab.local:5001/api/v1` | `EXPO_PUBLIC_SOCKET_URL=http://homelab.local:5001` |

Restart the Vite and Expo development servers after changing these values. Client changes can use the running homelab API. After copying backend changes to the server, rerun `docker compose up -d --build --wait` to deploy them.

For classroom sensors and relay controls, see [ClassElcManage ESP32 setup](firmware/README.md).

## Release checks

Every push and pull request runs `.github/workflows/ci.yml`. The pipeline starts a disposable PostgreSQL 16 service, applies every Prisma migration, seeds deterministic fixtures, runs the backend test suite, builds the backend and web dashboard, and typechecks the mobile app.

- `GET /health` is a liveness/dependency check for the API and database.
- `GET /ready` is a deployment-readiness check. It reports database, SMTP and storage state without exposing credentials; production deployments should configure SMTP and S3-compatible storage before treating warnings as acceptable.

---

## Emergency Location Tracking

Live GPS sharing during an emergency. The web dashboard polls the trail every 10s and shows the latest fix on each active incident. The mobile app continues sharing in the background while an incident is active, including after the SOS screen is closed or the JavaScript runtime is recreated.

- `POST /api/v1/medical-help/emergencies/:id/location` — reporter streams a GPS fix (`latitude`, `longitude`, optional `accuracyM`).
- `GET /api/v1/medical-help/emergencies/:id/location` — reporter or responder reads the trail.
- Each ping is also emitted as `emergency:reporter_location_updated` to the `emergency-<id>` socket room.
- Limits: one ping per second per incident (429 otherwise); the trail is capped at 2000 pings.
- Mobile: `mobile-app/src/services/emergencyTracking.ts`. The app requests foreground and background location permission, uses an Expo native location task when available, and falls back to foreground updates when background permission is declined. The active incident id is persisted locally and cleared only when the incident is cancelled or handled.
- Requires the `emergency_location_pings` migration: `cd backend && npx prisma migrate deploy`.

## Cafeteria

- **Menu** — `GET /api/v1/cafeteria/menu` supports `category`, `isVeg`, `search`, `sort` (`name|price_asc|price_desc|rating|popular|calories`), `maxCalories`, `excludeAllergens=dairy,nuts` and `inStockOnly`. Items carry photos, nutrition facts, ingredients and allergens.
- **Stock** — optional per dish (`stock`). Orders claim portions atomically, selling the last one marks the dish unavailable, and cancelling gives them back. Leave blank to not track.
- **Orders** — status only moves forward (`PLACED → ACCEPTED → PREPARING → READY → COLLECTED`; steps may be skipped) and can be cancelled until collected. Pickup times must be within the next 24h. If kitchen hours are set (Settings page, or `CAFETERIA_OPENS_AT` / `CAFETERIA_CLOSES_AT` as the default), orders placed while the kitchen is closed, and pickup times outside the hours, are refused.
- **Order history** — `GET /cafeteria/orders` supports `status`, `search` (order number, or customer name for staff), `from`/`to` and `page`/`limit`. `GET /cafeteria/orders/:id/reorder` returns a past order's lines with today's price and availability; the mobile app uses it for "Order again".
- **Reviews** — `GET /cafeteria/menu/:id/reviews` (public), `GET|PUT|DELETE /cafeteria/menu/:id/reviews/mine`. Only customers who collected an order containing the dish can review it; a dish's `rating`/`reviewCount` are recomputed on every change.
- **Moderation & restore** — staff can delete any review (`DELETE /cafeteria/menu/:id/reviews/:reviewId`), remove a dish, list removed dishes (`GET /cafeteria/menu?includeArchived=true`, staff only) and restore them (`PATCH` with `isArchived: false`). The web Menu tab has Reviews, Remove and Restore buttons.
- **Insights** — `GET /cafeteria/stats` (staff/admin): today's orders and revenue, average time to collect, 7-day trend, top sellers and low-stock dishes. Shown on the dashboard's Live orders tab.
- **Live updates** — see [Live data sync](#live-data-sync). Menu, stock, ratings and orders refresh on every client without a reload.
- Requires the `menu_stock_and_reviews` migration: `cd backend && npx prisma migrate deploy`.

### Sample data

`cd backend && npm run db:seed` wipes the database and loads, among everything else: about 30 dishes (INR prices, photos, nutrition, allergens, a few sold-out, low-stock and archived), 4 extra students (`student2`–`student5@smartcampus.edu`), 23 orders across the last two weeks in every status (today's are in flight so the kitchen queue has work), and reviews. `student@smartcampus.edu` has the richest order history.

## Live data sync

Every change to shared data is announced over the socket so web and mobile stay in step without a reload.

- **Server:** after a write, services call `publishChange(resource, audience, action, ids)` (`backend/src/sockets/liveSync.ts`), which emits one `data:changed` event: `{ resource, action, ids }`. It is only a hint (no record data). Resources: `menu`, `reviews`, `rooms`, `buildings`, `schedules`, `bookings`, `emergencies`, `medicines`, `medicineOrders`, `consultations`, `users`, `notifications`. Cafeteria orders keep their own `order:*` events.
- **Audience:** public data (menu, rooms, medicines…) goes to everyone signed in. Private data goes only to the owner (`user-<id>` room) and the roles allowed to read it (`role-<ROLE>` rooms), e.g. bookings → owner + admin + faculty, users → admins + that user, emergencies → reporter + medical roles.
- **Clients:** `web-dashboard/src/services/socket.ts` and `mobile-app/src/services/socket.ts` map each resource to the screens that show it, which then refetch through the normal REST endpoints (so permissions are re-checked). Both also refetch everything when the socket reconnects, and keep a slow poll only as a safety net.
- **Adding a new live resource:** call `publishChange` after the write, add the resource to `SyncResource`, map it in both `socket.ts` files, and subscribe the screen.
- Covered by `tests/live-sync.test.ts` (real socket server and clients) and `tests/unit/liveSync.test.ts`.

## Settings

Campus-wide values live in the database (`campus_settings`), not in code: security hotline, medical-centre phone and location, cafeteria opening hours, the SOS building-match radius and how many days ahead rooms can be booked. `GET /api/v1/settings` is readable by everyone signed in; `PUT /api/v1/settings` changes any subset, and each key can only be changed by the roles that own it (e.g. cafeteria staff edit the hours, admins edit all). Changes are audited and pushed live to every client. Defaults come from the environment where one exists. Edit them on the web dashboard's **Settings** page.

## Roles and sessions

An access token only says *who* someone is. Their **role and active status are re-read from the database** (cached for 15 s) on every API request and every socket handshake, so promoting, demoting or deactivating someone applies to their very next request. When an admin changes a role or deactivates an account, that user's live sockets are dropped and the clients reconnect straight into the rooms for the new role; a deactivated account is refused and signed out.

## Mobile app screens

Besides the tabs: **Notifications** (inbox with unread badge on Home, tap to open the related screen), **Room bookings** (upcoming/past, cancel), **Pharmacy & requests** (pharmacy orders with cancel while still received, nurse requests) and **Food orders** (history, reorder, rate dishes). All of them update live.

## Seed Accounts (`Password@123`)

On a private homelab test instance, load the six accounts below from the repository root:

```bash
docker compose build migrate
docker compose run --rm migrate sh -c 'npm run db:migrate:deploy && ./node_modules/.bin/tsx prisma/seed-demo-accounts.ts'
```

The command inserts missing demo accounts and preserves existing users, passwords, and data. The full `db:seed` command resets existing data and loads sample fixtures as well.

| Role | Email | Password |
|---|---|---|
| Admin | `admin@smartcampus.edu` | `Password@123` |
| Faculty | `faculty@smartcampus.edu` | `Password@123` |
| Student | `student@smartcampus.edu` | `Password@123` |
| Cafeteria Staff | `cafeteria@smartcampus.edu` | `Password@123` |
| Medical Staff | `medical@smartcampus.edu` | `Password@123` |
| Ambulance Responder | `responder@smartcampus.edu` | `Password@123` |
