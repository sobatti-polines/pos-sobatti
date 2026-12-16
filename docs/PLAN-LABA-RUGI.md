# Rencana Perbaikan Modul Laporan Laba Rugi

Status: **Tahap 1–4 sudah diimplementasi** (16 Desember 2026). Dokumen ini disimpan sebagai catatan rencana.

Dasar audit: `lib/laporan-keuangan.ts`, `app/dashboard/laporan/laba-rugi/**`, `app/dashboard/keuangan/pengeluaran/**`, `app/dashboard/settings/keuangan/**`, `supabase/schema_dump.sql`, dan migration terkait.

---

## 1. Ringkasan Masalah yang Ditemukan

| No | Masalah | Bukti di kode | Dampak |
| --- | --- | --- | --- |
| 1 | Laba bersih memakai `koreksi_stok` | `lib/laporan-keuangan.ts` → `koreksiStok = pembelian − retur − (persediaan akhir + hpp)` | Angka dobel. Secara matematis `koreksi_stok` ≈ **persediaan awal**, jadi HPP sudah terwakili dua kali |
| 2 | `selisih_kas` masuk laba bersih | `laba_bersih = laba_kotor − beban + selisih_kas + koreksi_stok` | Selisih kas adalah masalah kas, bukan laba. Laba bisa naik/turun karena salah hitung uang laci |
| 3 | HPP bisa tampil 0 | `process_checkout`: `v_harga_pokok_satuan := COALESCE(NULLIF(harga_pokok_avco,0), harga_modal)` | Bila `harga_modal` juga 0, HPP = 0, laba terlihat lebih besar dari kenyataan, tanpa penanda |
| 4 | Tidak ada akumulasi | Hanya ada satu rentang tanggal bebas | Tidak bisa membandingkan bulan ini vs akumulasi tahun berjalan |
| 5 | Filter tanggal bebas | Dua input `type="date"` | Sulit dipakai untuk laporan bulanan, rawan salah isi |
| 6 | Export hanya CSV | `ExportDropdown` hanya diberi `onExportCSV` | Belum ada Excel dan PDF, padahal `lib/export-utils.ts` sudah menyediakan |
| 7 | Kategori beban belum terkelola | `kategori_beban` hanya berisi ATK, Konsumsi, Kebersihan | Beban gaji, sewa, listrik tidak punya kategori |
| 8 | Retur penjualan belum ada | Tidak ada tabel/ fitur retur penjualan | Baris "Retur Penjualan" di format baru belum punya sumber data (akan tampil Rp 0 + catatan) |

---

## 2. Keputusan yang Dipakai (default, bisa dikoreksi)

Rencana ini memakai default berikut supaya bisa langsung dikerjakan:

1. **Retur penjualan**: belum dibangun. Baris ditampilkan Rp 0 dengan catatan "belum ada transaksi retur penjualan". Modul retur penjualan jadi pekerjaan terpisah.
2. **Selisih kas**: **dikeluarkan** dari laba bersih. Tetap ditampilkan di bagian "Informasi Tambahan" (bukan pengurang laba) dan tetap dipakai di Neraca.
3. **Persediaan awal**: tidak ada mekanisme baru. HPP tetap dari `total_hpp` per transaksi (perpetual AVCO). Baris "Persediaan Awal" tidak ditampilkan.
4. **HPP manual + `sumber_hpp`**: ditunda ke Tahap 3 (menyentuh `process_checkout`, berisiko ke transaksi). Tahap 1 hanya menambah **deteksi HPP kosong**.
5. **Pendapatan luar usaha**: belum ada sumber data. Baris ditampilkan Rp 0 dengan catatan.
6. **Kategori beban**: ditambah lewat migration INSERT saja (tidak menghapus data lama) + UI kelola kategori.
7. **Nama perusahaan di laporan**: ambil dari `pengaturan` (store settings) yang sudah dipakai halaman ini, dengan fallback teks tetap.
8. **Titik awal akumulasi**: 1 Januari tahun berjalan.
9. **Identitas laporan**: nama toko di header diambil dari pengaturan toko cabang (`store.nama_toko`). Jangan hardcode nama toko pusat. Format header mengikuti referensi toko pusat: `LAPORAN LABA/RUGI (Nama Toko Cabang)` dan `PERIODE Agustus 2026`.
10. **Tampilan**: dua kolom angka (**Bulan Ini** dan **Akumulasi s/d Bulan Ini**) di samping kolom keterangan, tanpa scroll internal di desktop. Detail ada di bagian 4.6.

Bila ada yang tidak setuju, koreksi nomor di atas sebelum implementasi dimulai.

---

## 3. Yang Dihapus

| No | Item | Lokasi | Alasan |
| --- | --- | --- | --- |
| D1 | Perhitungan `koreksiStok` | `lib/laporan-keuangan.ts` (`generateLabaRugi`), termasuk query `barang_masuk`, `retur_pembelian`, `detail_retur_pembelian`, dan `get_inventory_value_at_date` di fungsi ini | Dobel hitung dengan HPP |
| D2 | Field `penyesuaian.koreksi_stok` pada return type | `lib/laporan-keuangan.ts` | Tidak dipakai lagi |
| D3 | Field `penyesuaian.selisih_kas` sebagai pengurang laba | `lib/laporan-keuangan.ts` | Dipindah ke `informasi_tambahan`, tidak lagi mengurangi laba |
| D4 | Blok UI "Penyesuaian" (Selisih Kas + Koreksi Stok) | `laba-rugi-client.tsx` | Diganti blok "Informasi Tambahan" yang tidak memengaruhi laba |
| D5 | Dua input tanggal bebas (`start`, `end`) | `laba-rugi-client.tsx` | Diganti filter Bulan + Tahun |
| D6 | Baris export `PENYESUAIAN` | `laba-rugi-client.tsx` → `handleExport` | Mengikuti D3 |
| D7 | Teks CaLK nomor 1 "basis kas" | `laba-rugi-client.tsx` | Tidak akurat: HPP memakai AVCO perpetual, bukan basis kas murni |

Catatan: **tidak ada tabel atau data yang dihapus**. Penghapusan hanya di kode dan tampilan.

---

## 4. Yang Diedit

### 4.1 `lib/laporan-keuangan.ts` → `generateLabaRugi`

| No | Perubahan | Detail |
| --- | --- | --- |
| E1 | Tanda tangan fungsi | `generateLabaRugi(supabase, bulan: number, tahun: number)` atau tetap `(startDate, endDate)` + parameter tambahan `akumulasiStart`. **Pilihan: tetap `(startDate, endDate, opsi?)`** agar `page.tsx` dan action lama tidak pecah |
| E2 | Rumus laba kotor | `laba_kotor = pendapatan_bersih − hpp` (tetap), tetapi `pendapatan_bersih = subtotal − diskon_nominal` dibaca langsung, bukan `total − pajak` |
| E3 | Hapus penyesuaian | Sesuai D1–D3 |
| E4 | Laba bersih | `laba_bersih = laba_kotor − total_beban_operasional` |
| E5 | Deteksi HPP kosong | Tambah query hitung detail dengan `COALESCE(NULLIF(harga_pokok_satuan,0),0) = 0` → `hpp_kosong: { jumlah_item, jumlah_transaksi }`. Bila > 0, UI menampilkan peringatan, bukan angka 0 diam-diam |
| E6 | Akumulasi | Jalankan agregasi yang sama untuk rentang `1 Januari tahun` s/d `akhir periode`, kembalikan sebagai `akumulasi` |
| E7 | Retur penjualan | Field `retur_penjualan: 0` + flag `retur_tersedia: false` |
| E8 | Pendapatan lain | Field `pendapatan_lain: 0` + flag `pendapatan_lain_tersedia: false` |
| E9 | Informasi tambahan | `informasi_tambahan: { selisih_kas }` — hanya informasi |
| E10 | Beban per kategori | Sertakan `kelompok` pada tiap item beban, urutkan per `kelompok` lalu `nama` |
| E11 | Return type | Tambah `periode.bulan`, `periode.tahun`, `akumulasi` |

Urutan kerja di dalam fungsi:
1. Ambil penjualan periode → `summary`, `hpp_kosong`.
2. Ambil beban periode → `bebanPerKategori` (dengan `kelompok`).
3. Ambil selisih kas periode → `informasi_tambahan`.
4. Hitung `pendapatan_bersih`, `laba_kotor`, `laba_bersih`.
5. Ulangi langkah 1–2 untuk rentang akumulasi (query terpisah, `select` minimal).

### 4.2 `app/dashboard/laporan/laba-rugi/actions.ts`

| No | Perubahan |
| --- | --- |
| E12 | `fetchLabaRugi(bulan, tahun)` — validasi `bulan` 1–12, `tahun` 4 digit, lalu susun `startDate`/`endDate` di server |
| E13 | Tetap pakai `canViewFinancials(role)`; pesan error Bahasa Indonesia yang lebih jelas |

### 4.3 `app/dashboard/laporan/laba-rugi/page.tsx`

| No | Perubahan |
| --- | --- |
| E14 | Default periode = bulan berjalan (tetap), tetapi kirim `bulan`/`tahun` |
| E15 | Tetap kirim `store` untuk header cetak |

### 4.4 `app/dashboard/laporan/laba-rugi/laba-rugi-client.tsx`

| No | Perubahan |
| --- | --- |
| E16 | Toolbar: `Select` Bulan (Januari–Desember) + `Select` Tahun (5 tahun terakhir) + tombol "Tampilkan Laporan", dalam satu baris ringkas |
| E17 | Tabel dengan kolom keterangan + **2 kolom angka**: **Bulan Ini** / **Akumulasi s/d Bulan Ini** (`tabular-nums`, `Intl.NumberFormat("id-ID", { style: "currency", currency: "IDR" })`). Kedua kolom angka selalu tampil berdampingan sesuai gambar referensi toko pusat |
| E18 | Struktur baris baru mengikuti referensi: Penjualan Barang Dagangan, Retur Penjualan, Diskon Penjualan, **Jumlah Penjualan**, HPP Barang Dagangan, **Jumlah Harga Pokok Penjualan**, **Laba Kotor**, Biaya Usaha (per kategori, dikelompokkan), Total Biaya Usaha, Pendapatan di Luar Usaha, **Laba Bersih Usaha** |
| E19 | Blok "Informasi Tambahan" (Selisih Kas) tidak masuk hitungan laba. Karena syarat tanpa scroll, tampilkan ringkas di catatan kaki/CaLK atau di bawah tabel dengan tinggi kecil; jangan menambah tinggi berlebihan |
| E20 | Banner peringatan bila `hpp_kosong.jumlah_item > 0` |
| E21 | Export: CSV + Excel + PDF lewat `ExportDropdown` (`onExportExcel`, `onExportPDF`). Isi kolom = Keterangan, Bulan Ini, Akumulasi |
| E22 | Header cetak: nama toko dari `store`, periode "Januari 2026" dan "Akumulasi s/d Desember 2026" |
| E23 | Perbaiki CaLK (D7) + tambah catatan retur penjualan, pendapatan lain, dan HPP kosong |
| E24 | Blok tanda tangan cetak tetap dipertahankan |

### 4.5 Kategori beban

| No | File | Perubahan |
| --- | --- | --- |
| E25 | `app/dashboard/keuangan/pengeluaran/pengeluaran-client.tsx` | Select kategori dikelompokkan per `kelompok` (optgroup atau label grup) |
| E26 | `app/dashboard/keuangan/pengeluaran/actions.ts` | `getKategoriBeban()` sudah memilih `kelompok`; tidak diubah selain penyesuaian tipe bila perlu |

### 4.6 Kebutuhan UI/UX (user 60 tahun, referensi toko pusat)

Wajib diterapkan di `laba-rugi-client.tsx` dan `page.tsx`:

| No | Syarat | Detail |
| --- | --- | --- |
| U1 | Dua kolom angka | Kolom **Bulan Ini** dan **Akumulasi s/d Bulan Ini** tampil berdampingan di kanan keterangan. Tidak ada tab atau toggle untuk pindah kolom |
| U2 | Tanpa scroll internal | Hapus kontainer `overflow-y-auto` di dalam kartu laporan. Semua baris utama (Penjualan s/d Laba Bersih Usaha) terlihat sekaligus di layar desktop 1366×768 tanpa scroll. Jika layar lebih kecil, halaman boleh bergulir biasa, bukan area scroll tersembunyi |
| U3 | Ringkas dan mudah dibaca | Jarak antar baris rapat tapi tidak menumpuk; nominal memakai `tabular-nums` rata kanan; baris total (**Jumlah Penjualan**, **Laba Kotor**, **Laba Bersih Usaha**) tebal dan kontras tinggi. Ukuran teks nyaman untuk usia 60 tahun (minimal 14px untuk isi, 18–20px untuk laba bersih) |
| U4 | Header toko cabang | Judul dan periode mengikuti referensi: `LAPORAN LABA/RUGI (Nama Toko Cabang)` dan `PERIODE <Bulan> <Tahun>`. Nama diambil dari pengaturan toko, bukan teks tetap toko pusat |
| U5 | Filter sederhana | Hanya Bulan, Tahun, dan tombol "Tampilkan Laporan". Tanpa input tanggal bebas |
| U6 | Cetak | Hasil cetak tetap rapi, tanda tangan dipertahankan, dan tabel tidak terpotong |

### 4.7 Pengaturan

| No | File | Perubahan |
| --- | --- | --- |
| E27 | `app/dashboard/settings/keuangan/page.tsx` | Tambah kartu "Kategori Beban" berisi daftar + form tambah/ubah/nonaktifkan |
| E28 | `app/dashboard/settings/keuangan/actions.ts` | Tambah `getKategoriBebanList`, `createKategoriBeban`, `updateKategoriBeban` dengan cek role OWNER/ADMIN dan `revalidatePath` |

---

## 5. Yang Ditambah

### 5.1 File baru

| No | File | Isi |
| --- | --- | --- |
| A1 | `lib/laporan-laba-rugi.ts` | Tipe `LabaRugiReport`, helper `hitungLabaRugi(supabase, startDate, endDate)` dan `hitungAkumulasi(...)`. `generateLabaRugi` di `laporan-keuangan.ts` menjadi pembungkus tipis agar pemanggil lama tetap jalan |
| A2 | `app/dashboard/laporan/laba-rugi/export-laba-rugi.ts` | Fungsi `buildRowsLabaRugi(data)` dan pemanggil `exportToExcel` / `exportToPDF` (lazy import, sesuai catatan di `lib/export-utils.ts`) |
| A3 | `supabase/migrations/<tanggal>_kategori_beban_standar.sql` | **INSERT saja**, `ON CONFLICT DO NOTHING` |
| A4 | `supabase/migrations/<tanggal>_detail_hpp_nol_index.sql` | Index bantu deteksi HPP kosong, mis. partial index pada `detail_transaksi_keluar` |

### 5.2 Tambahan data / UI

| No | Item | Detail |
| --- | --- | --- |
| A5 | Kategori beban standar | Gaji & Tunjangan, Sewa, Listrik & Air, Transport & Perjalanan, ATK, Konsumsi, Kebersihan, Perawatan, Lain-lain. Data lama tidak disentuh |
| A6 | UI kelola kategori | Lihat E27/E28. Hapus = nonaktif (`aktif = false`) bila kolom tersedia; jika tidak, tolak hapus kategori yang sudah dipakai |
| A7 | Kolom `sumber_hpp` | **Ditunda** ke Tahap 3. Rencana: `detail_transaksi_keluar.sumber_hpp text` (`'avco'` / `'manual'` / `'kosong'`), diisi `process_checkout` |
| A8 | Form HPP manual owner | **Ditunda** ke Tahap 3. Menyentuh RPC, `riwayat_avco`, dan `total_hpp` header. Wajib persetujuan terpisah |
| A9 | Modul retur penjualan | **Di luar lingkup** dokumen ini |
| A10 | Tabel pendapatan luar usaha | **Di luar lingkup** dokumen ini |
| A11 | Penanda HPP kosong | Dari E5, ditampilkan sebagai banner, bukan angka 0 tanpa keterangan |

---

## 6. Format Laporan Target

```
CV Sinar Kencana
Laporan Laba Rugi
Periode: Desember 2026 | Akumulasi s/d Desember 2026

No | Keterangan                      | Bulan Ini        | Akumulasi
1  | Penjualan                       | Rp xxx           | Rp xxx
2  | Retur Penjualan (-)             | Rp 0             | Rp 0
3  | Diskon Penjualan (-)            | Rp xxx           | Rp xxx
   | Pendapatan Bersih               | Rp xxx           | Rp xxx
4  | Harga Pokok Penjualan (-)       | Rp xxx           | Rp xxx
   | LABA KOTOR                      | Rp xxx           | Rp xxx
5  | Beban Operasional               |                  |
   |   Gaji & Tunjangan              | Rp xxx           | Rp xxx
   |   ...                           |                  |
   | Total Beban Operasional (-)     | Rp xxx           | Rp xxx
   | LABA BERSIH                     | Rp xxx           | Rp xxx
6  | Pendapatan Luar Usaha           | Rp 0             | Rp 0
   | LABA BERSIH SETELAH PENDAPATAN  | Rp xxx           | Rp xxx

Informasi Tambahan (tidak memengaruhi laba)
   Selisih Kas Tutup Kasir           | Rp xxx           | Rp xxx
```

---

## 7. Urutan Pengerjaan

**Tahap 1 — Akurasi angka (tanpa migration)**
1. A1: buat `lib/laporan-laba-rugi.ts`.
2. E1–E13: tulis ulang `generateLabaRugi`, sesuaikan action dan page.
3. Hapus D1–D4 dari kode.
4. E5 + A11: deteksi HPP kosong.
5. Verifikasi hitung manual 1 bulan terhadap `transaksi_keluar` dan `pengeluaran`.

**Tahap 2 — Tampilan, filter, export**
6. E16–E24 di `laba-rugi-client.tsx`.
7. A2: export CSV/Excel/PDF.
8. Cek hasil cetak (diserahkan ke user — tidak ada browser testing otomatis per `AGENTS.md`).

**Tahap 3 — Master beban**
9. A3 + A5: migration kategori standar (INSERT saja).
10. E25, E27, E28, A6: UI dan action kategori.
11. Cek `npm run lint` dan `npm run build`.

**Tahap 4 — Selesai (disetujui 16 Desember 2026)**
12. A7 + A8 (`sumber_hpp`, HPP manual): migration `20261216110000_sumber_hpp_manual.sql`, form Koreksi HPP di Riwayat Transaksi.
13. A9 (retur penjualan): migration `20261216120000_retur_penjualan.sql`, halaman `/dashboard/keuangan/retur-penjualan`.
14. A10 (pendapatan lain): migration `20261216130000_pendapatan_lain.sql`, halaman `/dashboard/keuangan/pendapatan-lain`.

Keputusan Tahap 4: HPP manual hanya Pemilik/Admin Keuangan; refund retur Tunai lewat Kas Admin dan non-tunai mengurangi Kas Bank; pendapatan di luar usaha menambah laba bersih.

---

## 8. Risiko dan Penanganan

| Risiko | Penanganan |
| --- | --- |
| Neraca/arus kas memakai `koreksi_stok` dan `selisih_kas` | Hanya `generateLabaRugi` yang diubah. `generateNeraca`, `generateArusKas`, `getKasKasir`, `getKasAdmin` tidak disentuh |
| Laporan lama berubah angkanya | Perubahan rumus mengubah angka historis perhitungan, **bukan data transaksi**. Catat di CaLK bahwa laporan versi baru memakai basis AVCO perpetual |
| Migration tidak aman | Tahap 3 hanya INSERT + index. Tidak ada `DROP`, `DELETE`, atau `ALTER ... DROP COLUMN` |
| Kategori duplikat | `ON CONFLICT DO NOTHING` pada nama unik |
| Angka beda antara layar dan export | `buildRowsLabaRugi` dipakai bersama oleh layar dan export |
| Query akumulasi berat | `select` minimal (kolom uang saja), akumulasi dihitung di server, tetap lewat `fetchAllRows` |

---

## 9. Verifikasi

- `npm run lint`
- `npm run build`
- Cek manual rumus: satu bulan, satu kategori beban, satu transaksi dengan HPP 0.
- Cocokkan `laba_bersih` baru dengan `laba_kotor − total_beban_operasional` di lembar hitung.
- Tampilan dan cetak: **diserahkan ke user** (aturan `AGENTS.md` melarang uji browser otomatis).

---

## 10. Yang Perlu Dikonfirmasi

1. Setuju `koreksi_stok` dan `selisih_kas` keluar dari laba bersih? (default: ya)
2. Retur penjualan boleh tampil Rp 0 dulu, atau harus ada modulnya lebih dulu?
3. Titik awal akumulasi 1 Januari, atau dari `pengaturan_keuangan.tanggal_mulai`?
4. Nama perusahaan di laporan: dari pengaturan toko, atau teks tetap?
5. Kategori beban standar di A5 sudah cukup, atau ada tambahan?
6. Tahap 4 (`sumber_hpp` + HPP manual) dikerjakan sekarang atau nanti?
