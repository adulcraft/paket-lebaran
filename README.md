# Paket Lebaran — 3 Aplikasi Terintegrasi (Admin · Agen · Member)

Dibangun dengan tampilan modern menyerupai DriveKas (tema Emerald & Gold Lebaran), sudah terisi seluruh data dari **Paket Lebaran.xlsx**:
- **5 Agen** (`AG01` s/d `AG06`)
- **76 Member** aktif (target 315 hari)
- **908 Transaksi** setoran (**Rp 91.465.000**)
- **7 Pengeluaran** (**Rp 6.443.449**)

## Struktur Folder
- `index.html` — Portal utama (pilih masuk sebagai Admin, Agen, atau Member)
- `admin/index.html` — Aplikasi Admin (Kas Bersih, Grafik Chart.js, Kelola Agen & Member, Verifikasi Setoran Pending, Pengeluaran, Ekspor CSV, Backup/Restore JSON, Sinkron Cloud)
- `agen/index.html` — Aplikasi Agen (Dashboard binaan, Member binaan + pengingat WA, **Input Setoran Massal**, Rekap WA ke Admin)
- `member/index.html` — Aplikasi Member (Kartu Tabungan Digital 315 hari, Mutasi lengkap, Konfirmasi Transfer, Katalog Paket, Chat WA Agen)
- `shared/seed.js`, `shared/db.js`, `shared/theme.css` — Database reaktif bersama & tema visual

## PIN Default
- Admin: `1234` (bisa diganti di menu Kas → Keamanan & Reset)
- Agen: `1234` (bisa diganti Admin di menu Agen → Edit)

## Sinkronisasi Antar Perangkat
Secara default ketiga aplikasi langsung sinkron otomatis di perangkat/browser yang sama (`localStorage` + `storage` event). Agar sinkron real-time antar HP berbeda (Admin, Agen, Member), buka **Admin → Kas → Sinkron Cloud** lalu masukkan URL **Firebase RTDB** atau **Google Apps Script (/exec)**.
