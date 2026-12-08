# Installing and Configuring WMS Integrated on an Ubuntu 26.04 LTS VPS

This guide takes you from an empty VPS to WMS Integrated running in production: the server hardened, PostgreSQL and
Redis installed, the application and worker running under PM2, nginx serving HTTPS, and daily backups in place.

| | |
|---|---|
| Operating system | Ubuntu Server 26.04 LTS ("Resolute Raccoon"), 64-bit |
| Application | WMS Integrated (Next.js 16, Prisma 7, Auth.js v5, BullMQ) |
| Time needed | about 1.5–2 hours for a first installation |
| Access needed | an account with `sudo` on the VPS, access to your domain's DNS, read access to the code repository |

> **How to read this guide.** Work through the sections in order. Every section ends with a **Verify** step; do not
> move on until its result matches. Values you must replace are written in capitals or as examples such as
> `wms.example.com`. Commands are written for `bash` on the server.

---

## Contents

1. [Architecture and component versions](#1-architecture-and-component-versions)
2. [Prerequisites and VPS size](#2-prerequisites-and-vps-size)
3. [Preparing and hardening the server](#3-preparing-and-hardening-the-server)
4. [Installing Node.js](#4-installing-nodejs)
5. [Installing PostgreSQL 16](#5-installing-postgresql-16)
6. [Installing Redis](#6-installing-redis)
7. [Getting the application code](#7-getting-the-application-code)
8. [Configuring `.env`](#8-configuring-env)
9. [Database migrations, runtime role and initial data](#9-database-migrations-runtime-role-and-initial-data)
10. [Building and running with PM2](#10-building-and-running-with-pm2)
11. [nginx and HTTPS](#11-nginx-and-https)
12. [Verification and first sign-in](#12-verification-and-first-sign-in)
13. [Backup and restore](#13-backup-and-restore)
14. [Day-to-day operations](#14-day-to-day-operations)
15. [Troubleshooting](#15-troubleshooting)
16. [Go-live checklist](#16-go-live-checklist)
- [Appendix A. Environment variable reference](#appendix-a-environment-variable-reference)
- [Appendix B. Quick commands](#appendix-b-quick-commands)
- [Appendix C. Package verification sources](#appendix-c-package-verification-sources)

---

## 1. Architecture and component versions

```
   Browser / scanner / ERP / marketplace
                  │  HTTPS 443
                  ▼
        ┌──────────────────┐
        │  nginx           │  TLS, body size limit, login rate limiter
        └────────┬─────────┘
                 │ http://127.0.0.1:3000
        ┌────────▼─────────┐        ┌─────────────────────┐
        │ wms-web (PM2)    │        │ wms-worker (PM2)    │
        │ next start       │        │ tsx src/worker      │
        │ 2 cluster procs  │        │ outbox → webhook    │
        └───┬──────────┬───┘        └───┬─────────────┬───┘
            │          │                │             │
   ┌────────▼───┐  ┌───▼────────────────▼──┐     ┌─────▼─────────┐
   │ PostgreSQL │  │ Redis                 │     │ ERP / customer│
   │ 16 (data)  │  │ queue, rate limits,   │     │ webhooks      │
   └────────────┘  │ worker heartbeat      │     └───────────────┘
                   └───────────────────────┘
```

* **PostgreSQL is the record.** Redis only carries the queue, the rate-limit counters and the worker heartbeats. If
  Redis goes down, webhook deliveries are delayed but no data is lost.
* **The web application and the worker share one `.env` file.** No secret is written in `ecosystem.config.js`.
* **Two database roles.** `wms_owner` (the owner, used only for migrations and seeding) and `wms_app` (used by the
  running application; it cannot `TRUNCATE`, change the schema, disable triggers, or change ledger and audit rows).
  This matters because the "append-only" guarantee on `stock_ledger` and `audit_logs` is implemented by triggers,
  and the owner of a table can switch triggers off.

| Component | Version used by this guide | Notes |
|---|---|---|
| Ubuntu | 26.04 LTS | supported until April 2031 |
| Node.js | 26.x (official binary from nodejs.org) | the project is developed on Node 26; the declared minimum is `>=22.12.0` |
| PostgreSQL | 16 (PGDG repository) | the version used in development and testing |
| Redis | `redis-server` from the Ubuntu archive (8.0.x) | development used Redis 7; see the note in section 6 |
| nginx | from the Ubuntu archive | |
| PM2 | latest | runs the project's own `ecosystem.config.js` |
| Certificates | Let's Encrypt via `certbot` | |

> **Why not the stock `nodejs` and `postgresql` packages?** According to the package lists, the Ubuntu 26.04
> archive contains Node.js 22.x and PostgreSQL 18.x, both reasonably recent. However, Node.js is in the *universe*
> repository (Canonical does not promise security updates for it without Ubuntu Pro), and all of this project's
> testing runs on PostgreSQL 16. This guide uses the same sources as the test environment. PostgreSQL 18 most
> likely works, but it has **not been tested** with this project; do not choose it in production without first
> running `npm run test:integration` against it.

---

## 2. Prerequisites and VPS size

### 2.1 VPS size

| | Minimum | Recommended |
|---|---|---|
| vCPU | 2 | 4 |
| RAM | 4 GB | 8 GB |
| Disk | 40 GB SSD/NVMe | 80 GB |
| Network | public IPv4 | IPv4 + IPv6 |

`next build` uses a lot of memory. With 4 GB of RAM, create a 2 GB swap file (section 3.6) so the build is not killed by
the kernel. While running, two web processes plus one worker use about 1–1.5 GB.

### 2.2 What must be ready before you start

1. **A domain name** (for example `wms.example.com`) with an **A** record (and an **AAAA** record if you have IPv6)
   pointing to the VPS. A certificate cannot be issued before DNS has propagated. Check with
   `dig +short wms.example.com`.
2. **The VPS provider's firewall** (if any, for example a security group) allows TCP **22, 80, 443**.
3. **Your SSH key** (`ssh-keygen -t ed25519` on your own computer if you do not have one yet).
4. **Read access to the code repository.** Section 7 uses a read-only *deploy key*.
5. **A password manager.** This guide generates several secrets that **you must store outside the server**
   (sections 5, 6 and 8). Losing `ENCRYPTION_KEY` means the webhook signing secrets in the database can no longer be read.

---

## 3. Preparing and hardening the server

The first sign-in is usually as `root` or `ubuntu` (depending on the provider). Everything in this section is done
once.

> **Note on Ubuntu 26.04.** `sudo` is now **sudo-rs**, and the core utilities (`ls`, `cat`, and so on) come from
> **uutils**. The commands in this guide behave as before. If you have old scripts that depend on rarely used
> `sudo` options, test them first.

### 3.1 Update the system and install basic tools

```bash
sudo apt update
sudo apt full-upgrade -y
sudo apt install -y curl git ca-certificates gnupg openssl xz-utils ufw fail2ban unattended-upgrades dnsutils
sudo reboot            # if the kernel was updated; sign in again afterwards
```

### 3.2 Create the administrator account (`deploy`)

Do not work as `root` day to day.

```bash
sudo adduser --gecos "" deploy              # follow the password prompts
sudo usermod -aG sudo deploy
sudo install -d -m 700 -o deploy -g deploy /home/deploy/.ssh
# copy the public key already present on the account you are signed in with:
sudo cp ~/.ssh/authorized_keys /home/deploy/.ssh/authorized_keys
sudo chown deploy:deploy /home/deploy/.ssh/authorized_keys
sudo chmod 600 /home/deploy/.ssh/authorized_keys
```

**Verify (from your own computer, in a new terminal window):** `ssh deploy@VPS_IP` succeeds without an SSH password, and
`sudo whoami` returns `root`. Do not continue until this works.

### 3.3 Lock down SSH

The `01-` file is read before the cloud image's `50-cloud-init.conf`, so our settings win (sshd uses the first
value it finds).

```bash
sudo tee /etc/ssh/sshd_config.d/01-wms-hardening.conf >/dev/null <<'EOF'
PermitRootLogin no
PasswordAuthentication no
KbdInteractiveAuthentication no
PubkeyAuthentication yes
MaxAuthTries 3
LoginGraceTime 30
EOF
sudo sshd -t && sudo systemctl reload ssh
```

**Verify:** open a **second** terminal window and sign in as `deploy` before closing the old one. If it fails, fix it
from the old window. Also check that passwords are really refused:
`ssh -o PubkeyAuthentication=no deploy@VPS_IP` must end with `Permission denied`.

### 3.4 Firewall (UFW)

By default the Next.js application listens on all interfaces (`0.0.0.0`) on port 3000, so the firewall
**must** block that port from the outside. Only SSH, HTTP and HTTPS are opened.

```bash
sudo ufw default deny incoming
sudo ufw default allow outgoing
sudo ufw allow OpenSSH
sudo ufw allow 80/tcp
sudo ufw allow 443/tcp
sudo ufw enable
sudo ufw status verbose
```

If your SSH uses another port, allow that port **before** `ufw enable`, or you will lock yourself out of the server.

### 3.5 Time zone, clock synchronisation, automatic updates, fail2ban

The application stores all times in UTC and displays them in `Asia/Dili`. The server is left on **UTC**.

```bash
sudo timedatectl set-timezone UTC
timedatectl status | grep -E "Time zone|synchronized"     # System clock synchronized: yes

sudo dpkg-reconfigure -plow unattended-upgrades            # choose "Yes"
sudo systemctl enable --now fail2ban
sudo fail2ban-client status sshd
```

Security updates install automatically. **Kernel updates need a manual reboot**; schedule it for a quiet hour
(PM2 and the other services come back by themselves after a reboot if you follow section 10).

### 3.6 Swap (recommended for RAM ≤ 4 GB)

```bash
free -h
sudo fallocate -l 2G /swapfile
sudo chmod 600 /swapfile
sudo mkswap /swapfile
sudo swapon /swapfile
echo '/swapfile none swap sw 0 0' | sudo tee -a /etc/fstab
echo 'vm.swappiness=10' | sudo tee /etc/sysctl.d/99-wms-swap.conf
sudo sysctl --system
```

---

## 4. Installing Node.js

The official binary from nodejs.org is installed into `/usr/local` and verified with a SHA-256 checksum.

```bash
NODE_MAJOR=26
case "$(uname -m)" in
  x86_64)  NODE_ARCH=x64 ;;
  aarch64) NODE_ARCH=arm64 ;;
  *) echo "Unsupported architecture: $(uname -m)"; false ;;
esac

cd "$(mktemp -d)"
BASE="https://nodejs.org/dist/latest-v${NODE_MAJOR}.x"
curl -fsSLO "$BASE/SHASUMS256.txt"
FILE="$(grep -o "node-v[0-9.]*-linux-${NODE_ARCH}\.tar\.xz" SHASUMS256.txt | head -1)"
curl -fsSLO "$BASE/$FILE"
grep " ${FILE}\$" SHASUMS256.txt | sha256sum -c -          # must print: ... OK
sudo tar -xJf "$FILE" -C /usr/local --strip-components=1 --exclude='*.md' --exclude='LICENSE'
cd ~

node -v && npm -v
```

**Verify:** `node -v` prints `v26.x.y`, and `which node` returns `/usr/local/bin/node`.

> **Updating Node.js** later: repeat this block, then `pm2 restart all`. Record the installed version in your
> operations notes. If you prefer Node 24 LTS, set `NODE_MAJOR=24`; the project requires a minimum of 22.12.

---

## 5. Installing PostgreSQL 16

### 5.1 Install from the PGDG repository

The official PostgreSQL repository (`apt.postgresql.org`) provides the `resolute-pgdg` suite for Ubuntu 26.04.

```bash
sudo apt install -y postgresql-common
sudo /usr/share/postgresql-common/pgdg/apt.postgresql.org.sh -y
sudo apt install -y postgresql-16 postgresql-client-16
```

**Verify:**

```bash
psql --version                                   # psql (PostgreSQL) 16.x
sudo systemctl status postgresql --no-pager      # active (exited) is normal; check the cluster below
pg_lsclusters                                    # 16  main  5432  online
```

### 5.2 Basic configuration

Listen on `localhost` only; the database must never be exposed to the internet. The memory values below are for a
4 GB VPS; scale `shared_buffers` to about 25% of RAM and `effective_cache_size` to about 70% of RAM.

```bash
sudo tee /etc/postgresql/16/main/conf.d/90-wms.conf >/dev/null <<'EOF'
listen_addresses = 'localhost'
timezone = 'UTC'
log_timezone = 'UTC'
max_connections = 100
shared_buffers = 1GB
effective_cache_size = 3GB
work_mem = 16MB
maintenance_work_mem = 256MB
log_min_duration_statement = 1000
log_connections = off
EOF
sudo systemctl restart postgresql@16-main
```

### 5.3 Create the secrets and the database

Generate three random passwords. Hexadecimal is chosen so they can be used in URLs without special encoding.

```bash
export OWNER_PW="$(openssl rand -hex 24)"
export APP_PW="$(openssl rand -hex 24)"
export REDIS_PW="$(openssl rand -hex 24)"
printf 'wms_owner : %s\nwms_app   : %s\nredis     : %s\n' "$OWNER_PW" "$APP_PW" "$REDIS_PW"
```

> **Save all three in your password manager now.** These variables only live in this terminal session. If the
> session drops before section 8 is finished, you can reset the database passwords with `ALTER ROLE` (see section
> 15) and generate a new one for Redis.

Create the owner role and the database (the password is passed as a `psql` variable, not written into any other
command history):

```bash
sudo -u postgres psql -v ON_ERROR_STOP=1 -v owner_pw="'$OWNER_PW'" <<'SQL'
CREATE ROLE wms_owner LOGIN PASSWORD :owner_pw NOSUPERUSER NOCREATEDB NOCREATEROLE;
CREATE DATABASE wms OWNER wms_owner ENCODING 'UTF8' TEMPLATE template0;
REVOKE ALL ON DATABASE wms FROM PUBLIC;
ALTER DATABASE wms SET timezone TO 'UTC';
SQL
```

The `wms_app` role is **not** created here; the script `prisma/ops/runtime-role.sql` creates it in section 9, once the
tables exist.

**Verify:**

```bash
PGPASSWORD="$OWNER_PW" psql -h 127.0.0.1 -U wms_owner -d wms -c "SELECT current_user, current_database(), current_setting('TimeZone');"
# current_user = wms_owner | wms | UTC
sudo ss -tlnp | grep 5432                       # only 127.0.0.1:5432 (and ::1), not 0.0.0.0
```

---

## 6. Installing Redis

BullMQ needs the `noeviction` policy so that queued jobs are never silently dropped. Data is protected with AOF.

```bash
sudo apt install -y redis-server

sudo tee -a /etc/redis/redis.conf >/dev/null <<EOF

# ── WMS Integrated ──
bind 127.0.0.1 -::1
protected-mode yes
requirepass ${REDIS_PW}
appendonly yes
maxmemory-policy noeviction
EOF
sudo systemctl restart redis-server
sudo systemctl enable redis-server
```

(In `redis.conf`, when a directive appears twice the last one wins; that is why this block is added at the end of
the file.)

**Verify:**

```bash
REDISCLI_AUTH="$REDIS_PW" redis-cli ping                        # PONG
REDISCLI_AUTH="$REDIS_PW" redis-cli config get maxmemory-policy # noeviction
REDISCLI_AUTH="$REDIS_PW" redis-cli config get appendonly       # yes
redis-cli ping                                                  # NOAUTH Authentication required (without the password it must be refused)
sudo ss -tlnp | grep 6379                                       # only 127.0.0.1 / ::1
```

> **About the version.** The Ubuntu 26.04 package is Redis 8.0.x; WMS development used Redis 7 (`redis:7-alpine`). The
> features in use (BullMQ queues, `INCR`/`EXPIRE`, `PING`, heartbeat keys) have been available since version 6, so
> this jump is not expected to cause problems, but it has **not been tested specifically**. Once the application is
> running (section 12), check the Integrations page: the worker heartbeat must be green and the queue depth must not
> pile up. A compatible alternative in the Ubuntu archive is `valkey-server`; this guide does not use it.

---

## 7. Getting the application code

### 7.1 The `wms` service account

The application runs as an ordinary user with no `sudo` rights and no login password.

```bash
sudo adduser --disabled-password --gecos "WMS service" wms
sudo install -d -o wms -g wms -m 755 /opt/wms
```

### 7.2 Deploy key (read-only access to the repository)

```bash
sudo -iu wms ssh-keygen -t ed25519 -N "" -C "wms-deploy@$(hostname)" -f /home/wms/.ssh/id_ed25519
sudo -iu wms cat /home/wms/.ssh/id_ed25519.pub
```

Copy the line that is printed and add it on your repository hosting service as a **Deploy key with read-only
access** (GitHub: *Settings → Deploy keys → Add deploy key*; do not tick *Allow write access*).

### 7.3 Clone

Replace `REPO_URL` with the SSH address of your repository (for example `git@github.com:ORGANISATION/REPO-NAME.git`).

```bash
sudo -iu wms bash <<'EOF'
set -e
ssh-keyscan -t ed25519 github.com >> ~/.ssh/known_hosts 2>/dev/null   # change the host if it is not GitHub
git clone REPO_URL /opt/wms
cd /opt/wms
git log --oneline -1
EOF
```

> **No Git?** As an alternative, on the development computer run `git archive --format=tar.gz -o wms.tar.gz HEAD`,
> send it with `scp`, then `sudo -u wms tar -xzf wms.tar.gz -C /opt/wms`. Later updates must be repeated by hand.

### 7.4 Install dependencies

`npm ci` installs every dependency exactly as recorded in `package-lock.json`. **Do not use `--omit=dev`**: the build
needs TypeScript, Tailwind and the Prisma CLI, which are listed as devDependencies, and `prisma migrate deploy`
needs the Prisma CLI during updates. `postinstall` runs `prisma generate` automatically.

```bash
sudo -iu wms bash -c 'cd /opt/wms && npm ci'
```

**Verify:** the command finishes without `ERR!`, and `ls /opt/wms/src/generated` shows the Prisma client.

---

## 8. Configuring `.env`

One file, `/opt/wms/.env`, is read by the web application **and** the worker. Do not create a separate
`.env.production`: only Next.js reads it, the worker does not.

> **Important: `NEXT_PUBLIC_APP_URL` is baked in at `next build` time.** Set it to the final HTTPS URL **before** the
> build in section 10. Changing it afterwards requires a rebuild.

The following command runs as `deploy` in the same session as section 5 (the `APP_PW` and `REDIS_PW` variables are
still there). Replace `wms.example.com` with your domain.

```bash
APP_DOMAIN="wms.example.com"

sudo -u wms bash -c 'umask 077; cat > /opt/wms/.env' <<EOF
# ── Application ──
NODE_ENV=production
NEXT_PUBLIC_APP_URL=https://${APP_DOMAIN}
TZ=UTC

# ── Database and queue (the application uses the wms_app role, NOT wms_owner) ──
DATABASE_URL=postgresql://wms_app:${APP_PW}@127.0.0.1:5432/wms?schema=public
REDIS_URL=redis://:${REDIS_PW}@127.0.0.1:6379

# ── Authentication ──
AUTH_SECRET=$(openssl rand -base64 32)
AUTH_TRUST_HOST=true
AUTH_SESSION_MAX_AGE=28800
AUTH_SESSION_ABSOLUTE_MAX_AGE=86400

# ── Encryption of secrets in the database (webhook signing secrets) ──
ENCRYPTION_KEY=$(openssl rand -base64 32)

# ── Behind nginx: exactly one proxy appends to X-Forwarded-For ──
TRUSTED_PROXY_HOPS=1

# ── Integration Hub (defaults; change only if needed) ──
OUTBOX_POLL_INTERVAL_MS=2000
OUTBOX_BATCH_SIZE=50
WEBHOOK_MAX_ATTEMPTS=8
WEBHOOK_BACKOFF_BASE_MS=5000
WEBHOOK_BACKOFF_MAX_MS=3600000
WEBHOOK_TIMEOUT_MS=10000
WEBHOOK_BREAKER_THRESHOLD=10
WEBHOOK_CONCURRENCY=10
IDEMPOTENCY_TTL_HOURS=48
WEBHOOK_ALLOW_PRIVATE_NETWORKS=false
EOF
```

**Verify:**

```bash
sudo ls -l /opt/wms/.env                 # -rw------- wms wms
sudo grep -cE '^[A-Z_]+=$' /opt/wms/.env # 0  (no empty values)
sudo grep -E '^(AUTH_SECRET|ENCRYPTION_KEY)=' /opt/wms/.env
```

> **Store `AUTH_SECRET` and `ENCRYPTION_KEY` in the password manager.** `ENCRYPTION_KEY` encrypts webhook secrets and
> extra headers in the database; without the same key that data cannot be read after a restore onto a new server.
> An `AUTH_SECRET` shorter than 32 characters makes the production application refuse to start.

Things that are **deliberately absent** from the production `.env`:

| Variable | Reason |
|---|---|
| `SEED_USER_PASSWORD`, `SEED_DEMO_DATA`, `SEED_CONFIRM_REAL_DATABASE` | supplied only for the moment of seeding (section 9.4), never stored |
| `POSTGRES_*`, `POSTGRES_PORT`, `REDIS_PORT` | only for the development `docker-compose.yml` |
| The `wms_owner` URL | the owner credentials are not stored on the server; they are typed when migrating |

---

## 9. Database migrations, runtime role and initial data

The **owner** credentials are used for only three things: applying migrations, seeding, and granting rights to
`wms_app`. The password is typed in the terminal and never written to disk.

### 9.1 Apply the migrations (as `wms_owner`)

```bash
sudo -iu wms
cd /opt/wms
```

> **Paste the `read` command on its own.** `read` takes the next line from the terminal; if it is pasted together
> with the commands after it, those lines are swallowed as the "password". Run the single `read` line, type the
> password, press Enter, and only then paste the next lines. The same rule applies in sections 9.3 and 14.2.

```bash
read -rsp "wms_owner password: " OWNER_PW; echo
```

```bash
export DATABASE_URL="postgresql://wms_owner:${OWNER_PW}@127.0.0.1:5432/wms?schema=public"
npx prisma migrate deploy
```

The `DATABASE_URL` value you `export` overrides the contents of `.env` (`dotenv` does not overwrite variables that
already exist), so the migration runs as the owner. **Verify:** the output ends with `All migrations have been
successfully applied.` and a list of migrations (`…_init`, `…_security_hardening`, and so on).

Leave this session open for 9.3 and 9.4 (the `DATABASE_URL` variable is still active).

### 9.2 Create the runtime role `wms_app` (as `postgres`)

In a **second** terminal window (as `deploy`; `APP_PW` is still in the session from section 5, or take it from `.env`):

```bash
APP_PW="${APP_PW:-$(sudo grep -oP '(?<=wms_app:)[0-9a-f]+(?=@)' /opt/wms/.env)}"

sudo -u postgres psql -d wms -v ON_ERROR_STOP=1 \
  -v app_password="'$APP_PW'" \
  -f /opt/wms/prisma/ops/runtime-role.sql
```

This script creates `wms_app` with row read/write rights, revokes `TRUNCATE`/`REFERENCES`/`TRIGGER`, forbids
`UPDATE`/`DELETE` on `stock_ledger` and `audit_logs`, and forbids `DELETE` on the accounting journals.

> **Run this script again every time a migration adds tables** (the update procedure in section 14.2 reminds you).

**Verify:**

```bash
PGPASSWORD="$APP_PW" psql -h 127.0.0.1 -U wms_app -d wms -c "SELECT count(*) FROM warehouses;"      # succeeds (0 rows)
PGPASSWORD="$APP_PW" psql -h 127.0.0.1 -U wms_app -d wms -c "TRUNCATE audit_logs;"                  # must fail: permission denied
PGPASSWORD="$APP_PW" psql -h 127.0.0.1 -U wms_app -d wms -c "DELETE FROM stock_ledger;"             # must fail: permission denied
```

### 9.3 Initial data (seed) on the production database

Go back to the `wms` session from 9.1. Seeding a production database is deliberately conservative:

* it creates only **one administrator account** (`admin@wms.local`, Super Admin role) that **must change its password
  at first sign-in**;
* it creates **no** demo data (fake orders, stock, shipments), demo API keys or demo users;
* it refuses to run without `SEED_CONFIRM_REAL_DATABASE=true`, or with a password shorter than 12 characters or
  equal to the development default password.

The seed still loads **sample master data** (warehouses, zones and bins, suppliers, sample SKUs, sales channels,
couriers and default settings). Review and adjust this data in the *Master data* menu after signing in (section 12.3).

```bash
read -rsp "Initial admin password (min. 12 characters, not the default): " ADMIN_PW; echo
```

```bash
NODE_ENV=production \
SEED_CONFIRM_REAL_DATABASE=true \
SEED_USER_PASSWORD="$ADMIN_PW" \
npx prisma db seed
```

**Verify:** the output mentions `Seeding master data…` and then `Done: N warehouses, … 0 sales orders.`, and does **not**
mention `Seeding demo transactions…` or `API keys`.

### 9.4 Clear the credentials from the session

```bash
unset OWNER_PW ADMIN_PW DATABASE_URL
exit        # leave the wms session
```

---

## 10. Building and running with PM2

### 10.1 Production build

```bash
sudo -iu wms bash -c 'cd /opt/wms && npm run build'
```

The build takes a few minutes and a lot of memory. If the process stops with `Killed`, add swap (section 3.6) and
repeat. **Verify:** the output ends with the route table, and the directory `/opt/wms/.next` exists.

### 10.2 Install PM2 and start

The `ecosystem.config.js` in the repository defines two processes: `wms-web` (`next start`, cluster mode, 2 processes
by default) and `wms-worker` (the Integration Hub worker).

```bash
sudo env "PATH=$PATH" npm install -g pm2
pm2 --version

sudo -iu wms bash <<'EOF'
set -e
cd /opt/wms
mkdir -p logs
pm2 start ecosystem.config.js
pm2 save
pm2 install pm2-logrotate
pm2 set pm2-logrotate:max_size 20M
pm2 set pm2-logrotate:retain 14
pm2 set pm2-logrotate:compress true
pm2 status
EOF
```

Make PM2 come back by itself after a reboot. Run with `sudo` (as root), `pm2 startup` directly creates the systemd
unit `pm2-wms` for the `wms` user:

```bash
sudo env "PATH=$PATH:/usr/local/bin" pm2 startup systemd -u wms --hp /home/wms
sudo -iu wms pm2 save
systemctl is-enabled pm2-wms            # enabled
```

The number of processes can be changed through environment variables **from the shell that runs `pm2`** (not from
`.env`): `WEB_INSTANCES` (default 2), `WORKER_INSTANCES` (default 1), `PORT` (default 3000). Example on a 2 vCPU VPS:
`WEB_INSTANCES=2 pm2 start ecosystem.config.js`.

**Verify:**

```bash
sudo -iu wms pm2 status                                 # wms-web (2x) and wms-worker: online
curl -s http://127.0.0.1:3000/api/health                # {"status":"ok","checks":{"database":true,"redis":true,"worker":true},...}
sudo ss -tlnp | grep ':3000'                            # next is listening on port 3000
sudo ufw status | grep 3000 || echo "port 3000 is not opened in the firewall (correct)"
```

If `status` is `degraded` and `worker` is `false`, wait 30 seconds (the heartbeat) and check again. If `database` is
`false`, see section 15.

> **Optional, stricter:** to make Next listen on loopback only, add `--hostname 127.0.0.1` to `args` in
> `ecosystem.config.js` (`start --hostname 127.0.0.1 --port …`). This changes a file tracked by Git; keep it as a
> local change that you commit yourself, or rely on UFW, which already blocks port 3000.

---

## 11. nginx and HTTPS

Next.js itself recommends a reverse proxy in front of it to deal with malformed requests, slow connections, body
size limits and rate limiting.

### 11.1 Install nginx and certbot

```bash
sudo apt install -y nginx certbot
sudo systemctl enable --now nginx
sudo rm -f /etc/nginx/sites-enabled/default
sudo install -d -o root -g root -m 755 /var/www/certbot
```

### 11.2 Stage A: temporary HTTP configuration to issue the certificate

Set your domain once in this session (the same as `APP_DOMAIN` in section 8):

```bash
APP_DOMAIN="wms.example.com"
```

```bash
sudo tee /etc/nginx/conf.d/wms-http.conf >/dev/null <<EOF
server {
    listen 80;
    listen [::]:80;
    server_name ${APP_DOMAIN};

    location /.well-known/acme-challenge/ { root /var/www/certbot; }
    location / { return 200 "WMS: waiting for the certificate\n"; add_header Content-Type text/plain; }
}
EOF
sudo nginx -t && sudo systemctl reload nginx
```

Issue the certificate (replace the e-mail address):

```bash
sudo certbot certonly --webroot -w /var/www/certbot -d "$APP_DOMAIN" \
  --email admin@example.com --agree-tos --no-eff-email
```

**Verify:** `sudo ls /etc/letsencrypt/live/$APP_DOMAIN/` shows `fullchain.pem` and `privkey.pem`. If it fails, the cause
is almost always that DNS does not yet point to the VPS or port 80 is closed (section 15).

Automatic renewal is run by the `certbot.timer` timer. Install a *hook* so nginx reloads the new certificate:

```bash
sudo install -d /etc/letsencrypt/renewal-hooks/deploy
sudo tee /etc/letsencrypt/renewal-hooks/deploy/reload-nginx.sh >/dev/null <<'EOF'
#!/bin/sh
systemctl reload nginx
EOF
sudo chmod +x /etc/letsencrypt/renewal-hooks/deploy/reload-nginx.sh
systemctl list-timers | grep certbot
sudo certbot renew --dry-run
```

### 11.3 Stage B: production configuration

The rate limiter only watches **POST** requests to the login page and the Auth.js routes (password attempts),
following the project note that per-IP rate limiting for sign-in belongs in the reverse proxy. The application
already locks an account after 5 wrong passwords. The limit is deliberately generous: many warehouse operators can
share one IP address (the warehouse Wi-Fi NAT).

```bash
sudo rm -f /etc/nginx/conf.d/wms-http.conf

sudo tee /etc/nginx/conf.d/wms-ratelimit.conf >/dev/null <<'EOF'
# An empty key is not counted. Only POST (login attempts) is limited.
map $request_method $wms_login_key {
    default "";
    POST    $binary_remote_addr;
}
limit_req_zone $wms_login_key zone=wms_login:10m rate=30r/m;
limit_req_status 429;
EOF

sudo tee /etc/nginx/conf.d/wms.conf >/dev/null <<'EOF'
upstream wms_web {
    server 127.0.0.1:3000;
    keepalive 32;
}

server {
    listen 80;
    listen [::]:80;
    server_name wms.example.com;

    location /.well-known/acme-challenge/ { root /var/www/certbot; }
    location / { return 301 https://$host$request_uri; }
}

server {
    listen 443 ssl;
    listen [::]:443 ssl;
    http2 on;
    server_name wms.example.com;

    ssl_certificate     /etc/letsencrypt/live/wms.example.com/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/wms.example.com/privkey.pem;
    ssl_protocols       TLSv1.2 TLSv1.3;
    ssl_session_cache   shared:SSL:10m;
    ssl_session_timeout 1d;
    ssl_session_tickets off;

    # API request bodies are limited to 1 MB by the application; leave a little room.
    client_max_body_size 2m;
    client_body_timeout  30s;
    client_header_timeout 30s;
    server_tokens off;

    # Security headers (CSP, HSTS, X-Frame-Options, etc.) are already sent by the application.

    location ~ ^/(login|api/auth/) {
        limit_req zone=wms_login burst=20 nodelay;
        include /etc/nginx/snippets/wms-proxy.conf;
    }

    location / {
        include /etc/nginx/snippets/wms-proxy.conf;
    }
}
EOF

sudo tee /etc/nginx/snippets/wms-proxy.conf >/dev/null <<'EOF'
proxy_pass http://wms_web;
proxy_http_version 1.1;
proxy_set_header Connection "";
proxy_set_header Host              $host;
proxy_set_header X-Real-IP         $remote_addr;
proxy_set_header X-Forwarded-For   $proxy_add_x_forwarded_for;
proxy_set_header X-Forwarded-Proto $scheme;
proxy_set_header X-Forwarded-Host  $host;
# Streaming (Suspense) in the App Router: do not buffer responses.
proxy_buffering off;
# The manifest handover is limited to 60 seconds by the application; allow a longer proxy timeout.
proxy_read_timeout 90s;
proxy_send_timeout 90s;
EOF

```

The file above uses `wms.example.com` as an example. Replace it with your domain (`server_name` and both certificate
paths change with it), then test and reload nginx:

```bash
sudo sed -i "s/wms\.example\.com/${APP_DOMAIN}/g" /etc/nginx/conf.d/wms.conf
grep -n "${APP_DOMAIN}" /etc/nginx/conf.d/wms.conf        # server_name (2x) and certificate paths (2x)
sudo nginx -t && sudo systemctl reload nginx
```

**Explanation of the important values**

| Setting | Why |
|---|---|
| `X-Forwarded-For $proxy_add_x_forwarded_for` + `TRUSTED_PROXY_HOPS=1` | the application records in the audit trail the address seen by the trusted proxy, not a value made up by the client. If another proxy sits in front of nginx (for example Cloudflare), raise `TRUSTED_PROXY_HOPS` to 2 |
| `X-Forwarded-Proto`, `Host` | Auth.js (`AUTH_TRUST_HOST=true`) uses them to build URLs and mark cookies as secure; without them, sign-in loops back to the login page |
| `proxy_buffering off` | so Next.js streaming responses reach the browser without being held back |
| `limit_req … burst=20` | prevents back-to-back password guessing from one IP without disturbing the start of a shift |

**Verify:**

```bash
curl -sI http://wms.example.com | head -3                 # 301 to https
curl -sI https://wms.example.com/login | head -5          # HTTP/2 200
curl -sI https://wms.example.com/login | grep -iE 'strict-transport|content-security|x-frame'
curl -s  https://wms.example.com/api/health
```

The three security headers (HSTS, CSP, X-Frame-Options) must appear. Test the TLS quality at
`https://www.ssllabs.com/ssltest/` if you like (target: A).

---

## 12. Verification and first sign-in

### 12.1 Check the system from the server

```bash
sudo -iu wms bash -c 'cd /opt/wms && npm run health -- https://wms.example.com'
echo "exit code: $?"          # 0 = ok, 1 = degraded (Redis or worker problem), 2 = down
```

### 12.2 First sign-in

1. Open `https://wms.example.com`.
2. Sign in as **`admin@wms.local`** with the initial password you typed in section 9.3.
3. The application forces you to the change-password page and signs you out afterwards. New password: 12–128
   characters, containing three of the four character kinds, not a common word, and different from the old one.
   Sign in again with the new password.

### 12.3 First tasks as administrator

The e-mail address is the account's identity and **cannot be changed** after creation, so `admin@wms.local` should
only be used temporarily:

1. **Admin → Users → New user.** Create a personal Super Admin account with a real e-mail address. The system
   generates a temporary password that is shown **once**; the user must change it at first sign-in.
2. Sign in with the new account. Once it works, deactivate `admin@wms.local` (Admin → Users → that account →
   Deactivate). The system refuses to deactivate the last active administrator, so this step is safe only when the
   new account exists.
3. **Admin → Settings.** Check the SLA window, the over-receipt tolerance, the GL accounts and the ABC thresholds.
4. **Master data.** Review the sample warehouses, zones, bins, suppliers, SKUs, channels and couriers from the seed;
   change or deactivate what you do not use, then add your real data.
5. Open **Integrations**: the **worker heartbeat** must be green and the queue empty. That is proof that Redis and
   the worker work.
6. Create the operational users by role (Manager, Controller, Operator, Auditor). See the *User Guide* for the roles
   and permissions of each.

---

## 13. Backup and restore

What must be backed up:

| What | How important | How |
|---|---|---|
| The PostgreSQL database `wms` | **critical**, the only official record | daily `pg_dump` (below) + an off-server copy |
| The contents of `.env` (especially `ENCRYPTION_KEY`, `AUTH_SECRET`) | **critical** | keep in the password manager; do not include in database dumps |
| Redis | low | only queue/counters; jobs left behind are re-sent from PostgreSQL by the worker's sweep |
| nginx, PostgreSQL and Redis configuration | medium | copies of the files under `/etc/...` or this guide's notes |

### 13.1 Automatic daily backup

```bash
sudo tee /usr/local/sbin/wms-backup.sh >/dev/null <<'EOF'
#!/usr/bin/env bash
# Dump the WMS database (custom format, restorable selectively) and delete dumps older than KEEP_DAYS.
set -euo pipefail
DEST=/var/backups/wms
KEEP_DAYS=14
STAMP="$(date -u +%Y%m%dT%H%M%SZ)"

install -d -m 700 -o postgres -g postgres "$DEST"
runuser -u postgres -- pg_dump --format=custom --file="$DEST/wms-$STAMP.dump" wms
runuser -u postgres -- pg_restore --list "$DEST/wms-$STAMP.dump" >/dev/null     # a readable dump = a valid dump
find "$DEST" -name 'wms-*.dump' -mtime +"$KEEP_DAYS" -delete
echo "backup finished: $DEST/wms-$STAMP.dump"
EOF
sudo chmod 750 /usr/local/sbin/wms-backup.sh

sudo tee /etc/systemd/system/wms-backup.service >/dev/null <<'EOF'
[Unit]
Description=WMS database backup

[Service]
Type=oneshot
ExecStart=/usr/local/sbin/wms-backup.sh
EOF

sudo tee /etc/systemd/system/wms-backup.timer >/dev/null <<'EOF'
[Unit]
Description=WMS database backup every day

[Timer]
# 02:30 UTC = 11:30 Dili time. Adjust to your quietest hour.
OnCalendar=*-*-* 02:30:00
RandomizedDelaySec=300
Persistent=true

[Install]
WantedBy=timers.target
EOF

sudo systemctl daemon-reload
sudo systemctl enable --now wms-backup.timer
sudo systemctl start wms-backup.service
journalctl -u wms-backup.service -n 5 --no-pager
ls -lh /var/backups/wms/
systemctl list-timers | grep wms-backup
```

**Verify:** a `wms-….dump` file appears and the timer is listed.

### 13.2 Off-server copy (mandatory)

A backup that exists only on the same VPS is lost together with the VPS. Copy it periodically to other storage:
an object bucket (`rclone`), another server (`rsync` over SSH), or a provider VPS snapshot. Example `rsync` to
another server, run from the same timer or pulled from the destination server:

```bash
sudo rsync -a --delete-after -e "ssh -i /root/.ssh/backup_key" /var/backups/wms/ backup@OTHER_SERVER:/srv/backups/wms/
```

Encrypt the copy if the destination storage is not fully under your control (`gpg`, or `rclone crypt`).

### 13.3 Restore

Practise this procedure on a test VPS before you need it. A restore overwrites the whole database.

```bash
# 1) stop the application so nothing writes during the restore
sudo -iu wms pm2 stop all

# 2) recreate an empty database owned by wms_owner
sudo -u postgres psql -v ON_ERROR_STOP=1 <<'SQL'
DROP DATABASE IF EXISTS wms WITH (FORCE);
CREATE DATABASE wms OWNER wms_owner ENCODING 'UTF8' TEMPLATE template0;
REVOKE ALL ON DATABASE wms FROM PUBLIC;
ALTER DATABASE wms SET timezone TO 'UTC';
SQL

# 3) restore the dump of your choice
sudo -u postgres pg_restore --dbname=wms --no-owner --role=wms_owner /var/backups/wms/wms-DATE.dump

# 4) give the runtime role its rights again (the wms_app password stays the same as in .env)
APP_PW="$(sudo grep -oP '(?<=wms_app:)[0-9a-f]+(?=@)' /opt/wms/.env)"
sudo -u postgres psql -d wms -v ON_ERROR_STOP=1 -v app_password="'$APP_PW'" -f /opt/wms/prisma/ops/runtime-role.sql

# 5) start again and check
sudo -iu wms pm2 start all
curl -s http://127.0.0.1:3000/api/health
sudo -iu wms bash -c 'cd /opt/wms && npm run db:verify'      # integrity checker: ledger ↔ balances ↔ valuation ↔ journals
```

`db:verify` checks the consistency of the data after the restore; a clean result means the recovery is complete.

---

## 14. Day-to-day operations

### 14.1 Everyday commands

```bash
sudo -iu wms pm2 status                   # process state
sudo -iu wms pm2 logs wms-web --lines 100 # web log
sudo -iu wms pm2 logs wms-worker          # worker log
sudo -iu wms pm2 monit                    # live CPU/memory
sudo journalctl -u nginx -n 100 --no-pager
sudo tail -n 100 /var/log/nginx/error.log
sudo -iu wms bash -c 'cd /opt/wms && npm run health -- https://wms.example.com'
```

### 14.2 Updating the application

Do it outside busy hours. Take a backup first, because migrations only go forward (there is no *down migration*).

**Step 1. Backup.**

```bash
sudo systemctl start wms-backup.service
```

**Step 2. Fetch the code and dependencies.**

```bash
sudo -iu wms bash -c 'cd /opt/wms && git fetch --tags && git pull --ff-only && npm ci'
# for a specific version: git checkout vX.Y.Z  (instead of the "git pull --ff-only" part)
```

**Step 3. Apply the migrations as the owner.** Enter the `wms` session, run the `read` line on its own (see the note in
section 9.1), then the rest:

```bash
sudo -iu wms
cd /opt/wms
```

```bash
read -rsp "wms_owner password: " OWNER_PW; echo
```

```bash
DATABASE_URL="postgresql://wms_owner:${OWNER_PW}@127.0.0.1:5432/wms?schema=public" npx prisma migrate deploy
unset OWNER_PW
exit
```

**Step 4. Grant the runtime role its rights on new tables** (as `deploy`):

```bash
APP_PW="$(sudo grep -oP '(?<=wms_app:)[0-9a-f]+(?=@)' /opt/wms/.env)"
sudo -u postgres psql -d wms -v ON_ERROR_STOP=1 -v app_password="'$APP_PW'" -f /opt/wms/prisma/ops/runtime-role.sql
```

**Step 5. Build and reload without downtime** (web: rolling reload; worker: a restart that finishes the deliveries in
progress):

```bash
sudo -iu wms bash -c 'cd /opt/wms && npm run build && pm2 reload ecosystem.config.js --update-env && pm2 save'
```

**Step 6. Check.**

```bash
curl -s https://wms.example.com/api/health
sudo -iu wms pm2 status
```

Notes:

* Users who have a page open during the deploy may see a "Failed to find Server Action" error once; reloading the
  page (Ctrl+F5) resolves it. That is an effect of the new build, not damage.
* `next build` overwrites the `.next` directory that the running processes are reading. Under heavy traffic, schedule
  a short maintenance window or build in a separate directory and swap.
* Changing `NEXT_PUBLIC_APP_URL` or any other `NEXT_PUBLIC_*` variable requires a rebuild.

### 14.3 Rollback

If the new version has problems and **there is no new migration**: `git checkout OLD_TAG`, `npm ci`, `npm run build`,
`pm2 reload ecosystem.config.js`. If the new version **adds migrations**, the old code does not necessarily fit the
new schema; restore the database from the backup taken in step 1 (section 13.3) together with the old code.

### 14.4 Rotating secrets

| Secret | How to change it | Impact |
|---|---|---|
| `wms_app` password | `ALTER ROLE wms_app PASSWORD '…'` as `postgres`, update `.env`, `pm2 reload` | a brief database outage if not done in sequence |
| Redis password | change `requirepass` in `/etc/redis/redis.conf` and `REDIS_URL`, restart Redis then `pm2 restart all` | queue briefly delayed |
| `AUTH_SECRET` | change in `.env`, `pm2 reload` | **all sign-in sessions end** |
| `ENCRYPTION_KEY` | **do not change** without a plan: the webhook secrets in the database are encrypted with this key | webhook endpoints must be recreated |

### 14.5 Minimum monitoring

* Monitor `https://wms.example.com/api/health` from an external service (UptimeRobot, Better Stack or similar).
  HTTP status 200 = ok/degraded, 503 = database down. `?live=1` only proves the process is up.
* Monitor disk space (`df -h`), especially `/var/lib/postgresql` and `/var/backups/wms`.
* Check the **Integrations** page regularly: worker heartbeat, queue depth and the *dead-letter queue*.
* After an `apt upgrade` that updates PostgreSQL, Redis or Node.js: `pm2 restart all` and check `/api/health`.

---

## 15. Troubleshooting

| Symptom | Common cause | Action |
|---|---|---|
| `Invalid environment configuration: • AUTH_SECRET …` at start | `.env` empty or not readable (wrong `cwd`, file permissions) | `sudo -u wms cat /opt/wms/.env` to confirm it is readable; `pm2 logs wms-web` lists the faulty variables |
| `WEBHOOK_ALLOW_PRIVATE_NETWORKS: must be false in production` | the value `true` was copied over from the development `.env` | change it to `false` |
| The build stops with `Killed` | out of memory | add swap (3.6) or raise the VPS RAM |
| `/api/health` → `database: false`, 503 | wrong `DATABASE_URL`/`wms_app` password mismatch, PostgreSQL down, role not created | `sudo systemctl status postgresql@16-main`; test `PGPASSWORD=… psql -h 127.0.0.1 -U wms_app -d wms -c 'select 1'`; repeat 9.2 |
| `permission denied for table …` in the application log | new tables from a migration were not granted | run `runtime-role.sql` again (9.2) |
| `prisma migrate deploy` fails with `permission denied` or `must be owner` | the migration was run with the `wms_app` `DATABASE_URL` | repeat with the `wms_owner` URL (9.1) |
| `ALTER ROLE … permission denied` in `runtime-role.sql` | run as `wms_owner` | run it as `postgres` (`sudo -u postgres psql …`) |
| Seed: `Refusing to seed … SEED_CONFIRM_REAL_DATABASE` | correct: the database is considered "real" | add `SEED_CONFIRM_REAL_DATABASE=true` and a password of at least 12 characters that is not the default |
| Sign-in bounces back to the login page, or the cookie is not stored | the `X-Forwarded-Proto/Host` headers are not forwarded, or `AUTH_TRUST_HOST` is not `true`, or the site is accessed over `http://` | check `snippets/wms-proxy.conf`, `.env`, and use `https://` |
| 502 Bad Gateway from nginx | `wms-web` is down or not ready | `pm2 status`, `curl http://127.0.0.1:3000/api/health`, `pm2 logs wms-web` |
| 429 Too Many Requests on sign-in | the nginx rate limiter (many attempts from one IP) | wait a moment; loosen `rate`/`burst` in `wms-ratelimit.conf` and `wms.conf` if the warehouse shares one IP |
| The audit trail records the proxy IP or `unknown` | `TRUSTED_PROXY_HOPS` does not match the number of proxies | 1 for nginx alone; 2 with Cloudflare in front; 0 without a proxy |
| `/api/health` `degraded`, `worker: false` | `wms-worker` is down or not yet 30 seconds old | `pm2 logs wms-worker`; make sure `REDIS_URL` is correct |
| The Integrations page shows a growing queue | worker down, Redis unreachable, or the target endpoint failing | check the worker log; the *dead-letter queue* holds permanent failures and they can be resent from the UI |
| `NOAUTH Authentication required` on Redis | the password in `REDIS_URL` does not match `requirepass` | make them equal, `pm2 restart all` |
| The certificate cannot be issued | DNS does not yet point to the VPS, port 80 closed, or wrong `server_name` | `dig +short wms.example.com`, `sudo ufw status`, check the provider firewall |
| The application does not come up after a reboot | `pm2 startup` or `pm2 save` was not run | repeat section 10.2 |
| Forgot the `wms_owner` password | not stored on the server (deliberately) | `sudo -u postgres psql -c "ALTER ROLE wms_owner PASSWORD '…'"` |
| Server clock drifts | time synchronisation is off | `timedatectl status`; `sudo systemctl restart systemd-timesyncd` |

---

## 16. Go-live checklist

**Server**
- [ ] SSH sign-in with keys only; `root` and passwords are refused
- [ ] UFW active: only 22, 80, 443; ports 3000, 5432, 6379 are not reachable from outside
- [ ] Server time zone UTC; clock synchronised
- [ ] Automatic updates and fail2ban active; swap present if RAM ≤ 4 GB

**Data**
- [ ] PostgreSQL 16 listens on localhost only; `wms_app` cannot `TRUNCATE`
- [ ] Redis with a password, `noeviction`, AOF on
- [ ] Migrations applied; seed run **without** demo data
- [ ] Daily backup running, an **off-server** copy exists, and a restore has been practised

**Application**
- [ ] `.env` mode 600, `NEXT_PUBLIC_APP_URL` uses `https://`, `TRUSTED_PROXY_HOPS` is correct
- [ ] `AUTH_SECRET` and `ENCRYPTION_KEY` stored in the password manager
- [ ] `pm2 status`: `wms-web` and `wms-worker` online; `pm2 startup` + `pm2 save` were run
- [ ] `/api/health` reports `ok` (database, Redis, worker)
- [ ] HTTPS valid, HTTP redirected, security headers present, `certbot renew --dry-run` succeeds

**Management**
- [ ] A personal Super Admin account created; `admin@wms.local` deactivated
- [ ] Sample master data reviewed and adjusted; SLA/GL/ABC settings checked
- [ ] External monitoring for `/api/health` installed
- [ ] This document and the location of the secrets are known to more than one person

---

## Appendix A. Environment variable reference

Source: `.env.example` and `src/lib/env.ts`. The "Production" column is the value this guide recommends.

| Variable | Required | Production | Notes |
|---|---|---|---|
| `NODE_ENV` | yes | `production` | enforces HSTS, removes `unsafe-eval` from the CSP, rejects `WEBHOOK_ALLOW_PRIVATE_NETWORKS=true` |
| `NEXT_PUBLIC_APP_URL` | yes | `https://DOMAIN` | inlined at build time |
| `TZ` | recommended | `UTC` | the Node process stays on UTC; conversion to Asia/Dili is done by the code |
| `DATABASE_URL` | yes | `wms_app` URL | must be `postgresql://…`; migrations use the `wms_owner` URL typed for the moment |
| `REDIS_URL` | yes | `redis://:PASSWORD@127.0.0.1:6379` | `redis://` or `rediss://` |
| `AUTH_SECRET` | yes | random 32 bytes, base64 | at least 32 characters; production refuses a shorter one |
| `AUTH_TRUST_HOST` | yes behind a proxy | `true` | so Auth.js trusts `Host` and `X-Forwarded-*` from nginx |
| `AUTH_SESSION_MAX_AGE` | no | `28800` | idle session lifetime, 8 hours |
| `AUTH_SESSION_ABSOLUTE_MAX_AGE` | no | `86400` | absolute cap from sign-in, 24 hours |
| `ENCRYPTION_KEY` | yes | random 32 bytes, base64 | must be exactly 32 bytes after decoding; encrypts webhook secrets |
| `TRUSTED_PROXY_HOPS` | no | `1` | number of proxies that append to `X-Forwarded-For` |
| `OUTBOX_POLL_INTERVAL_MS` | no | `2000` | |
| `OUTBOX_BATCH_SIZE` | no | `50` | max. 1000 |
| `WEBHOOK_MAX_ATTEMPTS` | no | `8` | max. 25 |
| `WEBHOOK_BACKOFF_BASE_MS` / `_MAX_MS` | no | `5000` / `3600000` | exponential retry delay |
| `WEBHOOK_TIMEOUT_MS` | no | `10000` | |
| `WEBHOOK_BREAKER_THRESHOLD` | no | `10` | consecutive failures before an endpoint is switched off |
| `WEBHOOK_CONCURRENCY` | no | `10` | simultaneous deliveries per worker process, max. 200 |
| `IDEMPOTENCY_TTL_HOURS` | no | `48` | |
| `API_FEED_SETTLE_MS` | no | `5000` | |
| `WEBHOOK_ALLOW_PRIVATE_NETWORKS` | no | `false` | **must** be `false` in production |
| `SEED_USER_PASSWORD`, `SEED_DEMO_DATA`, `SEED_CONFIRM_REAL_DATABASE` | only when seeding | **not stored** | see section 9.3 |
| `WEB_INSTANCES`, `WORKER_INSTANCES`, `PORT` | no | 2 / 1 / 3000 | read from the shell that runs `pm2`, not from `.env` |

---

## Appendix B. Quick commands

| Goal | Command |
|---|---|
| Process status | `sudo -iu wms pm2 status` |
| Web / worker log | `sudo -iu wms pm2 logs wms-web` / `pm2 logs wms-worker` |
| Reload without downtime | `sudo -iu wms pm2 reload ecosystem.config.js --update-env` |
| Restart everything | `sudo -iu wms pm2 restart all` |
| Health | `curl -s https://DOMAIN/api/health` |
| Manual backup | `sudo systemctl start wms-backup.service` |
| Open psql as superuser | `sudo -u postgres psql -d wms` |
| Check data integrity | `sudo -iu wms bash -c 'cd /opt/wms && npm run db:verify'` |
| Test the nginx configuration | `sudo nginx -t && sudo systemctl reload nginx` |
| Test certificate renewal | `sudo certbot renew --dry-run` |
| Disk usage | `df -h && du -sh /var/lib/postgresql /var/backups/wms` |
| See open ports | `sudo ss -tlnp` and `sudo ufw status verbose` |

---

## Appendix C. Package verification sources

The availability of packages on Ubuntu 26.04 ("resolute") was checked in December 2026. Version numbers change with
security updates; **on your server, always check with `apt policy PACKAGE_NAME`** before installing.

* [Ubuntu 26.04 LTS release notes](https://documentation.ubuntu.com/release-notes/26.04/): support until April 2031, sudo-rs and uutils as defaults.
* [Installing PostgreSQL on Ubuntu (apt.postgresql.org)](https://postgresql.org/download/linux/ubuntu/): the `resolute-pgdg` suite for Ubuntu 26.04.
* [The `redis-server` package for resolute](https://packages.ubuntu.com/resolute/redis-server): 8.0.x, *universe* repository.
* [The `nodejs` source package for resolute](https://packages.ubuntu.com/source/resolute/nodejs): Node.js 22.x, *universe* repository (not used by this guide).
* The Next.js 16 self-hosting guide shipped with the project: `node_modules/next/dist/docs/app/guides/self-hosting.md` (reverse proxy, streaming buffering, environment variables).
* Project documents: `README.md` (sections *Security hardening*, *PM2*, *Health*), `ecosystem.config.js`, `.env.example`, `prisma/ops/runtime-role.sql`.

**Limitations:** this guide was compiled from the project code and the package documentation, not from execution on a
real Ubuntu 26.04 VPS. The commands most worth watching during a first installation are: the `apt.postgresql.org.sh`
script (section 5.1), the `redis-server` unit name (section 6), and the behaviour of `pm2 startup` under sudo-rs
(section 10.2). If anything differs on your server, the error message will be clear, and the troubleshooting
section above covers most cases.
