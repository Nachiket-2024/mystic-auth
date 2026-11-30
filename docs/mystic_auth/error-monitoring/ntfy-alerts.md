# Private security alerts with self-hosted ntfy

The app sends its security alerts (an account cool-down, a policy change, a failed background job, refresh-token reuse) to a small [ntfy](https://ntfy.sh) server that runs next to it in Docker. Your phone subscribes to that server. The alert text never goes through a third-party service.

Pick the part you need. Every step is written out in order.

| You are running | Follow |
|---|---|
| A real server (`prod`) | [Production setup](#production-setup), then [Phone setup](#phone-setup) |
| `local-prod-ngrok`, Cloudflare or Tailscale on your computer | [Local testing](#local-testing) |

---

## How it is wired

```mermaid
flowchart TD
    B[backend and worker] -- "http, token, write-only" --> N[ntfy container]
    N -- "https, login, read-only" --> C[Caddy] --> P[your phone]
```

- `alert_net` is an internal Docker network with no route to the internet. Only the backend, the worker and ntfy are on it, so the app posts alerts without ever leaving the host.
- ntfy denies everything by default. Two accounts exist and nothing else:
  - `mystic-auth-app`: can only write to the alert topic. The backend uses its token.
  - `phone` (name is your choice): can only read the alert topic. Your phone uses its password.
- A leaked phone password cannot post fake alerts. A leaked app token cannot read alerts.
- There is no ntfy web page, no sign-up and no login page (`NTFY_WEB_ROOT=disable`).

---

## Production setup

1. **DNS.** Create an `A` record `ntfy.<your-domain>` pointing at the same host as the app.
2. **Env file** (`env/mystic_auth/.env.prod`). The defaults already point the app at the container; set the public name:

   ```dotenv
   NTFY_BASE_URL=https://ntfy.<your-domain>
   NTFY_PUBLIC_DOMAIN=ntfy.<your-domain>
   ```

   `SECURITY_ALERT_WEBHOOK_URL` stays `http://ntfy:8080/mystic-auth-alerts` and `SECURITY_ALERT_WEBHOOK_FORMAT` stays `ntfy`. The URL may use plain `http` only because `ntfy` is a Docker service name that exists on the private network. Any dotted host must use `https`.
3. **Start the stack.** Caddy gets the certificate for the ntfy name by itself, the same way it does for the app.
4. **Create the accounts.**

   ```bash
   scripts/mystic_auth/ntfy/ntfy-setup.sh docker-compose.prod.yml
   ```

   It creates the two accounts, limits each to the alert topic, sends a test message and prints the phone password (once) and the app token. It is safe to run again: existing accounts are kept.
5. **Give the token to the app.** Copy the printed line into `.env.prod`:

   ```dotenv
   SECURITY_ALERT_WEBHOOK_TOKEN=tk_...
   ```

   Then start the stack again so the backend and worker pick it up.
6. **Set up the phone** (next section).

---

## Phone setup

**Android**

1. Install **ntfy** from F-Droid or the Play Store, and allow notifications.
2. Open the menu, **Settings**, **Manage users**, **Add user**. Enter the server address (`https://ntfy.<your-domain>`, or the temporary address from [Local testing](#local-testing)), the username `phone` and the password the setup script printed.
3. Back on the main screen tap **+**, enter the topic `mystic-auth-alerts`, turn on **Use another server**, enter the same address and subscribe.
4. In Settings turn on **Instant delivery** so Android keeps the connection open, and exclude the app from battery optimisation. Without this Android may delay the messages.
5. If the app suggests **WebSockets**, or offers it under **Connection protocol**, turn it on. It is ntfy's recommended way to keep the instant connection open, and Caddy and Cloudflare Tunnel both carry WebSockets. If messages stop arriving afterwards, switch back to the other option. Send a test after changing it.

**iPhone**

1. Install **ntfy** from the App Store and add the user and subscription as above.
2. iOS has no way to keep a connection open, so a self-hosted server must ask Apple's push service to wake the app. Set this in `.env.prod`:

   ```dotenv
   NTFY_UPSTREAM_BASE_URL=https://ntfy.sh
   ```

   ntfy then tells ntfy.sh only that a new message exists on a topic, using a hash of the topic name. The message text is never sent. Restart the stack after changing it.

**Check it.** Send a new message after subscribing: run the setup script again, which posts "ntfy setup test". To see a real alert, use a test account and enter a wrong password 20 times. A `login_account_cooldown` message arrives.

---

## Local testing

The three local-prod stacks run the same ntfy container. It listens only on `127.0.0.1:8190` of your computer (change it with `NTFY_LOCAL_PORT`). The app can post to it, but a phone cannot reach it until you give it a route. The steps below use `local-prod-ngrok`. For another stack, replace `local-prod-ngrok` in each file and container name with `local-prod-cloudflare` or `local-prod-tailscale`. If you changed `COMPOSE_PROJECT_NAME`, use that value in the container and network names.

Run every command from the repository root, in your own terminal (in Windows PowerShell, type `curl.exe` for `curl`). The setup script prints a password and a token, so don't run it anywhere that records or shares its output.

### 1. Start the stack

```bash
scripts/mystic_auth/docker/local-prod-ngrok/local-prod-ngrok-up.sh up -d --build
```

### 2. Create the ntfy accounts

```bash
scripts/mystic_auth/ntfy/ntfy-setup.sh docker-compose.local-prod-ngrok.yml
```

On Windows PowerShell, use `scripts\mystic_auth\ntfy\ntfy-setup.ps1` with the same argument. Save the `phone` password in your password manager. It is shown only when the account is created.

### 3. Give the token to the app

1. Copy the printed `SECURITY_ALERT_WEBHOOK_TOKEN=tk_...` line into `env/mystic_auth/.env.local-prod-ngrok`, replacing any old value.
2. If `env/app/.env.local-prod-ngrok` also sets that key, change it there too. That file wins.
3. Leave `SECURITY_ALERT_WEBHOOK_URL=http://ntfy:8080/mystic-auth-alerts` and `SECURITY_ALERT_WEBHOOK_FORMAT=ntfy`.
4. Recreate the services so they read the new token:

   ```bash
   scripts/mystic_auth/docker/local-prod-ngrok/local-prod-ngrok-up.sh up -d
   ```

An old token does not survive a new `ntfy_data` volume. If the worker log shows `401 Unauthorized`, repeat steps 2 and 3.

To check delivery without a phone, read the topic on your computer. `curl` asks for the `phone` password:

```bash
curl -u phone "http://localhost:8190/mystic-auth-alerts/json?poll=1"
```

### 4. Give your phone a temporary route to ntfy

Your app's tunnel points at the app, not at ntfy. For a test, start a second, temporary [Cloudflare Quick Tunnel](https://developers.cloudflare.com/tunnel/get-started/quick-tunnels/) that points only at ntfy. It needs no account and no env change, and your app keeps running.

**It makes ntfy reachable from the internet while it runs.** ntfy still requires a login (reading, posting and WebSocket requests without one get `403`). Stop it when the test is done.

```bash
docker build -f docker/mystic_auth/dockerfiles/cloudflared.Dockerfile -t ntfy-test-cloudflared .
docker run -d --name ntfy-phone-tunnel --network mystic-auth-local-prod-ngrok_app_egress_net --entrypoint /cloudflared ntfy-test-cloudflared tunnel --no-autoupdate --url http://ntfy:8080
docker logs ntfy-phone-tunnel
```

`--entrypoint /cloudflared` is needed because the image's own entry point only starts a Named Tunnel with a token. In the logs, find the `https://<random-words>.trycloudflare.com` address. If it is not there yet, wait a few seconds and run `docker logs` again. Then check it from your computer:

```bash
curl https://<random-words>.trycloudflare.com/v1/health
```

It should print `{"healthy":true,...}`. A new address can take a minute to work.

### 5. Set up the phone

Follow [Phone setup](#phone-setup) with the `trycloudflare.com` address as the server. Subscribe **before** you send a test, so you know the message arrived live.

### 6. Send a test alert

Use one of these:

- **Quick check:** run the setup script from step 2 again. It keeps your accounts and posts "ntfy setup test". It also prints the app token again. This checks ntfy and your phone, not the app.
- **Full check through the app:** create an account you can afford to lock out and enter a wrong password 20 times on the login page. Wait if a login limit asks you to. The phone should show `MysticAuth: login_account_cooldown`. After that the account accepts one login attempt every 30 seconds for a while (see [the account cool-down](../security/hardening-abuse-prevention.md)).

### 7. Stop the phone tunnel

```bash
docker rm -f ntfy-phone-tunnel
```

This stops only the ntfy route. In the phone app, delete the temporary subscription and its user. The next Quick Tunnel gets a new address, so you would add them again.

A passing local test shows that the app, the worker, ntfy and your phone work together. It does not check your real server's DNS, certificate or ports, so test again after you deploy.

---

## Check that it works

- On start the backend logs one warning if the URL is empty or a placeholder such as `example.com`. No warning means the URL looks real.
- Wrong login for 20 attempts on a test account produces one alert; see the access rules in the table below if you get `403`.
- A failed delivery is retried five times over about a minute and a half. After that the job stays as `failed` in `procrastinate_jobs` for 30 days: `SELECT id, status, attempts FROM procrastinate_jobs WHERE task_name LIKE '%deliver_security_alert%'`.
- The worker log shows `Security alert delivery failed for <event>` with the reason.

| Request | Result |
|---|---|
| Anyone without a login reads or writes the topic | 403 |
| `phone` reads the topic | 200 |
| `phone` writes to the topic | 403 |
| The app token writes | 200 |
| The app token reads | 403 |
| Any other topic | 403 |

---

## Troubleshooting

| What you see | Cause and fix |
|---|---|
| Worker log shows `401 Unauthorized` | The app's token does not exist on this ntfy. Check `docker exec <project>-ntfy-1 ntfy user list`, then run the setup script and update the token ([step 3](#3-give-the-token-to-the-app)) |
| Phone says unauthorized or forbidden | Wrong server, user, password or topic. Change a lost password with `docker exec -it <project>-ntfy-1 ntfy user change-pass phone` |
| Phone cannot connect | Open `<server address>/v1/health` in the phone browser. For a Quick Tunnel, check that `ntfy-phone-tunnel` still runs and the address has not changed |
| Messages arrive only when the app is opened | Turn on **Instant delivery**, turn off battery optimisation, and try the other connection protocol |
| An old failed alert never arrives | Fixing the token does not resend jobs that already failed. Trigger a new alert |
| A second identical test does not arrive | Identical alerts within one minute are sent once. Wait a minute |

---

## What an alert contains

A title such as `MysticAuth: login_account_cooldown`, high priority, and the event details as plain text: the environment, the time, the request id and the event fields. Some events name the affected account, so the text can include an email address. That is acceptable on your own server, and it is the reason to keep ntfy private rather than use a public topic. Alerts never contain a password or a token.

---

## How delivery behaves

- Alerts are sent by the background worker, so a slow ntfy never delays a login.
- Identical alerts inside one minute are sent once, and at most 10 per event type are sent each minute. The audit log keeps every event.
- ntfy keeps messages for 12 hours (`NTFY_CACHE_DURATION`) so a phone that was offline catches up. The durable record is the audit log.

---

## Certificate expiry warning

Caddy renews the public TLS certificate on its own, so a warning means a renewal is failing (DNS change, rate limit, port 80 blocked). `scripts/mystic_auth/monitoring/cert-expiry-check.sh <host> [warn-days] [port]` checks the certificate the host serves (default 14 days, port 443). It exits 0 when fine, 1 when expiring or expired and 2 when the certificate cannot be read, and it posts to `SECURITY_ALERT_WEBHOOK_URL` (with `SECURITY_ALERT_WEBHOOK_TOKEN` as a bearer token when set) on a warning. Run it once a day from the host's cron or a systemd timer, for example `17 6 * * * SECURITY_ALERT_WEBHOOK_URL=... /path/to/cert-expiry-check.sh example.com`.

---

## Rotating credentials

- **Phone password:** `docker compose exec ntfy ntfy user change-pass phone`, then enter the new password in the phone app.
- **App token:** `docker compose exec ntfy ntfy token remove mystic-auth-app tk_...`, run the setup script again to create a new one, update `SECURITY_ALERT_WEBHOOK_TOKEN` and restart.
- **Lost the `ntfy_data` volume:** run the setup script again and re-add the phone user. Nothing else depends on it.

---

## Other destinations

- Public `ntfy.sh` topic: fine for a quick test, but the topic name is the only secret and the text is visible to ntfy.sh. Use `SECURITY_ALERT_WEBHOOK_URL=https://ntfy.sh/<long-random-topic>` and `SECURITY_ALERT_WEBHOOK_FORMAT=ntfy`.
- Any other receiver: leave `SECURITY_ALERT_WEBHOOK_FORMAT` at `json` to post the generic alert object. See [Error Monitoring](overview.md#how-alerts-are-delivered).
