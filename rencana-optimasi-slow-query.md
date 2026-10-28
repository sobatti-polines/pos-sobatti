# Rencana implementasi optimasi slow query

Sumber: `Supabase Query Performance Statements (aryyefzoieylcxpvxwlm).csv` (proyek `aryyefzoieylcxpvxwlm`).

File itu berisi **20 pernyataan**, dan `prop_total_time` menjumlah **100%**. Bukan 160. Baris #4 dan #8 adalah SQL yang sama persis. Dokumen ini adalah urutan kerja supaya optimasi yang sudah diputuskan terpasang utuh. Jangan melebar ke daftar "di luar scope".

Waktu di CSV adalah waktu di dalam Postgres. Keluhan lambat di browser juga datang dari CPU yang habis karena Realtime dan dari perjalanan jaringan ke Tokyo.

## Dampak yang diharapkan

| Perubahan | Pernyataan CSV yang diturunkan |
| --- | --- |
| `produk` keluar dari publikasi `supabase_realtime`, hook berhenti `postgres_changes` | #1 (86,8%), #5, #13, dan badai ulang #7 |
| Index `produk(nama_produk)` | #4, #8, #9, #15, #18 |
| Index komposit `barang_masuk` | #17, #20 |
| `get_inventory_value_at_date` untuk tanggal hari ini memakai `produk.nilai_persediaan` | #19 |
| Cache 60 detik ringkasan keuangan dashboard | frekuensi #19 dan rantai `generateLabaRugi` |
| Log aktivitas tidak mengirim `data_lama` / `data_baru` | #16 |
| Migration 5 Oktober sudah jalan di produksi | #7 berhenti memindai seluruh `produk` |

#1 tidak akan menjadi nol. Worker Realtime Supabase tetap memanggil `realtime.list_changes`. Yang hilang adalah isi WAL tabel `produk` (setiap penjualan mengubah banyak baris).

## Urutan

Kerjakan dari atas ke bawah. Jangan mulai kode hook sebelum file SQL-nya ada, supaya deploy aplikasi dan database bisa diselaraskan.

1. Tulis migration SQL (belum dijalankan ke produksi).
2. Ubah hook stok menipis.
3. Cache ringkasan keuangan dashboard.
4. Kecilkan query log aktivitas.
5. `npm run lint` pada file yang disentuh.
6. Haydar menempel SQL di Supabase SQL Editor saat sepi, lalu reset statistik.

## Di luar scope

Jangan dikerjakan dalam putaran ini.

- Jangan ubah `process_checkout` atau RPC stok, AVCO, barang masuk, retur, stok opname.
- Jangan paginasi katalog POS, inventaris, atau riwayat transaksi. Pencarian ada di browser atas data lengkap.
- Jangan tulis ulang `generateLabaRugi` / `generateNeraca` menjadi `SUM()` SQL. Cache dashboard hanya mengurangi pengulangan, bukan mengganti rumus.
- Jangan buat tabel sinyal + trigger ambang stok. Banner boleh telat sampai 60 detik.
- Jangan sentuh query Studio: `pg_timezone_names`, `pg_available_extensions`, `pg_proc`, rekursi `pg_type`.
- Jangan `DROP` index yang sudah ada.
- Jangan jalankan migration ke database dari mesin ini, jangan `pg_stat_statements_reset()` dari kode, jangan commit kecuali diminta.
- Jangan edit `supabase/schema_dump.sql`. Dump itu tidak selalu mengikuti migration terakhir.
- Jangan ganti nama export `useLowStockRealtime`. Pemanggil tetap: `components/dashboard-sidebar.tsx`, `components/dashboard-low-stock.tsx`, `components/low-stock-banner.tsx`.

---

## Todo 1 — Migration SQL

**File baru:** `supabase/migrations/20261028_slow_query_perf.sql`

Satu file, idempotent, aman di-paste ulang di SQL Editor. Ikuti gaya `supabase/migrations/20261005183000_perf_dashboard_rpc.sql`: `CREATE INDEX IF NOT EXISTS`, tanpa `CONCURRENTLY` (itu tidak boleh di dalam transaksi yang dipakai SQL Editor). Sertakan komentar rollback di akhir file.

Jangan menyalin ulang isi migration 5 Oktober ke file ini. File 5 Oktober dijalankan terpisah bila fungsinya belum ada (Todo 6).

### 1a. Index urutan nama produk

Menutup `ORDER BY nama_produk` pada inventaris dan katalog POS. Index yang ada (`idx_produk_stockin_lookup`) diawali `hitung_stok`, jadi tidak dipakai untuk urutan nama saja.

```sql
CREATE INDEX IF NOT EXISTS idx_produk_nama_produk
  ON public.produk (nama_produk);
```

### 1b. Index riwayat retur pembelian

Query di `app/dashboard/inventory/stock-in/retur/page.tsx`: `status = 'AKTIF'` lalu `ORDER BY tgl_masuk DESC, created_at DESC`. Index sekarang terpisah (`idx_barang_masuk_status`, `idx_bm_tgl`).

```sql
CREATE INDEX IF NOT EXISTS idx_barang_masuk_status_tgl_created
  ON public.barang_masuk (status, tgl_masuk DESC, created_at DESC);
```

### 1c. Index antrian tentukan harga

Query di `app/dashboard/inventory/stock-in/tentukan-harga/page.tsx`: `status = 'AKTIF' AND harga_ditentukan = false` lalu `ORDER BY tgl_masuk DESC, id DESC`. Index lama `idx_barang_masuk_harga_ditentukan` hanya kolom boolean. Biarkan index lama.

```sql
CREATE INDEX IF NOT EXISTS idx_barang_masuk_pending_harga
  ON public.barang_masuk (tgl_masuk DESC, id DESC)
  WHERE status = 'AKTIF' AND harga_ditentukan = false;
```

### 1d. `get_inventory_value_at_date` untuk hari ini

Definisi sekarang di `supabase/schema_dump.sql` (sekitar baris 282): `DISTINCT ON (id_produk)` atas seluruh `riwayat_avco`. Signature tetap `("p_date" date) RETURNS numeric`. Jangan tambah argumen. `CREATE OR REPLACE` dengan signature sama mempertahankan `GRANT` yang sudah ada.

Cabang cepat hanya jika `p_date` sama dengan atau sesudah **hari bisnis WIB**, bukan `CURRENT_DATE` UTC. `CURRENT_DATE` di Supabase adalah UTC. Sekitar jam 00:00–07:00 WIB, UTC masih "kemarin", sehingga neraca tanggal kemarin WIB bisa keliru mengambil nilai persediaan hari ini.

```sql
CREATE OR REPLACE FUNCTION public.get_inventory_value_at_date(p_date date)
RETURNS numeric
LANGUAGE plpgsql
STABLE
AS $$
DECLARE
  v_total numeric;
  v_hari_ini date := (timezone('Asia/Jakarta', now()))::date;
BEGIN
  IF p_date >= v_hari_ini THEN
    SELECT COALESCE(SUM(nilai_persediaan), 0) INTO v_total
    FROM public.produk;
    RETURN v_total;
  END IF;

  SELECT COALESCE(SUM(nilai_persediaan_sesudah), 0) INTO v_total
  FROM (
    SELECT DISTINCT ON (id_produk) nilai_persediaan_sesudah
    FROM public.riwayat_avco
    WHERE tanggal <= (p_date + interval '1 day')
    ORDER BY id_produk, tanggal DESC
  ) AS latest_values;

  RETURN v_total;
END;
$$;
```

Jangan filter `hitung_stok`. Fungsi lama menjumlah setiap produk yang punya baris `riwayat_avco`. Kolom `produk.nilai_persediaan` adalah snapshot AVCO yang sama, termasuk yang nol.

Sebelum mengganti fungsi di produksi, jalankan pembanding ini di SQL Editor. Bila selisih mutlak bukan nol yang bisa dijelaskan (pembulatan), **jangan** pasang cabang cepat; tinggalkan `DISTINCT ON` untuk semua tanggal dan catat selisihnya.

```sql
SELECT get_inventory_value_at_date((timezone('Asia/Jakarta', now()))::date) AS rpc_hari_ini,
       (SELECT COALESCE(SUM(nilai_persediaan), 0) FROM public.produk) AS sum_kolom;
```

Fungsi lama dan `SUM` harus dibandingkan **sebelum** `CREATE OR REPLACE`. Urutan di SQL Editor:

1. Jalankan `SELECT` pembanding di atas selagi fungsi masih yang lama. Catat kedua angka.
2. Baru jalankan `CREATE OR REPLACE`.
3. Ulangi `SELECT get_inventory_value_at_date(...)`. Hasilnya harus sama dengan `sum_kolom` untuk hari ini.
4. `SELECT get_inventory_value_at_date((timezone('Asia/Jakarta', now()))::date - 1)` harus tetap memakai jalur `DISTINCT ON` (tanggal lampau).

`STABLE` boleh: dalam satu pernyataan, `now()` tidak berubah. Jangan `IMMUTABLE`.

### 1e. Keluarkan `produk` dari publikasi realtime

Satu-satunya tabel yang repo ini masukkan ke `supabase_realtime` adalah `produk` (`supabase/migrations/20260729_fix_produk_realtime.sql`). Jangan `DROP PUBLICATION`. Jangan menyentuh tabel lain yang mungkin ditambahkan langsung di dashboard.

```sql
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_publication_tables
    WHERE pubname = 'supabase_realtime' AND tablename = 'produk'
  ) THEN
    ALTER PUBLICATION supabase_realtime DROP TABLE public.produk;
  END IF;
END $$;
```

### 1f. Rollback di komentar akhir file

```sql
-- DROP INDEX IF EXISTS public.idx_produk_nama_produk;
-- DROP INDEX IF EXISTS public.idx_barang_masuk_status_tgl_created;
-- DROP INDEX IF EXISTS public.idx_barang_masuk_pending_harga;
-- kembalikan badan get_inventory_value_at_date dari schema_dump.sql (DISTINCT ON tanpa cabang hari ini)
-- ALTER PUBLICATION supabase_realtime ADD TABLE public.produk;
```

**Selesai bila:** file migration ada, tiap pernyataan idempotent, signature fungsi tidak berubah, tidak ada `CONCURRENTLY`, tidak ada `DROP INDEX` yang benar-benar jalan.

---

## Todo 2 — Stok menipis tidak lagi berlangganan tabel `produk`

**File:** `hooks/use-low-stock-realtime.ts`

**Jangan ubah:** `app/api/low-stock/route.ts`, `lib/low-stock.ts`, tiga komponen pemanggil. Fallback `fetchAllRows` di API tetap ada untuk lingkungan yang belum punya RPC.

### Perilaku yang harus tetap

- Export `useLowStockRealtime` dan tipe `LowStockItem` tidak berganti nama.
- Argumen opsional `initialData` tetap mengisi state awal bila `sharedItems` masih kosong, supaya tidak ada kedip hidrasi.
- `sharedItems` tidak dikosongkan saat subscriber terakhir unmount. Pindah halaman tetap menampilkan data terakhir, lalu refetch.
- Satu fetch dipakai bersama sidebar, banner, dan kartu dashboard (modul-level, bukan satu request per komponen).
- Tab tersembunyi tidak memanggil jaringan. Tab kembali terlihat: satu fetch segera.
- Kegagalan `fetch` tetap diam, data terakhir tidak dihapus.

### Perilaku yang diganti

Hapus `createClient`, channel `low-stock-global`, `postgres_changes`, `subscribeRealtime`, `unsubscribeRealtime`, dan `REFETCH_COALESCE_MS`.

Ganti dengan satu `setInterval` 60 detik (`60_000`), hanya saat `document.visibilityState === "visible"` dan `subscriptionCount > 0`.

- Subscriber pertama: `fetchItems()` segera, lalu mulai interval bila tab terlihat.
- Tiap tick interval: `fetchItems()` hanya bila masih ada subscriber dan tab terlihat.
- Tab disembunyikan: `clearInterval`, jangan biarkan timer menggantung.
- Tab terlihat lagi dan masih ada subscriber: `fetchItems()` sekali, pasang interval lagi.
- Subscriber terakhir lepas: bersihkan interval dan listener `visibilitychange`.

`fetchItems` tetap `GET /api/low-stock` dan mengisi `sharedItems` hanya bila `res.ok`.

Komentar di atas file harus menjelaskan kenapa ini polling: publikasi realtime pada `produk` membuat `realtime.list_changes` memakan sebagian besar waktu database, karena setiap penjualan mengubah banyak baris. Penundaan banner paling lama 60 detik adalah keputusan, bukan kelupaan.

**Selesai bila:** grep `postgres_changes` dan `supabase.channel` di file hook ini kosong; tiga pemanggil masih meng-compile tanpa edit; tidak ada interval yang hidup saat tab disembunyikan atau saat tidak ada subscriber.

---

## Todo 3 — Cache ringkasan keuangan dashboard 60 detik

**File:** `lib/dashboard.ts`, fungsi `getDashboardFinanceSummary`.

`app/dashboard/page.tsx` memanggil fungsi ini di dalam `Suspense`. Jangan ubah halaman itu.

### Kenapa tidak membungkus fungsi yang ada begitu saja

`unstable_cache` tidak boleh memakai klien yang membaca cookie. `getServerSupabase()` / `createClient()` membaca cookie. Pola yang sudah benar ada di `getSummaryCached` pada file yang sama: kerja database di dalam `unstable_cache` memakai `supabaseAdmin` dari `lib/supabase/admin.ts`.

Angka laba bulan ini bersifat toko, bukan per-pengguna. Policy RLS transaksi yang ada `USING (true)` untuk `authenticated`. `service_role` melihat baris yang sama. Jangan memakai admin client untuk data yang suatu saat difilter per user; laporan ini bukan itu.

### Bentuk

- Hitung `monthStart` dan `today` seperti sekarang (`format(startOfMonth(new Date()), "yyyy-MM-dd")` dan `format(new Date(), "yyyy-MM-dd")`). Jangan ganti ke WIB di tugas ini. Batas tanggal yang sudah dipakai pengguna tidak boleh ikut berubah.
- Cache key berupa dua string primitif itu, plus tag stabil misalnya `"dashboard-finance-summary-v1"`. Jangan memasukkan objek inline sebagai argumen cache.
- `revalidate: 60`.
- Isi cache: panggil `generateLabaRugi(supabaseAdmin, monthStart, today)` lalu kembalikan `{ labaBersih, bebanOperasional }` dengan `Number(... || 0)` seperti sekarang.
- `getDashboardFinanceSummary` tetap `try/catch`. Bila cache atau RPC melempar, `console.error` dan kembalikan `{ labaBersih: 0, bebanOperasional: 0 }`. Halaman dashboard tidak boleh 500 karena kartu ini.

**Selesai bila:** dua buka dashboard dalam 60 detik pada tanggal yang sama tidak menjalankan `generateLabaRugi` dua kali; ganti hari (argumen tanggal berubah) tidak memakai angka kemarin; error tetap menjadi nol, bukan exception ke halaman.

---

## Todo 4 — Log aktivitas tidak mengirim JSON perubahan

**File:** `app/dashboard/log-aktivitas/page.tsx` dan `app/dashboard/log-aktivitas/client.tsx`.

`LogClient` menampilkan waktu, pengguna, aksi, entitas, dan deskripsi. `data_lama` dan `data_baru` ada di tipe dan di `select`, tetapi tidak dirender dan tidak ikut filter. Itu yang membuat #16 berat (mean 88 ms, max 641 ms): `fetchAllRows` mengangkut jsonb besar tiap chunk.

- Hapus `data_lama` dan `data_baru` dari `select` di `page.tsx`.
- Hapus kedua field dari interface `LogRecord`.
- Jangan tambah dialog detail, route, atau query kedua. Tidak ada UI yang membacanya.
- Biarkan `fetchAllRows`, urutan `created_at DESC`, dan filter `pengguna.level <> DEV` untuk non-DEV. Pencarian tetap di klien atas seluruh metadata log.
- Index `idx_log_aktivitas_created_at` sudah ada. Jangan buat index baru.

**Selesai bila:** query daftar log tidak memuat dua kolom jsonb itu; tabel, filter entitas, filter aksi, rentang tanggal, dan pencarian deskripsi/pengguna tetap bekerja.

---

## Todo 5 — Cek statis

Jalankan `npm run lint` dan perbaiki masalah yang muncul dari file yang disentuh saja.

File yang boleh berubah:

- `supabase/migrations/20261028_slow_query_perf.sql` (baru)
- `hooks/use-low-stock-realtime.ts`
- `lib/dashboard.ts`
- `app/dashboard/log-aktivitas/page.tsx`
- `app/dashboard/log-aktivitas/client.tsx`

Tidak ada tes otomatis yang memukul Supabase untuk ini. Jangan menambah harness baru.

---

## Todo 6 — Pasang di produksi (manual, Haydar)

Jangan dijalankan oleh agent. Saat kasir tidak sedang checkout.

Di SQL Editor proyek `aryyefzoieylcxpvxwlm`, berurutan:

1. Cek RPC 5 Oktober sudah ada:

```sql
SELECT proname FROM pg_proc
WHERE proname IN ('get_low_stock_preview', 'get_dashboard_summary', 'get_stockin_stats');
```

Bila salah satu hilang, paste seluruh `supabase/migrations/20261005183000_perf_dashboard_rpc.sql` lalu Run. File itu idempotent.

2. Jalankan pembanding nilai persediaan (Todo 1d langkah 1) dan catat angkanya.

3. Paste seluruh `supabase/migrations/20261028_slow_query_perf.sql` lalu Run.

4. Verifikasi:

```sql
SELECT indexname FROM pg_indexes
WHERE indexname IN (
  'idx_produk_nama_produk',
  'idx_barang_masuk_status_tgl_created',
  'idx_barang_masuk_pending_harga'
);

SELECT tablename FROM pg_publication_tables
WHERE pubname = 'supabase_realtime' AND tablename = 'produk';
-- harus 0 baris

SELECT get_inventory_value_at_date((timezone('Asia/Jakarta', now()))::date);
SELECT get_inventory_value_at_date((timezone('Asia/Jakarta', now()))::date - 1);
SELECT * FROM get_low_stock_preview(5);
```

5. Setelah yakin tidak ada error, reset statistik supaya laporan berikutnya tidak didominasi 6,4 juta panggilan lama:

```sql
SELECT pg_stat_statements_reset();
```

6. Deploy aplikasi yang sudah berisi Todo 2–4. Urutan yang aman: SQL dulu (publikasi `produk` sudah lepas), baru aplikasi yang berhenti subscribe. Sebaliknya juga aman secara fungsi (subscribe ke tabel yang sudah tidak dipublikasikan hanya tidak dapat event), tetapi sempat meninggalkan koneksi Realtime yang tidak berguna.

7. Cek tangan, satu kali tiap alur:

- Dashboard terbuka, kartu stok menipis dan banner tampil, angka laba bulan ini tampil.
- Biarkan tab dashboard terbuka semenit: tidak ada error di konsol browser soal channel Realtime.
- POS: tambah barang dan checkout satu transaksi percobaan bila sedang sepi. Stok di inventaris berubah. Banner stok boleh baru ikut dalam 60 detik, tidak harus seketika.
- Halaman log aktivitas terbuka dan bisa dicari.
- Halaman retur pembelian dan tentukan harga terbuka.

8. Besok, unduh ulang Query Performance. Yang diharapkan: `realtime.list_changes` jauh lebih kecil porsinya, tidak ada lagi `select` massal `produk` untuk stok menipis (tergantikan `get_low_stock_preview`), dan `get_inventory_value_at_date` untuk hari ini lebih pendek. Query Studio (`pg_timezone_names` dan teman-temannya) boleh tetap ada bila tab Studio terbuka. Itu bukan regresi aplikasi.

## Risiko yang harus diketahui

- Banner dan badge stok menipis telat sampai 60 detik setelah penjualan atau barang masuk.
- Cabang hari ini pada `get_inventory_value_at_date` benar hanya bila `produk.nilai_persediaan` sama dengan snapshot AVCO terakhir. Pembanding di Todo 1d adalah pagarannya. Tanggal lampau tidak memakai cabang itu.
- Cache 60 detik membuat laba bulan ini di dashboard telat paling lama semenit. Halaman laba rugi sendiri tidak di-cache.
- Halaman inventaris dan katalog POS tetap mengunduh seluruh produk. Index hanya menghilangkan sort, bukan perjalanan ke Tokyo.
- `list_changes` tetap dipanggil oleh platform. Porsi waktunya turun karena tidak lagi membaca perubahan `produk`, bukan karena polling-nya dimatikan.
