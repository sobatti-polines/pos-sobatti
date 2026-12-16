-- ============================================================
-- Stok opname: izinkan semua produk (termasuk hitung_stok = false
-- dan produk paket) disimpan di draft.
-- Mengganti save_stok_opname_draft tanpa validasi hitung_stok.
-- Idempotent: aman dijalankan ulang.
-- ============================================================

-- ============================================================
-- RPC save_stok_opname_draft (poin 3 rencana stok opname)
--
-- Mengganti hapus-lalu-insert dari server action menjadi satu transaksi:
-- validasi, hapus baris lama, insert baris baru, dan update total sesi
-- terjadi atomik. Jika satu baris gagal, seluruh perubahan dibatalkan.
--
-- CATATAN: hanya fungsi baru. Tidak mengubah data stok.
-- ============================================================

CREATE OR REPLACE FUNCTION save_stok_opname_draft(
  p_id_sesi UUID,
  p_items JSONB
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
DECLARE
  v_sesi RECORD;
  v_item JSONB;
  v_id_produk INTEGER;
  v_ids INTEGER[] := '{}';
  v_fisik NUMERIC;
  v_fisik_gudang NUMERIC;
  v_klasifikasi TEXT;
  v_produk_ada INT;
  v_rows INT := 0;
  v_total_selisih NUMERIC := 0;
  v_total_nilai NUMERIC := 0;
BEGIN
  SELECT * INTO v_sesi FROM sesi_stok_opname WHERE id = p_id_sesi FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('error', 'Sesi opname tidak ditemukan');
  END IF;

  IF v_sesi.status != 'DRAFT' THEN
    RETURN jsonb_build_object('error', 'Sesi sudah diproses — tidak bisa diedit');
  END IF;

  IF p_items IS NULL OR jsonb_typeof(p_items) != 'array' OR jsonb_array_length(p_items) = 0 THEN
    RETURN jsonb_build_object('error', 'Tidak ada data valid untuk disimpan');
  END IF;

  -- Validasi semua baris sebelum menghapus data lama.
  FOR v_item IN SELECT value FROM jsonb_array_elements(p_items) LOOP
    IF (v_item->>'id_produk') IS NULL OR (v_item->>'id_produk') !~ '^[0-9]+$' THEN
      RETURN jsonb_build_object('error', 'Ada produk yang tidak valid');
    END IF;
    v_id_produk := (v_item->>'id_produk')::integer;
    IF v_id_produk <= 0 THEN
      RETURN jsonb_build_object('error', 'Ada produk yang tidak valid');
    END IF;
    IF v_id_produk = ANY(v_ids) THEN
      RETURN jsonb_build_object('error', 'Ada produk yang sama lebih dari satu baris');
    END IF;
    v_ids := array_append(v_ids, v_id_produk);

    IF (v_item->>'stok_fisik') IS NULL OR (v_item->>'stok_fisik') !~ '^[0-9]+(\.[0-9]+)?$' THEN
      RETURN jsonb_build_object('error', 'Fisik Display harus angka 0 atau lebih');
    END IF;
    IF (v_item->>'stok_fisik_gudang') IS NULL OR (v_item->>'stok_fisik_gudang') !~ '^[0-9]+(\.[0-9]+)?$' THEN
      RETURN jsonb_build_object('error', 'Fisik Gudang harus angka 0 atau lebih');
    END IF;

    v_klasifikasi := NULLIF(v_item->>'klasifikasi', '');
    IF v_klasifikasi IS NOT NULL AND v_klasifikasi NOT IN ('KELEBIHAN', 'SALAH_CATAT', 'RUSAK', 'HILANG', 'LAINNYA') THEN
      RETURN jsonb_build_object('error', 'Klasifikasi tidak valid');
    END IF;
  END LOOP;

  -- Produk harus ada. Produk dengan hitung_stok = false dan produk paket
  -- tetap boleh dihitung fisiknya di stok opname.
  FOR v_id_produk IN SELECT unnest(v_ids) LOOP
    SELECT p.id INTO v_produk_ada FROM produk p WHERE p.id = v_id_produk;
    IF NOT FOUND THEN
      RETURN jsonb_build_object('error', 'Ada produk yang tidak ditemukan');
    END IF;
  END LOOP;

  DELETE FROM stok_opname WHERE id_sesi = p_id_sesi;

  INSERT INTO stok_opname (
    id_sesi, id_produk, tgl_opname,
    stok_sistem, stok_fisik, selisih,
    stok_sistem_gudang, stok_fisik_gudang, selisih_gudang,
    klasifikasi, harga_pokok_snap, keterangan, id_pengguna
  )
  SELECT
    p_id_sesi,
    p.id,
    (now() AT TIME ZONE 'Asia/Jakarta')::date,
    COALESCE(p.stok, 0),
    x.fisik,
    x.fisik - COALESCE(p.stok, 0),
    COALESCE(p.stok_gudang, 0),
    x.fisik_gudang,
    x.fisik_gudang - COALESCE(p.stok_gudang, 0),
    x.klasifikasi,
    COALESCE(p.harga_pokok_avco, 0),
    x.keterangan,
    v_sesi.id_pengguna
  FROM (
    SELECT
      (e->>'id_produk')::integer AS id_produk,
      (e->>'stok_fisik')::numeric AS fisik,
      (e->>'stok_fisik_gudang')::numeric AS fisik_gudang,
      NULLIF(e->>'klasifikasi', '') AS klasifikasi,
      NULLIF(e->>'keterangan', '') AS keterangan
    FROM jsonb_array_elements(p_items) e
  ) x
  JOIN produk p ON p.id = x.id_produk;

  SELECT
    COUNT(*),
    COALESCE(SUM(selisih + COALESCE(selisih_gudang, 0)), 0),
    COALESCE(SUM((selisih + COALESCE(selisih_gudang, 0)) * COALESCE(harga_pokok_snap, 0)), 0)
  INTO v_rows, v_total_selisih, v_total_nilai
  FROM stok_opname
  WHERE id_sesi = p_id_sesi;

  UPDATE sesi_stok_opname
  SET total_item = v_rows,
      total_selisih = v_total_selisih,
      total_nilai = v_total_nilai
  WHERE id = p_id_sesi;

  RETURN jsonb_build_object(
    'success', true,
    'total_item', v_rows,
    'total_selisih', v_total_selisih,
    'total_nilai', v_total_nilai
  );
END;
$$;
