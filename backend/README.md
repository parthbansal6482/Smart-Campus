# Smart Campus — Backend API & Real-time Server

Modular Express.js + TypeScript backend powered by PostgreSQL (Prisma ORM) and Socket.io.

## Health and readiness

- `GET /health` verifies that the API process can reach PostgreSQL.
- `GET /ready` reports deployment readiness for PostgreSQL, SMTP and file storage. It returns `503` when PostgreSQL is unavailable and includes non-secret warnings when email is still using the console fallback or uploads are stored on local disk.

The repository CI workflow runs migrations against a disposable PostgreSQL 16 service before executing the full backend test suite. Local database-backed tests should use the same isolated database pattern rather than a shared development tenant.

## Features

- **Auth & RBAC**: JWT-based authentication with role-based access control (`STUDENT`, `FACULTY`, `STAFF`, `ADMIN`, `RESPONDER`).
- **Smart Classroom Management**: Building & room management, room occupancy, equipment control (AC, projector), and reservation conflict prevention.
- **Emergency Health Assistance**: One-tap emergency dispatch, nearest building geolocation computation, live responder location streaming via WebSockets, retry-safe location pings and bounded offline replay from the mobile app.
- **Smart Cafeteria Ordering**: Menu management, order placement (pickup / dine-in), inventory status, and real-time kitchen notifications.
- **Security & Reliability**: Helmet, CORS, rate limiting, centralized error handling, and Zod validation.

## Environment Variables

Copy `.env.example` to `.env`:

```env
PORT=5000
NODE_ENV=development
CLIENT_URL=http://localhost:5173
DATABASE_URL="postgresql://postgres:postgres@localhost:5432/smart_campus?schema=public"
JWT_SECRET="smart-campus-super-secret-jwt-key-change-in-production"
JWT_EXPIRES_IN="7d"
```

## Setup & Run

```bash
# 1. Install dependencies
npm install

# 2. Push schema to PostgreSQL database
npx prisma db push

# 3. Seed database with initial users and data
npm run db:seed

# 4. Start development server
npm run dev
```

## Seed Credentials

| Role | Email | Password |
|---|---|---|
| Admin | `admin@smartcampus.edu` | `Password@123` |
| Faculty | `faculty@smartcampus.edu` | `Password@123` |
| Student | `student@smartcampus.edu` | `Password@123` |
| Cafeteria Staff | `staff@smartcampus.edu` | `Password@123` |
| Medical Responder | `responder@smartcampus.edu` | `Password@123` |

## API Routes Overview

- **Auth:** `POST /api/v1/auth/register`, `POST /api/v1/auth/login`, `GET /api/v1/auth/me`
- **Account trust:** `POST /api/v1/auth/verify-email`, `POST /api/v1/auth/verify-supabase-email`, `POST /api/v1/auth/resend-verification`. New public registrations use Supabase Auth when `SUPABASE_URL` and `SUPABASE_ANON_KEY` are configured; existing admin/seeded accounts remain compatible.

### Supabase Auth email setup

Set `SUPABASE_URL` and `SUPABASE_ANON_KEY` in `.env`, enable the Email provider and Confirm email in Supabase Authentication settings, and add `CLIENT_URL/verify-email` to the Supabase Redirect URLs. Then run `npx prisma migrate deploy`, `npx prisma generate`, and restart the backend. New registrations will receive Supabase's confirmation email; the dashboard callback synchronizes the verified timestamp into the campus `users` table.
- **Analytics:** `GET /api/v1/analytics/overview?days=14` (admin only)
- **Notifications:** `GET /api/v1/notifications`, `PATCH /api/v1/notifications/:id/read`, `PATCH /api/v1/notifications/read-all`
- **Users:** `GET /api/v1/users`, `GET /api/v1/users/:id`, `PATCH /api/v1/users/:id/role`
- **Classrooms:** `GET /api/v1/classrooms/buildings`, `GET /api/v1/classrooms/rooms`, `GET /api/v1/classrooms/rooms/available`, `GET/POST/PATCH/DELETE /api/v1/classrooms/schedules`, `POST /api/v1/classrooms/bookings`, `PATCH /api/v1/classrooms/rooms/:id/facilities`
- **Emergency:** `POST /api/v1/emergency/trigger`, `GET /api/v1/emergency/active`, `PATCH /api/v1/emergency/:id/status`
- **Pharmacy:** `POST /api/v1/medical-help/medicine-orders`, `PATCH /api/v1/medical-help/medicine-orders/:id/prescription`, `PATCH /api/v1/medical-help/medicine-orders/:id/status`
- **Cafeteria:** `GET /api/v1/cafeteria/menu`, `POST /api/v1/cafeteria/orders`, `PATCH /api/v1/cafeteria/orders/:id/status`
- **Pickup security:** `POST /api/v1/cafeteria/orders/:id/collect` verifies the customer’s order token before marking a ready order collected.

Emergency location updates accept an optional client-generated `clientId`. The mobile app queues up to 120 fixes in AsyncStorage when connectivity is unavailable, replays them in order, and safely retries the same fix without creating duplicate trail points. Deploy the accompanying Prisma migration before enabling this build:

```bash
npm run db:migrate:deploy
```

New public signups receive a single-use email verification link that expires after 24 hours. Verification is additive for existing accounts, so historical seeded users remain able to sign in while their account record is gradually verified.
