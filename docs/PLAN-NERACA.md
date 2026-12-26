# Rencana Perbaikan Laporan Neraca

Status: **Tahap 1, 2A, 2B, 2C, dan 3 (kode) selesai. Tahap 2D (opsional) belum.**
Migration baru sudah diuji di Supabase Docker lokal, belum dijalankan di database produksi:

- `supabase/migrations/20261224090000_neraca_rpc_tanggal.sql` (perbaikan batas tanggal RPC persediaan)
- `supabase/migrations/20261224090100_neraca_saldo_awal.sql` (tabel `saldo_awal_akun`, `aset_tetap`, `kewajiban`, kolom `tanggal_modal_awal`)

Catatan data lama: Neraca akan menampilkan selisih secara jujur di Panel Diagnosa. Saldo lama baru balance setelah owner mengisi Saldo Awal, Aset Tetap, dan Kewajiban di Pengaturan Keuangan > Saldo Awal & Aset Tetap, serta memutuskan perlakuan pembelian dan uang tunai harian.

Objek: CV. Putra Logam Kencana, Semarang.
Ruang lingkup: **Neraca saja**. Laporan Laba Rugi punya rencana terpisah (`docs/PLAN-LABA-RUGI.md`) dan tidak diubah tanpa izin.

Dasar audit:

- `lib/laporan-keuangan.ts` → `generateNeraca`, `getKasKasir`, `getKasAdmin`, `getKasBankNonTunai`, `sumPengeluaranTunai`
- `app/dashboard/laporan/neraca/page.tsx`, `actions.ts`, `neraca-client.tsx`
- RPC `get_inventory_value_at_date` (`supabase/migrations/20260606000003_add_neraca_rpc.sql`)
- Tabel sumber di `supabase/schema_dump.sql`: `saldo_kas_harian`, `kas_admin_topup`, `pengeluaran`, `kategori_beban`, `pengaturan_keuangan`, `pengaturan`, `barang_masuk`, `retur_pembelian`, `riwayat_avco`, `transaksi_keluar`, `detail_transaksi_keluar`, `produk`

---

## 1. Kondisi Sistem Sekarang

| Aspek | Kenyataan di sistem |
| --- | --- |
| Daftar akun (COA) | Tidak ada |
| Jurnal umum / buku besar | Tidak ada |
| Saldo awal per akun | Tidak ada (hanya `pengaturan_keuangan.modal_awal` berupa satu angka) |
| Aset tetap & penyusutan | Tidak ada tabel maupun perhitungan |
| Hutang | Tidak ada (fitur hutang-piutang sudah dihapus oleh `20260721_drop_hutang_piutang.sql`) |
| Piutang | Tidak ada |
| Pajak dibayar dimuka / hutang pajak | Tidak ada (`pengaturan.pajak_persen` hanya dipakai saat checkout) |
| Sumber angka neraca | Penjumlahan langsung dari tabel operasional |
| Angka penyeimbang | `penyesuaian_stok` (masuk ekuitas) dan `penyesuaian_neraca` (hanya ditampilkan) |

Artinya: neraca saat ini **bukan hasil pembukuan**, melainkan ringkasan data operasional. Itu sebabnya angka tidak balance.

---

## 2. Penyebab Neraca Tidak Balance

| No | Penyebab | Bukti | Akibat pada neraca |
| --- | --- | --- | --- |
| P1 | Beban operasional tidak mengurangi ekuitas | `generateNeraca`: `labaDitahan = profit + selisihKas + penyesuaianStok`, sedangkan `profit = (total − pajak) − total_hpp` | Pasiva lebih besar dari Aktiva sebesar total beban |
| P2 | `modal_awal` tanpa pasangan aset | Angka dari `pengaturan_keuangan.modal_awal`, tidak ada kas/persediaan awal | Pasiva lebih besar permanen |
| P3 | Pembelian tidak menyentuh kas atau hutang | `barang_masuk` menambah `stok_gudang` + `riwayat_avco`; tidak ada kas keluar, tidak ada hutang usaha | Aktiva naik tanpa Pasiva |
| P4 | `penyesuaian_stok` adalah angka penutup | `pembelian − retur − (persediaan + hpp)` = persediaan awal + selisih opname | Penyebab selisih tertutup, tidak terlihat |
| P5 | `penyesuaian_neraca` hanya ditampilkan | `totalAset − (kewajiban + ekuitas)` | Laporan memang tidak balance by design |
| P6 | Pajak tidak dicatat sebagai hutang | `total` termasuk `pajak_nominal`, tetapi tidak ada Hutang Pajak | Aktiva lebih besar sebesar pajak |
| P7 | `selisih_kas` masuk ekuitas | `saldo_kas_harian.selisih` ditambahkan ke `labaDitahan` | Uang kurang di laci tidak mengurangi Aset, jadi menambah selisih baru |
| P8 | Snapshot persediaan bisa menarik hari berikutnya | RPC memakai `tanggal <= p_date + interval '1 day'` | Persediaan bisa lebih besar dari seharusnya |
| P9 | Tidak ada pemisahan tahun buku | `labaDitahan` kumulatif seluruh riwayat | Tidak ada baris "Laba Tahun Ini s/d Bulan Lalu" |
| P10 | 15 baris akun tanpa sumber data | Tidak ada tabel aset tetap, hutang, saldo awal | Baris harus Rp 0 atau kosong |

Catatan: selisih Rp64.300.000 di foto **tidak** dipakai sebagai acuan. Angka itu berasal dari neraca versi lama yang tidak balance.

---

## 3. Dua Pilihan Pendekatan

### Pilihan A — Neraca dari saldo awal + data operasional (disarankan)

Neraca tetap diturunkan dari data operasional, tetapi:

- beban operasional masuk ekuitas lewat laba bersih;
- laba diambil dari **satu fungsi yang sama** dengan Laba Rugi;
- `penyesuaian_stok` dan `penyesuaian_neraca` dihapus;
- akun yang tidak lahir dari transaksi diisi lewat modul **Saldo Awal** (diisi owner sekali);
- selisih yang masih ada dijelaskan **Panel Diagnosa**, bukan ditutup.

Kelebihan: tidak menyentuh checkout, barang masuk, atau RPC inti. Risiko rendah.
Kekurangan: belum memenuhi aturan "semua angka dari saldo awal dan jurnal" secara harfiah, karena belum ada jurnal.

### Pilihan B — Bangun pembukuan berpasangan

Tambah `akun` (COA), `jurnal`, `jurnal_detail`. Semua kejadian (checkout, barang masuk, retur, pengeluaran, topup, tutup kasir) memposting jurnal. Neraca membaca dari jurnal.

Kelebihan: memenuhi aturan jurnal, audit trail penuh, laporan lain ikut akurat.
Kekurangan: menyentuh `process_checkout` dan RPC lain. Risiko paling tinggi di sistem ini. Pekerjaan besar, berbulan-bulan bila dikerjakan bertahap.

**Saran: kerjakan A dulu sampai balance dan cocok dengan Laba Rugi, lalu B sebagai proyek terpisah.**

---

## 4. A. YANG DIHAPUS

| No | Item | Lokasi (file/tabel/halaman) | Alasan | Dampak/Risiko | Status |
| --- | --- | --- | --- | --- | --- |
| A1 | `penyesuaianStok` dari ekuitas, termasuk query `barang_masuk`, `retur_pembelian`, `detail_retur_pembelian` di `generateNeraca` | `lib/laporan-keuangan.ts` | Angka penutup tanpa akun; menutupi penyebab selisih | Angka ekuitas berubah; selisih harus dijelaskan Panel Diagnosa | Selesai |
| A2 | Baris "Penyesuaian Neraca" (residual) di layar dan export | `app/dashboard/laporan/neraca/neraca-client.tsx` | Melanggar aturan "dilarang membuat akun penyeimbang otomatis" | Balance harus dicapai, bukan ditampilkan | Selesai |
| A3 | "Selisih Kas (Kumulatif)" sebagai baris di dalam Ekuitas | `neraca-client.tsx`, `lib/laporan-keuangan.ts` | Selisih kas adalah temuan audit kas, bukan modal | Pindah ke Panel Diagnosa / informasi tambahan | Selesai |
| A4 | Tiga baris terpisah Kas Kasir / Kas Admin / Kas Bank di Aset Lancar | `neraca-client.tsx` | Struktur target: Kas dan Bank | Digabung 2 baris; rincian tampil saat diklik | Selesai |
| A5 | Baris "Penambahan Modal (Top-up Owner)" | `neraca-client.tsx` | Struktur target: hanya "Modal" | Digabung ke Modal; rincian saat diklik | Selesai |
| A6 | CaLK "Disusun menggunakan basis kas (cash basis)" | `neraca-client.tsx` | Tidak akurat; HPP memakai AVCO perpetual | Diganti keterangan metode yang benar | Selesai |
| A7 | CaLK "Piutang dan hutang dalam keadaan normal = 0" | `neraca-client.tsx` | Akan salah setelah ada saldo awal hutang/aset tetap | Diganti catatan yang mengikuti data | Selesai |

Catatan: **tidak ada tabel atau data yang dihapus.** Penghapusan hanya di kode dan tampilan.

---

## 5. B. YANG DIUBAH

| No | Item | Lokasi | Kondisi sekarang → kondisi baru | Dampak/Risiko | Status |
| --- | --- | --- | --- | --- | --- |
| B1 | Sumber laba di ekuitas | `lib/laporan-keuangan.ts` | Dihitung ulang (`total − pajak − HPP`) → ambil dari fungsi Laba Rugi yang sama | Neraca wajib mengikuti rumus Laba Rugi yang baru | Selesai |
| B2 | Perlakuan beban operasional | `lib/laporan-keuangan.ts` | Tidak mengurangi ekuitas → mengurangi ekuitas lewat laba bersih | Selisih mengecil sebesar total beban | Selesai |
| B3 | Susunan ekuitas | `lib/laporan-keuangan.ts`, `neraca-client.tsx` | Modal + Top-up + Laba Ditahan + Selisih + Penyesuaian (5 baris) → Modal, Saldo Laba Ditahan, Laba Tahun Ini s/d Bulan Lalu, Laba Bulan Berjalan (4 baris) | Perlu pemisahan per tahun buku | Selesai |
| B4 | Batas tahun buku | `lib/laporan-keuangan.ts` | Semua laba kumulatif → laba sebelum 1 Jan masuk Laba Ditahan; tahun berjalan dipecah 2 baris | Perlu parameter tanggal mulai tahun | Selesai |
| B5 | `modal_awal` | `pengaturan_keuangan`, `app/dashboard/settings/keuangan/` | Satu angka tanpa tanggal → modal dengan tanggal dan rincian | Perubahan skema pengaturan | Selesai |
| B6 | Kas dan Bank | `lib/laporan-keuangan.ts` | 3 akun campur (laci, admin, non-tunai) → Kas (laci + admin) dan Bank (saldo rekening) | Butuh data setoran/penarikan bank | Selesai |
| B7 | Nilai persediaan | RPC `get_inventory_value_at_date` | Snapshot terakhir dengan batas `+1 day` → nilai pada tanggal laporan tanpa toleransi hari | Angka bisa berubah; wajib uji 3 tanggal | Selesai |
| B8 | Piutang Usaha / Piutang Lain-Lain | `lib/laporan-keuangan.ts` | Hardcode 0 → 0 dengan catatan "fitur piutang dihapus", atau baca saldo awal | Jangan tampil seolah ada data | Selesai |
| B9 | Tata letak laporan | `neraca-client.tsx` | 2 kolom tanpa subtotal → 2 kolom dengan subtotal Aset Lancar, Aset Tetap, Jumlah Aktiva, Hutang Lancar, Hutang Jangka Panjang, Modal, Jumlah Pasiva | Perlu tata letak baru; cek manual oleh user | Selesai |
| B10 | Filter tanggal | `neraca-client.tsx` | Tanggal + tombol tampilkan → tetap, ditambah Print Preview | Risiko rendah | Selesai |
| B11 | Export | `neraca-client.tsx` | CSV saja → CSV + Excel + PDF | Pakai `lib/export-utils.ts` (lazy import) | Selesai |
| B12 | Tanggal default halaman | `app/dashboard/laporan/neraca/page.tsx` | Hari ini → akhir bulan berjalan | Risiko rendah | Selesai |
| B13 | Rincian per akun | `neraca-client.tsx`, `actions.ts` | Saldo tidak bisa diklik → setiap saldo bisa diklik untuk lihat transaksi sumber | Perlu query detail per akun | Selesai |
| B14 | Pemeriksaan balance | `lib/laporan-keuangan.ts` | Residual hanya ditampilkan → kembalikan `selisih` + daftar penyebab terukur | Perlu logika diagnosa | Selesai |
| B15 | Nama & alamat di header cetak | `neraca-client.tsx` | Sudah dari `store` → tetap, tambah NPWP dari `pengaturan_keuangan` bila ada | Risiko rendah | Selesai |

---

## 6. C. YANG DITAMBAHKAN

| No | Item | Lokasi | Alasan | Dampak/Risiko | Status |
| --- | --- | --- | --- | --- | --- |
| C1 | `lib/neraca.ts` (builder neraca) | file baru | Memisahkan neraca dari `laporan-keuangan.ts` yang sudah panjang | Perlu ubah pemanggil di page dan action | Selesai |
| C2 | Tabel `saldo_awal_akun` | migration baru | Sumber resmi Tanah, Bangunan, Kendaraan, Perlengkapan, Pajak Dibayar Dimuka, Biaya Dibayar Dimuka, Piutang Lain-Lain, Hutang | Skema baru; INSERT-only; tidak menghapus data | Selesai |
| C3 | Tabel `aset_tetap` | migration baru | Sumber perolehan, umur ekonomis, nilai residu | Beban penyusutan harus masuk Laba Rugi (perlu izin) | Selesai |
| C4 | Tabel `kewajiban` | migration baru | Sumber Hutang Bank / Usaha / Pajak / Lain-Lain + jatuh tempo | Perlu modul cicilan bila dipakai | Selesai |
| C5 | Halaman "Saldo Awal & Aset Tetap" | `app/dashboard/settings/keuangan/` | Tempat owner mengisi angka yang tidak lahir dari transaksi | Hanya OWNER/ADMIN; wajib `revalidatePath` | Selesai |
| C6 | Panel Diagnosa Selisih | `neraca-client.tsx` | Menjelaskan penyebab bila Aktiva ≠ Pasiva, bukan menutupinya | Perlu pemetaan penyebab | Selesai |
| C7 | Drill-down per akun | `neraca-client.tsx` + action baru | Syarat "saldo bisa diklik untuk rincian transaksi" | Query tambahan, bisa berat | Selesai |
| C8 | Export PDF dan Excel | file baru + `ExportDropdown` | Syarat laporan | Pakai `jspdf-autotable`; jangan static import | Selesai |
| C9 | Print preview A4/F4 | `neraca-client.tsx` | Syarat cetak | CSS print; dicek manual oleh user | Selesai |
| C10 | Penanda sumber akun | tipe data + UI | Tiap akun bertanda "otomatis" atau "manual" | Membantu audit | Selesai |
| C11 | Kolom `tanggal_modal_awal` | `pengaturan_keuangan` | Modal masuk per tanggal | Perubahan skema kecil | Selesai |
| C12 | Tabel `akun`, `jurnal`, `jurnal_detail` | migration baru | Hanya bila Pilihan B disetujui | Menyentuh checkout; risiko tinggi | Sebagian: `akun` (COA referensi) + Buku Jurnal turunan + Uji Silang selesai (25 Des 2026). Posting otomatis & tabel `jurnal`/`jurnal_detail`: belum, risiko tinggi |
| C13 | Rekap "Laba Tahun Ini s/d Bulan Lalu" | `lib/neraca.ts` | Syarat struktur | Bergantung pada B1–B4 | Selesai |

---

## 7. Struktur Laporan Target

```
CV. PUTRA LOGAM KENCANA
NERACA
Per Tanggal: 31 Desember 2026

AKTIVA
  Aktiva Lancar
    Kas
    Bank
    Piutang Usaha
    Piutang Lain-Lain
    Persediaan Barang Jadi
    Pajak Dibayar Dimuka
    Biaya Dibayar Dimuka
                                         Jumlah Aktiva Lancar  xxx
  Aktiva Tetap
    Tanah
    Bangunan
    Perlengkapan Kantor
    Kendaraan
    Akumulasi Penyusutan                                  (xxx)
                                         Jumlah Aktiva Tetap   xxx
                                         JUMLAH AKTIVA         xxx

PASIVA
  Hutang Lancar
    Hutang Bank / Hutang Usaha / Hutang Pajak / Hutang Lain-Lain
                                         Jumlah Hutang Lancar  xxx
  Hutang Jangka Panjang
                                         Jumlah Hutang Jk Panjang xxx
  Modal
    Modal
    Saldo Laba Ditahan
    Laba Tahun Ini s/d Bulan Lalu
    Laba Bulan Berjalan
                                         Jumlah Modal          xxx
                                         JUMLAH PASIVA         xxx

Selisih (harus Rp 0)                     xxx
```

Setiap baris bersaldo punya dua perilaku: **diklik → rincian transaksi**, dan **bertanda sumber** (otomatis / manual).

---

## 8. Urutan Pengerjaan

**Tahap 1 — Audit (selesai)**
Dokumen ini. Tidak ada kode diubah.

**Tahap 2A — Perbaikan logika tanpa migration (setelah disetujui)**
1. Buat `lib/neraca.ts` (C1).
2. P1–P5: hapus `penyesuaian_stok` dan residual, masukkan beban ke ekuitas (A1–A3, B1–B2).
3. B3–B4: pecah laba jadi 3 baris sesuai tahun buku.
4. B7: perbaiki batas tanggal RPC persediaan.
5. B14 + C6: kembalikan `selisih` dan penyebabnya.
6. Uji: satu tanggal, hitung manual, bandingkan dengan Laba Rugi.

**Tahap 2B — Tampilan, export, drill-down**
7. B9–B13, C7–C10.
8. Uji cetak dan export (dilihat user, bukan otomatis).

**Tahap 2C — Saldo awal, aset tetap, kewajiban**
9. C2–C5, C11, B5.
10. Jalankan migration **setelah** backup database.

**Tahap 2D — Opsional (Pilihan B), dibagi dua**
11a. Risiko kecil, selesai 25 Des 2026: tabel `akun` (COA referensi), Buku Jurnal turunan (baca saja, dihitung dari data transaksi), aturan pemetaan akun di `lib/akun.ts`, halaman `/dashboard/laporan/jurnal` (tab Jurnal, Daftar Akun, Uji Silang). Tidak menyentuh checkout/RPC.
11b. Risiko tinggi, belum dikerjakan: posting jurnal otomatis di RPC, tabel `jurnal` + `jurnal_detail`, jurnal balik saat void, jurnal penutup. Perlu persetujuan terpisah.

Aturan Tahap 2:

- Backup database dulu.
- Kerjakan per tahap; setelah tiap tahap perbarui status di daftar A/B/C.
- Laporkan persentase progress, hasil uji, kendala, dan langkah berikut.

**Tahap 3 — Pengecekan akhir**
- Uji minimal 3 periode (mis. 31 Des tahun lalu, akhir bulan berjalan, tanggal dengan retur/opname).
- Tunjukkan Aktiva = Pasiva per periode.
- Tunjukkan laba di Neraca = laba di Laba Rugi per periode.
- Rekap akhir: dihapus, diubah, ditambah, belum selesai.

---

## 9. Risiko dan Penanganan

| Risiko | Penanganan |
| --- | --- |
| Neraca dan Laba Rugi berubah bersamaan | Perubahan rumus laba dilakukan di satu tempat (`lib/neraca.ts` memanggil fungsi laba rugi). Tidak menyalin rumus |
| Laporan historis berubah angkanya | Yang berubah adalah **cara hitung**, bukan data transaksi. Dicatat di CaLK |
| Migration tidak aman | Hanya `CREATE TABLE` dan `ADD COLUMN`. Tidak ada `DROP`, `DELETE`, atau ubah tipe kolom |
| Drill-down memberatkan database | Ambil maksimal 100 baris, ada pagination, query dibatasi per akun |
| Selisih tidak bisa dijelaskan | Panel Diagnosa wajib menampilkan penyebab terukur; bila tetap ada sisa, tampil sebagai "belum teridentifikasi" dengan nominal |
| Penyusutan aset tetap mengubah Laba Rugi | Ditunda; wajib izin terpisah dari pemilik |

---

## 10. Yang Perlu Dikonfirmasi

| No | Pertanyaan | Default yang dipakai bila disetujui |
| --- | --- | --- |
| 1 | Pilihan A atau B? | A |
| 2 | Beban operasional masuk ekuitas lewat laba bersih? | Ya |
| 3 | Modal awal: satu angka, atau beri tanggal + rincian? | Tanggal + rincian |
| 4 | Aset tetap: dengan penyusutan otomatis, atau angka manual? | Manual dulu, penyusutan menyusul |
| 5 | Hutang: modul cicilan, atau saldo per tanggal? | Saldo per tanggal |
| 6 | Ada PPN/PPh yang harus jadi Hutang Pajak? | Belum ada, tampil Rp 0 + catatan |
| 7 | Piutang dikembalikan atau tetap 0? | Tetap 0 + catatan |
| 8 | QRIS langsung masuk rekening bank? | Perlu jawaban; menentukan pemisahan Kas vs Bank |
| 9 | Tahun buku 1 Jan–31 Des, atau dari `tanggal_mulai`? | 1 Januari |
| 10 | Rincian klik: level nota, atau daftar dokumen? | Daftar dokumen |

---

## 11. Catatan Implementasi (24 Des 2026)

Keputusan yang dipakai (default bagian 10):

- Pilihan A: neraca dari Saldo Awal + data operasional.
- Beban operasional masuk ekuitas lewat laba bersih; laba memakai `hitungLabaRugi`.
- Modal awal punya tanggal (`tanggal_modal_awal`) dan rincian top-up.
- Aset tetap memakai angka manual; penyusutan otomatis belum dibuat.
- Hutang memakai saldo per tanggal (belum ada modul cicilan).
- Piutang usaha = Rp 0 dengan catatan fitur dihapus.
- Tahun buku 1 Januari.
- Rincian klik memakai daftar dokumen (maksimal 150 baris).
- Kas = kas kasir + kas admin. Bank = transaksi non-tunai, dikurangi pengeluaran non-tunai.

File yang ditambah/diubah:

- Baru: `lib/neraca.ts`, `app/dashboard/laporan/neraca/export-neraca.ts`, `app/dashboard/settings/keuangan/saldo-awal/**`.
- Diubah: `app/dashboard/laporan/neraca/{page,actions,neraca-client}.tsx`, `lib/laporan-keuangan.ts`, `app/dashboard/settings/keuangan/{page,actions,finance-settings-form}.*`, `app/globals.css`.
- Sumber persediaan tanggal lampau memakai batas awal hari WIB (`tanggal < (p_date + 1) AT TIME ZONE 'Asia/Jakarta'`).
- Hutang Pajak = akumulasi `pajak_nominal` transaksi berhasil + data kewajiban jenis PAJAK.
- Selisih kas hanya tampil sebagai informasi, tidak lagi masuk ekuitas.

Belum diverifikasi manual: tampilan cetak, export file, dan drill-down di browser (sesuai aturan proyek, tidak memakai browser otomatis). Build, lint, dan typecheck lolos.

---

## 12. Catatan Implementasi Tahap 2D Risiko Kecil (25 Des 2026)

Bagian Pilihan B yang diambil tanpa menyentuh checkout, barang masuk, retur, atau RPC inti:

- **`akun` (COA referensi).** Migration `supabase/migrations/20261225090000_akun_coa.sql`: tabel `akun` + 29 akun standar, RLS select untuk authenticated. Hanya `CREATE TABLE` + `INSERT ... ON CONFLICT DO NOTHING`; diuji dua kali di Docker lokal, idempoten. Fallback ke `DAFTAR_AKUN` di `lib/akun.ts` bila migration belum diterapkan.
- **Kelola Daftar Akun (CRUD).** Halaman `/dashboard/settings/keuangan/akun` (`page.tsx`, `actions.ts`, `akun-client.tsx`) untuk Owner/Admin Keuangan: tambah akun baru, ubah nama/kelompok/saldo normal/keterangan, hapus akun buatan sendiri dengan dialog konfirmasi. Semua akun (termasuk 29 akun standar) bisa diubah nama/kelompok/saldo normal/keterangan dan bisa dihapus; hanya kode akun yang dikunci saat edit karena menjadi identitas akun. Nama akun di Buku Jurnal dan Uji Silang mengikuti master `akun`, sehingga perubahan nama ikut tampil. Semua aksi tercatat di `log_aktivitas`. Tampilan dibuat besar (input tinggi 48px, label dan tombol jelas, pencarian + saring kelompok) untuk pengguna lanjut usia. Tautan menu utama "Daftar Akun" ada langsung di sidebar/mobile nav (bagian Kasir & Keuangan, tidak di dalam submenu), ditambah tombol di tab Daftar Akun Buku Jurnal dan header Pengaturan Keuangan.
- **Pemetaan akun di satu tempat.** `lib/akun.ts`: konstanta `AKUN` (kode) dan `DAFTAR_AKUN`. Semua laporan memakai kode yang sama.
- **Buku Jurnal turunan (baca saja).** `lib/buku-jurnal.ts`: entri dihitung dari `transaksi_keluar`, `retur_penjualan`, `barang_masuk`, `retur_pembelian`, `pengeluaran`, `kas_admin_topup`, `pendapatan_lain`. Tidak ada tabel jurnal dan tidak ada posting. Barang masuk dikreditkan ke akun `9002 Pembelian Belum Tercatat` karena pembayaran pembelian belum tercatat di kas/hutang. Selisih pembulatan ke `9001`.
- **Uji silang.** `lib/uji-silang.ts`: bandingkan saldo jurnal kumulatif (2000-01-01 s/d tanggal) dengan angka Neraca untuk Kas, Bank, Persediaan, Hutang Pajak, Modal, dan Laba Bersih. Hanya membaca.
- **Halaman `/dashboard/laporan/jurnal`.** Tab Jurnal (filter tanggal, entri + baris debit/kredit), Daftar Akun (COA per kelompok), Uji Silang (hasil cocok/selisih). Hanya Owner/Developer dan Admin Keuangan (`canViewFinancials`).
- **Menu.** Link "Buku Jurnal" di sidebar dan mobile nav (di bawah Neraca), tombol "Lihat Buku Jurnal" di header Neraca.
- **Belum diambil (risiko tinggi, perlu persetujuan terpisah):** tabel `jurnal`/`jurnal_detail`, posting otomatis di RPC, jurnal balik saat void, jurnal penutup, kunci periode.

Belum diverifikasi manual di browser: tampilan halaman Buku Jurnal, tab, dan hasil uji silang. Lint, typecheck (tanpa error baru), dan uji migration lolos.

