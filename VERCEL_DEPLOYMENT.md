# Deploying SpeedTix on Vercel

## What changed
- Added `api/index.js` as the Vercel serverless entry point.
- Added `vercel.json` to send requests through the existing Express app and include its public files.
- Changed `server.js` to export the Express app. `app.listen()`, database migrations, default-password initialization and the background interval now run only when started locally with `npm start`.
- Added optional TLS support for managed MySQL services. Set `DB_SSL=true` for TiDB Cloud.
- Added `/api/health` to check whether the deployed app can reach its database.

## Before deploying
1. Create the managed MySQL-compatible database and import/migrate the SpeedTix schema.
2. Run migrations once from a trusted computer using the production database environment variables: `npm run migrate`.
3. In Vercel, open Project Settings -> Environment Variables and add the required variables from `.env.example`.
4. Set `DB_HOST`, `DB_PORT`, `DB_USER`, `DB_PASSWORD`, `DB_NAME`, and `DB_SSL=true` if the provider requires TLS.
5. Set a long random `SESSION_SECRET`, `BASE_URL` to the deployed HTTPS URL, and the payment/email variables that the app needs.
6. Redeploy after saving environment variables.
7. Visit `/api/health`. A successful response should include `"database":"connected"`.

## Important limitations to address before production
- Express's default MemoryStore is not suitable for production/serverless. Configure a persistent session store (for example Redis) before relying on login sessions in production.
- Event and avatar images are currently written to the local `uploads` folder. Vercel's function filesystem is not persistent; move uploads to object storage before relying on image uploads.
- The `orders.expireStale()` background interval is disabled on Vercel. Configure a scheduled job (Vercel Cron or another scheduler) to call a protected maintenance endpoint before relying on automatic expiry/reminders.
- Do not commit `.env` or place database/payment secrets in frontend variables. Set secrets only as server-side Vercel environment variables.
