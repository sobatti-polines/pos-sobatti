-- ============================================================
-- save_stok_opname_draft: lewati produk yang sudah dihapus.
--
-- Sebelumnya satu id_produk yang sudah tidak ada di tabel produk
-- menggagalkan seluruh simpan draft (dan update baris sebelumnya bisa
-- ikut tereksekusi sebelum error). Sekarang baris produk yang hilang
-- dilewati, semua produk valid tetap tersimpan, dan id yang hilang
-- dikembalikan lewat missing_ids agar client bisa memperingatkan user.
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
  v_missing INTEGER[] := '{}';
  v_fisik NUMERIC;
  v_fisik_gudang NUMERIC;
  v_klasifikasi TEXT;
  v_keterangan TEXT;
  v_produk RECORD;
  v_rows INT := 0;
  v_total_selisih NUMERIC := 0;
  v_total_nilai NUMERIC := 0;
  v_tgl DATE := (now() AT TIME ZONE 'Asia/Jakarta')::date;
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

  -- Validasi format semua baris sebelum mengubah data.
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

  FOR v_item IN SELECT value FROM jsonb_array_elements(p_items) LOOP
    v_id_produk := (v_item->>'id_produk')::integer;
    v_fisik := (v_item->>'stok_fisik')::numeric;
    v_fisik_gudang := (v_item->>'stok_fisik_gudang')::numeric;
    v_klasifikasi := NULLIF(v_item->>'klasifikasi', '');
    v_keterangan := NULLIF(v_item->>'keterangan', '');

    -- Produk dengan hitung_stok = false dan produk paket tetap boleh
    -- dihitung fisiknya. Produk yang sudah dihapus dilewati.
    SELECT p.id, p.stok, p.stok_gudang, p.harga_pokok_avco
      INTO v_produk
      FROM produk p
     WHERE p.id = v_id_produk;
    IF NOT FOUND THEN
      v_missing := array_append(v_missing, v_id_produk);
      CONTINUE;
    END IF;

    UPDATE stok_opname
       SET tgl_opname = v_tgl,
           stok_sistem = COALESCE(v_produk.stok, 0),
           stok_fisik = v_fisik,
           selisih = v_fisik - COALESCE(v_produk.stok, 0),
           stok_sistem_gudang = COALESCE(v_produk.stok_gudang, 0),
           stok_fisik_gudang = v_fisik_gudang,
           selisih_gudang = v_fisik_gudang - COALESCE(v_produk.stok_gudang, 0),
           klasifikasi = v_klasifikasi,
           harga_pokok_snap = COALESCE(v_produk.harga_pokok_avco, 0),
           keterangan = v_keterangan,
           id_pengguna = v_sesi.id_pengguna
     WHERE id_sesi = p_id_sesi
       AND id_produk = v_id_produk;

    IF NOT FOUND THEN
      INSERT INTO stok_opname (
        id_sesi, id_produk, tgl_opname,
        stok_sistem, stok_fisik, selisih,
        stok_sistem_gudang, stok_fisik_gudang, selisih_gudang,
        klasifikasi, harga_pokok_snap, keterangan, id_pengguna
      ) VALUES (
        p_id_sesi,
        v_id_produk,
        v_tgl,
        COALESCE(v_produk.stok, 0),
        v_fisik,
        v_fisik - COALESCE(v_produk.stok, 0),
        COALESCE(v_produk.stok_gudang, 0),
        v_fisik_gudang,
        v_fisik_gudang - COALESCE(v_produk.stok_gudang, 0),
        v_klasifikasi,
        COALESCE(v_produk.harga_pokok_avco, 0),
        v_keterangan,
        v_sesi.id_pengguna
      );
    END IF;
  END LOOP;

  -- Total sesi dihitung dari semua baris (gabungan semua akun).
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
    'total_nilai', v_total_nilai,
    'missing_ids', to_jsonb(v_missing)
  );
END;
$$;

REVOKE ALL ON FUNCTION public.save_stok_opname_draft(uuid, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.save_stok_opname_draft(uuid, jsonb) TO service_role;
