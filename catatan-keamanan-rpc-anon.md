# Catatan Keamanan & Migration — RPC anon & drift history

**Tanggal:** 14 Okt 2026
**Project production:** `aryyefzoieylcxpvxwlm` (pos-sobatti, ap-northeast-1 / Tokyo)
**Status:** Belum diperbaiki — dicatat atas permintaan owner ("nanti dulu, catat saja")

---

## 1. Fix yang SUDAH dijalankan

Error UI **"Fitur ubah harga massal belum aktif di database"** bersumber dari
`app/dashboard/inventory/actions.ts:116-125`, yaitu saat RPC
`bulk_adjust_product_prices` gagal dengan PGRST202 (*Could not find the function
... in the schema cache*).

- Kode app memanggil RPC dengan **13 argumen** (ada `p_selected_product_ids integer[]`).
- Database masih menyimpan versi **12 argumen**.
- Penyebab: migration `supabase/migrations/20260922110000_selective_bulk_price_update.sql`
  belum pernah dijalankan (yang `20260922100000` sudah).

Tindakan: migration `20260922110000` dijalankan ke project linked, lalu diverifikasi:

- signature kini 13 argumen, overload 12 argumen sudah hilang
- `GRANT EXECUTE ... TO authenticated` aktif
- fungsi jalan (uji `p_apply=false`)
- pemanggilan via PostgREST memakai anon key sukses → schema cache sudah reload

Audit marker **35 buah** (rentang `20260708` → `20261005`) menunjukkan tidak ada
migration lain yang tertinggal.

---

## 2. TEMUAN: `anon` bisa memanggil semua SECURITY DEFINER RPC mutasi

### Bukti

```sql
SELECT p.proname, p.pronargs,
       has_function_privilege('anon', p.oid, 'EXECUTE') AS anon_can,
       p.prosecdef
FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
WHERE n.nspname = 'public' AND p.prosecdef = true
  AND p.proname IN ('process_checkout','process_barang_masuk','cancel_barang_masuk',
                    'process_stok_opname_apply','bulk_adjust_product_prices',
                    'process_isi_stok_paket','get_dashboard_summary');
```

Semua baris: `anon_can = true`.

Pemanggilan live memakai anon key publik (read-only, `p_apply=false`) berhasil:

```json
{"products": [], "updated_count": 0, "affected_count": 0}
```

Grant `anon` ini berasal dari *default privileges* bawaan Supabase
(`GRANT EXECUTE ON FUNCTIONS TO anon, authenticated, service_role`).
Migration hanya melakukan `REVOKE ... FROM PUBLIC`, sehingga `anon` tetap lolos.

### Guard internal per fungsi

| Fungsi | Cek `auth.*` | Cek `pengguna` | Status guard |
| --- | --- | --- | --- |
| `bulk_adjust_product_prices` | ya | ya | **bisa dilewati** (lihat bawah) |
| `process_checkout` | **tidak** | **tidak** | **tidak ada guard** |
| `process_barang_masuk` | **tidak** | **tidak** | **tidak ada guard** |
| `process_stok_opname_apply` | **tidak** | **tidak** | **tidak ada guard** |
| `cancel_barang_masuk` | tidak | ya | bergantung parameter — bisa dipalsukan |

### Kenapa guard `bulk_adjust_product_prices` lolos

```sql
v_username := split_part(coalesce(auth.jwt() ->> 'email', ''), '@', 1);
SELECT level INTO v_role FROM pengguna WHERE username = v_username LIMIT 1;
IF v_role NOT IN ('OWNER', 'DEV') THEN
  RAISE EXCEPTION 'Hanya owner yang dapat mengubah harga massal';
END IF;
```

Saat pemanggil `anon`: `auth.jwt() ->> 'email'` kosong → tidak ada baris di
`pengguna` → `v_role IS NULL` → `NULL NOT IN (...)` bernilai `NULL` →
`IF NULL` di PL/pgSQL dianggap **false** → `RAISE EXCEPTION` tidak pernah terjadi.
Artinya cek owner **tidak berjalan sama sekali** untuk pemanggil tanpa role.

### Dampak

Siapa pun yang memiliki anon key (ada di bundle browser / repo publik) dapat:

- mengubah harga massal seluruh katalog (`p_apply=true`)
- membuat transaksi lewat `process_checkout`
- memasukkan barang masuk, menjalankan stok opname, membatalkan barang masuk
- semua dijalankan sebagai owner function → **RLS terlewat** (`SECURITY DEFINER`)

---

## 3. Rencana perbaikan (belum dieksekusi)

1. **Tutup akses `anon`** pada RPC mutasi — cukup aman karena seluruh pemanggil di
   codebase memakai sesi user (`createClient()`, role `authenticated`) atau
   `supabaseAdmin` (service role):

   ```sql
   REVOKE EXECUTE ON FUNCTION public.process_checkout(...) FROM anon;
   REVOKE EXECUTE ON FUNCTION public.process_barang_masuk(jsonb) FROM anon;
   REVOKE EXECUTE ON FUNCTION public.cancel_barang_masuk(...) FROM anon;
   REVOKE EXECUTE ON FUNCTION public.process_stok_opname_apply(jsonb) FROM anon;
   REVOKE EXECUTE ON FUNCTION public.bulk_adjust_product_prices(...) FROM anon;
   REVOKE EXECUTE ON FUNCTION public.process_isi_stok_paket(...) FROM anon;
   ```

   Sebelum menjalankan, cek dulu `app/api/low-stock/route.ts` dan
   `app/api/pos/**` — route yang dipanggil tanpa session akan ikut terblokir.

2. **Perbaiki guard NULL-bypass** — ganti pola `NOT IN` dengan NULL-safe:

   ```sql
   IF v_role IS NULL OR v_role NOT IN ('OWNER', 'DEV') THEN
     RAISE EXCEPTION 'Hanya owner yang dapat mengubah harga massal';
   END IF;
   ```

3. **Tambahkan guard auth** ke `process_checkout`, `process_barang_masuk`,
   `process_stok_opname_apply` (saat ini sama sekali tidak memverifikasi pemanggil).

4. Catatan: `get_dashboard_summary`, `get_low_stock_preview`, `get_stockin_stats`
   di-`GRANT` eksplisit ke `anon` oleh migration `20261005183000` — pertimbangkan
   apakah memang harus publik.

---

## 4. Catatan: drift `supabase_migrations.schema_migrations`

`supabase migration list --linked` menunjukkan remote history **berhenti di
`20260707`**, padahal schema aktual sudah sampai `20261005` (di-apply manual lewat
SQL Editor / `db query`).

Risiko: perintah `supabase db push` akan menganggap ~70 migration belum jalan dan
mencoba apply ulang.

Opsi:
- apply history yang sudah terbukti masuk (dari hasil audit marker di atas), ATAU
- tetap apply semua migration secara manual dan hindari `db push`.

Jangan sisipkan baris history untuk migration yang belum diverifikasi.

---

## 5. Catatan: project kedua `zeycqmilhknyoldbssqr`

Dipakai oleh `.env.local` dan `.env.development.local` (diubah 7 Okt 2026), tetapi
**tidak dapat diakses** oleh akun Supabase `sobatti-polines` (tidak muncul di
`supabase projects list`, endpoint Management API menolak).

Project ini punya defect yang sama: `bulk_adjust_product_prices` masih versi
12 argumen (terlihat dari hint PGRST202). Production dipastikan **bukan** project
ini (GitHub secret `NEXT_PUBLIC_SUPABASE_URL` terakhir di-set 20 Agu 2026 dan semua
script lokal hardcode `aryyefzoieylcxpvxwlm`), tetapi environment lokal kamu akan
tetap menampilkan error yang sama selama `.env.local` menunjuk ke project itu.

Perbaikinya: jalankan
`supabase/migrations/20260922110000_selective_bulk_price_update.sql`
di SQL Editor project tersebut, atau berikan akses akun supabase CLI ke project itu.
