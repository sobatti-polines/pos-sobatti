-- Fix: kolom waktu "timestamp without time zone" yang menyimpan UTC.
--
-- Akar masalah:
--   Supabase/Postgres menyimpan now() dalam UTC. Kolom bertipe
--   "timestamp without time zone" membuang informasi zona, sehingga jam UTC
--   tampil apa adanya di aplikasi (7 jam lebih awal dari WIB).
--
--   Contoh: barang masuk id 1366 diinput 18:07 WIB, tersimpan
--   '2026-12-13 11:07:10' lalu tampil 11:07. Bukti pembanding log_aktivitas
--   (timestamptz) untuk aksi yang sama: 2026-12-13T11:07:11+00:00.
--
-- Perbaikan:
--   1. Semua kolom "instant" (created_at / updated_at di bawah) diubah menjadi
--      timestamptz. Nilai lama dibaca sebagai UTC (AT TIME ZONE 'UTC'),
--      jadi SELURUH data lama langsung benar tanpa koreksi manual.
--   2. Default tetap now(), sehingga data baru menyimpan instant yang benar.
--   3. View v_katalog_publik.updated_at ikut membaik karena membaca produk.updated_at.
--
-- Yang TIDAK diubah di sini (bukan UTC, sengaja jam dinding WIB):
--   - transaksi_keluar.tgl_transaksi
--   - absensi.jam_masuk, absensi.jam_pulang
--   Ketiga kolom itu menyimpan jam WIB secara literal (bukti: tgl_transaksi -
--   created_at = tepat 7 jam di semua 2.890 baris; absensi.jam_masuk 07:25
--   dengan created_at 00:49 UTC). Mengubahnya butuh perubahan filter laporan,
--   RPC get_dashboard_summary, dan fungsi absensi. Lihat bagian TAHAP 2 di bawah.
--
-- Aman dijalankan berulang (idempoten). Tidak mengubah stok/kas/AVCO.

-- ------------------------------------------------------------------
-- 1. CEK SEBELUM: kolom tanpa zona + contoh data
-- ------------------------------------------------------------------
SELECT table_name, column_name, data_type
FROM information_schema.columns
WHERE table_schema = 'public'
  AND data_type = 'timestamp without time zone'
ORDER BY table_name, column_name;

SELECT id, tgl_masuk, created_at
FROM public.barang_masuk
ORDER BY id DESC
LIMIT 3;

-- ------------------------------------------------------------------
-- 2. UBAH SEMUA KOLOM INSTANT (UTC -> timestamptz)
-- ------------------------------------------------------------------
DO $$
DECLARE
  r record;
BEGIN
  FOR r IN
    SELECT * FROM (VALUES
      ('absensi',           'created_at'),
      ('barang_masuk',      'created_at'),
      ('pelanggan',         'created_at'),
      ('pengaturan',        'updated_at'),
      ('pengguna',          'created_at'),
      ('produk',            'created_at'),
      ('produk',            'updated_at'),
      ('stok_opname',       'created_at'),
      ('supplier',          'created_at'),
      ('transaksi_keluar',  'created_at')
    ) AS t(tbl, col)
  LOOP
    IF EXISTS (
      SELECT 1
      FROM information_schema.columns
      WHERE table_schema = 'public'
        AND table_name = r.tbl
        AND column_name = r.col
        AND data_type = 'timestamp without time zone'
    ) THEN
      EXECUTE format(
        'ALTER TABLE public.%I ALTER COLUMN %I TYPE timestamptz USING %I AT TIME ZONE ''UTC''',
        r.tbl, r.col, r.col
      );
      EXECUTE format(
        'ALTER TABLE public.%I ALTER COLUMN %I SET DEFAULT now()',
        r.tbl, r.col
      );
    END IF;
  END LOOP;
END $$;

-- Supabase/PostgREST: muat ulang cache skema agar tipe baru terbaca.
NOTIFY pgrst, 'reload schema';

-- ------------------------------------------------------------------
-- 3. CEK SESUDAH
--    Seharusnya hanya 3 kolom yang tersisa tanpa zona:
--    absensi.jam_masuk, absensi.jam_pulang, transaksi_keluar.tgl_transaksi.
-- ------------------------------------------------------------------
SELECT table_name, column_name, data_type
FROM information_schema.columns
WHERE table_schema = 'public'
  AND data_type = 'timestamp without time zone'
ORDER BY table_name, column_name;

SELECT id, tgl_masuk, created_at,
       created_at AT TIME ZONE 'Asia/Jakarta' AS created_at_wib
FROM public.barang_masuk
ORDER BY id DESC
LIMIT 3;

SELECT now() AT TIME ZONE 'Asia/Jakarta' AS jam_wib_sekarang;

-- ------------------------------------------------------------------
-- TAHAP 2 (BELUM DIJALANKAN — butuh perubahan kode & RPC dulu)
-- ------------------------------------------------------------------
-- Kalau ketiga kolom jam dinding WIB juga mau dijadikan timestamptz, urutannya:
--   1. Ubah process_checkout & finalize_po_custom_transaction: tgl_transaksi
--      memakai now() (bukan now() AT TIME ZONE 'Asia/Jakarta').
--   2. Ubah get_dashboard_summary: variabel batas hari menjadi timestamptz
--      dengan offset +07:00.
--   3. Ubah lib/dashboard.ts: batas hari +07:00 dan hapus penambahan wibOffset.
--   4. Ubah fungsi absensi (checkin/checkout/save_manual_attendance) agar
--      menulis now() / (tanggal + jam) AT TIME ZONE 'Asia/Jakarta'.
--   5. Baru jalankan ALTER di bawah:
--
-- ALTER TABLE public.transaksi_keluar
--   ALTER COLUMN tgl_transaksi TYPE timestamptz
--   USING tgl_transaksi AT TIME ZONE 'Asia/Jakarta';
--
-- ALTER TABLE public.absensi
--   ALTER COLUMN jam_masuk TYPE timestamptz
--   USING jam_masuk AT TIME ZONE 'Asia/Jakarta',
--   ALTER COLUMN jam_pulang TYPE timestamptz
--   USING jam_pulang AT TIME ZONE 'Asia/Jakarta';
