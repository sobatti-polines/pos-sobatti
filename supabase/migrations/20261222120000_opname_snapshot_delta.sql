-- ============================================================
-- Sinkronisasi stok opname dengan penjualan/DO yang berjalan.
--
-- Prinsip:
-- 1. stok_sistem / stok_sistem_gudang di stok_opname adalah SNAPSHOT
--    stok sistem saat fisik dihitung (atau dihitung ulang).
-- 2. Autosave yang tidak mengubah angka fisik tidak lagi menimpa snapshot.
-- 3. Saat apply:
--      selisih = fisik - snapshot
--      stok akhir = stok terkini + selisih
--    Penjualan, DO, barang masuk, retur, dan void setelah hitung otomatis
--    ikut terhitung karena mengubah stok terkini, bukan snapshot.
--
-- CATATAN: hanya fungsi. Tidak mengubah data stok atau baris opname yang ada.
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
  v_existing RECORD;
  v_berubah BOOLEAN;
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

    SELECT so.stok_fisik, so.stok_fisik_gudang
      INTO v_existing
      FROM stok_opname so
     WHERE so.id_sesi = p_id_sesi
       AND so.id_produk = v_id_produk
     FOR UPDATE;

    IF NOT FOUND THEN
      -- Hitungan pertama: simpan stok sistem saat ini sebagai snapshot.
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
    ELSE
      -- Snapshot hanya diperbarui saat angka fisik berubah (hitung ulang).
      -- Autosave yang hanya mengubah catatan/klasifikasi tidak menimpa snapshot.
      v_berubah := (v_existing.stok_fisik IS DISTINCT FROM v_fisik)
                OR (v_existing.stok_fisik_gudang IS DISTINCT FROM v_fisik_gudang);

      IF v_berubah THEN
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
      ELSE
        UPDATE stok_opname
           SET tgl_opname = v_tgl,
               stok_fisik = v_fisik,
               stok_fisik_gudang = v_fisik_gudang,
               klasifikasi = v_klasifikasi,
               keterangan = v_keterangan,
               id_pengguna = v_sesi.id_pengguna
         WHERE id_sesi = p_id_sesi
           AND id_produk = v_id_produk;
      END IF;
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
  v_snap_display NUMERIC;
  v_snap_gudang NUMERIC;
  v_fisik_display NUMERIC;
  v_fisik_gudang NUMERIC;
  v_koreksi_display NUMERIC;
  v_koreksi_gudang NUMERIC;
  v_total_koreksi NUMERIC;
  v_new_display NUMERIC;
  v_new_gudang NUMERIC;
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
    v_snap_display := COALESCE(v_item.stok_sistem, 0);
    v_snap_gudang := COALESCE(v_item.stok_sistem_gudang, 0);

    -- Selisih dihitung dari snapshot saat dihitung, bukan dari stok terkini.
    -- NULL berarti lokasi itu tidak dihitung: tidak ada koreksi.
    IF v_item.stok_fisik IS NULL THEN
      v_fisik_display := v_stok_display;
      v_snap_display := v_stok_display;
      v_koreksi_display := 0;
    ELSE
      v_fisik_display := v_item.stok_fisik;
      v_koreksi_display := v_fisik_display - v_snap_display;
    END IF;

    IF v_item.stok_fisik_gudang IS NULL THEN
      v_fisik_gudang := v_stok_gudang;
      v_snap_gudang := v_stok_gudang;
      v_koreksi_gudang := 0;
    ELSE
      v_fisik_gudang := v_item.stok_fisik_gudang;
      v_koreksi_gudang := v_fisik_gudang - v_snap_gudang;
    END IF;

    -- Stok akhir = stok terkini + selisih saat dihitung.
    v_new_display := GREATEST(0, v_stok_display + v_koreksi_display);
    v_new_gudang := GREATEST(0, v_stok_gudang + v_koreksi_gudang);

    -- Perubahan aktual (setelah batas 0) untuk riwayat AVCO.
    v_total_koreksi := (v_new_display - v_stok_display) + (v_new_gudang - v_stok_gudang);

    v_total_stok_sebelum := v_stok_display + v_stok_gudang;
    v_total_stok_sesudah := v_new_display + v_new_gudang;
    v_harga := COALESCE(NULLIF(v_item.harga_pokok_snap, 0), NULLIF(v_item.harga_pokok_avco, 0), 0);

    UPDATE produk
    SET stok = v_new_display,
        stok_gudang = v_new_gudang,
        updated_at = now()
    WHERE id = v_item.id_produk;

    v_new_nilai := v_total_stok_sesudah * v_harga;

    UPDATE produk
    SET nilai_persediaan = v_new_nilai
    WHERE id = v_item.id_produk;

    IF v_total_koreksi != 0 THEN
      IF v_total_koreksi > 0 THEN
        v_qty_masuk := v_total_koreksi;
        v_qty_keluar := NULL;
      ELSE
        v_qty_masuk := NULL;
        v_qty_keluar := ABS(v_total_koreksi);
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

    -- Simpan snapshot dan selisih koreksi. Trigger trg_selisih_opname
    -- menghitung selisih = stok_fisik - stok_sistem (snapshot).
    UPDATE stok_opname
    SET stok_sistem = v_snap_display,
        stok_sistem_gudang = v_snap_gudang,
        stok_fisik = v_fisik_display,
        stok_fisik_gudang = v_fisik_gudang,
        selisih_gudang = v_koreksi_gudang,
        harga_pokok_snap = v_harga
    WHERE id = v_item.id;

    v_total_item := v_total_item + 1;
    v_sesi_selisih := v_sesi_selisih + v_koreksi_display + v_koreksi_gudang;
    v_total_nilai := v_total_nilai + ((v_koreksi_display + v_koreksi_gudang) * v_harga);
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

REVOKE ALL ON FUNCTION public.save_stok_opname_draft(uuid, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.save_stok_opname_draft(uuid, jsonb) TO service_role;

REVOKE ALL ON FUNCTION public.process_stok_opname_apply(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.process_stok_opname_apply(uuid) TO service_role;

-- ============================================================
-- Bagian 2: DO (pindah barang) untuk produk tanpa lacak stok.
--
-- Produk dengan hitung_stok = false tetap boleh dipindah selama
-- produk itu ada di sesi stok opname berstatus DRAFT. Stok produk
-- bisa sementara minus di satu lokasi; saat opname di-apply, koreksi
-- fisik dipakai untuk menghitung stok akhir sehingga hasil DO ikut
-- tersinkron.
-- ============================================================

CREATE OR REPLACE FUNCTION process_perpindahan_barang(
  p_tgl           date,
  p_arah          text,
  p_id_pelaksana  integer,
  p_id_admin      integer,
  p_keterangan    text,
  p_items         jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
DECLARE
  v_id            bigint;
  v_nomor         text;
  v_seq           integer;
  v_prefix        text;
  v_item          jsonb;
  v_produk        RECORD;
  v_qty_input     numeric;
  v_ratio         numeric;
  v_qty_base      numeric;
  v_stok_gudang   numeric;
  v_stok_display  numeric;
  v_tgl           date;
BEGIN
  PERFORM pg_advisory_xact_lock(987654326);

  IF p_arah NOT IN ('GUDANG_KE_DISPLAY', 'DISPLAY_KE_GUDANG') THEN
    RETURN jsonb_build_object('error', 'Arah perpindahan tidak valid');
  END IF;

  IF p_items IS NULL OR jsonb_typeof(p_items) <> 'array' OR jsonb_array_length(p_items) = 0 THEN
    RETURN jsonb_build_object('error', 'Minimal 1 barang harus diisi');
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pengguna WHERE id = p_id_pelaksana) THEN
    RETURN jsonb_build_object('error', 'Pegawai pelaksana tidak ditemukan');
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pengguna WHERE id = p_id_admin) THEN
    RETURN jsonb_build_object('error', 'Admin pencatat tidak ditemukan');
  END IF;

  IF EXISTS (
    SELECT 1 FROM jsonb_array_elements(p_items) e
    GROUP BY (e->>'id_produk')
    HAVING COUNT(*) > 1
  ) THEN
    RETURN jsonb_build_object('error', 'Ada barang yang sama lebih dari satu baris. Gabungkan jumlahnya.');
  END IF;

  v_tgl := COALESCE(p_tgl, CURRENT_DATE);

  v_prefix := 'DO-' || to_char(v_tgl, 'YYYYMMDD') || '-';
  SELECT COALESCE(
           MAX((regexp_match(nomor_do, '^DO-[0-9]{8}-([0-9]+)$'))[1]::int),
           0
         ) + 1
    INTO v_seq
    FROM perpindahan_barang
   WHERE nomor_do LIKE v_prefix || '%';

  v_nomor := v_prefix || lpad(v_seq::text, 3, '0');

  INSERT INTO perpindahan_barang (
    nomor_do, tgl_perpindahan, arah, id_pelaksana, id_admin, keterangan
  ) VALUES (
    v_nomor, v_tgl, p_arah, p_id_pelaksana, p_id_admin, NULLIF(btrim(p_keterangan), '')
  )
  RETURNING id INTO v_id;

  FOR v_item IN SELECT * FROM jsonb_array_elements(p_items)
  LOOP
    SELECT * INTO v_produk
      FROM produk
     WHERE id = (v_item->>'id_produk')::int
     FOR UPDATE;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'Produk tidak ditemukan';
    END IF;

    -- Produk tanpa lacak stok hanya boleh dipindah saat ada di sesi opname berjalan.
    IF COALESCE(v_produk.hitung_stok, true) IS FALSE THEN
      IF NOT EXISTS (
        SELECT 1
          FROM stok_opname so
          JOIN sesi_stok_opname s ON s.id = so.id_sesi
         WHERE so.id_produk = v_produk.id
           AND s.status = 'DRAFT'
      ) THEN
        RAISE EXCEPTION 'Produk % stoknya tidak dilacak dan belum ada di sesi stok opname berjalan', v_produk.nama_produk;
      END IF;
    END IF;

    v_qty_input := COALESCE((v_item->>'qty_input')::numeric, 0);
    v_ratio     := COALESCE((v_item->>'conversion_ratio')::numeric, 1);

    IF v_qty_input <= 0 THEN
      RAISE EXCEPTION 'Jumlah untuk % harus lebih dari 0', v_produk.nama_produk;
    END IF;

    IF v_ratio <= 0 THEN
      v_ratio := 1;
    END IF;

    v_qty_base     := v_qty_input * v_ratio;
    v_stok_gudang  := COALESCE(v_produk.stok_gudang, 0);
    v_stok_display := COALESCE(v_produk.stok, 0);

    IF p_arah = 'GUDANG_KE_DISPLAY' THEN
      IF COALESCE(v_produk.hitung_stok, true) AND v_stok_gudang < v_qty_base THEN
        RAISE EXCEPTION 'Stok gudang % tidak cukup. Tersedia %, diminta %',
          v_produk.nama_produk, v_stok_gudang, v_qty_base;
      END IF;

      UPDATE produk
         SET stok        = v_stok_display + v_qty_base,
             stok_gudang = v_stok_gudang - v_qty_base,
             updated_at  = now()
       WHERE id = v_produk.id;
    ELSE
      IF COALESCE(v_produk.hitung_stok, true) AND v_stok_display < v_qty_base THEN
        RAISE EXCEPTION 'Stok display % tidak cukup. Tersedia %, diminta %',
          v_produk.nama_produk, v_stok_display, v_qty_base;
      END IF;

      UPDATE produk
         SET stok        = v_stok_display - v_qty_base,
             stok_gudang = v_stok_gudang + v_qty_base,
             updated_at  = now()
       WHERE id = v_produk.id;
    END IF;

    INSERT INTO detail_perpindahan_barang (
      id_perpindahan, id_produk, qty_input, satuan_input,
      conversion_ratio, qty_base,
      stok_gudang_sebelum, stok_display_sebelum, keterangan
    ) VALUES (
      v_id,
      v_produk.id,
      v_qty_input,
      COALESCE(NULLIF(btrim(v_item->>'satuan_input'), ''), 'Pcs'),
      v_ratio,
      v_qty_base,
      v_stok_gudang,
      v_stok_display,
      NULLIF(btrim(v_item->>'keterangan'), '')
    );
  END LOOP;

  RETURN jsonb_build_object(
    'success',  true,
    'id',       v_id,
    'nomor_do', v_nomor
  );
EXCEPTION WHEN OTHERS THEN
  RETURN jsonb_build_object('error', SQLERRM);
END;
$$;

GRANT EXECUTE ON FUNCTION process_perpindahan_barang(date, text, integer, integer, text, jsonb)
  TO authenticated, service_role;

CREATE OR REPLACE FUNCTION void_perpindahan_barang(
  p_id_perpindahan bigint,
  p_id_admin       integer,
  p_alasan         text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
DECLARE
  v_head    RECORD;
  v_detail  RECORD;
  v_produk  RECORD;
  v_stok_gudang  numeric;
  v_stok_display numeric;
BEGIN
  PERFORM pg_advisory_xact_lock(987654326);

  IF p_alasan IS NULL OR btrim(p_alasan) = '' THEN
    RETURN jsonb_build_object('error', 'Alasan pembatalan wajib diisi');
  END IF;

  SELECT * INTO v_head
    FROM perpindahan_barang
   WHERE id = p_id_perpindahan
   FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('error', 'Dokumen perpindahan tidak ditemukan');
  END IF;

  IF v_head.status = 'DIVOID' THEN
    RETURN jsonb_build_object('error', 'Dokumen ini sudah dibatalkan');
  END IF;

  FOR v_detail IN
    SELECT * FROM detail_perpindahan_barang WHERE id_perpindahan = v_head.id
  LOOP
    SELECT * INTO v_produk FROM produk WHERE id = v_detail.id_produk FOR UPDATE;

    IF NOT FOUND THEN
      RETURN jsonb_build_object('error', 'Produk pada dokumen ini sudah dihapus');
    END IF;

    v_stok_gudang  := COALESCE(v_produk.stok_gudang, 0);
    v_stok_display := COALESCE(v_produk.stok, 0);

    IF v_head.arah = 'GUDANG_KE_DISPLAY' THEN
      IF COALESCE(v_produk.hitung_stok, true) AND v_stok_display < v_detail.qty_base THEN
        RETURN jsonb_build_object(
          'error',
          format('Tidak bisa dibatalkan: stok display %s tinggal %s, butuh %s',
                 v_produk.nama_produk, v_stok_display, v_detail.qty_base)
        );
      END IF;

      UPDATE produk
         SET stok        = v_stok_display - v_detail.qty_base,
             stok_gudang = v_stok_gudang + v_detail.qty_base,
             updated_at  = now()
       WHERE id = v_produk.id;
    ELSE
      IF COALESCE(v_produk.hitung_stok, true) AND v_stok_gudang < v_detail.qty_base THEN
        RETURN jsonb_build_object(
          'error',
          format('Tidak bisa dibatalkan: stok gudang %s tinggal %s, butuh %s',
                 v_produk.nama_produk, v_stok_gudang, v_detail.qty_base)
        );
      END IF;

      UPDATE produk
         SET stok        = v_stok_display + v_detail.qty_base,
             stok_gudang = v_stok_gudang - v_detail.qty_base,
             updated_at  = now()
       WHERE id = v_produk.id;
    END IF;
  END LOOP;

  UPDATE perpindahan_barang
     SET status      = 'DIVOID',
         voided_at   = now(),
         voided_by   = p_id_admin,
         alasan_void = btrim(p_alasan),
         updated_at  = now()
   WHERE id = v_head.id;

  RETURN jsonb_build_object('success', true, 'id', v_head.id);
EXCEPTION WHEN OTHERS THEN
  RETURN jsonb_build_object('error', SQLERRM);
END;
$$;

GRANT EXECUTE ON FUNCTION void_perpindahan_barang(bigint, integer, text)
  TO authenticated, service_role;
