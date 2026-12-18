# Ladies Collections

Billing, stock, customers, tailoring and the online store for the boutique.

## Integrated Online Store

The customer website in `storefront/`, Fastify API in `commerce/` and Billing admin are built from this repository. See the [setup, database verification and cutover checklist](UNIFIED_COMMERCE_COMPLETION_REPORT.md). After installing dependencies in all three directories, use `npm run demo:store` for the integrated synthetic preview. Open the [store](http://127.0.0.1:3100/) or [sign in to Billing](http://127.0.0.1:3100/admin-login) and select **Online Store**.

## Development

```sh
bun install
bun run dev
```

Use `bun run build` and `bun start` for standalone Billing. The integrated build command is `npm run build:store`.

## AI Trial Room

Open `/trial-room` from the storefront. The sample comparison and downloadable
QR code work without an AI account. Print a QR code generated from the deployed
storefront so shoppers can open it on their phones.

Set the server-side environment variable `FASHN_API_KEY` to enable personal
try-ons, then restart the server. With Bun you can set it in the local `.env`;
on Railway, add it as a service variable. The integration uses FASHN Virtual
Try-On v1.6 with catalog images. Uploads require consent, stay out of app
storage, and use the provider's base64 image flow. FASHN makes the generated
image available through its API for up to 60 minutes.

The endpoint accepts only the supported storefront garments. It caps requests
at three active requests and 24 attempts per hour per server process.
Set provider credit limits as appropriate for a public deployment.

## Storefront accounts

- `/auth` is the customer sign-in and registration page.
- `/admin-login` is reserved for employees and administrators.
- Apply `drizzle/migrations/0014_customer_accounts.sql` to the Supabase database before customer registration is enabled. The signup page checks the migration marker first, and customer accounts are excluded from the first-admin trigger.
