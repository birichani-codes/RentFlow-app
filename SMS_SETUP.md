# IMARA monthly billing and SMS
This update keeps the existing React interface and adds a private admin login, property-specific payment instructions, tenant imports, monthly invoices, water charges, manually verified payments and SMS statement previews/history. No payment gateway or money movement is implemented.

## Deployment (Node backend + Vercel frontend)
1. Back up existing data. Older server/data/demo.json is a demonstration ledger and is not automatically migrated; the new private workspace uses a separate file.
2. Use Node 24. Set backend ADMIN_PASSWORD to a unique 16+ character secret, DATA_FILE to a private persistent disk path, ALLOWED_ORIGINS to the frontend origin, and SMS_MODE=preview. Start command: npm --prefix server start after npm --prefix server install. On a persistent VM/service, the scheduler uses one process; do not run it on an ephemeral Vercel function or multiple replicas. Encrypt and back up the persistent volume.
3. Vercel frontend (client root): set VITE_API_URL to the HTTPS Node service URL; npm install and npm run build, output dist. Deploy the backend before the frontend. The backend can also serve the built frontend directly.
4. Log in, select Notifications, and import the private California tenant JSON file (not in the repository). The file is provided privately. Then Generate invoices for the current period. Review water and previous balances carefully; use Invoices for prior month invoices and Payments to record only verified funds. Historical statements show outstanding balances as of current recorded payments, not an immutable as-of historical ledger. Existing demo tenants cannot receive live SMS.
5. Set each property's verified Paybill and account separately. The California demo account template is CAL-{unit}; do not use placeholders for actual payments. Account templates support {unit} and {tenant}. No actual payment provider connection is needed.

## HashSMS (alternative provider)
1. Create a HashBack account at https://www.hashback.co.ke/hashsms. Open Settings and generate an API key. Confirm shared-sender use for rent notifications and the applicable rates/minimum top-up; fund the SMS wallet with a small amount (e.g. KSh 100 if accepted).
2. In the Render **backend** environment set `SMS_PROVIDER=hashsms`, `SMS_MODE=test`, `HASHSMS_API_KEY` to the key, `HASHSMS_TEST_PHONE` to your own Kenyan number, `SMS_LIVE_ENABLED=true`, and `SMS_SCHEDULE_ENABLED=false`. Leave `HASHSMS_SENDER_ID` blank for the default sender; new accounts use the shared sender unless they have registered their own. Never commit credentials or enter the API key in Vercel's frontend environment.
3. Redeploy the backend and frontend. Sign in and open Notifications. Confirm **HashSMS · Ready** and the masked test phone; press Send test SMS and confirm. It costs real SMS credit, is neutral, sends to the environment-configured phone only, and does not use tenant balances. Tenant sends and scheduling are disabled in test mode.
4. Inspect notification history and use Check delivery. The provider's accepted/queued status is not handset delivery. Confirm the actual phone received it. Cost and segment count are taken from the provider response; missing or unexpected responses require review, not blind retry.
5. Verify genuine property payment details, generate and review current-month invoices, arrears and water, and confirm tenant phone numbers. Then set `SMS_MODE=live` (keep `SMS_PROVIDER=hashsms` and `SMS_LIVE_ENABLED=true`) on Render. Keep schedules disabled until manual live deliveries are verified. Live sends are blocked for demo tenants, unverified payment instructions, invalid numbers or unsaved invoices.
6. To switch back to Africa's Talking, set `SMS_PROVIDER=africastalking` with the applicable mode/credentials. No automatic failover or automatic retries occur: a live attempt for a tenant/month is protected against duplicate sends across providers. Only a definitive pre-send failure permits an explicitly confirmed manual retry.

API reference: https://www.hashback.co.ke/docs/sms. HashSMS credentials are currently shared at the backend level; each property retains its own payment instructions. Separate provider wallets/sub-accounts per property are not configured by this update.

## Africa's Talking
Set SMS_PROVIDER=africastalking (also the default if omitted). Create an application at https://account.africastalking.com/ and obtain its app username and API key in Settings > API Key. Keep the key only in the backend environment. For live SMS, register an approved Kenya sender ID, fund the SMS balance and set AT_USERNAME, AT_API_KEY, AT_SENDER_ID, SMS_MODE=live, SMS_LIVE_ENABLED=true. The frontend never receives the API key. Confirm genuine Paybill and account before sending any live statements. SMS may be billed in multiple segments.
Sandbox: set SMS_MODE=sandbox, AT_API_KEY to a sandbox key, and AT_SANDBOX_TEST_PHONE to a number set up in the simulator. Sandbox sends neutral test content, not tenant statement data.
For delivery status, set a long random AT_DELIVERY_SECRET and register https://YOUR-BACKEND/api/sms/delivery/YOUR-SECRET in SMS delivery report callback settings (verify callback fields and test in sandbox first). API acceptance is not proof of handset delivery. Delivery failures and ambiguous/unknown results require operator review; no automatic repeats for them.
For optional monthly scheduled SMS, set SMS_SCHEDULE_ENABLED=true on the persistent single-instance backend, enable the schedule per property and choose a day 1–28 (default 1). The worker checks from 9 AM Nairobi time, sends only current-month saved invoices, skips demo tenants and already attempted notifications, and catches up after downtime within the current month. Disable the schedule before changing or reviewing billing details.

## Automatic invoices (Neon multi-user mode)

Open **Invoices → Automatic monthly invoices**, select the property, and enable it. The first eligible period is the next Nairobi calendar month, then every month on the 1st (due on the 5th). Water defaults to zero and unpaid earlier invoices remain outstanding; arrears are calculated separately in statements, not charged twice. The row-locked worker uses current tenant rent, excludes test tenants, leaves existing invoices untouched, and records the last run and count in the property and audit log. Pausing stops future generation; re-enabling begins in the next month. New tenancies added after the monthly run can be billed manually. No past months are backfilled automatically.

Generation is entirely separate from live SMS and does not call the SMS provider. The worker runs at backend startup and every five minutes while it is awake. The monthly GitHub Actions wake-up job checks the production health endpoint at 09:17 Nairobi time on the first three days of the month. Free Render instances can sleep or miss a scheduled wake-up; any later startup catches up the current month. For guaranteed continuous scheduling, use an always-on backend or managed scheduler. Do not activate automatic SMS unless separately approved.

## Testing
Run node --test server/tests/*.test.js; these unit tests use mocked provider responses and never send actual SMS. Use the Africa’s Talking simulator or the HashSMS test-only mode before live tenant activation.

## SMS monitoring and delivery reports

- **System administrator → SMS monitoring:** platform-wide real/test notification history, workspace and month filters, carrier delivery results, known charges and the shared HashSMS wallet. Wallet balance, units and rate are fetched from the read-only provider endpoint; unavailable values remain unavailable.
- **Landlord workspace → SMS monitoring:** only that landlord's own notification history and recorded costs. Admin test messages and the shared wallet are excluded. Tenants continue to see only their own live rental notification statuses.
- **Check delivery / Check visible pending:** read existing HashSMS delivery references (up to 10 visible rows in one action) without sending or charging for another SMS. Accepts flat and nested HashSMS status responses. Lookup errors preserve the last known status. Carrier-delivered is not the same as provider-accepted; terminal results never regress.
- Recorded amounts are the original provider-reported charges, not a wallet ledger. Unknown charges are counted separately. Refund indicators appear only when the status response explicitly marks a refund.
- Preview and sandbox activity can be viewed with the message-type filter but does not count toward real delivery statistics.

No database migration or production environment change is required. Existing SMS settings and verified-payment and duplicate-send safeguards are unchanged. Keep test mode until a real handset receives the neutral test and payment details have been confirmed.

### Development verification

Run `npm --prefix server test`, `npm --prefix client run build`, and `node server/tests/browser-smoke.mjs` after installing Playwright Chromium from the server package. GitHub Actions runs these checks on development pushes and PRs to main with synthetic records and mocked provider calls; it requires no production credentials or SMS credits.
