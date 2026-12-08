# Panduan Instalasi dan Konfigurasi WMS Integrated di VPS Ubuntu 26.04 LTS

Panduan ini membawa Anda dari VPS kosong sampai WMS Integrated berjalan di produksi: server diamankan, PostgreSQL dan
Redis terpasang, aplikasi dan worker berjalan di bawah PM2, nginx melayani HTTPS, dan backup harian aktif.

| | |
|---|---|
| Sistem operasi | Ubuntu Server 26.04 LTS ("Resolute Raccoon"), 64-bit |
| Aplikasi | WMS Integrated (Next.js 16, Prisma 7, Auth.js v5, BullMQ) |
| Waktu pengerjaan | sekitar 1,5–2 jam untuk instalasi pertama |
| Hak akses | akun dengan `sudo` di VPS, akses DNS domain, akses baca ke repositori kode |

> **Cara membaca panduan ini.** Kerjakan bagian demi bagian secara berurutan. Setiap bagian diakhiri dengan perintah
> **Verifikasi**; jangan lanjut sebelum hasilnya sesuai. Nilai yang harus Anda ganti ditulis dengan huruf kapital atau
> contoh seperti `wms.example.com`. Perintah ditulis untuk shell `bash` di server.

---

## Daftar isi

1. [Arsitektur dan versi komponen](#1-arsitektur-dan-versi-komponen)
2. [Prasyarat dan ukuran VPS](#2-prasyarat-dan-ukuran-vps)
3. [Persiapan dan pengamanan server](#3-persiapan-dan-pengamanan-server)
4. [Memasang Node.js](#4-memasang-nodejs)
5. [Memasang PostgreSQL 16](#5-memasang-postgresql-16)
6. [Memasang Redis](#6-memasang-redis)
7. [Mengambil kode aplikasi](#7-mengambil-kode-aplikasi)
8. [Konfigurasi `.env`](#8-konfigurasi-env)
9. [Migrasi database, role runtime, dan data awal](#9-migrasi-database-role-runtime-dan-data-awal)
10. [Build dan menjalankan dengan PM2](#10-build-dan-menjalankan-dengan-pm2)
11. [nginx dan HTTPS](#11-nginx-dan-https)
12. [Verifikasi dan login pertama](#12-verifikasi-dan-login-pertama)
13. [Backup dan restore](#13-backup-dan-restore)
14. [Operasional harian](#14-operasional-harian)
15. [Pemecahan masalah](#15-pemecahan-masalah)
16. [Daftar periksa go-live](#16-daftar-periksa-go-live)
- [Lampiran A. Referensi variabel lingkungan](#lampiran-a-referensi-variabel-lingkungan)
- [Lampiran B. Perintah cepat](#lampiran-b-perintah-cepat)
- [Lampiran C. Sumber verifikasi paket](#lampiran-c-sumber-verifikasi-paket)

---

## 1. Arsitektur dan versi komponen

```
   Browser / scanner / ERP / marketplace
                  │  HTTPS 443
                  ▼
        ┌──────────────────┐
        │  nginx           │  TLS, batas ukuran body, pembatas laju login
        └────────┬─────────┘
                 │ http://127.0.0.1:3000
        ┌────────▼─────────┐        ┌─────────────────────┐
        │ wms-web (PM2)    │        │ wms-worker (PM2)    │
        │ next start       │        │ tsx src/worker      │
        │ 2 proses cluster │        │ outbox → webhook    │
        └───┬──────────┬───┘        └───┬─────────────┬───┘
            │          │                │             │
   ┌────────▼───┐  ┌───▼────────────────▼──┐     ┌─────▼─────────┐
   │ PostgreSQL │  │ Redis                 │     │ ERP / webhook │
   │ 16 (data)  │  │ antrean, rate limit,  │     │ pelanggan     │
   └────────────┘  │ heartbeat worker      │     └───────────────┘
                   └───────────────────────┘
```

* **PostgreSQL adalah catatan resmi.** Redis hanya membawa antrean, penghitung rate limit, dan heartbeat worker. Redis
  yang mati menunda pengiriman webhook tetapi tidak menghilangkan data.
* **Aplikasi web dan worker memakai satu file `.env`.** Rahasia tidak ditulis di `ecosystem.config.js`.
* **Dua role database.** `wms_owner` (pemilik, hanya untuk migrasi dan seed) dan `wms_app` (dipakai aplikasi yang
  berjalan; tidak bisa `TRUNCATE`, mengubah skema, mematikan trigger, atau mengubah baris ledger dan audit). Ini
  penting karena jaminan "append-only" pada `stock_ledger` dan `audit_logs` adalah trigger, yang bisa dimatikan oleh
  pemilik tabel.

| Komponen | Versi yang dipakai panduan ini | Catatan |
|---|---|---|
| Ubuntu | 26.04 LTS | didukung sampai April 2031 |
| Node.js | 26.x (binari resmi nodejs.org) | proyek dikembangkan di Node 26; minimum yang dinyatakan `>=22.12.0` |
| PostgreSQL | 16 (repositori PGDG) | versi yang dipakai pengembangan dan pengujian |
| Redis | `redis-server` dari arsip Ubuntu (8.0.x) | pengembangan memakai Redis 7; lihat catatan di bagian 6 |
| nginx | dari arsip Ubuntu | |
| PM2 | terbaru | menjalankan `ecosystem.config.js` bawaan proyek |
| Sertifikat | Let's Encrypt via `certbot` | |

> **Mengapa bukan paket `nodejs` dan `postgresql` bawaan Ubuntu?** Menurut daftar paketnya, arsip Ubuntu 26.04 memuat
> Node.js 22.x dan PostgreSQL 18.x, keduanya sudah cukup baru. Namun Node.js ada di repositori *universe* (pembaruan keamanannya tidak
> dijanjikan Canonical tanpa Ubuntu Pro), dan seluruh pengujian proyek ini berjalan di PostgreSQL 16. Panduan ini
> memakai sumber yang sama dengan lingkungan uji. PostgreSQL 18 kemungkinan besar bekerja, tetapi **belum diuji** pada
> proyek ini; jangan memilihnya di produksi tanpa menjalankan `npm run test:integration` terhadapnya lebih dulu.

---

## 2. Prasyarat dan ukuran VPS

### 2.1 Ukuran VPS

| | Minimum | Disarankan |
|---|---|---|
| vCPU | 2 | 4 |
| RAM | 4 GB | 8 GB |
| Disk | 40 GB SSD/NVMe | 80 GB |
| Jaringan | IPv4 publik | IPv4 + IPv6 |

`next build` memakai memori besar. Pada RAM 4 GB, buat swap 2 GB (bagian 3.6) supaya build tidak dimatikan kernel.
Pada kondisi berjalan, dua proses web ditambah satu worker memakai sekitar 1–1,5 GB.

### 2.2 Yang harus siap sebelum mulai

1. **Nama domain** (contoh `wms.example.com`) dengan rekaman **A** (dan **AAAA** bila ada IPv6) menuju IP VPS.
   Sertifikat HTTPS tidak bisa diterbitkan sebelum DNS menyebar. Cek dengan `dig +short wms.example.com`.
2. **Firewall penyedia VPS** (bila ada, misalnya security group) mengizinkan TCP **22, 80, 443**.
3. **Kunci SSH** milik Anda (`ssh-keygen -t ed25519` di komputer Anda bila belum punya).
4. **Akses baca ke repositori kode.** Bagian 7 memakai *deploy key* hanya-baca.
5. **Pengelola kata sandi.** Panduan ini menghasilkan beberapa rahasia yang **harus Anda simpan di luar server**
   (bagian 5, 6, 8). Kehilangan `ENCRYPTION_KEY` berarti rahasia penandatanganan webhook di database tidak bisa dibaca lagi.

---

## 3. Persiapan dan pengamanan server

Login pertama biasanya sebagai `root` atau `ubuntu` (tergantung penyedia). Semua langkah di bagian ini dilakukan
sekali.

> **Catatan Ubuntu 26.04.** `sudo` kini adalah **sudo-rs** dan utilitas inti (`ls`, `cat`, dan lain-lain) dari
> **uutils**. Perintah yang dipakai panduan ini bekerja sama seperti sebelumnya. Bila ada skrip lama Anda yang
> bergantung pada opsi `sudo` yang jarang dipakai, uji dulu.

### 3.1 Perbarui sistem dan pasang alat dasar

```bash
sudo apt update
sudo apt full-upgrade -y
sudo apt install -y curl git ca-certificates gnupg openssl xz-utils ufw fail2ban unattended-upgrades dnsutils
sudo reboot            # bila kernel diperbarui; login kembali sesudahnya
```

### 3.2 Buat akun administrator (`deploy`)

Jangan bekerja sehari-hari sebagai `root`.

```bash
sudo adduser --gecos "" deploy              # ikuti permintaan kata sandi
sudo usermod -aG sudo deploy
sudo install -d -m 700 -o deploy -g deploy /home/deploy/.ssh
# salin kunci publik yang sudah ada di akun login saat ini:
sudo cp ~/.ssh/authorized_keys /home/deploy/.ssh/authorized_keys
sudo chown deploy:deploy /home/deploy/.ssh/authorized_keys
sudo chmod 600 /home/deploy/.ssh/authorized_keys
```

**Verifikasi (dari komputer Anda, di jendela terminal baru):** `ssh deploy@IP_VPS` berhasil tanpa kata sandi SSH, dan
`sudo whoami` mengembalikan `root`. Jangan lanjut sebelum ini berhasil.

### 3.3 Kunci SSH

Berkas `01-` dibaca lebih dulu daripada `50-cloud-init.conf` milik image cloud, sehingga pengaturan kita yang menang
(sshd memakai nilai pertama yang ia temukan).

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

**Verifikasi:** buka jendela terminal **kedua** dan login sebagai `deploy` sebelum menutup jendela yang lama. Bila gagal,
perbaiki dari jendela lama. Cek juga bahwa kata sandi benar-benar ditolak:
`ssh -o PubkeyAuthentication=no deploy@IP_VPS` harus berakhir `Permission denied`.

### 3.4 Firewall (UFW)

Aplikasi Next.js mendengarkan semua antarmuka (`0.0.0.0`) pada port 3000 secara bawaan, sehingga firewall
**wajib** memblokir port itu dari luar. Hanya SSH, HTTP, dan HTTPS yang dibuka.

```bash
sudo ufw default deny incoming
sudo ufw default allow outgoing
sudo ufw allow OpenSSH
sudo ufw allow 80/tcp
sudo ufw allow 443/tcp
sudo ufw enable
sudo ufw status verbose
```

Bila SSH Anda memakai port lain, izinkan port itu **sebelum** `ufw enable`, atau Anda terkunci dari server.

### 3.5 Zona waktu, sinkronisasi jam, pembaruan otomatis, fail2ban

Aplikasi menyimpan semua waktu dalam UTC dan menampilkannya dalam `Asia/Dili`. Server dibiarkan di **UTC**.

```bash
sudo timedatectl set-timezone UTC
timedatectl status | grep -E "Time zone|synchronized"     # System clock synchronized: yes

sudo dpkg-reconfigure -plow unattended-upgrades            # pilih "Yes"
sudo systemctl enable --now fail2ban
sudo fail2ban-client status sshd
```

Pembaruan keamanan akan terpasang otomatis. **Pembaruan kernel membutuhkan reboot manual**; jadwalkan reboot pada jam
sepi (PM2 dan layanan lain naik sendiri setelah reboot bila Anda mengikuti bagian 10).

### 3.6 Swap (disarankan untuk RAM ≤ 4 GB)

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

## 4. Memasang Node.js

Binari resmi dari nodejs.org dipasang ke `/usr/local` dan diverifikasi dengan checksum SHA-256.

```bash
NODE_MAJOR=26
case "$(uname -m)" in
  x86_64)  NODE_ARCH=x64 ;;
  aarch64) NODE_ARCH=arm64 ;;
  *) echo "Arsitektur tidak didukung: $(uname -m)"; false ;;
esac

cd "$(mktemp -d)"
BASE="https://nodejs.org/dist/latest-v${NODE_MAJOR}.x"
curl -fsSLO "$BASE/SHASUMS256.txt"
FILE="$(grep -o "node-v[0-9.]*-linux-${NODE_ARCH}\.tar\.xz" SHASUMS256.txt | head -1)"
curl -fsSLO "$BASE/$FILE"
grep " ${FILE}\$" SHASUMS256.txt | sha256sum -c -          # harus mencetak: ... OK
sudo tar -xJf "$FILE" -C /usr/local --strip-components=1 --exclude='*.md' --exclude='LICENSE'
cd ~

node -v && npm -v
```

**Verifikasi:** `node -v` mencetak `v26.x.y`, dan `which node` mengembalikan `/usr/local/bin/node`.

> **Memperbarui Node.js** nanti: ulangi blok ini, lalu `pm2 restart all`. Catat versi yang terpasang di catatan
> operasional Anda. Bila memilih Node 24 LTS, ganti `NODE_MAJOR=24`; proyek mensyaratkan minimum 22.12.

---

## 5. Memasang PostgreSQL 16

### 5.1 Pasang dari repositori PGDG

Repositori resmi PostgreSQL (`apt.postgresql.org`) menyediakan suite `resolute-pgdg` untuk Ubuntu 26.04.

```bash
sudo apt install -y postgresql-common
sudo /usr/share/postgresql-common/pgdg/apt.postgresql.org.sh -y
sudo apt install -y postgresql-16 postgresql-client-16
```

**Verifikasi:**

```bash
psql --version                                   # psql (PostgreSQL) 16.x
sudo systemctl status postgresql --no-pager      # active (exited) wajar; cek klaster di bawah
pg_lsclusters                                    # 16  main  5432  online
```

### 5.2 Konfigurasi dasar

Hanya dengarkan `localhost`; database tidak boleh terbuka ke internet. Nilai memori di bawah untuk VPS 4 GB; skalakan
`shared_buffers` ke ±25% RAM dan `effective_cache_size` ke ±70% RAM.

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

### 5.3 Buat rahasia dan database

Buat tiga kata sandi acak. Format heksadesimal dipilih agar aman dipakai di URL tanpa pengodean khusus.

```bash
export OWNER_PW="$(openssl rand -hex 24)"
export APP_PW="$(openssl rand -hex 24)"
export REDIS_PW="$(openssl rand -hex 24)"
printf 'wms_owner : %s\nwms_app   : %s\nredis     : %s\n' "$OWNER_PW" "$APP_PW" "$REDIS_PW"
```

> **Simpan ketiganya sekarang di pengelola kata sandi Anda.** Variabel ini hanya hidup di sesi terminal ini. Jika sesi
> terputus sebelum bagian 8 selesai, Anda dapat mengatur ulang kata sandi database dengan `ALTER ROLE` (lihat bagian
> 15) dan membuat yang baru untuk Redis.

Buat role pemilik dan database (kata sandi dilewatkan sebagai variabel `psql`, bukan ditulis di riwayat perintah
lain):

```bash
sudo -u postgres psql -v ON_ERROR_STOP=1 -v owner_pw="'$OWNER_PW'" <<'SQL'
CREATE ROLE wms_owner LOGIN PASSWORD :owner_pw NOSUPERUSER NOCREATEDB NOCREATEROLE;
CREATE DATABASE wms OWNER wms_owner ENCODING 'UTF8' TEMPLATE template0;
REVOKE ALL ON DATABASE wms FROM PUBLIC;
ALTER DATABASE wms SET timezone TO 'UTC';
SQL
```

Role `wms_app` **belum** dibuat di sini; skrip `prisma/ops/runtime-role.sql` membuatnya pada bagian 9, setelah tabel ada.

**Verifikasi:**

```bash
PGPASSWORD="$OWNER_PW" psql -h 127.0.0.1 -U wms_owner -d wms -c "SELECT current_user, current_database(), current_setting('TimeZone');"
# current_user = wms_owner | wms | UTC
sudo ss -tlnp | grep 5432                       # hanya 127.0.0.1:5432 (dan ::1), bukan 0.0.0.0
```

---

## 6. Memasang Redis

BullMQ membutuhkan kebijakan `noeviction` agar pekerjaan di antrean tidak pernah dibuang diam-diam. Data diamankan
dengan AOF.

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

(Pada `redis.conf`, bila sebuah direktif muncul dua kali, yang terakhir menang; karena itu blok ini ditambahkan di
akhir berkas.)

**Verifikasi:**

```bash
REDISCLI_AUTH="$REDIS_PW" redis-cli ping                        # PONG
REDISCLI_AUTH="$REDIS_PW" redis-cli config get maxmemory-policy # noeviction
REDISCLI_AUTH="$REDIS_PW" redis-cli config get appendonly       # yes
redis-cli ping                                                  # NOAUTH Authentication required (tanpa sandi harus ditolak)
sudo ss -tlnp | grep 6379                                       # hanya 127.0.0.1 / ::1
```

> **Tentang versi.** Paket Ubuntu 26.04 adalah Redis 8.0.x; pengembangan WMS memakai Redis 7 (`redis:7-alpine`). Fitur
> yang dipakai (antrean BullMQ, `INCR`/`EXPIRE`, `PING`, kunci heartbeat) tersedia sejak versi 6, sehingga lompatan ini
> tidak diharapkan bermasalah, namun **belum diuji khusus**. Setelah aplikasi berjalan (bagian 12), periksa halaman
> Integrations: heartbeat worker harus hijau dan kedalaman antrean tidak menumpuk. Alternatif yang kompatibel di arsip
> Ubuntu adalah `valkey-server`; panduan ini tidak memakainya.

---

## 7. Mengambil kode aplikasi

### 7.1 Akun layanan `wms`

Aplikasi berjalan sebagai pengguna biasa tanpa hak `sudo` dan tanpa kata sandi login.

```bash
sudo adduser --disabled-password --gecos "WMS service" wms
sudo install -d -o wms -g wms -m 755 /opt/wms
```

### 7.2 Deploy key (akses baca-saja ke repositori)

```bash
sudo -iu wms ssh-keygen -t ed25519 -N "" -C "wms-deploy@$(hostname)" -f /home/wms/.ssh/id_ed25519
sudo -iu wms cat /home/wms/.ssh/id_ed25519.pub
```

Salin baris yang tercetak, lalu tambahkan di layanan hosting repositori Anda sebagai **Deploy key dengan akses baca
saja** (GitHub: *Settings → Deploy keys → Add deploy key*; jangan centang *Allow write access*).

### 7.3 Clone

Ganti `REPO_URL` dengan alamat SSH repositori Anda (misalnya `git@github.com:ORGANISASI/NAMA-REPO.git`).

```bash
sudo -iu wms bash <<'EOF'
set -e
ssh-keyscan -t ed25519 github.com >> ~/.ssh/known_hosts 2>/dev/null   # ganti host bila bukan GitHub
git clone REPO_URL /opt/wms
cd /opt/wms
git log --oneline -1
EOF
```

> **Tanpa Git?** Alternatifnya, dari komputer pengembangan jalankan `git archive --format=tar.gz -o wms.tar.gz HEAD`,
> kirim dengan `scp`, lalu `sudo -u wms tar -xzf wms.tar.gz -C /opt/wms`. Pembaruan berikutnya harus diulang manual.

### 7.4 Pasang dependensi

`npm ci` memasang semua dependensi persis sesuai `package-lock.json`. **Jangan memakai `--omit=dev`**: build butuh
TypeScript, Tailwind, dan Prisma CLI yang tercatat sebagai devDependencies, dan `prisma migrate deploy` butuh
Prisma CLI saat pembaruan. `postinstall` otomatis menjalankan `prisma generate`.

```bash
sudo -iu wms bash -c 'cd /opt/wms && npm ci'
```

**Verifikasi:** perintah selesai tanpa `ERR!`, dan `ls /opt/wms/src/generated` menampilkan klien Prisma.

---

## 8. Konfigurasi `.env`

Satu berkas `/opt/wms/.env` dibaca oleh web **dan** worker. Jangan membuat `.env.production` terpisah: hanya Next.js yang
membacanya, sedangkan worker tidak.

> **Penting: `NEXT_PUBLIC_APP_URL` di-"bake" saat `next build`.** Isi dengan URL HTTPS final **sebelum** build di
> bagian 10. Mengubahnya sesudahnya memerlukan build ulang.

Perintah berikut dijalankan sebagai `deploy` di sesi yang sama dengan bagian 5 (variabel `APP_PW` dan `REDIS_PW` masih
ada). Ganti `wms.example.com` dengan domain Anda.

```bash
APP_DOMAIN="wms.example.com"

sudo -u wms bash -c 'umask 077; cat > /opt/wms/.env' <<EOF
# ── Aplikasi ──
NODE_ENV=production
NEXT_PUBLIC_APP_URL=https://${APP_DOMAIN}
TZ=UTC

# ── Database dan antrean (aplikasi memakai role wms_app, BUKAN wms_owner) ──
DATABASE_URL=postgresql://wms_app:${APP_PW}@127.0.0.1:5432/wms?schema=public
REDIS_URL=redis://:${REDIS_PW}@127.0.0.1:6379

# ── Autentikasi ──
AUTH_SECRET=$(openssl rand -base64 32)
AUTH_TRUST_HOST=true
AUTH_SESSION_MAX_AGE=28800
AUTH_SESSION_ABSOLUTE_MAX_AGE=86400

# ── Enkripsi rahasia di database (rahasia penandatanganan webhook) ──
ENCRYPTION_KEY=$(openssl rand -base64 32)

# ── Di belakang nginx: tepat satu proxy menambahkan X-Forwarded-For ──
TRUSTED_PROXY_HOPS=1

# ── Integration Hub (nilai bawaan; ubah hanya bila perlu) ──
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

**Verifikasi:**

```bash
sudo ls -l /opt/wms/.env                 # -rw------- wms wms
sudo grep -cE '^[A-Z_]+=$' /opt/wms/.env # 0  (tidak ada nilai kosong)
sudo grep -E '^(AUTH_SECRET|ENCRYPTION_KEY)=' /opt/wms/.env
```

> **Simpan `AUTH_SECRET` dan `ENCRYPTION_KEY` di pengelola kata sandi.** `ENCRYPTION_KEY` mengenkripsi rahasia webhook
> dan header tambahan di database; tanpa kunci yang sama, data itu tidak dapat dibaca setelah restore ke server baru.
> `AUTH_SECRET` kurang dari 32 karakter akan membuat aplikasi produksi menolak start.

Hal-hal yang **sengaja tidak ada** di `.env` produksi:

| Variabel | Alasan |
|---|---|
| `SEED_USER_PASSWORD`, `SEED_DEMO_DATA`, `SEED_CONFIRM_REAL_DATABASE` | hanya diberikan sesaat saat seed (bagian 9.4), tidak disimpan |
| `POSTGRES_*`, `POSTGRES_PORT`, `REDIS_PORT` | hanya untuk `docker-compose.yml` pengembangan |
| URL `wms_owner` | kredensial pemilik tidak disimpan di server; diketik saat migrasi |

---

## 9. Migrasi database, role runtime, dan data awal

Kredensial **pemilik** hanya dipakai untuk tiga hal: menerapkan migrasi, seed, dan memberi hak ke `wms_app`. Kata
sandinya diketik di terminal dan tidak ditulis ke disk.

### 9.1 Terapkan migrasi (sebagai `wms_owner`)

```bash
sudo -iu wms
cd /opt/wms
```

> **Tempel perintah `read` sendirian.** `read` membaca baris berikutnya dari terminal; bila ia ditempel bersama
> perintah sesudahnya, baris-baris itu ikut tertelan sebagai "kata sandi". Jalankan satu baris `read`, ketik kata
> sandi, tekan Enter, baru tempel baris berikutnya. Aturan yang sama berlaku di bagian 9.3 dan 14.2.

```bash
read -rsp "Kata sandi wms_owner: " OWNER_PW; echo
```

```bash
export DATABASE_URL="postgresql://wms_owner:${OWNER_PW}@127.0.0.1:5432/wms?schema=public"
npx prisma migrate deploy
```

Nilai `DATABASE_URL` yang Anda `export` mengalahkan isi `.env` (`dotenv` tidak menimpa variabel yang sudah ada), jadi
migrasi berjalan sebagai pemilik. **Verifikasi:** keluaran berakhir dengan `All migrations have been successfully
applied.` dan daftar migrasi (`…_init`, `…_security_hardening`, dan seterusnya).

Biarkan sesi ini terbuka untuk 9.3 dan 9.4 (variabel `DATABASE_URL` masih aktif).

### 9.2 Buat role runtime `wms_app` (sebagai `postgres`)

Di jendela terminal **kedua** (sebagai `deploy`; `APP_PW` masih ada di sesi bagian 5, atau ambil dari `.env`):

```bash
APP_PW="${APP_PW:-$(sudo grep -oP '(?<=wms_app:)[0-9a-f]+(?=@)' /opt/wms/.env)}"

sudo -u postgres psql -d wms -v ON_ERROR_STOP=1 \
  -v app_password="'$APP_PW'" \
  -f /opt/wms/prisma/ops/runtime-role.sql
```

Skrip ini membuat `wms_app` dengan hak baca-tulis baris, mencabut `TRUNCATE`/`REFERENCES`/`TRIGGER`, melarang
`UPDATE`/`DELETE` pada `stock_ledger` dan `audit_logs`, dan melarang `DELETE` pada jurnal akuntansi.

> **Jalankan skrip ini lagi setiap kali sebuah migrasi menambah tabel** (pembaruan di bagian 14.2 mengingatkan Anda).

**Verifikasi:**

```bash
PGPASSWORD="$APP_PW" psql -h 127.0.0.1 -U wms_app -d wms -c "SELECT count(*) FROM warehouses;"      # berhasil (0 baris)
PGPASSWORD="$APP_PW" psql -h 127.0.0.1 -U wms_app -d wms -c "TRUNCATE audit_logs;"                  # harus: permission denied
PGPASSWORD="$APP_PW" psql -h 127.0.0.1 -U wms_app -d wms -c "DELETE FROM stock_ledger;"             # harus: permission denied
```

### 9.3 Data awal (seed) pada database produksi

Kembali ke sesi `wms` dari 9.1. Seed pada database produksi dirancang konservatif:

* hanya membuat **satu akun administrator** (`admin@wms.local`, peran Super Admin) yang **wajib mengganti kata sandi
  saat login pertama**;
* **tidak** membuat data demo (pesanan, stok, pengiriman palsu), kunci API demo, atau pengguna demo;
* menolak berjalan tanpa `SEED_CONFIRM_REAL_DATABASE=true`, atau dengan kata sandi kurang dari 12 karakter atau sama
  dengan kata sandi bawaan pengembangan.

Seed tetap memuat **data induk contoh** (gudang, zona dan bin, pemasok, SKU contoh, kanal penjualan, kurir, dan
pengaturan bawaan). Tinjau dan sesuaikan data ini lewat menu *Master data* setelah login (bagian 12.3).

```bash
read -rsp "Kata sandi awal admin (min. 12 karakter, bukan bawaan): " ADMIN_PW; echo
```

```bash
NODE_ENV=production \
SEED_CONFIRM_REAL_DATABASE=true \
SEED_USER_PASSWORD="$ADMIN_PW" \
npx prisma db seed
```

**Verifikasi:** keluaran menyebut `Seeding master data…` lalu `Done: N warehouses, … 0 sales orders.` dan **tidak**
menyebut `Seeding demo transactions…` atau `API keys`.

### 9.4 Bersihkan kredensial dari sesi

```bash
unset OWNER_PW ADMIN_PW DATABASE_URL
exit        # keluar dari sesi wms
```

---

## 10. Build dan menjalankan dengan PM2

### 10.1 Build produksi

```bash
sudo -iu wms bash -c 'cd /opt/wms && npm run build'
```

Build memakan beberapa menit dan banyak memori. Jika proses berhenti dengan `Killed`, tambahkan swap (bagian 3.6) dan
ulangi. **Verifikasi:** keluaran berakhir dengan tabel rute, dan direktori `/opt/wms/.next` ada.

### 10.2 Pasang PM2 dan jalankan

`ecosystem.config.js` di repositori mendefinisikan dua proses: `wms-web` (`next start`, mode cluster, default 2 proses)
dan `wms-worker` (worker Integration Hub).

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

Atur agar PM2 naik sendiri setelah reboot. Dijalankan dengan `sudo` (sebagai root), perintah `pm2 startup` langsung
membuat unit systemd `pm2-wms` untuk pengguna `wms`:

```bash
sudo env "PATH=$PATH:/usr/local/bin" pm2 startup systemd -u wms --hp /home/wms
sudo -iu wms pm2 save
systemctl is-enabled pm2-wms            # enabled
```

Jumlah proses dapat diubah lewat variabel lingkungan **dari shell yang menjalankan `pm2`** (bukan dari `.env`):
`WEB_INSTANCES` (default 2), `WORKER_INSTANCES` (default 1), `PORT` (default 3000). Contoh pada VPS 2 vCPU:
`WEB_INSTANCES=2 pm2 start ecosystem.config.js`.

**Verifikasi:**

```bash
sudo -iu wms pm2 status                                 # wms-web (2x) dan wms-worker: online
curl -s http://127.0.0.1:3000/api/health                # {"status":"ok","checks":{"database":true,"redis":true,"worker":true},...}
sudo ss -tlnp | grep ':3000'                            # next mendengarkan di port 3000
sudo ufw status | grep 3000 || echo "port 3000 tidak dibuka di firewall (benar)"
```

Jika `status` adalah `degraded` dan `worker` `false`, tunggu 30 detik (heartbeat) lalu cek lagi. Jika
`database` `false`, lihat bagian 15.

> **Opsional, lebih ketat:** agar Next hanya mendengarkan loopback, tambahkan `--hostname 127.0.0.1` ke `args` pada
> `ecosystem.config.js` (`start --hostname 127.0.0.1 --port …`). Ini mengubah berkas yang dilacak Git; simpan sebagai
> perubahan lokal yang Anda commit sendiri, atau andalkan UFW yang sudah memblokir port 3000.

---

## 11. nginx dan HTTPS

Next.js sendiri menyarankan reverse proxy di depannya untuk menangani permintaan yang cacat, koneksi lambat, batas
ukuran body, dan pembatasan laju.

### 11.1 Pasang nginx dan certbot

```bash
sudo apt install -y nginx certbot
sudo systemctl enable --now nginx
sudo rm -f /etc/nginx/sites-enabled/default
sudo install -d -o root -g root -m 755 /var/www/certbot
```

### 11.2 Tahap A: konfigurasi HTTP sementara untuk menerbitkan sertifikat

Atur domain Anda sekali di sesi ini (sama dengan `APP_DOMAIN` pada bagian 8):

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
    location / { return 200 "WMS: menunggu sertifikat\n"; add_header Content-Type text/plain; }
}
EOF
sudo nginx -t && sudo systemctl reload nginx
```

Terbitkan sertifikat (ganti domain dan email):

```bash
sudo certbot certonly --webroot -w /var/www/certbot -d "$APP_DOMAIN" \
  --email admin@example.com --agree-tos --no-eff-email
```

**Verifikasi:** `sudo ls /etc/letsencrypt/live/$APP_DOMAIN/` menampilkan `fullchain.pem` dan `privkey.pem`. Jika gagal,
penyebab hampir selalu DNS belum menunjuk ke VPS atau port 80 tertutup (bagian 15).

Perpanjangan otomatis dijalankan timer `certbot.timer`. Pasang *hook* agar nginx memuat ulang sertifikat baru:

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

### 11.3 Tahap B: konfigurasi produksi

Pembatas laju hanya memantau **POST** ke halaman login dan rute Auth.js (percobaan kata sandi), sesuai catatan proyek bahwa
pembatasan per-IP untuk login berada di reverse proxy. Aplikasi sudah mengunci akun setelah 5 kata sandi salah.
Batasnya sengaja longgar: banyak operator gudang bisa berbagi satu alamat IP (NAT Wi-Fi gudang).

```bash
sudo rm -f /etc/nginx/conf.d/wms-http.conf

sudo tee /etc/nginx/conf.d/wms-ratelimit.conf >/dev/null <<'EOF'
# Kunci kosong = tidak dihitung. Hanya POST (percobaan login) yang dibatasi.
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

    # Badan permintaan API dibatasi aplikasi pada 1 MB; beri sedikit ruang.
    client_max_body_size 2m;
    client_body_timeout  30s;
    client_header_timeout 30s;
    server_tokens off;

    # Header keamanan (CSP, HSTS, X-Frame-Options, dll.) sudah dikirim oleh aplikasi.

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
# Streaming (Suspense) di App Router: jangan buffer respons.
proxy_buffering off;
# Serah terima manifest dibatasi 60 detik oleh aplikasi; beri jeda proxy yang lebih panjang.
proxy_read_timeout 90s;
proxy_send_timeout 90s;
EOF

```

Berkas di atas memakai `wms.example.com` sebagai contoh. Ganti dengan domain Anda (`server_name` dan kedua jalur
sertifikat ikut berubah), lalu uji dan muat ulang nginx:

```bash
sudo sed -i "s/wms\.example\.com/${APP_DOMAIN}/g" /etc/nginx/conf.d/wms.conf
grep -n "${APP_DOMAIN}" /etc/nginx/conf.d/wms.conf        # server_name (2x) dan jalur sertifikat (2x)
sudo nginx -t && sudo systemctl reload nginx
```

**Penjelasan nilai penting**

| Pengaturan | Mengapa |
|---|---|
| `X-Forwarded-For $proxy_add_x_forwarded_for` + `TRUSTED_PROXY_HOPS=1` | aplikasi mencatat alamat yang dilihat proxy tepercaya di jejak audit, bukan nilai yang dikarang klien. Bila ada proxy lain di depan nginx (misalnya Cloudflare), naikkan `TRUSTED_PROXY_HOPS` menjadi 2 |
| `X-Forwarded-Proto`, `Host` | Auth.js (`AUTH_TRUST_HOST=true`) memakainya untuk menyusun URL dan menandai cookie sebagai aman; tanpanya login berputar kembali ke halaman login |
| `proxy_buffering off` | agar respons streaming Next.js sampai ke browser tanpa tertahan |
| `limit_req … burst=20` | mencegah tebakan kata sandi beruntun dari satu IP tanpa mengganggu awal shift |

**Verifikasi:**

```bash
curl -sI http://wms.example.com | head -3                 # 301 ke https
curl -sI https://wms.example.com/login | head -5          # HTTP/2 200
curl -sI https://wms.example.com/login | grep -iE 'strict-transport|content-security|x-frame'
curl -s  https://wms.example.com/api/health
```

Tiga header keamanan (HSTS, CSP, X-Frame-Options) harus muncul. Uji kualitas TLS di
`https://www.ssllabs.com/ssltest/` bila perlu (target: A).

---

## 12. Verifikasi dan login pertama

### 12.1 Cek sistem dari server

```bash
sudo -iu wms bash -c 'cd /opt/wms && npm run health -- https://wms.example.com'
echo "exit code: $?"          # 0 = ok, 1 = degraded (Redis atau worker bermasalah), 2 = down
```

### 12.2 Login pertama

1. Buka `https://wms.example.com`.
2. Masuk sebagai **`admin@wms.local`** dengan kata sandi awal yang Anda ketik pada bagian 9.3.
3. Aplikasi memaksa Anda ke halaman ganti kata sandi dan mengeluarkan Anda sesudahnya. Kata sandi baru: 12–128
   karakter, mengandung tiga dari empat jenis karakter, bukan kata umum, dan berbeda dari yang lama. Masuk kembali
   dengan kata sandi baru.

### 12.3 Pekerjaan awal sebagai administrator

Email adalah identitas akun dan **tidak dapat diubah** setelah dibuat, jadi `admin@wms.local` sebaiknya hanya
dipakai sementara:

1. **Admin → Users → New user.** Buat akun Super Admin pribadi dengan email sungguhan. Sistem membuat kata sandi
   sementara yang ditampilkan **sekali**; pengguna wajib menggantinya saat login pertama.
2. Masuk dengan akun baru. Setelah berfungsi, nonaktifkan `admin@wms.local` (Admin → Users → akun tersebut →
   Deactivate). Sistem menolak menonaktifkan administrator aktif terakhir, jadi langkah ini aman hanya bila akun baru sudah ada.
3. **Admin → Settings.** Periksa jendela SLA, toleransi penerimaan berlebih, akun GL, dan ambang ABC.
4. **Master data.** Tinjau gudang, zona, bin, pemasok, SKU, kanal, dan kurir contoh dari seed; ubah atau
   nonaktifkan yang tidak dipakai, lalu tambahkan data nyata Anda.
5. Buka **Integrations**: **heartbeat worker** harus hijau dan antrean kosong. Itu bukti Redis dan worker berfungsi.
6. Buat pengguna operasional sesuai peran (Manager, Controller, Operator, Auditor). Lihat *Panduan Pengguna* untuk
   peran dan izin masing-masing.

---

## 13. Backup dan restore

Yang harus dicadangkan:

| Apa | Seberapa penting | Cara |
|---|---|---|
| Database PostgreSQL `wms` | **kritis**, satu-satunya catatan resmi | `pg_dump` harian (di bawah) + salinan di luar server |
| Isi `.env` (khususnya `ENCRYPTION_KEY`, `AUTH_SECRET`) | **kritis** | simpan di pengelola kata sandi; jangan ikut dump database |
| Redis | rendah | hanya antrean/penghitung; pekerjaan tertinggal dikirim ulang oleh sapuan worker dari PostgreSQL |
| Konfigurasi nginx, PostgreSQL, Redis | sedang | salinan berkas di `/etc/...` atau catatan panduan ini |

### 13.1 Backup harian otomatis

```bash
sudo tee /usr/local/sbin/wms-backup.sh >/dev/null <<'EOF'
#!/usr/bin/env bash
# Dump database WMS (format custom, dapat dipulihkan selektif) dan hapus yang lebih tua dari KEEP_DAYS.
set -euo pipefail
DEST=/var/backups/wms
KEEP_DAYS=14
STAMP="$(date -u +%Y%m%dT%H%M%SZ)"

install -d -m 700 -o postgres -g postgres "$DEST"
runuser -u postgres -- pg_dump --format=custom --file="$DEST/wms-$STAMP.dump" wms
runuser -u postgres -- pg_restore --list "$DEST/wms-$STAMP.dump" >/dev/null     # dump terbaca = valid
find "$DEST" -name 'wms-*.dump' -mtime +"$KEEP_DAYS" -delete
echo "backup selesai: $DEST/wms-$STAMP.dump"
EOF
sudo chmod 750 /usr/local/sbin/wms-backup.sh

sudo tee /etc/systemd/system/wms-backup.service >/dev/null <<'EOF'
[Unit]
Description=Backup database WMS

[Service]
Type=oneshot
ExecStart=/usr/local/sbin/wms-backup.sh
EOF

sudo tee /etc/systemd/system/wms-backup.timer >/dev/null <<'EOF'
[Unit]
Description=Backup database WMS setiap hari

[Timer]
# 02:30 UTC = 11:30 waktu Dili. Sesuaikan dengan jam paling sepi.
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

**Verifikasi:** muncul berkas `wms-….dump` dan timer terdaftar.

### 13.2 Salinan di luar server (wajib)

Backup yang hanya ada di VPS yang sama hilang bersama VPS-nya. Salin berkala ke penyimpanan lain: bucket objek
(`rclone`), server lain (`rsync` lewat SSH), atau snapshot VPS dari penyedia. Contoh `rsync` ke server lain, dijalankan
dari timer yang sama atau dari server tujuan yang menarik data:

```bash
sudo rsync -a --delete-after -e "ssh -i /root/.ssh/backup_key" /var/backups/wms/ backup@SERVER_LAIN:/srv/backups/wms/
```

Enkripsi salinan bila penyimpanan tujuan tidak sepenuhnya Anda kuasai (`gpg`, atau fitur enkripsi `rclone crypt`).

### 13.3 Restore

Latih prosedur ini di VPS uji sebelum Anda membutuhkannya. Pemulihan menimpa seluruh database.

```bash
# 1) hentikan aplikasi agar tidak ada penulisan saat restore
sudo -iu wms pm2 stop all

# 2) buat ulang database kosong milik wms_owner
sudo -u postgres psql -v ON_ERROR_STOP=1 <<'SQL'
DROP DATABASE IF EXISTS wms WITH (FORCE);
CREATE DATABASE wms OWNER wms_owner ENCODING 'UTF8' TEMPLATE template0;
REVOKE ALL ON DATABASE wms FROM PUBLIC;
ALTER DATABASE wms SET timezone TO 'UTC';
SQL

# 3) pulihkan dump pilihan Anda
sudo -u postgres pg_restore --dbname=wms --no-owner --role=wms_owner /var/backups/wms/wms-TANGGAL.dump

# 4) beri hak role runtime lagi (kata sandi wms_app tetap yang sama dengan di .env)
APP_PW="$(sudo grep -oP '(?<=wms_app:)[0-9a-f]+(?=@)' /opt/wms/.env)"
sudo -u postgres psql -d wms -v ON_ERROR_STOP=1 -v app_password="'$APP_PW'" -f /opt/wms/prisma/ops/runtime-role.sql

# 5) jalankan kembali dan periksa
sudo -iu wms pm2 start all
curl -s http://127.0.0.1:3000/api/health
sudo -iu wms bash -c 'cd /opt/wms && npm run db:verify'      # pemeriksa integritas ledger ↔ saldo ↔ valuasi ↔ jurnal
```

`db:verify` memeriksa konsistensi data setelah restore; hasil bersih berarti pemulihan utuh.

---

## 14. Operasional harian

### 14.1 Perintah sehari-hari

```bash
sudo -iu wms pm2 status                   # keadaan proses
sudo -iu wms pm2 logs wms-web --lines 100 # log web
sudo -iu wms pm2 logs wms-worker          # log worker
sudo -iu wms pm2 monit                    # CPU/memori langsung
sudo journalctl -u nginx -n 100 --no-pager
sudo tail -n 100 /var/log/nginx/error.log
sudo -iu wms bash -c 'cd /opt/wms && npm run health -- https://wms.example.com'
```

### 14.2 Memperbarui aplikasi

Lakukan di luar jam sibuk. Siapkan dulu cadangan, karena migrasi hanya maju (tidak ada *down migration*).

**Langkah 1. Backup.**

```bash
sudo systemctl start wms-backup.service
```

**Langkah 2. Ambil kode dan dependensi.**

```bash
sudo -iu wms bash -c 'cd /opt/wms && git fetch --tags && git pull --ff-only && npm ci'
# untuk versi tertentu: git checkout vX.Y.Z  (gantikan bagian "git pull --ff-only")
```

**Langkah 3. Terapkan migrasi sebagai pemilik.** Masuk ke sesi `wms`, jalankan baris `read` sendirian (lihat catatan di
bagian 9.1), lalu sisanya:

```bash
sudo -iu wms
cd /opt/wms
```

```bash
read -rsp "Kata sandi wms_owner: " OWNER_PW; echo
```

```bash
DATABASE_URL="postgresql://wms_owner:${OWNER_PW}@127.0.0.1:5432/wms?schema=public" npx prisma migrate deploy
unset OWNER_PW
exit
```

**Langkah 4. Beri hak role runtime atas tabel baru** (sebagai `deploy`):

```bash
APP_PW="$(sudo grep -oP '(?<=wms_app:)[0-9a-f]+(?=@)' /opt/wms/.env)"
sudo -u postgres psql -d wms -v ON_ERROR_STOP=1 -v app_password="'$APP_PW'" -f /opt/wms/prisma/ops/runtime-role.sql
```

**Langkah 5. Build dan muat ulang tanpa henti** (web: reload bergulir; worker: restart yang menyelesaikan pengiriman
yang sedang berjalan):

```bash
sudo -iu wms bash -c 'cd /opt/wms && npm run build && pm2 reload ecosystem.config.js --update-env && pm2 save'
```

**Langkah 6. Periksa.**

```bash
curl -s https://wms.example.com/api/health
sudo -iu wms pm2 status
```

Catatan:

* Pengguna yang sedang membuka halaman saat deploy bisa melihat sekali kesalahan "Failed to find Server Action";
  muat ulang halaman (Ctrl+F5) menyelesaikannya. Itu efek build baru, bukan kerusakan.
* `next build` menimpa `.next` yang sedang dibaca proses yang berjalan. Pada lalu lintas tinggi, jadwalkan jendela
  pemeliharaan singkat atau build di direktori terpisah lalu tukar.
* Perubahan `NEXT_PUBLIC_APP_URL` atau variabel `NEXT_PUBLIC_*` lainnya memerlukan build ulang.

### 14.3 Rollback

Jika versi baru bermasalah dan **tidak ada migrasi baru**: `git checkout TAG_LAMA`, `npm ci`, `npm run build`,
`pm2 reload ecosystem.config.js`. Jika versi baru **menambah migrasi**, kode lama belum tentu cocok dengan skema yang
baru; pulihkan database dari backup yang diambil di langkah 1 (bagian 13.3) bersama kode lama.

### 14.4 Rotasi rahasia

| Rahasia | Cara mengganti | Dampak |
|---|---|---|
| Kata sandi `wms_app` | `ALTER ROLE wms_app PASSWORD '…'` sebagai `postgres`, ubah `.env`, `pm2 reload` | sesaat tanpa DB bila tidak berurutan |
| Kata sandi Redis | ubah `requirepass` di `/etc/redis/redis.conf` dan `REDIS_URL`, restart Redis lalu `pm2 restart all` | antrean tertunda sebentar |
| `AUTH_SECRET` | ubah di `.env`, `pm2 reload` | **semua sesi login berakhir** |
| `ENCRYPTION_KEY` | **jangan ganti** tanpa rencana: rahasia webhook di database dienkripsi dengan kunci ini | endpoint webhook harus dibuat ulang |

### 14.5 Pemantauan minimum

* Pantau `https://wms.example.com/api/health` dari layanan eksternal (UptimeRobot, Better Stack, atau sejenisnya).
  Status HTTP 200 = ok/degraded, 503 = database mati. `?live=1` hanya membuktikan proses hidup.
* Pantau ruang disk (`df -h`), terutama `/var/lib/postgresql` dan `/var/backups/wms`.
* Periksa halaman **Integrations** secara berkala: heartbeat worker, kedalaman antrean, dan *dead-letter queue*.
* Setelah `apt upgrade` yang memperbarui PostgreSQL, Redis, atau Node.js: `pm2 restart all` dan cek `/api/health`.

---

## 15. Pemecahan masalah

| Gejala | Penyebab umum | Tindakan |
|---|---|---|
| `Invalid environment configuration: • AUTH_SECRET …` saat start | `.env` kosong atau tidak terbaca (`cwd` salah, izin berkas) | `sudo -u wms cat /opt/wms/.env` untuk memastikan terbaca; `pm2 logs wms-web` memuat daftar variabel yang salah |
| `WEBHOOK_ALLOW_PRIVATE_NETWORKS: must be false in production` | nilai `true` ikut tersalin dari `.env` pengembangan | ubah ke `false` |
| Build berhenti dengan `Killed` | kehabisan memori | tambah swap (3.6) atau naikkan RAM VPS |
| `/api/health` → `database: false`, 503 | `DATABASE_URL` salah/kata sandi `wms_app` tidak cocok, PostgreSQL mati, role belum dibuat | `sudo systemctl status postgresql@16-main`; uji `PGPASSWORD=… psql -h 127.0.0.1 -U wms_app -d wms -c 'select 1'`; ulangi 9.2 |
| `permission denied for table …` di log aplikasi | tabel baru dari migrasi belum diberi hak | jalankan `runtime-role.sql` lagi (9.2) |
| `prisma migrate deploy` gagal dengan `permission denied` atau `must be owner` | migrasi dijalankan dengan `DATABASE_URL` milik `wms_app` | ulangi dengan URL `wms_owner` (9.1) |
| `ALTER ROLE … permission denied` pada `runtime-role.sql` | dijalankan sebagai `wms_owner` | jalankan sebagai `postgres` (`sudo -u postgres psql …`) |
| Seed: `Refusing to seed … SEED_CONFIRM_REAL_DATABASE` | benar: database dianggap "nyata" | tambah `SEED_CONFIRM_REAL_DATABASE=true` dan kata sandi ≥ 12 karakter yang bukan bawaan |
| Login memantul kembali ke halaman login, atau cookie tidak tersimpan | header `X-Forwarded-Proto/Host` tidak diteruskan, atau `AUTH_TRUST_HOST` bukan `true`, atau mengakses lewat `http://` | cek `snippets/wms-proxy.conf`, `.env`, dan akses lewat `https://` |
| 502 Bad Gateway dari nginx | `wms-web` mati atau belum siap | `pm2 status`, `curl http://127.0.0.1:3000/api/health`, `pm2 logs wms-web` |
| 429 Too Many Requests saat login | pembatas laju nginx (banyak percobaan dari satu IP) | tunggu sebentar; longgarkan `rate`/`burst` di `wms-ratelimit.conf` dan `wms.conf` bila gudang berbagi satu IP |
| Jejak audit mencatat IP proxy atau `unknown` | `TRUSTED_PROXY_HOPS` tidak cocok dengan jumlah proxy | 1 untuk nginx saja; 2 bila ada Cloudflare di depan; 0 bila tanpa proxy |
| `/api/health` `degraded`, `worker: false` | `wms-worker` mati atau belum 30 detik | `pm2 logs wms-worker`; pastikan `REDIS_URL` benar |
| Halaman Integrations menunjukkan antrean menumpuk | worker mati, Redis tak terjangkau, atau endpoint tujuan gagal | lihat log worker; *dead-letter queue* menampung yang gagal permanen dan dapat dikirim ulang dari UI |
| `NOAUTH Authentication required` pada Redis | kata sandi di `REDIS_URL` tidak cocok dengan `requirepass` | samakan keduanya, `pm2 restart all` |
| Sertifikat gagal terbit | DNS belum menunjuk ke VPS, port 80 tertutup, atau `server_name` salah | `dig +short wms.example.com`, `sudo ufw status`, cek firewall penyedia |
| Setelah reboot, aplikasi tidak naik | `pm2 startup` atau `pm2 save` belum dijalankan | ulangi bagian 10.2 |
| Lupa kata sandi `wms_owner` | tidak disimpan di server (sengaja) | `sudo -u postgres psql -c "ALTER ROLE wms_owner PASSWORD '…'"` |
| Jam server melenceng | sinkronisasi waktu mati | `timedatectl status`; `sudo systemctl restart systemd-timesyncd` |

---

## 16. Daftar periksa go-live

**Server**
- [ ] Login SSH hanya dengan kunci; `root` dan kata sandi ditolak
- [ ] UFW aktif: hanya 22, 80, 443; port 3000, 5432, 6379 tidak terjangkau dari luar
- [ ] Zona waktu server UTC; jam tersinkron
- [ ] Pembaruan otomatis dan fail2ban aktif; swap ada bila RAM ≤ 4 GB

**Data**
- [ ] PostgreSQL 16 hanya mendengarkan localhost; `wms_app` tidak bisa `TRUNCATE`
- [ ] Redis dengan kata sandi, `noeviction`, AOF aktif
- [ ] Migrasi diterapkan; seed berjalan **tanpa** data demo
- [ ] Backup harian berjalan, ada salinan **di luar server**, dan restore sudah dilatih

**Aplikasi**
- [ ] `.env` mode 600, `NEXT_PUBLIC_APP_URL` memakai `https://`, `TRUSTED_PROXY_HOPS` sesuai
- [ ] `AUTH_SECRET` dan `ENCRYPTION_KEY` tersimpan di pengelola kata sandi
- [ ] `pm2 status`: `wms-web` dan `wms-worker` online; `pm2 startup` + `pm2 save` dijalankan
- [ ] `/api/health` melaporkan `ok` (database, Redis, worker)
- [ ] HTTPS valid, HTTP dialihkan, header keamanan muncul, `certbot renew --dry-run` sukses

**Pengelolaan**
- [ ] Akun Super Admin pribadi dibuat; `admin@wms.local` dinonaktifkan
- [ ] Data induk contoh ditinjau dan disesuaikan; pengaturan SLA/GL/ABC diperiksa
- [ ] Pemantauan eksternal untuk `/api/health` dipasang
- [ ] Dokumen ini dan lokasi rahasia diketahui lebih dari satu orang

---

## Lampiran A. Referensi variabel lingkungan

Sumber: `.env.example` dan `src/lib/env.ts`. Kolom "Produksi" adalah nilai yang disarankan panduan ini.

| Variabel | Wajib | Produksi | Keterangan |
|---|---|---|---|
| `NODE_ENV` | ya | `production` | memberlakukan HSTS, mematikan `unsafe-eval` pada CSP, menolak `WEBHOOK_ALLOW_PRIVATE_NETWORKS=true` |
| `NEXT_PUBLIC_APP_URL` | ya | `https://DOMAIN` | di-inline saat build |
| `TZ` | disarankan | `UTC` | proses Node tetap di UTC; konversi ke Asia/Dili dilakukan kode |
| `DATABASE_URL` | ya | URL `wms_app` | harus `postgresql://…`; migrasi memakai URL `wms_owner` yang diketik sesaat |
| `REDIS_URL` | ya | `redis://:SANDI@127.0.0.1:6379` | `redis://` atau `rediss://` |
| `AUTH_SECRET` | ya | acak 32 byte base64 | minimal 32 karakter; produksi menolak yang lebih pendek |
| `AUTH_TRUST_HOST` | ya di belakang proxy | `true` | agar Auth.js memercayai `Host` dan `X-Forwarded-*` dari nginx |
| `AUTH_SESSION_MAX_AGE` | tidak | `28800` | umur sesi tidak aktif, 8 jam |
| `AUTH_SESSION_ABSOLUTE_MAX_AGE` | tidak | `86400` | batas mutlak sejak login, 24 jam |
| `ENCRYPTION_KEY` | ya | acak 32 byte base64 | harus tepat 32 byte setelah decode; mengenkripsi rahasia webhook |
| `TRUSTED_PROXY_HOPS` | tidak | `1` | jumlah proxy yang menambah `X-Forwarded-For` |
| `OUTBOX_POLL_INTERVAL_MS` | tidak | `2000` | |
| `OUTBOX_BATCH_SIZE` | tidak | `50` | maks. 1000 |
| `WEBHOOK_MAX_ATTEMPTS` | tidak | `8` | maks. 25 |
| `WEBHOOK_BACKOFF_BASE_MS` / `_MAX_MS` | tidak | `5000` / `3600000` | jeda ulang eksponensial |
| `WEBHOOK_TIMEOUT_MS` | tidak | `10000` | |
| `WEBHOOK_BREAKER_THRESHOLD` | tidak | `10` | gagal beruntun sebelum endpoint dimatikan |
| `WEBHOOK_CONCURRENCY` | tidak | `10` | pengiriman bersamaan per proses worker, maks. 200 |
| `IDEMPOTENCY_TTL_HOURS` | tidak | `48` | |
| `API_FEED_SETTLE_MS` | tidak | `5000` | |
| `WEBHOOK_ALLOW_PRIVATE_NETWORKS` | tidak | `false` | **harus** `false` di produksi |
| `SEED_USER_PASSWORD`, `SEED_DEMO_DATA`, `SEED_CONFIRM_REAL_DATABASE` | hanya saat seed | **tidak disimpan** | lihat bagian 9.3 |
| `WEB_INSTANCES`, `WORKER_INSTANCES`, `PORT` | tidak | 2 / 1 / 3000 | dibaca dari shell yang menjalankan `pm2`, bukan dari `.env` |

---

## Lampiran B. Perintah cepat

| Tujuan | Perintah |
|---|---|
| Status proses | `sudo -iu wms pm2 status` |
| Log web / worker | `sudo -iu wms pm2 logs wms-web` / `pm2 logs wms-worker` |
| Muat ulang tanpa henti | `sudo -iu wms pm2 reload ecosystem.config.js --update-env` |
| Restart semua | `sudo -iu wms pm2 restart all` |
| Kesehatan | `curl -s https://DOMAIN/api/health` |
| Backup manual | `sudo systemctl start wms-backup.service` |
| Masuk psql sebagai superuser | `sudo -u postgres psql -d wms` |
| Cek integritas data | `sudo -iu wms bash -c 'cd /opt/wms && npm run db:verify'` |
| Uji konfigurasi nginx | `sudo nginx -t && sudo systemctl reload nginx` |
| Uji perpanjangan sertifikat | `sudo certbot renew --dry-run` |
| Penggunaan disk | `df -h && du -sh /var/lib/postgresql /var/backups/wms` |
| Lihat port terbuka | `sudo ss -tlnp` dan `sudo ufw status verbose` |

---

## Lampiran C. Sumber verifikasi paket

Ketersediaan paket pada Ubuntu 26.04 ("resolute") diperiksa pada Desember 2026. Nomor versi berubah seiring pembaruan
keamanan; **di server Anda, selalu periksa dengan `apt policy NAMA_PAKET`** sebelum memasang.

* [Catatan rilis Ubuntu 26.04 LTS](https://documentation.ubuntu.com/release-notes/26.04/): dukungan sampai April 2031, sudo-rs dan uutils sebagai bawaan.
* [Instalasi PostgreSQL di Ubuntu (apt.postgresql.org)](https://postgresql.org/download/linux/ubuntu/): suite `resolute-pgdg` untuk Ubuntu 26.04.
* [Paket `redis-server` untuk resolute](https://packages.ubuntu.com/resolute/redis-server): 8.0.x, repositori *universe*.
* [Paket sumber `nodejs` untuk resolute](https://packages.ubuntu.com/source/resolute/nodejs): Node.js 22.x, repositori *universe* (tidak dipakai panduan ini).
* Panduan self-hosting Next.js 16 bawaan proyek: `node_modules/next/dist/docs/app/guides/self-hosting.md` (reverse proxy, buffering streaming, variabel lingkungan).
* Dokumen proyek: `README.md` (bagian *Security hardening*, *PM2*, *Health*), `ecosystem.config.js`, `.env.example`, `prisma/ops/runtime-role.sql`.

**Batasan:** panduan ini disusun dari kode proyek dan dokumentasi paket, bukan dari eksekusi di VPS Ubuntu 26.04
sungguhan. Perintah berikut paling layak diperhatikan pada instalasi pertama: skrip `apt.postgresql.org.sh` (bagian 5.1), nama unit `redis-server` (bagian 6), dan perilaku
`pm2 startup` pada sudo-rs (bagian 10.2). Bila ada yang berbeda di server Anda, pesan galatnya akan jelas dan
bagian pemecahan masalah di atas mencakup sebagian besarnya.
