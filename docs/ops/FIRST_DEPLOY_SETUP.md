# First production deploy — one-time setup (Slice 4.7, BD-112)

Follow the parts in order. Values in `<angle brackets>` are yours; most are already in the git-ignored `.env.deploy`.
Never paste a secret into chat, an issue or a commit: type it only into AWS, GitHub or the server.

Before you start, check in the consoles: the Lightsail instance is running with a static IP, the RDS PostgreSQL 16
instance is available, and IAM has no GitHub OIDC provider yet (Part 1 adds it).

---

## Part 0 — Lightsail firewall (5 min, Lightsail console)
Lightsail → `bangaruvakili-app` → **Networking** → IPv4 firewall:
1. **Add rule: HTTPS, TCP 443, any IPv4 address.** Cloudflare reaches the origin on 443. The deploy also refuses to start
   if the firewall has no 443 rule, as a guard against a broken snapshot.
2. **Restrict SSH (22):** edit the rule and tick "Restrict to IP address". Add your own public IP and the
   **Lightsail browser SSH** option (`lightsail-connect`). The deploy opens 22 for its own runner only while it runs,
   then puts these rules back.
3. Leave 80 as it is (Caddy redirects to HTTPS; `cf-firewall.sh` limits 80/443 to Cloudflare at host level).
4. Do the same for IPv6 if IPv6 networking is enabled.

## Part 1 — AWS IAM: GitHub login (OIDC) + deploy role (10 min, IAM console, as the account owner)
1. IAM → **Identity providers** → **Add provider** → **OpenID Connect**.
   - Provider URL: `https://token.actions.githubusercontent.com`
   - Audience: `sts.amazonaws.com` → **Add provider**.
2. IAM → **Roles** → **Create role** → **Custom trust policy**. Paste `infra/prod/aws/deploy-role-trust.json` with
   `<ACCOUNT_ID>` replaced by your 12-digit account id (top-right menu in the console). It only lets
   `repo:wtfear/BVR:environment:production` assume the role.
3. **Next** → skip managed policies → name it `bangaruvakili-github-deploy` → **Create role**.
4. Open the role → **Add permissions** → **Create inline policy** → JSON → paste
   `infra/prod/aws/deploy-role-policy.json` (again replace `<ACCOUNT_ID>`) → name `lightsail-deploy-firewall`.
   It allows only reading the firewall, opening a port and putting the saved rules back.
   *If the first deploy fails with `AccessDenied` on a Lightsail call, change its `Resource` to `"*"`: Lightsail
   resource-level support for these three actions is not verified yet.*
5. Copy the **role ARN** (`arn:aws:iam::<ACCOUNT_ID>:role/bangaruvakili-github-deploy`) for Part 2.

## Part 2 — GitHub Environment `production` (10 min, or Claude runs it with `gh` on your OK)
Repo → **Settings → Environments → New environment** → `production`.
1. **Deployment branches and tags** → *Selected branches and tags* → add `main`.
2. (Optional) **Required reviewers**: yourself. Every deploy then waits for your click in the Actions tab.
3. **Environment secret:** `DEPLOY_SSH_KEY` = the private key of the `deploy` user (made in Part 4, step 3).
4. **Environment variables:**

| Variable | Value |
|---|---|
| `AWS_DEPLOY_ROLE_ARN` | the ARN from Part 1 |
| `LIGHTSAIL_INSTANCE_NAME` | `bangaruvakili-app` |
| `DEPLOY_HOST` | the instance's **static IP** (not the domain: Cloudflare proxies it and does not pass SSH) |
| `DEPLOY_USER` | `deploy` |
| `DEPLOY_KNOWN_HOSTS` | output of `ssh-keyscan -t ed25519 <static IP>` run from your PC (one line) |
| `VITE_API_BASE_URL` | `/api` |
| `VITE_CASHFREE_MODE` | `sandbox` for the first deploy, `production` at launch |
| `VITE_TURNSTILE_SITE_KEY` | `TURNSTILE_SITE_KEY` from `.env.deploy` |
| `VITE_MERCHANT_LEGAL_NAME`, `VITE_MERCHANT_ADDRESS`, `VITE_MERCHANT_FSSAI`, `VITE_MERCHANT_GSTIN`, `VITE_SUPPORT_PHONE`, `VITE_SUPPORT_EMAIL`, `VITE_GRIEVANCE_OFFICER_NAME` | from `.env.deploy` (public: they are printed on the legal pages) |

## Part 3 — ghcr image visibility (2 min, after the first image exists)
The failed deploy run 49573482038 already pushed `ghcr.io/wtfear/bvr-api`. GitHub → your profile → **Packages** →
`bvr-api` → **Package settings** → **Change visibility → Public**. The image holds no secrets (it is built from the
public repo; secrets come from `.env.production` at run time). Alternative: keep it private and run
`docker login ghcr.io` on the server with a read-only `read:packages` token.

## Part 4 — The server (30–45 min, SSH as `ubuntu`)
1. **Docker:** `sudo apt-get update && sudo apt-get install -y docker.io docker-compose-v2 postgresql-client-16 age`
   then `docker compose version` must print v2.
2. **Folders:** `sudo mkdir -p /opt/bvr/scripts /opt/bvr/web-releases/releases /opt/bvr/incoming /etc/bvr /etc/caddy/certs`
3. **Deploy user** (the CI logs in as this user; it may run only the deploy):
   ```
   sudo adduser --disabled-password --gecos "" deploy
   sudo -u deploy mkdir -p -m 700 /home/deploy/.ssh
   ```
   On your PC: `ssh-keygen -t ed25519 -f bvr_deploy -C bvr-deploy -N ""`. Put the **public** key `bvr_deploy.pub` into
   `/home/deploy/.ssh/authorized_keys` (mode 600, owner deploy), the **private** key into the GitHub secret
   `DEPLOY_SSH_KEY`, then delete both files from your PC.
   Upload folder and the only sudo rule:
   ```
   sudo install -d -o deploy -g deploy -m 700 /var/lib/bvr/upload
   echo 'deploy ALL=(root) NOPASSWD: /opt/bvr/scripts/deploy.sh' | sudo tee /etc/sudoers.d/bvr-deploy
   sudo chmod 440 /etc/sudoers.d/bvr-deploy && sudo visudo -c
   ```
   `/var/lib/bvr` and `/opt/bvr` must be on the same disk (they are on Lightsail), so the hand-over is a rename.
4. **Copy from the repo** (from your PC, `scp` as ubuntu, then `sudo mv` into place):
   `infra/prod/scripts/*.sh` → `/opt/bvr/scripts/` (mode 755), `infra/prod/docker-compose.yml` and
   `infra/prod/Caddyfile` → `/opt/bvr/`.
5. **Origin certificate** (reissue it first in Cloudflare → SSL/TLS → Origin Server, because the old one was exposed):
   `/etc/caddy/certs/origin.pem` (644) and `/etc/caddy/certs/origin.key` (600, root). Cloudflare SSL mode: **Full (strict)**.
6. **Database roles** (once; from the server, which can reach RDS). Generate three passwords (`openssl rand -hex 24`), then:
   ```
   BVR_MIGRATOR_PW=<pw1> BVR_RUNTIME_PW=<pw2> BVR_BACKUP_PW=<pw3> \
   psql "host=<RDS_HOST> user=<RDS_USER> dbname=bangaruvakili_bvr sslmode=verify-full sslrootcert=/etc/bvr/rds-ca.pem" \
        -X -v ON_ERROR_STOP=1 -f /tmp/bootstrap-roles.sql
   ```
   (Copy `infra/prod/bootstrap-roles.sql` to `/tmp`. The RDS CA bundle is AWS's `global-bundle.pem` for ap-south-1,
   saved as `/etc/bvr/rds-ca.pem`. Create the database `bangaruvakili_bvr` first if it does not exist.)
7. **`/etc/bvr/migrate.env`** (root, mode 600): one line
   `MIGRATOR_DATABASE_URL=postgres://app_migrator:<pw1>@<RDS_HOST>:5432/bangaruvakili_bvr?sslmode=require`
8. **`/opt/bvr/.env.production`** (root, mode 600). Generate new secrets on the server; never reuse dev values:

| Key | Value |
|---|---|
| `APP_ORIGIN` | `https://order.bangaruvakili.in` |
| `MEDIA_PUBLIC_BASE_URL` | `https://res.cloudinary.com/<CLOUDINARY_CLOUD_NAME>` |
| `DATABASE_URL` | `postgres://app_runtime:<pw2>@<RDS_HOST>:5432/bangaruvakili_bvr?sslmode=require` |
| `JWT_SECRET` | `openssl rand -hex 32` |
| `OTP_ENC_KEY` | `v1:` + `openssl rand -hex 32` |
| `CASHFREE_ADAPTER` | `cashfree` |
| `CASHFREE_ENV`, `CASHFREE_CLIENT_ID`, `CASHFREE_CLIENT_SECRET` | sandbox keys for the first deploy |
| `WA_ADAPTER` | `meta` |
| `META_WA_ACCESS_TOKEN`, `META_WA_PHONE_NUMBER_ID`, `META_WA_APP_SECRET` | from `.env.deploy` (system-user token) |
| `META_WEBHOOK_VERIFY_TOKEN` | `openssl rand -hex 24` (the same value goes into Meta's webhook settings) |
| `TURNSTILE_SECRET_KEY` | the real secret (test keys are refused in production) |
| `CLOUDINARY_CLOUD_NAME`, `CLOUDINARY_API_KEY`, `CLOUDINARY_API_SECRET` | from `.env.deploy` |
| `SENTRY_DSN` | from `.env.deploy` (or blank) |
| `LOG_LEVEL` | `info` |

   **Do not set `HOST`** (the image sets `0.0.0.0`; `127.0.0.1` from `.env.example` would make the api unreachable).
   `NODE_ENV` and `CASHFREE_API_VERSION` come from the compose file.
9. **Start Caddy once** (the deploy only replaces the api): `cd /opt/bvr && sudo IMAGE_TAG=none docker compose up -d caddy`
10. **Host env + timers (4.5):** `/etc/bvr/host.env` and the systemd units from `infra/prod/systemd/`. Backups can come
    after the first deploy, but before real customers.

## Part 5 — First deploy and the rollback proof
1. Push any commit to `main` (Claude does this on your OK). After `ci` passes, **Actions → deploy-prod** runs.
2. Check: `https://order.bangaruvakili.in/api/readyz` answers 200 and the site loads. On the server,
   `sudo cat /var/lib/bvr/deploy/current-tag` shows the commit.
3. First Admin: `sudo docker compose -f /opt/bvr/docker-compose.yml exec api node apps/api/dist/cli/bootstrapAdmin.js`
   (4.3). Save the 10 recovery codes offline.
4. **Rollback proof:** on the server run `sudo /opt/bvr/scripts/deploy.sh --rollback`, check the site, then roll forward
   with the next push. A forced failed health check (`BVR_READY_URL=http://127.0.0.1:1/` on a manual run) must leave the
   site on the old version.
5. Check the firewall afterwards: Lightsail shows exactly your Part 0 rules again.

---
**Why only one sudo line:** the CI uploads as `deploy` into `/var/lib/bvr/upload/<sha>`; `deploy.sh`, run as root,
moves it under `/opt/bvr/incoming` (root-owned) before reading it and refuses links, special files and unsafe archive
entries. sudo resets the environment, so `deploy` cannot redirect the script with `BVR_*` variables. `deploy` can still
ship any commit's code (that is its job), so its SSH key stays only in the GitHub secret.
