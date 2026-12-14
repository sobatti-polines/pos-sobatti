# Rencana Fitur Kas Harian (satu halaman)

Status: **draft, menunggu konfirmasi**. Belum ada kode yang diubah.

Tujuan: admin keuangan (usia 60-an) mencatat uang masuk dan uang keluar dalam **satu halaman**, dan melihat semua saldo kas tanpa berpindah halaman.

Keputusan yang sudah disetujui pemilik:

| No | Keputusan | Isi |
| --- | --- | --- |
| 1 | Arah | Pilihan 1 — ubah halaman **Kas Admin** menjadi **Kas Harian** |
| 2 | Cakupan | Semua kas ditampilkan di satu halaman: Kas Admin, Kas Kasir (laci), Kas Bank |
| 3 | Kategori | Boleh ditambah |
| 4 | Field wajib | Tanggal, jumlah, keterangan. Tanggal wajib untuk semua transaksi |

---

## 1. Hasil Cek Sistem

| Bagian | Sudah ada | Letak | Catatan |
| --- | --- | --- | --- |
| Uang masuk dari owner | Ya | `app/dashboard/keuangan/kas-admin/` | Tabel `kas_admin_topup`, ada edit + hapus |
| Pengeluaran operasional | Ya, halaman lain | `app/dashboard/keuangan/pengeluaran/` | Tabel `pengeluaran`, bisa void, metode selalu "Tunai" |
| Kategori beban | Ya, 4 baris | Tabel `kategori_beban` | `ATK`, `Konsumsi`, `Kebersihan`, `DLL` |
| Refund retur pembelian | Ya | `retur_pembelian` | Masuk otomatis ke saldo kas admin |
| Tabel gabungan masuk/keluar | Sebagian | `kas-admin-client.tsx` | Belum ada saldo berjalan, belum ada filter tanggal |
| Saldo berjalan + periode | Ya, baca saja | `app/dashboard/laporan/kas/` | `getLaporanKas` sudah hitung `saldo_setelah` |
| Kas kasir harian | Ya | `saldo_kas_harian` via buka/tutup kasir | Saldo dihitung dari penjualan, tidak bisa diinput manual |
| Kas bank / non-tunai | Ya, angka saja | `getKasBankNonTunai` di `lib/laporan-keuangan.ts` | Belum ada daftar transaksi bank |

Kesimpulan: **data sudah cukup. Yang kurang adalah satu halaman input dan satu tabel yang enak dibaca.**

---

## 2. Susunan Halaman Baru

Nama menu: **Kas Harian**. Route tetap `/dashboard/keuangan/kas-admin` supaya tautan lama tidak rusak.

### Bagian atas: 4 kartu saldo (besar, angka tebal)

```
Kas Admin        Kas Kasir (Laci)     Kas Bank        Total Kas
Rp 1.250.000     Rp 850.000           Rp 3.400.000    Rp 5.500.000
```

### Bagian tengah: tab besar

| Tab | Isi | Bisa input? |
| --- | --- | --- |
| **Kas Admin** | Uang operasional: top-up owner, refund retur, pengeluaran | Ya |
| **Kas Kasir** | Daftar harian laci: uang awal, penjualan, setoran, selisih | Tidak, hanya lihat |
| **Kas Bank** | Daftar penjualan non-tunai per tanggal | Tidak, hanya lihat |

Alasan tab, bukan satu tabel: tiga kantong uang tidak bisa dijumlahkan dalam satu kolom saldo berjalan. Satu halaman, tiga tab, jadi tetap tidak terpisah-pisah.

### Isi tab Kas Admin

1. Dua tombol besar di atas: **Uang Masuk** dan **Uang Keluar**.
2. Tombol membuka panel isian berisi: tanggal (wajib, default hari ini), jumlah (wajib), keterangan (wajib), kategori (wajib, hanya untuk uang keluar).
3. Tabel di bawah, dikelompokkan per hari:

```
Senin, 14 Desember 2026                    Saldo awal hari ini: Rp 1.250.000
  Uraian                          Masuk        Keluar         Saldo
  Uang dari owner (receh)        100.000                      1.350.000
  Beli air minum (Konsumsi)                     25.000        1.325.000
  Bayar listrik (Listrik & Air)                150.000        1.175.000
                                            Saldo akhir hari ini  Rp 1.175.000
```

4. Baris pengeluaran bisa diklik untuk edit atau batal. Baris uang masuk bisa diedit atau dihapus (sudah ada).
5. Filter: bulan berjalan (default), bulan lain, atau rentang tanggal. Tombol "Bulan Ini" dan "Hari Ini" ukuran besar.

---

## 3. Daftar Perubahan

### Dihapus

| No | Item | Lokasi | Alasan | Status |
| --- | --- | --- | --- | --- |
| H1 | Judul dan teks "Kas Admin" sebagai judul halaman | `app/dashboard/keuangan/kas-admin/page.tsx` | Diganti "Kas Harian" | Belum |
| H2 | Form "Penambahan Saldo" yang selalu tampil di kiri | `kas-admin-client.tsx` | Diganti panel yang muncul saat tombol Uang Masuk diklik | Belum |
| H3 | Kartu "Masuk Bulan Ini" dan "Keluar Bulan Ini" yang terpisah dari tabel | `kas-admin-client.tsx` | Digabung ke 4 kartu saldo | Belum |
| H4 | Menu "Pengeluaran" di sidebar untuk admin keuangan | `components/dashboard-sidebar.tsx`, `dashboard-mobile-nav.tsx` | Input pindah ke Kas Harian; halaman lama tetap ada sebagai arsip, tidak ditautkan | Belum |

Catatan: halaman `/dashboard/keuangan/pengeluaran` **tidak dihapus**. Hanya tautan menunya dilepas setelah Kas Harian siap.

### Diubah

| No | Item | Lokasi | Kondisi sekarang → kondisi baru | Status |
| --- | --- | --- | --- | --- |
| H5 | Judul halaman | `kas-admin/page.tsx` | "Kas Admin" → "Kas Harian" | Belum |
| H6 | Data yang dimuat | `kas-admin/actions.ts` | Hanya kas admin → kas admin + kas kasir + kas bank, dengan parameter periode | Belum |
| H7 | Tabel mutasi | `kas-admin-client.tsx` | Tanpa saldo berjalan → dikelompokkan per hari, ada saldo awal hari, saldo berjalan, saldo akhir hari | Belum |
| H8 | Form | `kas-admin-client.tsx` | Satu form di samping → dua tombol besar + panel isian | Belum |
| H9 | Keterangan | `kas-admin/actions.ts`, `pengeluaran/actions.ts` | Opsional → wajib (minimal 3 huruf) | Belum |
| H10 | Edit pengeluaran dari tabel Kas Harian | `kas-admin-client.tsx` | Tidak ada → baris pengeluaran bisa diedit dan dibatalkan | Belum |
| H11 | Filter periode | belum ada | Ditampilkan, default bulan berjalan | Belum |
| H12 | Tombol dan teks | semua file di atas | Ukuran normal → teks 16–18 px, tombol tinggi 48 px, kontras tinggi | Belum |
| H13 | Export | `kas-admin-client.tsx` | CSV saja → CSV + Excel + PDF, mengikuti periode di layar | Belum |
| H14 | Teks di `page.tsx` | `kas-admin/page.tsx` | Menyebut ATK/Konsumsi/Kebersihan → menyebut "uang operasional" tanpa daftar kategori | Belum |

### Ditambah

| No | Item | Lokasi | Alasan | Status |
| --- | --- | --- | --- | --- |
| H15 | Tab Kas Kasir | `kas-admin-client.tsx` (baru) | Semua kas terlihat di satu halaman | Belum |
| H16 | Tab Kas Bank | `kas-admin-client.tsx` (baru) | Sama | Belum |
| H17 | Action `getKasHarian(periode)` | `kas-admin/actions.ts` | Satu panggilan untuk tiga kantong | Belum |
| H18 | Kategori beban baru | tabel `kategori_beban` (INSERT) | Listrik/air tidak punya kategori | Belum |
| H19 | Kolom "Kas" pada pengeluaran bank | `pengeluaran.metode_bayar` dipakai sebagai penanda | Perlu bila pengeluaran dibayar transfer | Belum |
| H20 | Tombol "Hari Ini" dan "Bulan Ini" | `kas-admin-client.tsx` | Memudahkan orang tua | Belum |

---

## 4. Kategori Beban

Sekarang (4 baris): `ATK`, `Konsumsi`, `Kebersihan`, `DLL`.

Usul tambahan (5 baris baru):

| Nama | Dipakai untuk |
| --- | --- |
| Listrik & Air | Tagihan listrik, air, internet |
| Sewa | Sewa tempat, sewa kendaraan |
| Transport | Bensin, parkir, ongkos kirim |
| Gaji | Upah harian, lembur |
| Perbaikan | Servis, perbaikan alat |

`DLL` tetap ada sebagai pilihan terakhir. Perubahan ini hanya **menambah baris data**, tidak mengubah tabel.

---

## 5. Urutan Pengerjaan

**Langkah 1 — Data (paling aman)**
1. Tambah 5 kategori beban (H18).
2. Ubah keterangan jadi wajib (H9).
3. Uji: input satu uang masuk dan satu uang keluar.

**Langkah 2 — Halaman Kas Harian**
4. `getKasHarian(periode)` (H17).
5. Ganti isi `kas-admin-client.tsx`: 4 kartu, 3 tab, tabel per hari (H5–H8, H15, H16, H20).
6. Klik baris untuk edit dan batal (H10).
7. Filter periode (H11).
8. Ukuran teks dan tombol (H12).

**Langkah 3 — Rapikan**
9. Export tiga format (H13).
10. Lepas tautan menu Pengeluaran (H4).
11. Uji 3 periode: bulan ini, bulan lalu, tanggal yang ada refund retur.

**Langkah 4 — Bila perlu**
12. Pengeluaran lewat transfer bank (H19). Perlu jawaban nomor 3 di bawah.

---

## 6. Aturan Tampilan untuk Pengguna 60-an

- Teks isi minimal 16 px, angka saldo 24 px atau lebih.
- Tombol tinggi 48 px, satu baris, ikon besar.
- Maksimal dua warna aksi: hijau untuk uang masuk, merah untuk uang keluar.
- Tidak memakai tulisan kecil abu-abu untuk hal penting.
- Tidak ada menu tersembunyi: input selalu lewat dua tombol besar.
- Konfirmasi sebelum hapus. Setelah simpan, tampilkan pesan hijau besar.
- Tabel tidak boleh memaksa geser ke samping di layar 1366 px.

---

## 7. Risiko

| Risiko | Penanganan |
| --- | --- |
| Kas kasir tidak bisa diinput manual | Tab Kas Kasir hanya untuk lihat; uang masuk ke laci tetap lewat buka/tutup kasir |
| Saldo dihitung beda dengan Laporan Kas | Pakai fungsi yang sama dari `lib/laporan-keuangan.ts`, tidak menyalin rumus |
| Halaman Pengeluaran jadi tidak terpakai | Tetap ada, hanya tautan menu dilepas |
| Keterangan wajib membuat data lama kosong | Data lama tetap sah; aturan berlaku untuk input baru |
| Admin bingung karena tiga tab | Tab diberi ikon dan keterangan satu baris; default selalu Kas Admin |

---

## 8. Pertanyaan Tersisa

| No | Pertanyaan | Usulan saya |
| --- | --- | --- |
| 1 | Setuju kategori tambahan di bagian 4? | Ya, 5 kategori baru |
| 2 | Tab Kas Bank perlu daftar transaksi, atau cukup angka saldo? | Daftar per tanggal |
| 3 | Apakah ada pengeluaran yang dibayar **transfer** (bukan tunai)? | Belum; semua tunai |
| 4 | Kas kasir: cukup lihat, atau perlu tombol "Setor ke Kas Admin"? | Cukup lihat dulu |
