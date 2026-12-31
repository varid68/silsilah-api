# Silsilah API

Deploy repo API ini dengan Render **Node Web Service**. Biarkan Root Directory kosong.

```sh
# Build Command
npm ci --include=dev && npm run build

# Start Command
npm start
```

`prebuild` menghasilkan Prisma Client dari `prisma/schema.prisma` dan membangun
`@silsilah/family` dari source yang disertakan di
`packages/family/`. Folder ini adalah salinan paket bersama pada proyek Silsilah;
saat kontrak/selector diperbarui, sinkronkan `src/`, manifest, lockfile, dan tsconfig
dari paket bersama. Jangan sertakan `dist/`, `node_modules/`, atau fixture data keluarga.

Gunakan Node 22, `NODE_ENV=production`, `HOST=0.0.0.0`, `DATASET_ID=asrori`,
`API_READ_TOKEN`, dan `DATABASE_URL`/`DIRECT_URL` akun reader Supabase. Biarkan
Render menyediakan `PORT`. Health Check Path: `/api/v1/health`.

Migrasi dan impor data tidak dijalankan sebagai bagian deploy. Jangan unggah
file `.env`, URI admin, atau JSON keluarga. API membaca data dari Supabase.

## Nomor HP yang dibagikan

`GET /api/v1/members/:personId/phone` membutuhkan **kunci baca keluarga dan sesi
akun akses**. Versi aplikasi lama tidak lagi bisa membaca nomor; pohon dan daftar
anggota tetap berjalan. Tanpa izin berbagi, pengguna yang sudah masuk mendapat
`{"phoneNumber":null}`. Nomor tidak ikut di respons pohon atau daftar anggota
dan tidak di-cache.

Aktifkan `PersonPrivateContact.phoneShared` hanya jika pemilik nomor menyetujui
akses bagi pemegang akun akses. Cakupan nomor HP kedua akun sama. Role
runtime `silsilah_reader` hanya perlu `SELECT` pada view `SharedPersonPhone`,
bukan tabel `PersonPrivateContact`.
Jika nama role berbeda, atau role dibuat setelah migrasi, berikan `SELECT` pada
view itu secara terpisah. Jangan mengekspos skema keluarga ke Data API Supabase.

### Membuat dua akun awal

1. Matikan pendaftaran publik pada pengaturan Supabase Auth dan pastikan provider
   email/password aktif. Jangan menambahkan `silsilah_auth` ke exposed schemas.
2. Jalankan `npm run db:migrate` dengan `DIRECT_URL` admin. Migrasi memberi
   `silsilah_reader` hak baca mapping akun dan hak tulis terbatas untuk sesi,
   tanpa memberinya hak mengubah akun atau data keluarga. Sesuaikan grant jika
   menggunakan role runtime lain.
3. Set `CONTACT_SUPABASE_URL` dan `CONTACT_SUPABASE_PUBLISHABLE_KEY` (atau legacy
   anon key) pada API. Di terminal admin lokal saja, set juga
   `CONTACT_SUPABASE_ADMIN_KEY` (secret/service_role), `CONTACT_ADMIN_DATABASE_URL`
   (koneksi DB admin untuk proyek yang sama), `CONTACT_ACCOUNT_1_EMAIL`, dan
   `CONTACT_ACCOUNT_2_EMAIL` (dua alamat email yang berbeda dan kamu kuasai).
   Jalankan `npm run accounts:provision` dari
   `apps/api`. Skrip membuat `keluarga-1` dan `keluarga-2` dengan kata sandi acak,
   menampilkannya sekali di terminal pribadi, dan tidak menimpa akun yang ada.
   Simpan di pengelola kata sandi dan bagikan secara pribadi. Jangan masukkan
   kredensial admin atau kata sandi ke repo, mobile, chat, atau log deploy.
4. Deploy API sebelum build baru dirilis ke Google Play. Uji versi lama tanpa
   sesi, kedua akun, logout, dan anggota yang tidak membagikan nomor.

Sesi kontak tersendiri berlaku **30 hari tanpa aktivitas akses**. Aplikasi
memvalidasi sesi ketika dibuka kembali; API juga memvalidasinya saat membaca
nomor HP. Hanya hash token sesi yang disimpan di database. Logout mengakhiri sesi
pada perangkat itu jika server dapat dijangkau. Untuk mencabut akun segera,
jalankan di SQL Editor sebagai admin (ganti username sesuai kebutuhan):

```sql
BEGIN;
UPDATE silsilah_auth.contact_account SET enabled = false WHERE username = 'keluarga-1';
DELETE FROM silsilah_auth.contact_session
WHERE user_id = (SELECT user_id FROM silsilah_auth.contact_account WHERE username = 'keluarga-1');
COMMIT;
```

Sebelum mengaktifkan lagi akun yang bocor, ganti kata sandinya, lalu set
`enabled = true`.

Untuk mengganti kata sandi, jalankan di terminal pribadi (memakai env admin yang
sama dengan pembuatan akun):

```bash
npx tsx scripts/set-account-password.ts keluarga-2
```

Skrip menanyakan kata sandi baru tanpa menampilkannya dan mengakhiri semua sesi
akun itu.

## Koreksi data

Anggota keluarga yang sudah masuk akun mengirim koreksi dari aplikasi (`POST /api/v1/corrections`).
Isinya disimpan di `silsilah_feedback.correction` (status `baru`, `selesai`, `ditolak`), paling
banyak 30 per jam. Pengurus membacanya di database, memperbaiki data keluarga, lalu mengubah status.

### Notifikasi Telegram

Setiap koreksi yang tersimpan juga dikirim ke Telegram supaya pengurus tahu tanpa membuka database:

```
Koreksi data baru

Anggota: <nama anggota>
Topik: Domisili
Pesan: <isi koreksi>
Dari: <nama pengirim>
```

Nomor HP pengirim **tidak** dikirim ke Telegram (hanya tertulis bahwa pengirim menyertakannya;
lihat di database). Pesan dikirim sebagai teks biasa. Kegagalan Telegram tidak menggagalkan
koreksi: pesan dilewati dan hanya jenis galatnya yang dicatat di log (token tidak pernah dicatat).
Pengiriman ditunggu paling lama 3 detik supaya tidak dihentikan Vercel setelah jawaban dikirim.

Menyalakan (sekali saja):

1. Di Telegram, chat dengan `@BotFather`, kirim `/newbot`, ikuti pertanyaannya. Simpan token
   yang diberikan. **Token itu rahasia: jangan di repo, chat, atau tangkapan layar.**
2. Kirim pesan apa saja ke bot baru itu. Untuk grup: tambahkan bot ke grup, lalu kirim pesan
   di grup.
3. Cari ID chat: buka `https://api.telegram.org/bot<TOKEN>/getUpdates` di browser, lalu cari
   `"chat":{"id":...}`. ID grup biasanya negatif (`-100...`). Jangan membagikan alamat itu karena
   memuat token.
4. Di Vercel: Project → Settings → Environment Variables, tambahkan `TELEGRAM_BOT_TOKEN` dan
   `TELEGRAM_CHAT_ID` untuk Production, lalu **Redeploy** (perubahan variabel baru berlaku pada
   deploy berikutnya).
5. Uji: kirim satu koreksi dari aplikasi; pesan muncul di chat dalam beberapa detik.

Jika salah satu variabel kosong, notifikasi mati dan koreksi tetap tersimpan seperti biasa.
Untuk mematikan, hapus salah satunya lalu Redeploy.

### Notifikasi Telegram untuk foto baru

Bot dan chat yang sama (`TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID`) juga memberi tahu saat ada foto
yang **berhasil** diunggah dari aplikasi, yaitu saat `POST /memories/photos/:id/complete` lolos
(kedua berkas sudah sampai di penyimpanan):

```
Foto baru diunggah

Oleh: <nama pengguna akun>
```

- Aplikasi dapat mengirim sampai 10 foto sekaligus, jadi pesan dikirim **sekali per sesi unggah**:
  foto pertama sebuah akun yang tidak didahului foto selesai dari akun itu dalam 10 menit terakhir.
  Foto berikutnya dalam sesi yang sama tidak mengirim pesan lagi. Tiap akun dihitung sendiri.
- Yang dikirim hanya nama pengguna akun. Foto, tautan foto, dan nomor HP tidak dikirim.
- Permintaan `complete` yang diulang aplikasi untuk foto yang sudah selesai tidak mengirim pesan lagi.
- Unggahan yang gagal (berkas belum lengkap, bukan milik pengirim) tidak mengirim pesan.
- Kegagalan Telegram tidak menggagalkan unggahan, sama seperti pada koreksi data. Tidak ada
  variabel baru: jika salah satu variabel di atas kosong, notifikasi ini ikut mati.

### Notifikasi Telegram untuk nama wajah

Bot dan chat yang sama memberi tahu saat pengurus memberi nama pada wajah atau menghapusnya
(`POST /memories/faces/:id/name`):

```
Wajah diberi nama

Anggota: <nama anggota>
Sebelumnya: <nama lama>      (hanya jika wajah itu sudah punya nama lain)
Oleh: <nama pengguna akun>
```

```
Nama wajah dihapus

Anggota: <nama yang dihapus>
Oleh: <nama pengguna akun>
```

- Pesan hanya dikirim jika nama benar-benar berubah. Permintaan yang diulang, atau menghapus
  nama dari wajah yang memang belum bernama, tidak mengirim apa pun.
- Permintaan yang ditolak (bukan pengurus, wajah atau anggota tidak ada) tidak mengirim pesan.
- Yang dikirim hanya nama anggota dan nama pengguna akun, tanpa gambar wajah atau foto.
- Kegagalan Telegram tidak menggagalkan penyimpanan nama. Tidak ada variabel baru.

## Lapor anggota baru

Kabar kelahiran dan pernikahan dari aplikasi (`POST /api/v1/new-members`, perlu masuk akun) disimpan di
`silsilah_feedback.new_member` dengan status dan batas per jam yang sama seperti koreksi, dan juga dikirim
ke Telegram. Pengurus menambahkan orangnya ke data keluarga, lalu mengubah status.

## Jenis kelamin anggota

Gender ditulis di `data/silsilah-keluarga.json` pada setiap orang yang memiliki `name`, bernilai
`male` atau `female`:

```json
{ "name": "Ahmad", "gender": "male", "spouse": "Siti" }
```

Gender pasangan tidak ditulis: otomatis kebalikannya. `root_couple.husband` selalu `male` dan
`root_couple.wife` selalu `female`.

JSON adalah sumber utama: `npm run data:import` menimpa kolom `Person.gender`. Koreksi dilakukan di
JSON, bukan di database. Orang yang gendernya tidak ditulis (beserta pasangannya) disimpan kosong.

Jalankan migrasi (`npm run db:migrate`) **sebelum** men-deploy kode yang mengenal kolom ini: API
membaca semua kolom `Person` dan gagal jika kolomnya belum ada.

## PDF pohon keluarga

`GET /api/v1/tree/:personId/pdf` membuat PDF satu halaman dari pohon yang dibuka di aplikasi:
anggota itu, pasangan, dan seluruh keturunannya (anak, cucu, cicit). Membutuhkan kunci baca
keluarga seperti endpoint lain. Respons `application/pdf` dengan `Content-Disposition: attachment`
dan `Cache-Control: private, no-store`. Isinya hanya nama, jenis kelamin, dan tanda wafat; nomor HP,
kota, dan tanggal haul tidak ikut.

- Hanya generasi 2 sampai 4. Generasi 1 (seluruh keluarga) dan anggota tanpa keturunan tercatat
  dijawab `422`; anggota yang tidak ada dijawab `404`. Untuk pasangan yang menikah masuk, PDF-nya
  adalah pohon anggota yang dinikahi.
- Halaman A4 landscape. Cabang yang sangat besar (lebih dari 5 anak, kolom lebih dari 10 baris,
  atau anak dengan lebih dari satu pasangan) tetap satu halaman, tetapi lebih lebar dan tinggi.
- Dibuat dengan `pdfkit` di `src/tree-pdf.ts`, tanpa browser. Layout ada di
  `src/tree-pdf-layout.ts` dan tidak bergantung pada pdfkit. `pdfkit` dikunci di seri 0.17: seri
  yang lebih baru memakai fontkit yang hanya ESM, yang tidak bisa dimuat oleh runtime CommonJS
  Nest dan Jest.
- Font Figtree dan Libre Baskerville (lisensi OFL, ada di `src/assets/fonts/`) serta gambar daun
  disalin ke `dist/assets` oleh `nest-cli.json`. pdfkit sengaja dibuat tanpa font bawaan
  (`font: ''`) agar tidak membaca file Helvetica dari disk.

## Tanggal wafat (Hijriah)

Tanggal wafat disimpan dalam Hijriah di `silsilah_haul.death_date` (`person_id`, `day`
1–30, `month` 1–12, `year` boleh kosong, 1300–1500), terpisah dari tabel `Person`
supaya tidak tertimpa impor keluarga. `GET /api/v1/haul` (kunci keluarga, tanpa login)
mengirim daftar `{ personId, day, month, year }` untuk anggota aktif yang tanggalnya sudah
diisi. Tanggal sengaja tidak ikut `GET /api/v1/tree`: aplikasi mengambilnya saat layar
Kalender Haul atau detail anggota yang wafat dibuka, sehingga perubahan di database langsung
terlihat tanpa "Muat ulang data". Skema ini privat untuk API: jangan ditambahkan ke skema
yang diekspos Data API Supabase.

Mengisi dari daftar CSV (`data/tanggal-wafat.csv`, kolom `person_id, nama, cabang,
generasi, keterangan, tanggal, bulan, tahun_h`; baris tanpa tanggal dan bulan dilewati):

```sh
npm run data:death-dates                 # pratinjau, tanpa menulis; cek terhadap data/silsilah-keluarga.json
npm run data:death-dates -- --apply      # tulis ke database (DIRECT_URL admin); cek terhadap database
npm run data:death-dates -- --file path/lain.csv
```

Impor hanya menambah atau mengganti baris yang ada di CSV; menghapus tanggal dilakukan
langsung di database. Urutan rilis: **jalankan migrasi dulu** (`npm run db:migrate`),
baru deploy API, karena `GET /api/v1/haul` membaca tabel ini.

## Memori (foto keluarga)

Ada dua peran akun, disimpan di `silsilah_auth.contact_account.can_manage`:

- `keluarga-1`: melihat nomor HP dan foto, serta mengunggah foto.
- `keluarga-2` (pengelola): semua itu, ditambah menghapus foto serta memberi dan
  menghapus nama wajah.

Semua endpoint `/api/v1/memories/*` membutuhkan kunci baca keluarga **dan** sesi akun
akses. File disimpan di bucket Cloudflare R2 yang privat; aplikasi mengirim dan
membacanya lewat URL bertanda tangan, bukan lewat API.

| Endpoint | Fungsi |
|---|---|
| `POST /memories/photos` | `{width,height,size,thumbnailSize}` → `{id,uploadUrl,thumbnailUploadUrl}` |
| `POST /memories/photos/:id/complete` | Tampilkan di galeri setelah kedua file terkirim |
| `GET /memories/photos?cursor=` | Terbaru dulu, 60 per halaman, beserta `canManage` |
| `DELETE /memories/photos/:id` | Hanya akun pengelola. Menghapus permanen file di R2 (foto, thumbnail, wajah) dan barisnya |
| `GET /memories/photos?faceId=` | Hanya foto orang itu |
| `GET /memories/photos/:id/faces` | `{searching, faces}`: wajah di satu foto, kiri ke kanan, dengan `box` (bagian dari lebar/tinggi foto) dan `faceId` orangnya |
| `GET /memories/faces` | Satu baris per orang: `{id,memberId,photoCount,avatarUrl}`, maksimal 300, beserta `canManage`. `?id=` mengambil satu orang saja |
| `POST /memories/faces/:id/name` | Hanya akun pengelola. `{memberId}` (atau `null` untuk menghapus nama) → `{id}` |

Kirim file dengan `PUT`, `Content-Type: image/jpeg`, berukuran persis seperti yang
didaftarkan. URL unggah berlaku 5 menit.

Menyiapkan:

1. Buat bucket R2 **privat** (kelas Standard) dan API token yang hanya boleh baca/tulis
   objek bucket itu.
2. Set `R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, dan `R2_BUCKET` pada
   API. Tanpa keempatnya, Memori menjawab 503 dan fitur lain tetap berjalan.
3. Jalankan `npm run db:migrate` dengan `DIRECT_URL` admin sebelum deploy. Jangan
   menambahkan `silsilah_memory` ke exposed schemas.

### Worker wajah (`face-worker/`)

Berjalan di VPS, bukan di Vercel. Tiap menit ia mengambil foto baru dari R2, mencari
wajah dengan InsightFace `buffalo_l`, mengelompokkan yang mirip, lalu menyimpan hasil ke
`silsilah_memory.face` dan potongan wajah ke `faces/<id>.jpg`. Tidak membuka port.

Model itu hanya boleh dipakai untuk aplikasi keluarga non-profit ini (izin InsightFace).

1. Jalankan migrasi, lalu di SQL editor Supabase beri worker kata sandi:
   `ALTER ROLE silsilah_face_worker LOGIN PASSWORD '...';`
2. Di VPS (sudah ada Docker), salin folder `face-worker/`, salin `.env.example` menjadi
   `.env`, dan isi di server itu. Pakai token R2 tersendiri.
3. Bangun dan jalankan:

   ```sh
   docker build -t silsilah-face-worker .
   docker run -d --name face-worker --restart unless-stopped --env-file .env \
     --log-opt max-size=10m --log-opt max-file=3 silsilah-face-worker
   ```

#### Notifikasi foto baru

Setelah 10 menit tanpa unggahan baru, worker mengirim satu notifikasi ("12 foto baru di
Memori") ke topik FCM `memori`. Aplikasi berlangganan topik itu hanya saat masuk akun.

1. Jalankan migrasi `memory_photo_notified` sebelum menjalankan worker baru.
2. Di Firebase Console, buka Project settings → Service accounts → Generate new private key.
3. Simpan di VPS sebagai `firebase-key.json`. **Jangan di repo.** Pengguna `worker` di dalam
   container harus bisa membacanya (`chmod 644`, di folder yang hanya bisa dibuka pemiliknya).
4. Di `.env`, isi `GOOGLE_APPLICATION_CREDENTIALS=/app/firebase-key.json`.
5. Tambahkan `-v "$PWD/firebase-key.json:/app/firebase-key.json:ro"` pada `docker run` di atas.

Tanpa variabel itu, notifikasi dimatikan dan worker tetap mencari wajah.

#### Pengingat haul

Worker yang sama mengirim pengingat 30 hari dan 7 hari sebelum haul ("Haul almarhum Abdul Karim
bin Ahmad 7 hari lagi (10 Rajab)") ke topik FCM `haul`. Anggota perempuan disebut "almarhumah" dan
"binti"; yang ayahnya tidak tercatat (misalnya menantu) tanpa bin/binti, dan yang gendernya belum
diisi hanya disebut namanya. Aplikasi berlangganan topik itu selama notifikasi diizinkan, masuk
akun atau tidak. Tanggal dan nama ayah diambil dari `silsilah_haul.person_haul` (view atas
`death_date` dan data keluarga aktif, sehingga worker tidak perlu akses ke tabel `Person`).

- Dicek tiap menit antara pukul 07.00 dan 20.00 WIB; tanggal hari ini + 30 dan + 7 diubah ke
  Hijriah (Umm al-Qura, pustaka `hijridate`) lalu dicocokkan dengan tanggal wafat. Wafat tanggal 30
  dihitung jatuh di tanggal 29 pada bulan yang hanya 29 hari, sama seperti aplikasi.
- Pengingat yang terlewat (misalnya worker mati) masih dikirim terlambat paling banyak 1 hari.
- `silsilah_haul.notice(person_id, hijri_year, days_before)` mencatat yang sudah terkirim,
  sehingga tidak terkirim dua kali dan tahun depan terkirim lagi. Pencatatan dan pengiriman dalam
  satu transaksi: jika kirim gagal, dicoba lagi pada putaran berikutnya.
- Anggota dengan tanggal yang sama digabung menjadi satu pesan ("Haul A dan 2 lainnya ...").

Rilis: jalankan migrasi `haul_notice` (`npm run db:migrate`), lalu bangun ulang dan jalankan ulang
worker di VPS seperti di atas (`hijridate` ada di `requirements.txt`). Tidak ada kunci baru. Jika
`GOOGLE_APPLICATION_CREDENTIALS` kosong, pengingat ikut dimatikan. Worker boleh dipasang sebelum
aplikasi dirilis: belum ada yang berlangganan topiknya.

Untuk sebutan almarhum/almarhumah: jalankan dulu migrasi `haul_gender`, baru bangun ulang worker.
Worker baru membaca kolom `gender`, sehingga tanpa migrasi itu pengingat haul gagal dikirim.

Untuk bin/binti: jalankan dulu migrasi `haul_father_name`, baru bangun ulang worker (kolom
`father_name`). Aplikasi tidak perlu dirilis ulang.

#### Pengingat 40 dan 100 hari

Worker juga mengirim pengingat 7 hari sebelum hari ke-40 dan ke-100 ("40 hari almarhum Abdul Karim
7 hari lagi (10 Rajab)") ke topik `haul` yang sama.

- Hari wafat dihitung hari ke-1.
- Hanya untuk wafat yang tahunnya diisi, 1343 H ke atas (batas pustaka `hijridate`).
- Tanggal wafat harus sudah diisi paling lambat hari ke-34 (ke-94 untuk 100 hari). Lebih dari itu
  pengingatnya terlewat.
- `silsilah_haul.milestone_notice(person_id, day_count, days_before)` mencatat yang sudah terkirim.

Rilis: jalankan dulu migrasi `haul_milestones` (`npm run db:migrate`), baru bangun ulang worker.
Worker baru membaca kolom `year`, sehingga tanpa migrasi itu pengingat haul gagal dikirim. Aplikasi
tidak perlu dirilis ulang.

Foto yang gagal tiga kali dilewati (`face_attempts`). Hapus foto lewat API, bukan
langsung di database: menghapus baris saja meninggalkan file di R2.


## Admin

Routes under `/api/v1/admin` change the family data for the admin app. They are off until
`ADMIN_KEY` is set (at least 32 characters, `openssl rand -hex 32`). Production also needs
`ADMIN_DATABASE_URL`, a role that may change the data, with the same `?schema=` as
`DATABASE_URL`. The app sends the key in the `x-admin-key` header. No migration is needed.

| Route | Use |
|---|---|
| `GET admin/family` | The family graph and death dates, read fresh |
| `GET admin/people/:id/contact` | Phone number and whether it is shared |
| `PATCH admin/people/:id` | Name, gender, city, phone, deceased, Hijri death date |
| `DELETE admin/people/:id` | Switches a member off; refused while they have children |
| `POST admin/people/:id/partners` | Adds a spouse |
| `POST admin/people/:id/children` | Adds a child, with `unionId` when there is a spouse |
| `PUT admin/unions/:id/child-order` | Birth order of the children |
| `GET admin/feedback` | Corrections and new member reports |
| `PATCH admin/feedback/corrections/:id`, `.../new-members/:id` | Status |
| `GET`, `POST`, `PATCH admin/events` | Events of the photo gallery |

Once the admin app is used, the database is the source of truth: **do not run
`data:import` against it again**, as it would overwrite the changes.
