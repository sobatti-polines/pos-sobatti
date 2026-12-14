-- FIX: void barang masuk tidak mengembalikan stok display.
--
-- Masalah sebelumnya:
--   cancel_barang_masuk hanya mengurangi produk.stok_gudang. Kalau stok dari
--   barang masuk itu sudah dipindah ke display (Pindah Barang: GUDANG -> DISPLAY)
--   atau sudah masuk rak, maka stok_gudang = 0. GREATEST(0 - qty, 0) = 0,
--   jadi tidak ada stok yang berkurang. Dari layar user kelihatan
--   "sudah di-void tapi stok tidak berubah".
--
-- Perbaikan:
--   1. Kurangi stok_gudang dulu. Kalau kurang, sisanya diambil dari stok display.
--   2. AVCO & riwayat_avco memakai qty yang benar-benar keluar.
--   3. Barang masuk yang sudah punya retur ke supplier tidak boleh di-void
--      (kalau di-void, stoknya berkurang dua kali).
--   4. Balikin qty_gudang, qty_display, qty_kurang supaya UI bisa kasih info.
--   5. Cabut hak EXECUTE dari anon (siapa pun yang punya anon key bisa
--      memanggil RPC ini dengan p_id_pengguna palsu).
--
-- Jalankan di Supabase SQL Editor. Aman dijalankan berulang (CREATE OR REPLACE).

BEGIN;

CREATE OR REPLACE FUNCTION public.cancel_barang_masuk(
  p_id_barang_masuk bigint,
  p_id_pengguna bigint,
  p_alasan text DEFAULT NULL::text
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
DECLARE
  v_bm            RECORD;
  v_produk        RECORD;
  v_base_qty      NUMERIC;
  v_per_piece     NUMERIC;
  v_total_sebelum NUMERIC;
  v_total_sesudah NUMERIC;
  v_new_avco      NUMERIC;
  v_new_nilai     NUMERIC;
  v_avco_sebelum  NUMERIC;
  v_qty_gudang    NUMERIC;
  v_qty_display   NUMERIC;
  v_qty_terpakai  NUMERIC;
  v_qty_kurang    NUMERIC;
  v_retur_count   INT;
BEGIN
  PERFORM pg_advisory_xact_lock(987654322);

  SELECT * INTO v_bm
  FROM barang_masuk
  WHERE id = p_id_barang_masuk
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('error', 'Barang masuk tidak ditemukan');
  END IF;

  IF v_bm.status = 'DIVOID' THEN
    RETURN jsonb_build_object('error', 'Barang masuk ini sudah di-void');
  END IF;

  -- Sudah ada retur ke supplier: stoknya sudah dikurangi lewat retur.
  -- Void sekarang akan mengurangi stok dua kali.
  SELECT count(*) INTO v_retur_count
  FROM retur_pembelian
  WHERE id_barang_masuk = v_bm.id;

  IF v_retur_count > 0 THEN
    RETURN jsonb_build_object(
      'error',
      'Barang masuk ini sudah punya retur ke supplier — tidak bisa dibatalkan'
    );
  END IF;

  SELECT * INTO v_produk
  FROM produk
  WHERE id = v_bm.id_produk
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('error', 'Produk tidak ditemukan');
  END IF;

  -- base_qty_added bisa 0/NULL pada data lama: pakai jumlah sebagai cadangan.
  v_base_qty  := COALESCE(NULLIF(v_bm.base_qty_added, 0), COALESCE(v_bm.jumlah, 0));
  v_per_piece := COALESCE(NULLIF(v_bm.base_cost_per_piece, 0), COALESCE(v_bm.harga_beli, 0));

  -- Ambil dari gudang dulu, sisanya dari display.
  v_qty_gudang   := LEAST(GREATEST(COALESCE(v_produk.stok_gudang, 0), 0), v_base_qty);
  v_qty_display  := LEAST(GREATEST(COALESCE(v_produk.stok, 0), 0), v_base_qty - v_qty_gudang);
  v_qty_terpakai := v_qty_gudang + v_qty_display;
  v_qty_kurang   := v_base_qty - v_qty_terpakai;

  v_total_sebelum := COALESCE(v_produk.stok, 0) + COALESCE(v_produk.stok_gudang, 0);
  v_avco_sebelum  := COALESCE(v_produk.harga_pokok_avco, 0);
  v_total_sesudah := GREATEST(v_total_sebelum - v_qty_terpakai, 0);

  IF v_total_sesudah <= 0 THEN
    v_new_avco := 0;
  ELSE
    v_new_avco := (
      (v_total_sebelum * v_avco_sebelum) - (v_qty_terpakai * v_per_piece)
    ) / v_total_sesudah;
    IF v_new_avco < 0 THEN
      v_new_avco := 0;
    END IF;
  END IF;

  v_new_nilai := v_total_sesudah * v_new_avco;

  UPDATE produk
  SET stok             = GREATEST(COALESCE(stok, 0) - v_qty_display, 0),
      stok_gudang      = GREATEST(COALESCE(stok_gudang, 0) - v_qty_gudang, 0),
      harga_pokok_avco = v_new_avco,
      nilai_persediaan = v_new_nilai,
      harga_modal      = CASE WHEN COALESCE(harga_modal, 0) = 0 THEN v_new_avco ELSE harga_modal END,
      updated_at       = now()
  WHERE id = v_produk.id;

  INSERT INTO riwayat_avco (
    id_produk, jenis_mutasi, id_referensi,
    qty_masuk, qty_keluar, harga_satuan_transaksi,
    stok_sebelum, avco_sebelum,
    stok_sesudah, avco_sesudah, nilai_persediaan_sesudah
  ) VALUES (
    v_produk.id, 'retur_beli', v_bm.id,
    NULL, v_qty_terpakai, v_per_piece,
    v_total_sebelum, v_avco_sebelum,
    v_total_sesudah, v_new_avco, v_new_nilai
  );

  UPDATE barang_masuk
  SET status      = 'DIVOID',
      voided_at   = now(),
      voided_by   = p_id_pengguna,
      alasan_void = p_alasan
  WHERE id = v_bm.id;

  RETURN jsonb_build_object(
    'success',      true,
    'id',           v_bm.id,
    'qty_gudang',   v_qty_gudang,
    'qty_display',  v_qty_display,
    'qty_terpakai', v_qty_terpakai,
    'qty_kurang',   v_qty_kurang
  );
END;
$$;

ALTER FUNCTION public.cancel_barang_masuk(bigint, bigint, text) OWNER TO postgres;

REVOKE ALL ON FUNCTION public.cancel_barang_masuk(bigint, bigint, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.cancel_barang_masuk(bigint, bigint, text) FROM anon;
GRANT EXECUTE ON FUNCTION public.cancel_barang_masuk(bigint, bigint, text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.cancel_barang_masuk(bigint, bigint, text) TO service_role;

COMMIT;

-- ============================================================
-- CEK: pastikan fungsi baru sudah aktif
-- ============================================================
SELECT p.proname,
       pg_get_functiondef(p.oid) LIKE '%v_qty_display%' AS pakai_stok_display,
       pg_get_functiondef(p.oid) LIKE '%sudah punya retur%' AS cek_retur
FROM pg_proc p
JOIN pg_namespace n ON n.oid = p.pronamespace
WHERE n.nspname = 'public'
  AND p.proname = 'cancel_barang_masuk';
