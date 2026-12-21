# IMARA monthly billing and SMS
This update keeps the existing React interface and adds a private admin login, property-specific payment instructions, tenant imports, monthly invoices, water charges, manually verified payments and SMS statement previews/history. No payment gateway or money movement is implemented.

## Deployment (Node backend + Vercel frontend)
1. Back up existing data. Older server/data/demo.json is a demonstration ledger and is not automatically migrated; the new private workspace uses a separate file.
2. Use Node 24. Set backend ADMIN_PASSWORD to a unique 16+ character secret, DATA_FILE to a private persistent disk path, ALLOWED_ORIGINS to the frontend origin, and SMS_MODE=preview. Start command: npm --prefix server start after npm --prefix server install. On a persistent VM/service, the scheduler uses one process; do not run it on an ephemeral Vercel function or multiple replicas. Encrypt and back up the persistent volume.
3. Vercel frontend (client root): set VITE_API_URL to the HTTPS Node service URL; npm install and npm run build, output dist. Deploy the backend before the frontend. The backend can also serve the built frontend directly.
4. Log in, select Notifications, and import the private California tenant JSON file (not in the repository). The file is provided privately. Then Generate invoices for the current period. Review water and previous balances carefully; use Invoices for prior month invoices and Payments to record only verified funds. Historical statements show outstanding balances as of current recorded payments, not an immutable as-of historical ledger. Existing demo tenants cannot receive live SMS.
5. Set each property's verified Paybill and account separately. The California demo account template is CAL-{unit}; do not use placeholders for actual payments. Account templates support {unit} and {tenant}. No actual payment provider connection is needed.

## Africa's Talking
Create an application at https://account.africastalking.com/ and obtain its app username and API key in Settings > API Key. Keep the key only in the backend environment. For live SMS, register an approved Kenya sender ID, fund the SMS balance and set AT_USERNAME, AT_API_KEY, AT_SENDER_ID, SMS_MODE=live, SMS_LIVE_ENABLED=true. The frontend never receives the API key. Confirm genuine Paybill and account before sending any live statements. SMS may be billed in multiple segments.
Sandbox: set SMS_MODE=sandbox, AT_API_KEY to a sandbox key, and AT_SANDBOX_TEST_PHONE to a number set up in the simulator. Sandbox sends neutral test content, not tenant statement data.
For delivery status, set a long random AT_DELIVERY_SECRET and register https://YOUR-BACKEND/api/sms/delivery/YOUR-SECRET in SMS delivery report callback settings (verify callback fields and test in sandbox first). API acceptance is not proof of handset delivery. Delivery failures and ambiguous/unknown results require operator review; no automatic repeats for them.
For optional monthly scheduled SMS, set SMS_SCHEDULE_ENABLED=true on the persistent single-instance backend, enable the schedule per property and choose a day 1–28 (default 1). The worker checks from 9 AM Nairobi time, sends only current-month saved invoices, skips demo tenants and already attempted notifications, and catches up after downtime within the current month. Disable the schedule before changing or reviewing billing details.

## Testing
Run node --test server/tests/*.test.js; these unit tests use mocked provider responses and never send actual SMS. Use the sandbox simulator before live activation.
