# Rencana Stok Opname Siap Pakai (7 Poin)

Status: **sudah dikerjakan di kode, migration belum diterapkan ke database**. Semua file migration baru dan perubahan kode ada di working tree dan belum di-commit.

## Status Implementasi (15 Des 2026)

| Poin | Status | Bukti / file |
| --- | --- | --- |
| 1 | Dibuat, belum diterapkan | `supabase/migrations/20261215090000_stok_opname_apply_fix.sql` |
| 2 | Dibuat, belum diterapkan | `supabase/migrations/20261215090200_stok_opname_acl.sql`, `lib/stock-opname-access.ts`, guard di 3 halaman |
| 3 | Dibuat, belum diterapkan | `supabase/migrations/20261215090100_stok_opname_draft_rpc.sql`, fallback di `actions.ts` |
| 4 | Selesai di kode | `stock-opname-client.tsx` (header CSV, hitung baris, input 0) |
| 5 | Selesai di kode | `history/page.tsx`, `history-client.tsx`, `laporan/stok-opname/actions.ts` |
| 6 | Selesai di kode | konfirmasi Batalkan/Hapus, cari SKU, Tambah Semua Produk, total terpisah, badge belum disimpan, peringatan klasifikasi |
| 7 | Sebagian | ESLint bersih, `tsc` hanya error lama di tests, `npm run build` lolos. Uji manual dan penerapan migration belum |

Penting: migration **tidak** dijalankan ke database. Stok saat ini tidak berubah. Urutan aman sebelum dipakai: backup database → terapkan migration berurutan (20261215090000, 20261215090100, 20261215090200) → uji dengan data uji → baru pakai data asli.

Tujuan: stok opname aman dipakai besok, tanpa bug yang bisa mengubah stok gudang/display secara salah, dan mudah dipakai operator.

Sumber acuan: `supabase/schema_dump.sql`, `supabase/migrations/20260913_stok_opname_gudang.sql`, `app/dashboard/inventory/stock-opname/**`, `app/dashboard/laporan/stok-opname/**`.

---

## Ringkasan 7 Poin

| No | Poin | Risiko | Prioritas | Perkiraan |
| --- | --- | --- | --- | --- |
| 1 | RPC apply aman untuk stok display + gudang | Tinggi | Wajib sebelum dipakai | 1–2 jam |
| 2 | Kunci akses RPC & RLS | Tinggi | Wajib sebelum dipakai | 30–45 menit |
| 3 | Simpan draft atomik (satu transaksi) | Tinggi | Wajib sebelum dipakai | 1 jam |
| 4 | Template & import CSV konsisten | Tinggi | Wajib sebelum dipakai | 30–45 menit |
| 5 | Riwayat & laporan menampilkan gudang | Sedang | Wajib sebelum dipakai | 45–60 menit |
| 6 | Ergonomi input di lapangan | Sedang | Sebelum dipakai | 1–1,5 jam |
| 7 | Uji, preflight, dan SOP besok | — | Wajib | 1 jam |

Urutan kerja: **1 → 2 → 3 → 4 → 5 → 6 → 7**. Poin 1–4 adalah syarat mutlak; poin 5–6 menyusul di hari yang sama.

---

## Poin 1 — RPC Apply Aman untuk Display + Gudang

**Masalah yang terlihat di kode:**

- RPC `process_stok_opname_apply` menghitung selisih dari `stok_opname.stok_sistem` (snapshot saat draft disimpan), bukan dari `produk.stok` terkini. Transaksi yang terjadi antara simpan draft dan apply membuat angka selisih dan AVCO salah.
- `stok_gudang = COALESCE(stok_fisik_gudang, 0)`. Draft lama yang `stok_fisik_gudang`-nya `NULL` akan **menyetel stok gudang jadi 0**.
- `UPDATE stok_opname SET selisih ...` hanya dijalankan saat `v_total_selisih != 0`, sehingga baris dengan selisih 0 tidak pernah dikoreksi.
- `harga_pokok_snap` bisa `NULL`/0 untuk draft lama.
- Migration `20260913_stok_opname_gudang.sql` belum bisa dipastikan sudah diterapkan ke database produksi.

**Perubahan:**

1. Buat migration baru `supabase/migrations/20261215_stok_opname_apply_fix.sql` yang meng-`CREATE OR REPLACE` `process_stok_opname_apply`:
   - Ambil baris `produk` dengan `FOR UPDATE` (sudah ada), hitung `v_selisih_display` dan `v_selisih_gudang` dari stok produk **saat apply**, bukan dari `stok_sistem` draft.
   - Jika `stok_fisik IS NULL`, pakai stok display terkini (tidak mengubah display). Jika `stok_fisik_gudang IS NULL`, pakai stok gudang terkini (tidak mengubah gudang). Jangan pernah `COALESCE(..., 0)` untuk update stok.
   - Selalu update kolom `stok_sistem`, `stok_sistem_gudang`, `selisih`, `selisih_gudang`, dan `harga_pokok_snap` di `stok_opname`, termasuk saat selisih 0.
   - Nilai AVCO/`nilai_persediaan` memakai harga dari produk terkini: `COALESCE(NULLIF(harga_pokok_snap, 0), NULLIF(harga_pokok_avco, 0), 0)`.
   - Catat `riwayat_avco` per produk hanya jika total selisih ≠ 0.
2. Pastikan `ALTER TABLE stok_opname ADD COLUMN IF NOT EXISTS ...` dari migration 20260913 ada di database. Jalankan cek:

```sql
SELECT column_name FROM information_schema.columns
WHERE table_name = 'stok_opname'
  AND column_name IN ('stok_sistem_gudang', 'stok_fisik_gudang', 'selisih_gudang');
```

Harus mengembalikan 3 baris. Jika belum, terapkan migration 20260913 dulu (atas instruksi eksplisit pemilik).
3. Sinkronkan `supabase/schema_dump.sql` setelah migration diterapkan (atau catat di changelog bahwa dump belum sinkron).

**Kriteria selesai:**

- Apply pada sesi uji dengan 1 produk selisih display −1 dan gudang 0 menghasilkan `stok` berkurang 1, `stok_gudang` tetap.
- Apply pada draft lama dengan `stok_fisik_gudang = NULL` tidak mengubah `stok_gudang`.
- Tidak ada baris `stok_opname` tersisa dengan `selisih`/`selisih_gudang` lama setelah apply.

---

## Poin 2 — Kunci Akses RPC & RLS

**Masalah:**

- `process_stok_opname_apply` dan `batalkan_sesi_stok_opname` adalah `SECURITY DEFINER` dengan grant ke `anon` dan `authenticated`.
- Policy RLS `sesi_stok_opname` dan `stok_opname` membuka semua operasi untuk `authenticated`, jadi user login non-owner bisa membaca/menghapus data lewat API Supabase langsung.
- Halaman `stock-opname` dan `laporan/stok-opname` hanya disembunyikan di menu; penjaga sebenarnya ada di Server Action (`requireAdmin`) dan `proxy.ts`.

**Perubahan:**

1. Migration baru `20261215_stok_opname_acl.sql`:
   - `REVOKE ALL ON FUNCTION process_stok_opname_apply(uuid) FROM PUBLIC, anon, authenticated;`
   - `REVOKE ALL ON FUNCTION batalkan_sesi_stok_opname(uuid) FROM PUBLIC, anon, authenticated;`
   - `GRANT EXECUTE ... TO service_role;` (RPC dipanggil dari Server Action via Supabase server client; jika server action memakai anon key + cookie user, sesuaikan grant ke `authenticated` **hanya jika** RPC memeriksa role — pilih salah satu: panggil RPC lewat admin client dari server action, lalu grant cukup ke `service_role`).
   - Ganti policy `stok_opname` dan `sesi_stok_opname` agar hanya `authenticated` dengan `pengguna.level IN ('OWNER','DEV')` yang bisa SELECT/INSERT/UPDATE/DELETE. Sertakan fungsi helper `is_owner_like()` bila perlu.
2. Di `app/dashboard/inventory/stock-opname/page.tsx`, `history/page.tsx`, dan `app/dashboard/laporan/stok-opname/page.tsx`: tambahkan guard server-side (cek user + `isOwnerLike(level)`, redirect bila bukan). Jangan hanya bergantung pada sidebar/`proxy.ts`.
3. Verifikasi akses:
   - Owner/DEV bisa buka menu dan menjalankan aksi.
   - Admin/Kasir/Karyawan tidak melihat menu dan ditolak bila memanggil Server Action/RPC langsung.

**Kriteria selesai:**

- `SELECT grantee, privilege_type FROM information_schema.routine_privileges WHERE routine_name = 'process_stok_opname_apply';` tidak memuat `anon`/`authenticated`.
- Uji panggil RPC tanpa sesi owner gagal.

---

## Poin 3 — Simpan Draft Atomik

**Masalah:** `saveOpnameDraft` menghapus semua baris sesi lalu insert ulang dalam dua request terpisah. Backup/restore manual sudah ditambahkan, tetapi masih bisa gagal di tengah dan bukan transaksi database.

**Perubahan:**

1. Buat RPC `save_stok_opname_draft(p_id_sesi uuid, p_items jsonb)` di migration baru:
   - Cek status sesi `DRAFT`.
   - Validasi minimal 1 item, `id_produk` unik, angka fisik tidak negatif/NaN, produk ada dan `hitung_stok = true`.
   - Ambil snapshot `stok`, `stok_gudang`, `harga_pokok_avco` terkini.
   - `DELETE` lalu `INSERT` dalam satu transaksi; jika gagal, seluruh perubahan dibatalkan otomatis.
   - Update total di `sesi_stok_opname` (`total_item`, `total_selisih`, `total_nilai`) termasuk gudang.
2. Ganti isi `saveOpnameDraft` di `actions.ts` agar memanggil RPC tersebut. Validasi di server action tetap dipertahankan sebagai lapisan pertama.
3. `refreshSnapshot`: kurangi update per baris (bisa digabung ke satu RPC `refresh_stok_opname_snapshot` atau batch update) agar lebih cepat untuk ratusan produk.

**Kriteria selesai:**

- Simpan draft 100+ baris berhasil dalam satu panggilan.
- Jika insert gagal (mis. produk tidak valid), tidak ada baris lama yang hilang.
- Total sesi sama dengan jumlah baris di layar.

---

## Poin 4 — Template & Import CSV Konsisten

**Masalah yang ditemukan:**

- Modal import memakai `templateHeaders = ["SKU / Barcode", "Stok Fisik", "Keterangan"]`, tetapi `handleImportCSV` membaca `"Fisik Display"`/`"stok_fisik"` dan `"Fisik Gudang"`. Akibatnya angka di kolom **"Stok Fisik"** dari template diabaikan dan dianggap sama dengan stok sistem.
- Export CSV memakai header `"Fisik Display"`, `"Fisik Gudang"` — tidak sama dengan template import.
- Penghitung `added` tetap bertambah walau baris dilewati karena duplikat.
- Input angka `value={item.stok_fisik || ""}` membuat nilai 0 tampak kosong.

**Perubahan:**

1. Samakan header di semua tempat: `["SKU / Barcode", "Fisik Display", "Fisik Gudang", "Keterangan"]` untuk template import, export CSV, dan pembaca di `handleImportCSV`. Pembaca tetap menerima alias lama (`"Stok Fisik"` → Fisik Display; `"stok_fisik"`, `"stok_fisik_gudang"`).
2. Perbaiki `handleImportCSV`: hitung baris yang benar-benar ditambahkan (bukan duplikat), kembalikan pesan jumlah yang akurat, dan tampilkan peringatan jika ada baris tidak cocok.
3. Input angka menampilkan `0` (bukan kosong) dan menolak nilai negatif/desimal tak wajar saat blur; gunakan `type="number"` dengan `min=0`.
4. Perbarui keterangan modal import agar menyebut kedua kolom fisik.

**Kriteria selesai:**

- Unduh template → isi Fisik Display & Fisik Gudang → import → angka di layar sama dengan file.
- Export CSV → import ulang → hasil sama (round-trip).
- Baris duplikat tidak dihitung dua kali.

---

## Poin 5 — Riwayat & Laporan Menampilkan Gudang

**Masalah:**

- `history/page.tsx` dan `history-client.tsx` hanya mengambil/menampilkan kolom display (`stok_sistem`, `stok_fisik`, `selisih`). Data gudang tersimpan tetapi tidak terlihat.
- `laporan/stok-opname/actions.ts` menghitung defisit/surplus dari `item.selisih` saja, tanpa `selisih_gudang`, sehingga tidak cocok dengan `total_selisih` sesi yang sudah menjumlahkan gudang.

**Perubahan:**

1. `history/page.tsx`: tambahkan `stok_sistem_gudang`, `stok_fisik_gudang`, `selisih_gudang` pada select `stok_opname(...)`.
2. `history-client.tsx`: ubah kolom tabel menjadi format `Sistem (Disp/Gdg)`, `Fisik (Disp/Gdg)`, `Selisih (Disp/Gdg)`; dukung nilai `NULL` dari data lama sebagai 0.
3. `laporan/stok-opname/actions.ts`:
   - Ambil `selisih_gudang` pada select item.
   - Hitung nilai per item = `(selisih + selisih_gudang) * harga_pokok_snap`.
   - Defisit/surplus dan shrinkage memakai nilai gabungan tersebut, sama dengan `sesi.total_selisih`.
4. `laporan/stok-opname/page-client.tsx`: pastikan label tetap jelas (total display + gudang) dan angka cocok dengan halaman riwayat.

**Kriteria selesai:**

- Sesi uji yang punya selisih gudang menampilkan angka gudang di riwayat dan laporan.
- `total_nilai` di laporan = jumlah defisit + surplus = `sesi.total_nilai`.

---

## Poin 6 — Ergonomi Input di Lapangan

**Masalah UX yang terlihat:**

- Tombol **Batalkan Sesi** di Step 2 dan tombol **Hapus** di riwayat langsung menghapus tanpa konfirmasi.
- Tidak ada peringatan saat pindah halaman/Review dengan perubahan yang belum disimpan.
- Menambah baris satu per satu terasa lambat untuk hitungan banyak produk; belum ada penanda "tersimpan" yang jelas dan ringkasan selisih gudang.
- Pencarian produk hanya nama/barcode; SKU belum ikut dicari.
- Tidak ada filter cepat untuk menampilkan baris yang selisihnya ≠ 0.

**Perubahan:**

1. Tambahkan dialog konfirmasi untuk Batalkan Sesi / Hapus draft (gaya sama dengan dialog konfirmasi Terapkan).
2. Simpan draft otomatis sebelum `beforeunload` tidak mungkin; cukup tampilkan badge "Ada perubahan belum disimpan" dan tombol Simpan Draft yang jelas.
3. Produk combo: cari juga `sku`; Enter memilih hasil teratas; tampilkan stok display dan gudang terpisah di dropdown agar operator tahu angka pembanding.
4. Footer Step 2: tampilkan Total Item, Total Selisih Display, dan Total Selisih Gudang terpisah.
5. Tambahkan tombol "Tambah Semua Produk" (atau "Tambah per Lokasi") dengan default fisik = stok sistem, agar operator tinggal mengubah yang beda.
6. Step 3: tampilkan peringatan jika ada baris yang belum diberi klasifikasi saat selisih ≠ 0 (bukan memblokir, hanya peringatan).

**Kriteria selesai:**

- Tidak ada aksi hapus tanpa konfirmasi.
- Operator bisa menyiapkan sesi 50+ produk dengan cepat dan melihat selisih display/gudang terpisah.

---

## Poin 7 — Uji, Preflight, dan SOP Besok

**Uji otomatis yang dijalankan (tanpa browser):**

1. `npx eslint app/dashboard/inventory/stock-opname app/dashboard/laporan/stok-opname` → harus bersih.
2. `npx tsc --noEmit` → hanya error lama di `tests/screenshot-responsive.spec.ts` yang boleh muncul.
3. `npm run build` → harus lolos.
4. Uji alur di environment yang aman (staging/lokal) dengan data uji:
   - Buat sesi → tambah produk (default fisik = sistem) → ubah salah satu display dan gudang → Simpan Draft → Muat Ulang Stok → Review → Terapkan.
   - Cek `produk.stok`, `produk.stok_gudang`, `produk.nilai_persediaan`, `riwayat_avco`, `sesi_stok_opname.status = SELESAI`, riwayat, laporan.
   - Cek import/export CSV round-trip.
   - Cek akses non-owner ditolak.
   - Jangan jalankan migration ke database produksi tanpa instruksi eksplisit pemilik.

**Preflight checklist H-1 / pagi hari operasi:**

- [ ] Migration `20260913` (kolom gudang) sudah ada di database.
- [ ] Migration perbaikan RPC, ACL, dan draft atomik sudah diterapkan.
- [ ] Tidak ada sesi DRAFT lama dengan `stok_fisik_gudang` NULL yang akan dipakai (batalkan atau isi ulang).
- [ ] Semua transaksi penjualan/barang masuk sudah selesai atau dipahami dampaknya (stok bergerak selama hitung akan memengaruhi selisih).
- [ ] Backup database sebelum apply pertama (minimal snapshot Supabase).
- [ ] Akun owner/DEV tersedia dan bisa login.
- [ ] Produk dengan `hitung_stok = false` tidak ikut dihitung (sudah difilter di halaman).

**SOP operator besok (5 langkah):**

1. Owner buka **Inventory → Stok Opname → Mulai Sesi** (tanggal hari ini, isi keterangan).
2. Tambah produk atau **Import CSV** hasil hitungan. Fisik awal = stok sistem; ubah hanya yang beda. Isi Fisik Display dan Fisik Gudang.
3. Klik **Simpan Draft** berkala. Draft bisa dilanjutkan dari **Riwayat Opname → Lanjutkan**.
4. Sebelum menerapkan, klik **Muat Ulang Stok** agar pembanding memakai stok terkini, lalu **Review & Terapkan**.
5. Periksa ringkasan, centang konfirmasi **Terapkan Opname**. Cek hasil di **Riwayat Opname** dan **Laporan Stok Opname**.

**Rencana rollback:**

- Sebelum apply: batalkan sesi DRAFT (data stok tidak berubah).
- Setelah apply: tidak ada tombol undo. Koreksi dilakukan dengan sesi opname baru atau koreksi stok manual; karena itu backup database sebelum apply wajib.

---

## Batasan dan Hal yang Tidak Bisa Saya Pastikan

- Saya tidak menjalankan migration ke database dan tidak membuka browser. Semua verifikasi UI harus dilakukan manual oleh pemilik/operator.
- Status penerapan migration `20260913` di database produksi belum diketahui; gunakan query di Poin 1.
- File `supabase/migrations/20261214100000_fix_timestamp_without_timezone.sql` juga tampak berubah di working tree; tidak terkait rencana ini dan tidak saya sentuh.
