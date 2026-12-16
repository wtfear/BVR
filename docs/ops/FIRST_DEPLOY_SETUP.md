# First production deploy — complete one-time setup (Slice 4.7, BD-112, BD-115)

**How to use this guide**
- Do the parts **in order**. Each step says where to click or what to type, and what you should see. Don't move on
  until its "✅ Check" matches.
- Every name in double braces, like `{{APP_ORIGIN}}`, is a value. Your real values are in **`docs/ops/FIRST_DEPLOY_VALUES.local.md`**. That file is
  generated on your PC from `.env.deploy` with `node tools/deploy-values.mjs`, and git never commits it (`*.local.md`).
- **Secrets** (passwords, keys, tokens) are never written into either file. The guide says *"`.env.deploy` key `X`"*
  (copy the value from there) or *"generate"* (make a new one, as shown).
- Never paste a secret into chat, an issue, a commit or a screenshot. Type it only into AWS, GitHub, Cloudflare or the server.
- `powershell` blocks run on **your PC**. `bash` blocks run **on the server** after you log in with SSH.

Time: about 2½ hours the first time. You can stop after any part and continue later.

| Part | Where | What | Time |
|---|---|---|---|
| 0 | Lightsail console | Firewall: open HTTPS, limit SSH to you | 5 min |
| 1 | AWS IAM console | GitHub login (OIDC) + deploy role | 15 min |
| 2 | Your PC | Deploy SSH key + server fingerprint | 10 min |
| 3 | GitHub | Environment `production`: 1 secret, 15 variables | 15 min |
| 4 | Cloudflare | New Origin certificate, SSL mode, DNS | 10 min |
| 5 | Server | Packages, folders, deploy user, files, RDS certificate | 25 min |
| 6 | Server | Database roles on RDS | 15 min |
| 7 | Server | `migrate.env` and `.env.production` | 20 min |
| 8 | Server + GitHub | Start Caddy, first deploy, first Admin, webhooks | 25 min |
| 9 | Server | Prove the rollback | 5 min |
| 10 | PC + server + S3 | Backups, timers, lifecycle (before real customers) | 25 min |

---

## Part 0 — Lightsail firewall

1. Open **https://lightsail.aws.amazon.com**. Top right, the region must be **Mumbai (ap-south-1)**. Click the
   instance **`{{LIGHTSAIL_INSTANCE_NAME}}`**.
2. Open the **Networking** tab and scroll to **IPv4 Firewall**.
3. **HTTPS:**
   1. Click **+ Add rule**.
   2. Application: **HTTPS** (port **443** and protocol **TCP** fill in by themselves).
   3. Leave "Restrict to IP address" **unticked**, then click **Create**.
4. **SSH:**
   1. Click the ✏️ (edit) icon on the **SSH · TCP · 22** rule.
   2. Tick **Restrict to IP address** and type **`{{YOUR_PUBLIC_IP}}`** in "Source IP address".
   3. Tick **Allow Lightsail browser SSH/RDP**, then **Save**.
5. Leave **HTTP · 80** as it is.
6. If an **IPv6 Firewall** section has rules: add HTTPS 443 there too, and on SSH tick only the browser SSH option
   (your PC has no IPv6).

✅ **Check:** the IPv4 rules are exactly: SSH 22 (`{{YOUR_PUBLIC_IP}}` + Lightsail browser SSH), HTTP 80 (any), HTTPS 443 (any).

> Your home IP can change. If SSH from your PC stops working one day, use the **Connect using SSH** button on the
> instance page and update the IP in this rule. Your current IP: https://checkip.amazonaws.com.
> Never add GitHub's IPs: the deploy opens 22 for its own runner and puts your rules back afterwards.

---

## Part 1 — AWS IAM: GitHub login + deploy role

Sign in to **https://console.aws.amazon.com** as the account owner (root or an admin user, **not** the read-only or backup user).

### 1a. Identity provider
1. Go to **IAM** → left menu **Identity providers** → **Add provider**.
2. Provider type: **OpenID Connect**.
3. Provider URL: `https://token.actions.githubusercontent.com` (if a **Get thumbprint** button is shown, click it).
4. Audience: `sts.amazonaws.com`, then **Add provider**.

✅ **Check:** the list shows `token.actions.githubusercontent.com`.

### 1b. The role
1. IAM → **Roles** → **Create role**.
2. Trusted entity type: **Custom trust policy**. Delete what's in the box and paste this. It is
   `infra/prod/aws/deploy-role-trust.json`, ready-made with your account id in the values file:
   ```json
   {
     "Version": "2012-10-17",
     "Statement": [
       {
         "Effect": "Allow",
         "Principal": { "Federated": "arn:aws:iam::{{AWS_ACCOUNT_ID}}:oidc-provider/token.actions.githubusercontent.com" },
         "Action": "sts:AssumeRoleWithWebIdentity",
         "Condition": {
           "StringEquals": {
             "token.actions.githubusercontent.com:aud": "sts.amazonaws.com",
             "token.actions.githubusercontent.com:sub": "repo:wtfear@357245942/BVR@1489967714:environment:production"
           }
         }
       }
     ]
   }
   ```
   The `sub` value uses GitHub's **immutable subject** (owner and repo with their numeric ids), which this repo has
   switched on. Check it with `gh api repos/wtfear/BVR/actions/oidc/customization/sub` (`sub_claim_prefix`): if the
   trust says `repo:wtfear/BVR:…` while GitHub sends `repo:wtfear@…/BVR@…:…`, AWS answers
   `Not authorized to perform sts:AssumeRoleWithWebIdentity` (first deploy, 2026-12-16, BD-117).
3. **Next** → on "Add permissions" tick **nothing** → **Next**.
4. Role name **`bangaruvakili-github-deploy`**, description `GitHub Actions deploy: Lightsail firewall only` → **Create role**.
5. Open the new role → **Permissions** tab → **Add permissions** → **Create inline policy** → **JSON**. Replace the box with:
   ```json
   {
     "Version": "2012-10-17",
     "Statement": [
       {
         "Sid": "LightsailFirewallForDeploySshOnly",
         "Effect": "Allow",
         "Action": [
           "lightsail:GetInstancePortStates",
           "lightsail:OpenInstancePublicPorts",
           "lightsail:PutInstancePublicPorts"
         ],
         "Resource": "*"
       }
     ]
   }
   ```
   `"Resource": "*"` is used because it isn't verified that Lightsail checks these three actions per instance; a wrong
   ARN would only show up as a failed deploy. The three actions are the limit: read the firewall, open a port, put rules back.
6. **Next** → policy name **`lightsail-deploy-firewall`** → **Create policy**.
7. On the role's **Summary**, the **ARN** is `arn:aws:iam::{{AWS_ACCOUNT_ID}}:role/bangaruvakili-github-deploy`.
   You need it in Part 3.

✅ **Check:** the role has exactly 1 permission policy (`lightsail-deploy-firewall`), and its **Trust relationships**
tab shows `repo:wtfear@357245942/BVR@1489967714:environment:production`.

---

## Part 2 — Your PC: deploy key and server fingerprint

Open **PowerShell**.

1. Make the deploy key pair, with no passphrase because GitHub uses it unattended:
   ```powershell
   ssh-keygen -t ed25519 -f "$env:USERPROFILE\.ssh\bvr_deploy" -C bvr-deploy -N '""'
   ```
   It makes `%USERPROFILE%\.ssh\bvr_deploy` (private, goes to GitHub) and `bvr_deploy.pub` (public, goes to the server).
2. Read the server's SSH fingerprint, which GitHub will trust:
   Use Git's `ssh-keyscan`, not Windows' own: Windows' older OpenSSH fails against Ubuntu 24.04 with
   `choose_kex: unsupported KEX method sntrup761x25519-sha512@openssh.com`.
   ```powershell
   & "C:\Program Files\Git\usr\bin\ssh-keyscan.exe" -t ed25519 {{LIGHTSAIL_STATIC_IP}}
   ```
   Keep the **one line** that starts with `{{LIGHTSAIL_STATIC_IP}} ssh-ed25519 AAAA`. Ignore lines starting with `#`.
   Show its fingerprint with
   `"<that line>" | & "C:\Program Files\Git\usr\bin\ssh-keygen.exe" -lf -`.
   Then compare it with the server's own fingerprint: in Lightsail, click **Connect using SSH** and run
   `ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub`. The two `SHA256:…` values must be identical.
3. Check that you can log in as `{{LIGHTSAIL_SSH_USER}}` with your Lightsail key:
   ```powershell
   ssh -i "{{LIGHTSAIL_SSH_KEY_PATH}}" {{LIGHTSAIL_SSH_USER}}@{{LIGHTSAIL_STATIC_IP}}
   ```
   Answer `yes` to the fingerprint question the first time, then type `exit`.

✅ **Check:** both `bvr_deploy` files exist, you have the `ssh-ed25519` line, and the login works.

---

## Part 3 — GitHub Environment `production`

1. Open **https://github.com/wtfear/BVR/settings/environments** → **New environment** → name **`production`** → **Configure environment**.
2. **Deployment branches and tags:**
   1. Change "No restriction" to **Selected branches and tags**.
   2. Click **Add deployment branch or tag rule**, type `main`, then **Add rule**.
3. Recommended: tick **Required reviewers**, add **yourself**, then **Save protection rules**. Every deploy then waits
   until you click **Review deployments → Approve and deploy** in the Actions tab.
4. **Environment secrets** → **Add environment secret**:
   1. Name: `DEPLOY_SSH_KEY`.
   2. Open the private key with `notepad "$env:USERPROFILE\.ssh\bvr_deploy"`. This is the file **without** `.pub`.
   3. Copy all of it, from `-----BEGIN OPENSSH PRIVATE KEY-----` to `-----END OPENSSH PRIVATE KEY-----`, and paste it as the value.
5. **Environment variables** → **Add environment variable**, once per row. Names exactly as written, values without quotes:

| Name | Value |
|---|---|
| `AWS_DEPLOY_ROLE_ARN` | `arn:aws:iam::{{AWS_ACCOUNT_ID}}:role/bangaruvakili-github-deploy` |
| `LIGHTSAIL_INSTANCE_NAME` | `{{LIGHTSAIL_INSTANCE_NAME}}` |
| `DEPLOY_HOST` | `{{LIGHTSAIL_STATIC_IP}}` (the IP, **not** the domain: Cloudflare doesn't pass SSH) |
| `DEPLOY_USER` | `deploy` |
| `DEPLOY_KNOWN_HOSTS` | the one `ssh-ed25519` line from Part 2 step 2 |
| `VITE_API_BASE_URL` | `/api` |
| `VITE_CASHFREE_MODE` | `sandbox` (switch to `production` on launch day, together with the Cashfree production keys) |
| `VITE_TURNSTILE_SITE_KEY` | `{{TURNSTILE_SITE_KEY}}` |
| `VITE_MERCHANT_LEGAL_NAME` | `{{VITE_MERCHANT_LEGAL_NAME}}` |
| `VITE_MERCHANT_ADDRESS` | `{{VITE_MERCHANT_ADDRESS}}` |
| `VITE_MERCHANT_FSSAI` | `{{VITE_MERCHANT_FSSAI}}` |
| `VITE_MERCHANT_GSTIN` | `{{VITE_MERCHANT_GSTIN}}` (if you have no GSTIN yet, leave this variable out) |
| `VITE_SUPPORT_PHONE` | `{{VITE_SUPPORT_PHONE}}` |
| `VITE_SUPPORT_EMAIL` | `{{VITE_SUPPORT_EMAIL}}` |
| `VITE_GRIEVANCE_OFFICER_NAME` | `{{VITE_GRIEVANCE_OFFICER_NAME}}` |

✅ **Check:** the `production` page shows the branch rule `main`, 1 secret, and 15 variables (14 without GSTIN).

> The `VITE_*` values are printed on the public website (legal pages, footer), so they are variables, not secrets.

---

## Part 4 — Cloudflare: new Origin certificate

The old certificate was exposed earlier, so make a new one.

1. **https://dash.cloudflare.com** → **bangaruvakili.in** → **SSL/TLS** → **Origin Server** → **Create Certificate**.
2. Keep **Generate private key and CSR with Cloudflare**, key type **RSA (2048)**.
3. Hostnames: `order.bangaruvakili.in` (remove the others unless you need them). Validity **15 years** → **Create**.
4. Key format **PEM**.
   1. Make the folder `%USERPROFILE%\.ssh\bvr-origin\`, outside the repo.
   2. Copy **Origin Certificate** into Notepad and save it in that folder as `origin.pem`. In "Save as type", choose **All files**.
   3. Copy **Private Key** into a new Notepad file and save it there as `origin.key`. **The key is shown only once.**
5. **SSL/TLS → Overview:** encryption mode **Full (strict)**.
6. **DNS → Records:** the `order` record is type **A**, points to `{{LIGHTSAIL_STATIC_IP}}`, and is **Proxied** (orange cloud).
7. After Part 8 works on the new certificate, go back to **Origin Server** and **Revoke** the old one.

✅ **Check:** `origin.pem` starts with `-----BEGIN CERTIFICATE-----`, and `origin.key` starts with `-----BEGIN PRIVATE KEY-----`.

---

## Part 5 — Server: packages, folders, deploy user, files

### 5a. Log in and install packages
```powershell
ssh -i "{{LIGHTSAIL_SSH_KEY_PATH}}" {{LIGHTSAIL_SSH_USER}}@{{LIGHTSAIL_STATIC_IP}}
```
```bash
sudo apt-get update
sudo apt-get install -y docker.io docker-compose-v2 postgresql-client-16 age curl unzip
# AWS CLI v2 from AWS's own installer, NOT the snap: a snap cannot run inside the sandboxed backup
# and audit services (ProtectHome=yes), so every backup would fail (found live 2026-12-16).
d=$(mktemp -d) && cd "$d" && curl -fsS --proto =https -o awscliv2.zip https://awscli.amazonaws.com/awscli-exe-linux-x86_64.zip \
  && unzip -q awscliv2.zip && sudo ./aws/install --bin-dir /usr/local/bin --install-dir /usr/local/aws-cli --update; cd ~ ; rm -rf "$d"
sudo systemctl enable --now docker
docker --version ; docker compose version ; psql --version ; age --version ; aws --version
```
✅ **Check:** `docker compose version` prints `v2.…`, and `psql --version` prints `16.…`.

### 5b. Folders
```bash
sudo mkdir -p /opt/bvr/scripts /opt/bvr/web-releases/releases /opt/bvr/incoming /etc/bvr /etc/caddy/certs /var/lib/bvr/deploy
sudo chmod 700 /etc/bvr
```

### 5c. The `deploy` user and its single sudo rule
```bash
sudo adduser --disabled-password --gecos "" deploy
sudo install -d -o deploy -g deploy -m 700 /home/deploy/.ssh
sudo install -d -o deploy -g deploy -m 700 /var/lib/bvr/upload
echo 'deploy ALL=(root) NOPASSWD: /opt/bvr/scripts/deploy.sh' | sudo tee /etc/sudoers.d/bvr-deploy
sudo chmod 440 /etc/sudoers.d/bvr-deploy
sudo visudo -c
```
✅ **Check:** `visudo -c` says `parsed OK` for every file. Do **not** add `deploy` to the `docker` group (that is root-equivalent).

Now the public key. **On your PC**, show it:
```powershell
Get-Content "$env:USERPROFILE\.ssh\bvr_deploy.pub"
```
Copy that one line, then **on the server** paste it between the quotes:
```bash
echo 'ssh-ed25519 AAAA…paste…the…whole…line… bvr-deploy' | sudo tee /home/deploy/.ssh/authorized_keys
sudo chown deploy:deploy /home/deploy/.ssh/authorized_keys
sudo chmod 600 /home/deploy/.ssh/authorized_keys
```
✅ **Check, from your PC.** This must print `ok` and the one sudo rule, without asking for a password:
```powershell
ssh -i "$env:USERPROFILE\.ssh\bvr_deploy" deploy@{{LIGHTSAIL_STATIC_IP}} "echo ok; sudo -n -l"
```

### 5d. Copy the repo files and the certificate (from your PC)
First bring the main folder up to date, then copy:
```powershell
git -C "C:\Users\THARUN PARSA\Documents\BVR" pull --ff-only
cd "C:\Users\THARUN PARSA\Documents\BVR"
scp -i "{{LIGHTSAIL_SSH_KEY_PATH}}" infra/prod/scripts/*.sh infra/prod/docker-compose.yml infra/prod/Caddyfile infra/prod/bootstrap-roles.sql infra/prod/systemd/* {{LIGHTSAIL_SSH_USER}}@{{LIGHTSAIL_STATIC_IP}}:/tmp/
scp -i "{{LIGHTSAIL_SSH_KEY_PATH}}" "$env:USERPROFILE\.ssh\bvr-origin\origin.pem" "$env:USERPROFILE\.ssh\bvr-origin\origin.key" {{LIGHTSAIL_SSH_USER}}@{{LIGHTSAIL_STATIC_IP}}:/tmp/
```
Then **on the server**:
```bash
sudo install -m 755 -o root -g root /tmp/*.sh /opt/bvr/scripts/
sudo install -m 644 -o root -g root /tmp/docker-compose.yml /tmp/Caddyfile /opt/bvr/
sudo install -m 644 -o root -g root /tmp/origin.pem /etc/caddy/certs/origin.pem
sudo install -m 600 -o root -g root /tmp/origin.key /etc/caddy/certs/origin.key
shred -u /tmp/origin.key ; rm -f /tmp/origin.pem /tmp/*.sh /tmp/docker-compose.yml /tmp/Caddyfile
ls -l /opt/bvr /opt/bvr/scripts /etc/caddy/certs
```
✅ **Check:**
- `/opt/bvr/scripts` has 5 scripts, each `-rwxr-xr-x root`.
- `/etc/caddy/certs/origin.key` is `-rw------- root`.
- `bootstrap-roles.sql` and the 8 `bvr-*` systemd files are still in `/tmp` (they're used in Parts 6 and 10).

### 5e. RDS certificate bundle
The api and the migrations check the database's identity with this file. The deploy refuses to start without it.
```bash
sudo curl -fsSL -o /etc/bvr/rds-ca.pem https://truststore.pki.rds.amazonaws.com/global/global-bundle.pem
sudo chmod 644 /etc/bvr/rds-ca.pem
grep -c 'BEGIN CERTIFICATE' /etc/bvr/rds-ca.pem
```
✅ **Check:** the count is a two-digit number (it lists one certificate per AWS region).

---

## Part 6 — Database roles on RDS (once)

1. Check that the server can reach RDS:
   ```bash
   pg_isready -h {{RDS_HOST}} -p {{RDS_PORT}}
   ```
   ✅ It prints `accepting connections`.
   If it says `no response` or hangs: RDS security group `{{RDS_SECURITY_GROUP_ID}}` must allow TCP {{RDS_PORT}} from
   the Lightsail private IP `{{LIGHTSAIL_PRIVATE_IP}}` (VPC peering on). Fix that in the RDS console first.
2. Make the three database passwords and **save them in your password manager now** as `BVR migrator`, `BVR runtime`
   and `BVR backup`. They are hex only, so they never need escaping in a URL:
   ```bash
   for n in MIGRATOR RUNTIME BACKUP; do echo "BVR_${n}_PW=$(openssl rand -hex 24)"; done
   ```
3. Enter the RDS master password (`.env.deploy` key `RDS_MASTER_PASSWORD`) once. It stays out of the history and the screen:
   ```bash
   read -rsp 'RDS master password: ' PGPASSWORD; echo; export PGPASSWORD
   ```
4. Does the application database exist?
   ```bash
   psql "host={{RDS_HOST}} port={{RDS_PORT}} user={{RDS_USER}} dbname={{RDS_DEFAULT_DB}} sslmode=verify-full sslrootcert=/etc/bvr/rds-ca.pem" -Atc "SELECT datname FROM pg_database WHERE datname='{{DB_NAME}}'"
   ```
   If it prints nothing, create it:
   ```bash
   psql "host={{RDS_HOST}} port={{RDS_PORT}} user={{RDS_USER}} dbname={{RDS_DEFAULT_DB}} sslmode=verify-full sslrootcert=/etc/bvr/rds-ca.pem" -c "CREATE DATABASE {{DB_NAME}}"
   ```
5. Run the role bootstrap. Each `read` asks for one of the passwords from step 2 and shows nothing while you paste:
   ```bash
   read -rsp 'migrator pw: ' BVR_MIGRATOR_PW; echo; read -rsp 'runtime pw: ' BVR_RUNTIME_PW; echo; read -rsp 'backup pw: ' BVR_BACKUP_PW; echo
   export BVR_MIGRATOR_PW BVR_RUNTIME_PW BVR_BACKUP_PW
   psql "host={{RDS_HOST}} port={{RDS_PORT}} user={{RDS_USER}} dbname={{DB_NAME}} sslmode=verify-full sslrootcert=/etc/bvr/rds-ca.pem" -X -v ON_ERROR_STOP=1 -f /tmp/bootstrap-roles.sql
   unset PGPASSWORD BVR_MIGRATOR_PW BVR_RUNTIME_PW BVR_BACKUP_PW ; rm -f /tmp/bootstrap-roles.sql
   ```
   ✅ It ends without any `ERROR` line. Running it again is safe and changes nothing.
   - If it refuses because RDS logs DDL statements: in the RDS console, set the parameter group's `log_statement` to
     `none` and `log_min_duration_statement` to `-1`, wait until the parameter group shows **in-sync**, then re-run
     steps 3–5. Otherwise the passwords would be written to the database log.

---

## Part 7 — Server: the two settings files

Create each file with `sudo nano <file>`: paste, then `Ctrl+O`, `Enter`, `Ctrl+X`. No spaces around `=`, no quotes,
one setting per line.

### 7a. `/etc/bvr/migrate.env` (used only to run database migrations)
```
MIGRATOR_DATABASE_URL=postgres://app_migrator:<migrator pw>@{{RDS_HOST}}:{{RDS_PORT}}/{{DB_NAME}}?sslmode=verify-full&sslrootcert=/etc/bvr/rds-ca.pem
```
```bash
sudo chmod 600 /etc/bvr/migrate.env
```

### 7b. `/opt/bvr/.env.production` (the api's settings)
Make the new secrets on the server, and keep the output on screen to paste from:
```bash
echo "JWT_SECRET=$(openssl rand -hex 32)"
echo "OTP_ENC_KEY=v1:$(openssl rand -hex 32)"
echo "META_WEBHOOK_VERIFY_TOKEN=$(openssl rand -hex 24)"
```
Save `META_WEBHOOK_VERIFY_TOKEN` in your password manager too; Meta needs it in Part 8e. Then run
`sudo nano /opt/bvr/.env.production` with exactly these 20 lines:
```
APP_ORIGIN={{APP_ORIGIN}}
MEDIA_PUBLIC_BASE_URL=https://res.cloudinary.com/{{CLOUDINARY_CLOUD_NAME}}
DATABASE_URL=postgres://app_runtime:<runtime pw>@{{RDS_HOST}}:{{RDS_PORT}}/{{DB_NAME}}?sslmode=verify-full&sslrootcert=/etc/bvr/rds-ca.pem
JWT_SECRET=<from the echo above>
OTP_ENC_KEY=<from the echo above, starts with v1:>
CASHFREE_ADAPTER=cashfree
CASHFREE_ENV=sandbox
CASHFREE_CLIENT_ID=<.env.deploy key CASHFREE_CLIENT_ID>
CASHFREE_CLIENT_SECRET=<.env.deploy key CASHFREE_CLIENT_SECRET>
WA_ADAPTER=meta
META_WA_ACCESS_TOKEN=<.env.deploy key META_WA_ACCESS_TOKEN_SYSTEM_USER (the permanent system-user token)>
META_WA_PHONE_NUMBER_ID={{META_WA_PHONE_NUMBER_ID}}
META_WA_APP_SECRET=<.env.deploy key META_WA_APP_SECRET>
META_WEBHOOK_VERIFY_TOKEN=<from the echo above>
TURNSTILE_SECRET_KEY=<.env.deploy key TURNSTILE_SECRET_KEY: the real one, never 1x000…>
CLOUDINARY_CLOUD_NAME={{CLOUDINARY_CLOUD_NAME}}
CLOUDINARY_API_KEY={{CLOUDINARY_API_KEY}}
CLOUDINARY_API_SECRET=<.env.deploy key CLOUDINARY_API_SECRET>
SENTRY_DSN=<.env.deploy key SENTRY_DSN, or leave empty after the =>
LOG_LEVEL=info
```
```bash
sudo chmod 600 /opt/bvr/.env.production
sudo grep -c '=' /opt/bvr/.env.production
```
✅ **Check:** the count is **20**.
- **Do not add `HOST`, `PORT`, `NODE_ENV` or `CASHFREE_API_VERSION`.** The image and the compose file set them, and
  `HOST=127.0.0.1` (as in `.env.example`) would make the api unreachable.
- If a value is malformed, a dev placeholder or a test key, the api refuses to start and the deploy rolls back.
  The deploy log names the setting, never its value.

---

## Part 8 — Start Caddy, first deploy, first Admin, webhooks

### 8a. Start Caddy once (the deploy only ever replaces the api)
```bash
cd /opt/bvr && sudo IMAGE_TAG=none docker compose up -d caddy
sudo IMAGE_TAG=none docker compose ps
```
✅ `caddy` is `Up`. The site shows an error until the first deploy puts the web files in place.

### 8b. Make the image pullable
1. Open https://github.com/wtfear?tab=packages → **bvr-api** → **Package settings** (bottom right).
2. **Danger Zone** → **Change visibility** → **Public** → type `bvr-api` → confirm.
It holds no secrets: they come from `.env.production` at run time.

### 8c. Run the deploy
1. GitHub → **Actions** → **deploy-prod** → open the newest run → **Re-run all jobs**.
2. If you set Required reviewers: **Review deployments** → tick `production` → **Approve and deploy**.
3. Watch the **deploy to production** job. The steps should turn green in this order: build web → build and push
   image → AWS OIDC → snapshot firewall → open 22 → upload and `deploy.sh` → restore firewall.

From now on, every green `ci` run on `main` deploys by itself.

✅ **Check:**
- https://order.bangaruvakili.in shows the menu.
- https://order.bangaruvakili.in/api/readyz loads without an error.
- On the server, `sudo cat /var/lib/bvr/deploy/current-tag` prints the run's commit id.
- Lightsail → Networking shows exactly your Part 0 rules again.

If a step fails, open it. The last lines say why (`deploy: …`), and the site stays on what was there before.

### 8d. First Admin (once)
```bash
cd /opt/bvr
sudo IMAGE_TAG=$(sudo cat /var/lib/bvr/deploy/current-tag) docker compose run --rm -it api node apps/api/dist/cli/bootstrapAdmin.js
```
1. It asks for your name and WhatsApp phone, then a PIN twice. Nothing shows while you type.
2. It prints **10 recovery codes**. Save them in your password manager or on paper **now**; they are never shown again.
3. Sign in at **https://order.bangaruvakili.in/admin** and set the store hours: **7-Day IST Shifts** → the form starts at 11:30–23:00 (BD-121) → **Save 7-Day Schedule**.
4. Give staff their links and apps: **STAFF_APPS_STEP_BY_STEP.md** (same folder).

### 8e. Webhooks (in the provider dashboards)
- **Meta:**
  1. https://developers.facebook.com → your app → **WhatsApp → Configuration → Webhook → Edit**.
  2. Callback URL `{{APP_ORIGIN}}/api/webhooks/whatsapp`. Verify token: your `META_WEBHOOK_VERIFY_TOKEN`.
  3. **Verify and save**, then subscribe to **messages**.
- **Cashfree** (sandbox dashboard → **Developers → Webhooks**): add `{{APP_ORIGIN}}/api/webhooks/cashfree`, latest
  version, payment events.

---

## Part 9 — Prove the rollback (after a second deploy)

After any later push has deployed, run on the server:
```bash
sudo cat /var/lib/bvr/deploy/current-tag /var/lib/bvr/deploy/previous-tag
sudo /opt/bvr/scripts/deploy.sh --rollback
sudo cat /var/lib/bvr/deploy/current-tag
```
✅ The current tag is now the earlier commit, and the site still works. The next push deploys forward again.

---

## Part 10 — Backups and timers (before real customers)

1. On **your PC**, install age and make the backup key pair:
   ```powershell
   winget install FiloSottile.age
   age-keygen -pq=false -o "$env:USERPROFILE\bvr-backup-age.key"
   ```
   - `-pq=false` is required. age 1.4+ makes post-quantum keys (`age1pq1…`, about 2,000 characters) by default,
     and the server's age 1.1.1 (Ubuntu 24.04) cannot encrypt to them, so every backup would fail.
   - It prints `Public key: age1…`: one line of about 62 characters, **not** starting with `age1pq`. Keep that line;
     the server gets only this public key.
   - Copy the **private key file** to two offline places (a USB stick and your password manager), then delete it from the PC.
   - Without the private key, backups cannot be read by anyone, including you.
2. On the server, `sudo nano /etc/bvr/host.env`:
   ```
   PG_HOST={{RDS_HOST}}
   PG_PORT={{RDS_PORT}}
   PG_DB={{DB_NAME}}
   PG_BACKUP_USER=app_backup
   PG_BACKUP_PASSWORD=<backup pw from Part 6>
   PGSSLMODE=verify-full
   PGSSLROOTCERT=/etc/bvr/rds-ca.pem
   BACKUP_AGE_PUBKEY=<the age1… public key>
   S3_BACKUPS_BUCKET={{S3_BACKUPS_BUCKET}}
   S3_AUDIT_LOGS_BUCKET={{S3_AUDIT_LOGS_BUCKET}}
   AWS_ACCESS_KEY_ID=<.env.deploy key AWS_BACKUP_ACCESS_KEY_ID>
   AWS_SECRET_ACCESS_KEY=<.env.deploy key AWS_BACKUP_SECRET_ACCESS_KEY>
   AWS_DEFAULT_REGION={{AWS_REGION}}
   ```
   Then run `sudo chmod 600 /etc/bvr/host.env`.
3. Install the timers (the files are in `/tmp` from Part 5d):
   ```bash
   sudo install -m 644 -o root -g root /tmp/bvr-*.service /tmp/bvr-*.timer /etc/systemd/system/
   rm -f /tmp/bvr-*.service /tmp/bvr-*.timer
   sudo systemctl daemon-reload
   sudo systemctl enable --now bvr-cf-firewall.service bvr-cf-firewall.timer bvr-backup.timer bvr-audit-collect.timer bvr-audit-upload.timer
   sudo systemctl start bvr-backup.service
   sudo journalctl -u bvr-backup.service -n 20 --no-pager
   systemctl list-timers 'bvr-*'
   ```
   ✅ The backup log shows an upload to `s3://{{S3_BACKUPS_BUCKET}}/pg/bvr-<date>.dump.age`, and 4 timers are listed.
   ✅ `sudo iptables -S DOCKER-USER` shows a jump to a `BVR-CF-…` chain, so only Cloudflare reaches ports 80/443.
4. **S3 lifecycle** (AWS console → **S3** → bucket → **Management** → **Create lifecycle rule**):
   - Rule scope: apply to **all objects**; tick **Expire current versions of objects**.
   - `{{S3_BACKUPS_BUCKET}}`: after **30** days. `{{S3_AUDIT_LOGS_BUCKET}}`: after **365** days.
5. **Restore drill** (monthly, on your PC where the private key lives): `infra/prod/scripts/restore-check.sh` (see its header).

---

### Why the deploy user has only one sudo rule (BD-115)
GitHub uploads as `deploy` into `/var/lib/bvr/upload/<sha>`. `deploy.sh`, running as root, moves the upload under
`/opt/bvr/incoming` (root-owned) before reading it, and refuses links, special files and unsafe archive entries. sudo
resets the environment, so `deploy` cannot redirect the script. `deploy` can still ship any commit's code (that is its
job), so its key lives only in the GitHub `production` secret.
