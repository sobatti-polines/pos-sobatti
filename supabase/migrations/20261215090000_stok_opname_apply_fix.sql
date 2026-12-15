-- ============================================================
-- Perbaikan RPC process_stok_opname_apply (poin 1 rencana stok opname)
--
-- Perubahan utama:
-- 1. Kolom gudang dipastikan ada (idempotent, aman dijalankan ulang).
-- 2. Selisih dihitung dari stok produk TERKINI saat apply, bukan dari
--    snapshot draft, supaya transaksi yang terjadi selama hitung ikut benar.
-- 3. stok_fisik / stok_fisik_gudang NULL = tidak dihitung, stok tidak diubah
--    (tidak lagi COALESCE ke 0 yang bisa menghapus stok gudang).
-- 4. Selalu koreksi stok_sistem, selisih, selisih_gudang, dan harga_pokok_snap
--    di stok_opname, termasuk saat selisih 0.
-- 5. Nilai persediaan memakai harga efektif: snap -> avco -> 0.
--
-- CATATAN: migration ini hanya mengubah definisi fungsi. Tidak mengubah
-- data stok. Jalankan hanya atas instruksi pemilik.
-- ============================================================

ALTER TABLE stok_opname ADD COLUMN IF NOT EXISTS stok_sistem_gudang NUMERIC NULL DEFAULT 0;
ALTER TABLE stok_opname ADD COLUMN IF NOT EXISTS stok_fisik_gudang NUMERIC NULL;
ALTER TABLE stok_opname ADD COLUMN IF NOT EXISTS selisih_gudang NUMERIC NULL;

CREATE OR REPLACE FUNCTION process_stok_opname_apply(
  p_id_sesi UUID
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
DECLARE
  v_sesi RECORD;
  v_item RECORD;
  v_stok_display NUMERIC;
  v_stok_gudang NUMERIC;
  v_fisik_display NUMERIC;
  v_fisik_gudang NUMERIC;
  v_selisih_display NUMERIC;
  v_selisih_gudang NUMERIC;
  v_total_selisih NUMERIC;
  v_total_stok_sebelum NUMERIC;
  v_total_stok_sesudah NUMERIC;
  v_harga NUMERIC;
  v_new_nilai NUMERIC;
  v_qty_masuk NUMERIC;
  v_qty_keluar NUMERIC;
  v_total_item INT := 0;
  v_sesi_selisih NUMERIC := 0;
  v_total_nilai NUMERIC := 0;
BEGIN
  PERFORM pg_advisory_xact_lock(987654323);

  SELECT * INTO v_sesi FROM sesi_stok_opname WHERE id = p_id_sesi FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('error', 'Sesi opname tidak ditemukan');
  END IF;

  IF v_sesi.status != 'DRAFT' THEN
    RETURN jsonb_build_object('error', 'Sesi ini sudah diproses atau dibatalkan (status: ' || v_sesi.status || ')');
  END IF;

  FOR v_item IN
    SELECT so.*, p.stok AS produk_stok, p.stok_gudang AS produk_stok_gudang,
           p.harga_pokok_avco, p.nilai_persediaan
    FROM stok_opname so
    JOIN produk p ON p.id = so.id_produk
    WHERE so.id_sesi = p_id_sesi
    FOR UPDATE OF so, p
  LOOP
    v_stok_display := COALESCE(v_item.produk_stok, 0);
    v_stok_gudang := COALESCE(v_item.produk_stok_gudang, 0);

    -- NULL berarti lokasi itu tidak dihitung: pakai stok terkini (tidak berubah).
    v_fisik_display := COALESCE(v_item.stok_fisik, v_stok_display);
    v_fisik_gudang := COALESCE(v_item.stok_fisik_gudang, v_stok_gudang);

    v_selisih_display := v_fisik_display - v_stok_display;
    v_selisih_gudang := v_fisik_gudang - v_stok_gudang;
    v_total_selisih := v_selisih_display + v_selisih_gudang;

    v_total_stok_sebelum := v_stok_display + v_stok_gudang;
    v_total_stok_sesudah := v_fisik_display + v_fisik_gudang;
    v_harga := COALESCE(NULLIF(v_item.harga_pokok_snap, 0), NULLIF(v_item.harga_pokok_avco, 0), 0);

    UPDATE produk
    SET stok = v_fisik_display,
        stok_gudang = v_fisik_gudang,
        updated_at = now()
    WHERE id = v_item.id_produk;

    v_new_nilai := v_total_stok_sesudah * v_harga;

    UPDATE produk
    SET nilai_persediaan = v_new_nilai
    WHERE id = v_item.id_produk;

    -- Catat riwayat AVCO jika ada total selisih
    IF v_total_selisih != 0 THEN
      IF v_total_selisih > 0 THEN
        v_qty_masuk := v_total_selisih;
        v_qty_keluar := NULL;
      ELSE
        v_qty_masuk := NULL;
        v_qty_keluar := ABS(v_total_selisih);
      END IF;

      INSERT INTO riwayat_avco (
        id_produk, jenis_mutasi, id_referensi,
        qty_masuk, qty_keluar, harga_satuan_transaksi,
        stok_sebelum, avco_sebelum,
        stok_sesudah, avco_sesudah, nilai_persediaan_sesudah
      ) VALUES (
        v_item.id_produk,
        'koreksi',
        v_item.id,
        v_qty_masuk,
        v_qty_keluar,
        v_harga,
        v_total_stok_sebelum,
        COALESCE(v_item.harga_pokok_avco, 0),
        v_total_stok_sesudah,
        COALESCE(v_item.harga_pokok_avco, 0),
        v_new_nilai
      );
    END IF;

    -- Trigger trg_selisih_opname akan menghitung ulang selisih = stok_fisik - stok_sistem.
    UPDATE stok_opname
    SET stok_sistem = v_stok_display,
        stok_sistem_gudang = v_stok_gudang,
        stok_fisik = v_fisik_display,
        stok_fisik_gudang = v_fisik_gudang,
        selisih_gudang = v_selisih_gudang,
        harga_pokok_snap = v_harga
    WHERE id = v_item.id;

    v_total_item := v_total_item + 1;
    v_sesi_selisih := v_sesi_selisih + v_total_selisih;
    v_total_nilai := v_total_nilai + (v_total_selisih * v_harga);
  END LOOP;

  UPDATE sesi_stok_opname
  SET status = 'SELESAI',
      applied_at = now(),
      total_item = v_total_item,
      total_selisih = v_sesi_selisih,
      total_nilai = v_total_nilai
  WHERE id = p_id_sesi;

  RETURN jsonb_build_object(
    'success', true,
    'total_item', v_total_item,
    'total_selisih', v_sesi_selisih,
    'total_nilai', v_total_nilai
  );
END;
$$;
