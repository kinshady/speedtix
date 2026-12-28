# SpeedTix M-Pesa setup

## Important: sandbox is not live money

- `MPESA_ENV=sandbox` uses Safaricom's sandbox host and sandbox credentials. It is for integration testing only.
- `MPESA_ENV=production` uses the live Daraja host. It requires a Safaricom-approved production app, production shortcode/Till, production passkey and credentials. Do not use the sandbox shortcode `174379` in production.
- `PAYMENTS_MODE=live` enables provider requests. It does not turn sandbox credentials into production credentials.

## 1. Prepare the environment file

1. Copy `.env.example` to `.env`.
2. Keep `.env` private and do not upload it to GitHub or send it in screenshots.
3. Set your MySQL values and a long random `SESSION_SECRET`.
4. For sandbox testing, use `PAYMENTS_MODE=live`, `MPESA_ENV=sandbox`, the sandbox consumer key/secret/passkey, and sandbox shortcode `174379`.
5. For production, use `PAYMENTS_MODE=live`, `MPESA_ENV=production`, and the production values supplied/approved for your Daraja shortcode.

## 2. Configure the public callback

The callback must be reachable by Safaricom over HTTPS. `localhost` is not reachable from Safaricom.

Set:

```env
MPESA_CALLBACK_URL=https://YOUR-PUBLIC-HOST/api/payments/mpesa/callback
MPESA_CALLBACK_TOKEN=replace-with-a-long-random-secret
```

For local sandbox development, a tunnel such as ngrok can provide the public HTTPS host. Keep the tunnel process running. If its URL changes, update both `BASE_URL` and `MPESA_CALLBACK_URL`, then restart Node.

For production, use your permanent HTTPS domain and ensure the reverse proxy forwards `/api/payments/mpesa/callback` to the Node server. Do not use a temporary ngrok URL for a production deployment.

## 3. Configure PayBill or Till

Default is PayBill:

```env
MPESA_TRANSACTION_TYPE=CustomerPayBillOnline
MPESA_PARTY_B=YOUR_PAYBILL_SHORTCODE
```

If Safaricom supplied a Till configuration, use the transaction type and PartyB required for that Till, commonly `CustomerBuyGoodsOnline` and the Till number. Confirm the exact values with your Daraja app/account configuration; do not guess them.

## 4. Start and test

```powershell
npm install
npm start
```

The server prints the payment mode and selected Daraja environment, but never prints credentials. Make a fresh reservation, enter the buyer details, accept the terms, select M-Pesa, enter the registered test/live phone number and press Pay.

Expected server log sequence:

- `Checkout pay endpoint reached`
- `M-Pesa payment requested`
- `Requesting Daraja access token`
- `Daraja access token obtained`
- `Sending STK Push`
- `STK Push response`

If the sequence stops, the next error log identifies the failing step. An STK API response with `ResponseCode` equal to `0` means Daraja accepted the prompt request; it does not mean payment is complete. The app polls Daraja and issues tickets only after the transaction is verified as successful.

## 5. Safety notes

- Never share `MPESA_CONSUMER_SECRET`, `MPESA_PASSKEY`, `PAYSTACK_SECRET_KEY`, `SESSION_SECRET`, or your database password.
- Do not mark payments successful from browser JavaScript or from the callback payload alone.
- Keep `PAYMENTS_MODE=simulation` until your provider configuration is complete. Simulation is not a real payment.
- Test sandbox first. Only switch to production after Safaricom has enabled your live Daraja app and supplied the production credentials.
