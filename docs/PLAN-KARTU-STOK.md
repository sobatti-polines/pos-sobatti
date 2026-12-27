# Rencana Laporan Kartu Stok

Status: **Tahap 1 dan Tahap 2 selesai (26-12-2026)**. File migration Tahap 1 dan Tahap 2 sudah dibuat dan diuji di PostgreSQL lokal, tetapi belum dijalankan ke Supabase produksi.

Acuan tampilan: screenshot "LAPORAN KARTU STOCK" dari aplikasi lama (CV. PUTRA LOGAM KENCANA - SEMARANG). Rencana ini meniru susunan kolom dan bentuk cetaknya, tetapi mengambil data dari database POS sekarang.

Sumber kebenaran teknis: `supabase/schema_dump.sql`, `supabase/migrations/**` (termasuk `20261212160000_perpindahan_barang.sql`, `20261216120000_retur_penjualan.sql`), `lib/neraca.ts`, `lib/buku-jurnal.ts`.

---

## 1. Tujuan

Mengetahui **pergerakan (mutasi) satu barang dari waktu ke waktu**:

- kapan barang masuk (pembelian / retur penjualan / koreksi),
- kapan barang keluar (penjualan ke pelanggan, retur pembelian),
- ke pelanggan atau supplier mana,
- berapa sisa stok setelah tiap transaksi,
- berapa HPP (AVCO) saat transaksi itu.

Bisa difilter **per barang** dan **per rentang tanggal**. Hasilnya bisa dilihat di layar dan dicetak (mirip screenshot).

---

## 2. Rancangan Tampilan (Meniru Screenshot)

### 2.1 Kepala laporan (di layar dan di kertas)

```
LAPORAN KARTU STOCK
<NAMA PERUSAHAAN dari tabel pengaturan>
Periode : 01-12-2026 s/d 31-12-2026
```

- Nama perusahaan diambil dari `pengaturan` (sumber yang sama dengan strukt/kop lain). Bila kosong, tulis "CV. PUTRA LOGAM KENCANA".
- Format tanggal di kepala: `dd-mm-yyyy`.

### 2.2 Kolom tabel (persis seperti screenshot)

| Kolom | Isi |
| --- | --- |
| **No** | Nomor urut baris mutasi, mulai 1 di setiap produk |
| **Nota/Tgl** | Baris 1: nomor dokumen (lihat 2.3). Baris 2: tanggal transaksi `dd-mm-yyyy` |
| **Keterangan** | Baris 1: jenis mutasi dalam huruf besar, mis. `PEMBELIAN`, `PENJUALAN`, `RETUR JUAL`, `RETUR BELI`, `PINDAH BARANG`, `STOK OPNAME`, `PEMBATALAN …`. Baris 2: nama pelanggan / supplier / keterangan dokumen, dengan akhiran `->` seperti screenshot. Contoh: `00099/INV/08/21` lalu `PENJUALAN` / `T0010 - TAUFIK ->` |
| **Quantity → Jml** | Jumlah barang pada baris itu (angka mutasi, satuan dasar barang), dengan tanda **`+`** untuk masuk dan **`−`** untuk keluar. Lihat 2.5 |
| **Quantity → Gudang** | Sisa stok **gudang** setelah baris itu (saldo berjalan) |
| **Quantity → Toko** | Sisa stok **toko/display** (`produk.stok`) setelah baris itu (saldo berjalan). Toko = display |

Kolom **BS** (bad stock / barang rusak) di aplikasi lama **dihapus** dari laporan ini.
| **Hpp** | Dua baris angka: **AVCO sebelum → AVCO sesudah** mutasi (persis dua baris seperti `89,915` / `89,876` di screenshot). Dibulatkan ke rupiah penuh. Untuk mutasi yang tidak mengubah AVCO (pindah barang), tulis satu angka AVCO saat ini |

Di atas tabel (sebelum baris No 1) ada **baris judul produk**:

```
KP GM 9 - KUNCI PINTU GOMEO 9009-2 PCS
```

Format: `{SKU bila ada} - {nama_produk}`, huruf tebal. Bila ada satuan, tulis di kanan judul: `Satuan: PCS`.

### 2.3 Nomor dokumen (Nota)

| Jenis mutasi | Sumber nomor |
| --- | --- |
| PEMBELIAN | `barang_masuk.no_surat`; bila kosong → `BM-{id}` |
| PENJUALAN | `transaksi_keluar.no_transaksi` dengan format yang sama seperti halaman Riwayat Transaksi/invoice |
| RETUR JUAL | `retur_penjualan.no_retur` |
| RETUR BELI | `retur_pembelian.no_retur` |
| PINDAH BARANG | `perpindahan_barang.nomor_do` (contoh `DO-20261212-001`) |
| STOK OPNAME | `sesi_stok_opname.no_sesi` |
| PEMBATALAN / VOID | nomor dokumen asal + akhiran `(VOID)` |

### 2.4 Baris penutup

Di bawah baris terakhir tabel:

- **Total Mutasi**: total Jml masuk, total Jml keluar, total bersih.
- **Saldo Akhir**: Gudang, Toko, Total (gudang + toko) per tanggal akhir periode.
- **Nilai Persediaan Akhir** (opsional, 1 baris): saldo total × AVCO sesudah mutasi terakhir.

### 2.5 Tanda angka pada kolom Jml

Keputusan pemilik: **Jml memakai tanda `+` untuk barang masuk dan `−` untuk barang keluar**, mis. `+12,00` pada PEMBELIAN dan `−6,00` pada PENJUALAN. Saldo yang berkurang juga menjelaskan arahnya.

Tambahan yang tidak ada di screenshot tetapi disarankan (bisa dimatikan lewat pengaturan cetak):

- Warna teks: hijau lembut untuk baris masuk, merah lembut untuk baris keluar (di layar saja; cetak tetap hitam putih).
- Cetak: huruf hitam, garis tabel tipis, kolom angka rata kanan, font monospaced/`tabular-nums` untuk angka.

### 2.6 Filter di layar (di atas tabel)

Untuk pengguna 60 tahun, dibuat besar dan jelas:

1. **Barang**: kotak pencarian besar dengan ikon kaca pembesar. Ketik nama, SKU, atau barcode, lalu pilih dari daftar. Bisa juga scan barcode. Menampilkan `SKU - Nama - Satuan`.
2. **Dari Tanggal** dan **Sampai Tanggal**: dua input tanggal besar.
3. Tombol pintas periode: **Hari Ini**, **Bulan Ini**, **Bulan Lalu**, **Tahun Ini**.
4. Tombol **Tampilkan** (primary, besar).
5. Tombol **Cetak / PDF** dan **Unduh Excel/CSV**.
6. Ringkasan singkat di bawah filter: stok gudang saat ini, stok toko saat ini, total.

Bila barang belum dipilih: tampilkan petunjuk "Pilih barang di atas untuk melihat kartu stok." (bukan tabel kosong).

Default saat halaman dibuka: periode **bulan ini** (tanggal 1 bulan berjalan s/d hari ini), barang belum dipilih.

---

## 3. Sumber Data per Jenis Mutasi

Semua quantity dalam **satuan dasar barang** (base unit). `barang_masuk` memakai `base_qty_added` (fallback `jumlah`); `detail_transaksi_keluar.qty` sudah base unit; `detail_retur_pembelian.qty_retur` base unit (cek ulang saat implementasi); `detail_retur_penjualan.qty_retur` base unit; `detail_perpindahan_barang.qty_base`.

| # | Mutasi | Tabel sumber | Arah | Gudang | Toko | HPP dari | Keterangan |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | **PEMBELIAN** (barang masuk AKTIF) | `barang_masuk` | +qty | +qty | — | `riwayat_avco` jenis `pembelian`, `id_referensi = barang_masuk.id`; fallback `base_cost_per_piece` | Nama supplier + `(BARU)`/`(RESTOCK)` dari `jenis_masuk` + `keterangan` |
| 2 | **PENJUALAN** (status `berhasil`) | `detail_transaksi_keluar` join `transaksi_keluar` | −qty | lihat 4.2 | lihat 4.2 | `detail.harga_pokok_satuan` (juga `riwayat_avco` jenis `penjualan`, `id_referensi = transaksi.id`) | `PENJUALAN` / `{nama_pelanggan}` atau `UMUM`; bila ada satuan jual besar, tulis `(qty_satuan satuan_jual)` |
| 3 | **PEMBATALAN PENJUALAN** (void transaksi, status `dibatalkan`) | `riwayat_avco` jenis `retur_jual`, `id_referensi = transaksi.id`, `id_referensi_uuid IS NULL` (dibuat `voidTransaction` di `app/dashboard/transactions/actions.ts`) | +qty | — | +qty (kode void menambah ke display) | dari baris `riwayat_avco` (`avco_sebelum`/`avco_sesudah`) | `PEMBATALAN PENJUALAN` / nama pelanggan + `(VOID)` |
| 4 | **RETUR JUAL** (retur penjualan AKTIF) | `detail_retur_penjualan` join `retur_penjualan` | +qty | — | +qty (RPC menambah ke display) | `detail.harga_pokok_satuan`; `riwayat_avco` jenis `retur_jual` dengan `id_referensi_uuid = retur_penjualan.id` | `RETUR JUAL` / nama pelanggan + `no transaksi asal` |
| 5 | **PEMBATALAN RETUR JUAL** (retur DIBATALKAN) | `retur_penjualan` status `DIBATALKAN` | −qty | lihat aturan display-lalu-gudang di RPC | lihat 4.2 | `riwayat_avco` pasangan void (verifikasi saat implementasi) | `PEMBATALAN RETUR JUAL` / nama pelanggan + `(VOID)` |
| 6 | **RETUR BELI** | `detail_retur_pembelian` join `retur_pembelian` | −qty | −qty | — | `detail_retur_pembelian.harga_pokok`; `riwayat_avco` jenis `retur_beli` dengan `id_referensi_uuid = retur_pembelian.id` | `RETUR BELI` / nama supplier |
| 7 | **PEMBATALAN BARANG MASUK** (barang masuk DIVOID) | baris `barang_masuk` status `DIVOID`, tanggal `voided_at` (WIB) | −qty | −qty (RPC `cancel_barang_masuk` mengurangi gudang) | — | `riwayat_avco` jenis `retur_beli` dengan `id_referensi = barang_masuk.id` | `PEMBATALAN PEMBELIAN` / supplier + alasan void + `(VOID)` |
| 8 | **PINDAH BARANG** (GUDANG_KE_DISPLAY) | `detail_perpindahan_barang` join `perpindahan_barang` AKTIF | 0 (total tetap) | −qty | +qty | AVCO saat ini (tidak berubah) | `PINDAH BARANG` / `Gudang ke Toko` + keterangan + nama pelaksana |
| 9 | **PINDAH BARANG** (DISPLAY_KE_GUDANG) | sama | 0 | +qty | −qty | AVCO saat ini | `PINDAH BARANG` / `Toko ke Gudang` |
| 10 | **PEMBATALAN PINDAH BARANG** (DIVOID) | `perpindahan_barang` status `DIVOID` | 0 | kebalikan arah | kebalikan arah | AVCO saat ini | `PEMBATALAN PINDAH BARANG` / nomor DO + `(VOID)` |
| 11 | **STOK OPNAME** (sesi `SELESAI`) | `stok_opname` join `sesi_stok_opname` | selisih (+/−) | pakai `selisih_gudang` bila kolom ada (migration 20260913); fallback 0 | `selisih` ditambah ke display | `riwayat_avco` jenis `koreksi` (bila ada); fallback `harga_pokok_snap` | `STOK OPNAME` / klasifikasi (`KELEBIHAN`, `RUSAK`, dst) + keterangan |
| 12 | **ISI STOK PAKET** | `riwayat_avco` jenis `koreksi` untuk produk master/paket bila RPC `process_isi_stok_paket` mencatatnya (verifikasi saat implementasi; bila tidak tercatat, tidak muncul dan dicatat sebagai batasan) | −qty (master) / +qty (paket) | sesuai RPC | sesuai RPC | `riwayat_avco` | `ISI STOK PAKET` / nama produk pasangan |

Catatan penting:

- Transaksi penjualan yang **dibatalkan** tidak dihitung dua kali: baris PENJUALAN asal tetap tampil (sebagai riwayat), lalu baris PEMBATALAN tampil di tanggal void.
- Barang masuk DIVOID: baris PEMBELIAN asal tetap tampil, lalu baris PEMBATALAN di tanggal void.
- Stok opname berstatus `DRAFT` atau `DIBATALKAN` **tidak** ditampilkan.
- Produk dengan `hitung_stok = false` tetap bisa dilihat kartunya, tetapi diberi tanda "Barang ini tidak menghitung stok" di kepala; mutasinya tetap ditampilkan bila ada.
- Produk paket (`id_produk_master` terisi) ditampilkan terpisah sesuai `id_produk` masing-masing.

### 3.1 Urutan baris dalam satu tanggal

Urut berdasarkan tanggal (WIB), lalu jam transaksi bila ada, lalu urutan tetap sumber:

1. PEMBELIAN / PEMBATALAN PEMBELIAN (pakai `created_at`/`voided_at`)
2. PINDAH BARANG (pakai `created_at`)
3. RETUR JUAL / PEMBATALAN RETUR JUAL
4. PENJUALAN / PEMBATALAN PENJUALAN (pakai `tgl_transaksi` yang tersimpan UTC, dikonversi ke WIB seperti `lib/buku-jurnal.ts`)
5. RETUR BELI
6. STOK OPNAME

Untuk data lama yang hanya punya tanggal tanpa jam (`barang_masuk.tgl_masuk`, `tgl_opname`, `tgl_retur`), pakai jam 00:00 dan urutan tetap di atas.

---

## 4. Saldo Berjalan dan HPP

### 4.1 Saldo total (gudang + toko)

Saldo total bersifat penjumlahan murni, jadi bisa dihitung tepat:

1. Ambil saldo total **saat ini** dari `produk.stok + produk.stok_gudang`.
2. Hitung total seluruh mutasi setelah tanggal akhir periode.
3. Saldo akhir periode = saldo saat ini − mutasi setelah tanggal akhir.
4. Saldo awal periode = saldo akhir periode − seluruh mutasi di dalam periode.
5. Saldo berjalan tiap baris = saldo awal + akumulasi mutasi sampai baris itu.

Cara ini tidak terpengaruh data lama yang diimpor tanpa riwayat, karena tambatan (anchor) nya saldo produk terkini.

### 4.2 Saldo gudang dan toko per baris — batasan data lama

Yang tersimpan di database:

- Pembelian → **gudang** (pasti).
- Retur beli, void pembelian → **gudang** (pasti).
- Retur jual, void penjualan → **toko/display** (pasti).
- Pindah barang → tercatat gudang/toko (pasti, ada snapshot `stok_gudang_sebelum` dan `stok_display_sebelum`).
- Stok opname → kolom `selisih`/`selisih_gudang` bila migration 20260913 sudah diterapkan.
- **Penjualan** → RPC `process_checkout` memotong **display dulu, lalu gudang**, tetapi hasil potongnya langsung diterapkan ke `produk` dan **tidak disimpan per baris**. Yang tersimpan hanya total qty keluar (`riwayat_avco` mencatat total stok sebelum/sesudah, bukan pisah gudang/toko).

Akibatnya, untuk penjualan **lama**, tidak bisa dipastikan berapa yang diambil dari display dan berapa dari gudang. Membalik hitungan dari saldo sekarang tidak unik ketika display sempat 0.

### 4.2.1 Hasil pengecekan pindah stok (jawaban no. 7)

- Alur yang benar: barang masuk → **gudang**. Pindah barang (DO) → gudang berkurang, display bertambah. Penjualan → **display** berkurang. Retur jual / void penjualan → display bertambah. Retur beli / void pembelian → gudang berkurang.
- Riwayat pindah stok tersimpan di tabel `perpindahan_barang` + `detail_perpindahan_barang` (DO, kolom `arah` = `GUDANG_KE_DISPLAY` / `DISPLAY_KE_GUDANG`, `qty_base`, `stok_gudang_sebelum`, `stok_display_sebelum`, status `AKTIF`/`DIVOID`). Tabel ini ada sejak migration `20261212160000_perpindahan_barang.sql`. Halaman pindah barang ada di `/dashboard/inventory/pindah-barang`.
- `log_aktivitas` **tidak** mencatat pindah stok sebagai entitas khusus (hanya log aktivitas admin dari Server Action), jadi sumber riwayat pindah stok adalah tabel `perpindahan_barang`, bukan `log_aktivitas`.
- Database lokal (Docker) berisi 0 baris `perpindahan_barang` dan tidak punya data produksi, jadi jumlah DO di produksi belum diperiksa. Perlu dicek di produksi dengan: `select count(*), min(tgl_perpindahan), max(tgl_perpindahan) from perpindahan_barang;`.
- Catatan penting: RPC `process_checkout` memotong **display dulu**; bila display kurang, sisa penjualan diambil dari **gudang** (bukan error). Jadi penjualan bisa mengurangi gudang bila display kosong. Ini yang membuat pemisahan gudang/toko per penjualan tidak tersimpan per baris.

Rencana membagi ini menjadi dua tahap:

- **Tahap 1 (baca saja, tanpa ubah RPC).**
  - Saldo berjalan **Gudang** dan **Toko** dihitung terpisah dari mutasi yang sudah pasti: barang masuk/retur beli/void pembelian (gudang), pindah barang (gudang ↔ display, dari `perpindahan_barang`), retur jual/void penjualan (display).
  - Untuk **penjualan**, potongan display dulu; bila display di baris itu kurang, sisanya diambil dari gudang dengan perhitungan yang sama seperti RPC. Bila riwayat pindah barang dan mutasi lain lengkap, hasilnya bisa sama dengan saldo sekarang. Bila data lama tidak lengkap, tampilkan catatan kaki di laporan.
  - Untuk baris **sejak ledger aktif** (Tahap 2), kedua kolom diisi dari ledger sehingga pasti tepat.
- **Tahap 2 (disarankan, ledger mutasi).** Lihat bagian 6. Setelah ledger aktif, setiap penjualan baru menyimpan qty yang diambil dari display dan dari gudang, sehingga kolom **Gudang** dan **Toko** terisi tepat ke depan. Data lama tetap memakai perhitungan Tahap 1 dan diberi catatan kaki.

### 4.3 HPP

- Sumber utama: `riwayat_avco` per produk, urut `tanggal` dan `id`.
- Cocokkan baris mutasi dengan baris AVCO lewat `jenis_mutasi` + `id_referensi`/`id_referensi_uuid`:
  - `pembelian` → `barang_masuk.id`
  - `penjualan` → `transaksi_keluar.id`
  - `retur_beli` → `barang_masuk.id` (void pembelian) atau `id_referensi_uuid = retur_pembelian.id`
  - `retur_jual` → `transaksi_keluar.id` (void penjualan) atau `id_referensi_uuid = retur_penjualan.id`
  - `koreksi` → opname / isi stok paket (cocokkan `id_referensi` / `id_referensi_uuid`)
- Tampilkan `avco_sebelum` (baris atas) dan `avco_sesudah` (baris bawah), persis gaya screenshot.
- Bila baris AVCO tidak ditemukan (data sangat lama): pakai `detail.harga_pokok_satuan` / `barang_masuk.base_cost_per_piece` / `harga_pokok_snap`; bila tetap kosong tampilkan `—`.
- Pembulatan tampilan: rupiah penuh (`Intl.NumberFormat("id-ID")`), nilai asli tetap disimpan di data untuk ekspor.

---

## 5. Halaman, Menu, dan Akses

| Hal | Rencana |
| --- | --- |
| Route | `/dashboard/laporan/kartu-stok` |
| Menu | Item **Kartu Stok** di sidebar dan menu HP, di daftar **Laporan** (satu klik, tidak perlu buka submenu lain). Ditambah tombol **Kartu Stok** di baris aksi tiap produk di halaman Inventaris yang membuka halaman ini dengan `?produk={id}` terisi otomatis |
| Guard | Server-side: user login + `canViewFinancials` (OWNER/ADMIN Keuangan). Guard juga di Server Action/route data, bukan hanya menu |
| File baru | `lib/kartu-stok.ts` (penyusun mutasi + saldo + HPP), `app/dashboard/laporan/kartu-stok/page.tsx`, `actions.ts`, `kartu-stok-client.tsx`, `export.ts` (PDF/CSV/Excel) |
| File diubah | `components/dashboard-sidebar.tsx`, `components/dashboard-mobile-nav.tsx`, `app/dashboard/inventory/inventory-client.tsx` (tombol Kartu Stok per produk), `docs/PLAN-KARTU-STOK.md` (status) |
| Cetak | CSS print khusus: A4 **landscape**, `print:hidden` untuk filter/tombol, header laporan ikut tercetak, ulang judul kolom di tiap halaman, hindari baris terpotong (`break-inside: avoid`) |
| Mobile | Tabel bisa digeser ke samping; di layar kecil kolom tetap sama seperti screenshot |

---

## 6. Tahap 2 — Ledger Mutasi Stok (Opsional, Disarankan)

Tujuan: kolom **Gudang** dan **Toko** akurat untuk transaksi baru, dan laporan tidak perlu menghitung ulang dari banyak tabel setiap kali.

### 6.1 Tabel baru (additive)

`supabase/migrations/20261226xxxxxx_kartu_stok_ledger.sql`:

```sql
CREATE TABLE IF NOT EXISTS public.mutasi_stok (
  id              bigserial PRIMARY KEY,
  tanggal         timestamptz NOT NULL DEFAULT now(),
  id_produk       integer NOT NULL REFERENCES public.produk(id),
  jenis           text NOT NULL,          -- PEMBELIAN, PENJUALAN, RETUR_JUAL, RETUR_BELI, PINDAH, OPNAME, VOID, PAKET
  qty             numeric(15,3) NOT NULL DEFAULT 0,  -- total mutasi, tanda + masuk / - keluar
  qty_gudang      numeric(15,3) NOT NULL DEFAULT 0,  -- perubahan gudang (bertanda)
  qty_display     numeric(15,3) NOT NULL DEFAULT 0,  -- perubahan display (bertanda)
  avco_sebelum    numeric,
  avco_sesudah    numeric,
  no_dokumen      text,
  id_referensi    bigint,
  ref_uuid        uuid,
  keterangan      text,
  id_pelanggan    integer,
  id_supplier     integer,
  id_pengguna     integer,
  created_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_mutasi_stok_produk_tgl ON public.mutasi_stok (id_produk, tanggal);
```

RLS: SELECT untuk `authenticated` (atau sesuai role keuangan); tulis hanya lewat RPC/trigger.

### 6.2 Cara pengisian

1. **Backfill** dari data lama untuk semua jenis yang bisa dipastikan (pembelian, void, retur, pindah, opname, isi paket). Untuk penjualan lama, isi `qty` total dan biarkan `qty_gudang`/`qty_display` `NULL` (artinya tidak terpisah), lalu tampilan memakai mode gabungan untuk baris tersebut.
2. **RPC yang harus menulis ledger** (di dalam transaksi yang sama):
   - `process_checkout` → hitung `qty_display = old stok − new stok`, `qty_gudang = qty − qty_display` (sudah dihitung di kode saat ini).
   - `cancel_barang_masuk`, `process_retur_pembelian`, `process_retur_penjualan`, `process_stok_opname_apply`, `process_perpindahan_barang` + void-nya, `process_isi_stok_paket`, `edit_barang_masuk` RPC.
   - `voidTransaction` (Server Action) → ledger `qty_display = +qty`.
3. Laporan Kartu Stok membaca `mutasi_stok` lebih dulu. Bila tabel belum ada/baris lama belum ter-backfill, jatuh ke penyusun Tahap 1.

Risiko: menyentuh RPC stok (sama seperti catatan "Pilihan B risiko tinggi" di `docs/PLAN-NERACA.md`). Wajib persetujuan terpisah, backup, uji di Docker lokal, dan tidak dijalankan ke produksi tanpa instruksi eksplisit.

---

## 7. Rincian Teknis

### 7.1 Penyusun data (`lib/kartu-stok.ts`)

Fungsi utama:

```ts
getKartuStok(supabase, { idProduk, start, end })
  -> {
    produk: { id, sku, nama, satuan, hitung_stok },
    periode: { start, end },
    saldo_awal: { gudang, toko, total },
    saldo_akhir: { gudang, toko, total, nilai },
    baris: Array<{
      no, tanggal, jam, jenis, no_dokumen, keterangan, pelanggan_supplier,
      qty, arah: "MASUK" | "KELUAR" | "PINDAH",
      qty_gudang, qty_toko,
      saldo_gudang, saldo_toko, saldo_total,
      hpp_sebelum, hpp_sesudah,
      sumber, id_referensi, catatan
    }>,
    total_masuk, total_keluar,
    catatan: string[]   // mis. peringatan saldo gabungan untuk data lama
  }
```

Langkah:

1. Validasi `idProduk`, format tanggal, `start <= end`.
2. Ambil produk (pastikan ada).
3. Ambil semua kejadian mutasi produk pada rentang tanggal dari tabel sumber di bagian 3. Filter status (AKTIF / berhasil / SELESAI).
4. Ambil `riwayat_avco` produk untuk rentang plus sebelum `start` secukupnya (untuk AVCO berjalan), cocokkan ke baris.
5. Hitung saldo berjalan (4.1) dan saldo gudang/toko (4.2).
6. Urutkan (3.1), beri nomor urut.

Semua uang dan qty dibulatkan hanya di tampilan, bukan di data.

### 7.2 Performa

Pastikan indeks tersedia (tambah lewat migration additive bila kurang):

- `detail_transaksi_keluar(id_produk)` — ada (`idx_detail_produk`)
- `barang_masuk(id_produk)` — ada (`idx_bm_produk`)
- `riwayat_avco(id_produk, tanggal)` — ada (`idx_riwayat_avco_produk`)
- Perlu ditambah: `detail_retur_penjualan(id_produk)`, `detail_retur_pembelian(id_produk)`, `stok_opname(id_produk, tgl_opname)`, `detail_perpindahan_barang(id_produk)` (sudah ada), `transaksi_keluar(status, tgl_transaksi)` bila belum.

Batas aman: satu laporan hanya satu produk. Untuk periode sangat panjang (> 2 tahun), query dipecah per jenis mutasi; tidak perlu RPC baru untuk Tahap 1.

### 7.3 Ekspor dan cetak

- **Cetak/PDF** (jsPDF + autotable atau `window.print()` dengan CSS print): A4 landscape, header laporan, tabel persis screenshot, nomor halaman `Hal X dari Y`.
- **CSV/Excel** (papaparse): kolom No, Nota, Tanggal, Jenis, Keterangan, Pelanggan/Supplier, Jml, Gudang, Toko, HPP Sebelum, HPP Sesudah, Saldo.
- Nama file: `Kartu-Stok-{SKU}-{start}-{end}.pdf/csv`.

---

## 8. Kriteria Selesai (Tahap 1)

- Pilih satu barang + rentang tanggal → baris mutasi tampil lengkap: nomor nota, tanggal, jenis, nama pelanggan/supplier, qty, saldo berjalan, HPP sebelum/sesudah.
- Barang masuk tampil sebagai `PEMBELIAN` dan menambah saldo; penjualan tampil sebagai `PENJUALAN` dengan nama pelanggan dan mengurangi saldo; void tampil sebagai `PEMBATALAN`.
- Saldo akhir di laporan **sama** dengan `produk.stok + produk.stok_gudang` saat tanggal akhir = hari ini (uji dengan beberapa produk).
- Retur jual, retur beli, pindah barang, stok opname, dan void tidak membuat saldo ganda.
- Stok opname DRAFT/DIBATALKAN tidak muncul.
- Barang dengan `hitung_stok = false` diberi tanda khusus.
- Cetak A4 landscape mirip screenshot; CSV/Excel bisa diunduh.
- Guard akses: selain OWNER/ADMIN Keuangan ditolak.
- ESLint bersih, `tsc --noEmit` tanpa error baru, fungsi penyusun diuji dengan data lokal Docker. Verifikasi visual diserahkan ke pemilik (tanpa browser otomatis, sesuai AGENTS.md).

---

## 9. Keputusan Pemilik (sudah dijawab)

1. **BS** = bad stock / barang rusak di aplikasi lama → kolom BS **dihapus** dari laporan.
2. **Gudang** = stok gudang; **Toko** = stok display (`produk.stok`).
3. **Jml** memakai tanda `+` (masuk) dan `−` (keluar).
4. **HPP** menampilkan dua angka: AVCO sebelum (atas) dan AVCO sesudah (bawah), sama seperti screenshot.
5. **Nota penjualan** memakai `no_transaksi` apa adanya (format nomor transaksi yang sudah ada di sistem).
6. **Periode default** = bulan ini.
7. **Pindah stok**: gudang berkurang saat barang dipindah ke display (DO pindah barang), display berkurang saat pelanggan membeli. Hasil pengecekan ada di 4.2 di bawah.
8. **Tombol "Kartu Stok"** di tiap produk halaman Inventaris dipasang (menuju laporan dengan barang terisi otomatis).

---

## 10. Rencana Kerja Bertahap

| Tahap | Isi | Risiko | Perkiraan |
| --- | --- | --- | --- |
| 0 | ~~Jawab pertanyaan di bagian 9~~ (sudah dijawab, lihat bagian 9) | — | selesai |
| 1 | `lib/kartu-stok.ts`: ambil mutasi dari semua tabel sumber, hitung saldo total + HPP, urutkan | Sedang | 2–3 jam |
| 2 | Halaman `/dashboard/laporan/kartu-stok`: filter (default bulan ini), pencarian barang, tombol periode, tabel besar, ringkasan saldo, info batasan kolom toko/gudang | Sedang | 2–3 jam |
| 3 | Menu sidebar/mobile nav, tombol dari Inventaris, guard akses | Rendah | 30 menit |
| 4 | Cetak A4 landscape + CSV/Excel | Sedang | 1–2 jam |
| 5 | Indeks tambahan (bila kurang), uji angka dengan data Docker lokal, cek saldo akhir = `produk.stok + stok_gudang` | Sedang | 1–2 jam |
| 6 | ~~Tahap 2 ledger `mutasi_stok` + backfill + update RPC stok~~ (file migration dibuat, diuji lokal; belum dijalankan ke produksi) | Tinggi | selesai |

Urutan: **0 → 1 → 2 → 3 → 4 → 5**, lalu putuskan **6**.
