-- ============================================================================
-- Migration: turunkan slow query dari laporan Supabase (proyek aryyefzoieylcxpvxwlm)
-- Cara deploy (Supabase Dashboard > SQL Editor, jam sepi):
--   1. Jalankan dulu pembanding nilai persediaan di bawah, CATAT angkanya,
--      SELAMA fungsi get_inventory_value_at_date masih versi lama.
--   2. Bila kedua angka tidak cocok (selain pembulatan), hapus cabang
--      IF p_date >= v_hari_ini di fungsi ini sebelum Run.
--   3. Paste seluruh isi file ini > Run. Idempotent, aman diulang.
-- Jangan CONCURRENTLY: SQL Editor menjalankan ini dalam transaksi.
-- Rollback ada di komentar akhir. Jangan DROP index lama.
-- ============================================================================
--
-- Pembanding (jalankan TERPISAH, sebelum Run file ini):
--   SELECT get_inventory_value_at_date((timezone('Asia/Jakarta', now()))::date) AS rpc_hari_ini,
--          (SELECT COALESCE(SUM(nilai_persediaan), 0) FROM public.produk) AS sum_kolom;

-- ----------------------------------------------------------------------------
-- 1. ORDER BY nama_produk pada inventaris dan katalog POS.
-- idx_produk_stockin_lookup diawali hitung_stok, jadi tidak menanggung
-- urutan nama saja.
-- ----------------------------------------------------------------------------
CREATE INDEX IF NOT EXISTS idx_produk_nama_produk
  ON public.produk (nama_produk);

-- ----------------------------------------------------------------------------
-- 2. Retur pembelian: status + urutan tgl_masuk, created_at.
-- Index status dan tgl_masuk yang sudah ada terpisah, sort tetap terjadi.
-- ----------------------------------------------------------------------------
CREATE INDEX IF NOT EXISTS idx_barang_masuk_status_tgl_created
  ON public.barang_masuk (status, tgl_masuk DESC, created_at DESC);

-- ----------------------------------------------------------------------------
-- 3. Antrian tentukan harga: AKTIF, harga belum ditentukan, urutan tgl + id.
-- idx_barang_masuk_harga_ditentukan (boolean saja) TIDAK di-drop.
-- ----------------------------------------------------------------------------
CREATE INDEX IF NOT EXISTS idx_barang_masuk_pending_harga
  ON public.barang_masuk (tgl_masuk DESC, id DESC)
  WHERE status = 'AKTIF' AND harga_ditentukan = false;

-- ----------------------------------------------------------------------------
-- 4. Nilai persediaan hari bisnis WIB = snapshot kolom produk.
-- CURRENT_DATE di Supabase adalah UTC; jam 00:00–07:00 WIB masih "kemarin" UTC,
-- sehingga batasnya hari Asia/Jakarta. Tanggal lampau tetap DISTINCT ON.
-- Signature tidak berubah supaya GRANT yang ada tetap menempel.
-- ----------------------------------------------------------------------------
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

-- ----------------------------------------------------------------------------
-- 5. produk keluar dari publikasi realtime.
-- Setiap penjualan mengubah banyak baris produk dan membuat list_changes
-- mendominasi waktu database. Jangan DROP PUBLICATION dan jangan sentuh
-- tabel lain yang mungkin ditambahkan langsung di dashboard.
-- ----------------------------------------------------------------------------
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_publication_tables
    WHERE pubname = 'supabase_realtime' AND tablename = 'produk'
  ) THEN
    ALTER PUBLICATION supabase_realtime DROP TABLE public.produk;
  END IF;
END $$;

-- ----------------------------------------------------------------------------
-- Rollback bila diperlukan (jalankan manual, jangan bagian dari Run di atas):
--   DROP INDEX IF EXISTS public.idx_produk_nama_produk;
--   DROP INDEX IF EXISTS public.idx_barang_masuk_status_tgl_created;
--   DROP INDEX IF EXISTS public.idx_barang_masuk_pending_harga;
--   Kembalikan badan get_inventory_value_at_date dari schema_dump.sql
--   (DISTINCT ON tanpa cabang hari ini, signature tetap).
--   ALTER PUBLICATION supabase_realtime ADD TABLE public.produk;
-- ----------------------------------------------------------------------------
