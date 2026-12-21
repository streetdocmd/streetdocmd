# WhatsApp notifications

Important updates (visits, orders, payments, account, admin alerts) can go to WhatsApp as well as email and push. Reviews stay email and push only. Nobody gets WhatsApp messages until they turn it on in **Notifications**, and replying **STOP** on WhatsApp turns it off.

It is built but switched off. It starts working after the steps below.

## How it works

| Part | Where |
|---|---|
| Channel, opt-in, consent log, phone format | `supabase/migrations/082_whatsapp_notifications.sql` |
| Sending (template message via Meta's Cloud API) | `supabase/functions/send-notification` |
| Delivery receipts, STOP and START replies | `supabase/functions/whatsapp-webhook` |
| On/off switch and per-category toggles | `NotificationsCenter.tsx` in patient-web, provider-web and admin |

`notify()` adds `whatsapp` to the channels of important categories. `send-notification` sends it only when all of these are true: the user turned WhatsApp on, they haven't switched that category off, their phone number is valid, the secrets are set, and `notification_config.whatsapp_enabled` is `'true'`. The result is stored in `notifications.whatsapp_status`:

| Status | Meaning |
|---|---|
| `accepted` | Meta accepted the message |
| `sent`, `delivered`, `read` | Updated by the webhook as Meta reports progress |
| `failed_<code>` | Meta's error code |
| `not_opted_in` | The user hasn't turned WhatsApp on |
| `off` | The user switched this category off |
| `no_phone` | No valid phone number |
| `not_configured` | Secrets missing or `whatsapp_enabled` is off |

## Setting it up

1. **Meta Business verification** for StreetdocMD in Meta Business Suite (Settings → Business info → Security Center).
2. **WhatsApp Business Account and number** in Meta's developer app (add the WhatsApp product). Note the **Phone number ID**.
3. **Permanent access token**: create a System User in Business Settings, give it the WhatsApp account and the app, and generate a token with `whatsapp_business_messaging` and `whatsapp_business_management`.
4. **Template** in WhatsApp Manager → Message templates:
   - **Name:** `streetdocmd_update`
   - **Category:** Utility
   - **Language:** English (`en`)
   - **Body:**
     ```
     StreetdocMD update: {{1}}

     {{2}}

     View it here: {{3}}

     Reply STOP to turn off WhatsApp updates.
     ```
   - **Sample values:**
     - `{{1}}` Your provider is on the way
     - `{{2}}` Dr Ada is heading to your address and should arrive in about 20 minutes.
     - `{{3}}` https://app.streetdocmd.com/dashboard/visits
5. **Secrets** (Supabase dashboard → Edge Functions → Secrets, or `supabase secrets set`):
   - `WHATSAPP_TOKEN`: the system user token
   - `WHATSAPP_PHONE_NUMBER_ID`
   - `WHATSAPP_APP_SECRET`: Meta app → Settings → Basic
   - `WHATSAPP_VERIFY_TOKEN`: any long random string you choose
   - Optional:
     - `WHATSAPP_TEMPLATE` (default `streetdocmd_update`)
     - `WHATSAPP_TEMPLATE_LANG` (default `en`)
     - `WHATSAPP_API_VERSION` (default `v23.0`)
     - `WHATSAPP_AUTO_REPLY=off` if staff also answer this number in the WhatsApp Business app
6. **Deploy:**
   ```
   supabase db push
   supabase functions deploy send-notification --no-verify-jwt
   supabase functions deploy whatsapp-webhook --no-verify-jwt
   ```
7. **Webhook**: in the Meta app → WhatsApp → Configuration, set:
   - Callback URL: `https://jumxltlpxdsksywuthfh.supabase.co/functions/v1/whatsapp-webhook`
   - Verify token: the same `WHATSAPP_VERIFY_TOKEN`
   - Subscribe to **messages**.
8. **Switch it on** once the template shows *Approved*:
   ```sql
   UPDATE notification_config SET value = 'true' WHERE key = 'whatsapp_enabled';
   ```
   The WhatsApp card now appears in everyone's Notifications settings. Setting it back to `'false'` stops all sending at once.

## Testing

Turn WhatsApp on from your own account's Notifications page, then trigger something, for example cancel a test booking. Check `notifications.whatsapp_status` for that row. Message the number with STOP and START to check opt-out.

While the Meta app is in development mode, it can only message numbers added as test recipients in the app's WhatsApp → API Setup page.
