-- ============================================================
-- FIX SINKRONISASI STOK OPNAME, VOID PENJUALAN, DAN EDIT BARANG MASUK
--
-- 1. Tambah kolom stok_opname.dihitung agar baris yang belum dihitung
--    tidak menghasilkan selisih palsu saat stok bergerak.
-- 2. save_stok_opname_draft: baris dihitung=false selalu memakai snapshot
--    stok terkini dan selisih 0; baris dihitung=true memakai delta
--    fisik - snapshot.
-- 3. process_stok_opname_apply: lewati koreksi untuk dihitung=false dan
--    nilai persediaan memakai AVCO terkini agar konsisten dengan stok.
-- 4. recalc_sesi_stok_opname + repair total seluruh sesi yang sudah ada.
-- 5. Satu sesi DRAFT saja (unique partial index).
-- 6. void_transaction atomik + idempotent (status berhasil -> dibatalkan
--    sekali, restore stok/AVCO/ledger sekali).
-- 7. edit_barang_masuk: pembalikan qty lama memotong gudang lalu display
--    sesuai stok tersedia; ledger dan AVCO mengikuti qty aktual.
-- ============================================================

ALTER TABLE public.stok_opname
  ADD COLUMN IF NOT EXISTS dihitung BOOLEAN NOT NULL DEFAULT true;

-- ============================================================
-- RECALC TOTAL SESI
-- ============================================================
CREATE OR REPLACE FUNCTION public.recalc_sesi_stok_opname(p_id_sesi uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
AS $function$
DECLARE
  v_rows INT := 0;
  v_selisih NUMERIC := 0;
  v_nilai NUMERIC := 0;
BEGIN
  SELECT
    COUNT(*),
    COALESCE(SUM(COALESCE(selisih, 0) + COALESCE(selisih_gudang, 0)), 0),
    COALESCE(SUM((COALESCE(selisih, 0) + COALESCE(selisih_gudang, 0)) * COALESCE(harga_pokok_snap, 0)), 0)
  INTO v_rows, v_selisih, v_nilai
  FROM public.stok_opname
  WHERE id_sesi = p_id_sesi;

  UPDATE public.sesi_stok_opname
     SET total_item = v_rows,
         total_selisih = v_selisih,
         total_nilai = v_nilai
   WHERE id = p_id_sesi;

  RETURN jsonb_build_object(
    'success', true,
    'total_item', v_rows,
    'total_selisih', v_selisih,
    'total_nilai', v_nilai
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.recalc_sesi_stok_opname(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.recalc_sesi_stok_opname(uuid) TO service_role;

-- Repair total sesi yang sudah terlanjur tidak sinkron (mis. OP-20261216-01
-- setelah 83 produk dihapus paksa dari riwayat opname).
DO $$
DECLARE
  v_sesi RECORD;
BEGIN
  FOR v_sesi IN SELECT id FROM public.sesi_stok_opname LOOP
    PERFORM public.recalc_sesi_stok_opname(v_sesi.id);
  END LOOP;
END;
$$;

-- Satu sesi DRAFT saja dalam satu waktu.
CREATE UNIQUE INDEX IF NOT EXISTS uniq_sesi_stok_opname_draft
  ON public.sesi_stok_opname (status)
  WHERE status = 'DRAFT';

-- ============================================================
-- SAVE DRAFT OPNAME (dengan flag dihitung)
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
  v_dihitung BOOLEAN;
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
    v_dihitung := NOT (LOWER(COALESCE(v_item->>'dihitung', 'true')) IN ('false', '0'));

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

    SELECT so.id, so.stok_fisik, so.stok_fisik_gudang, so.dihitung
      INTO v_existing
      FROM stok_opname so
     WHERE so.id_sesi = p_id_sesi
       AND so.id_produk = v_id_produk
     FOR UPDATE;

    IF NOT FOUND THEN
      IF v_dihitung THEN
        INSERT INTO stok_opname (
          id_sesi, id_produk, tgl_opname,
          stok_sistem, stok_fisik, selisih,
          stok_sistem_gudang, stok_fisik_gudang, selisih_gudang,
          klasifikasi, harga_pokok_snap, keterangan, id_pengguna, dihitung
        ) VALUES (
          p_id_sesi, v_id_produk, v_tgl,
          COALESCE(v_produk.stok, 0), v_fisik,
          v_fisik - COALESCE(v_produk.stok, 0),
          COALESCE(v_produk.stok_gudang, 0), v_fisik_gudang,
          v_fisik_gudang - COALESCE(v_produk.stok_gudang, 0),
          v_klasifikasi, COALESCE(v_produk.harga_pokok_avco, 0),
          v_keterangan, v_sesi.id_pengguna, true
        );
      ELSE
        INSERT INTO stok_opname (
          id_sesi, id_produk, tgl_opname,
          stok_sistem, stok_fisik, selisih,
          stok_sistem_gudang, stok_fisik_gudang, selisih_gudang,
          klasifikasi, harga_pokok_snap, keterangan, id_pengguna, dihitung
        ) VALUES (
          p_id_sesi, v_id_produk, v_tgl,
          COALESCE(v_produk.stok, 0), COALESCE(v_produk.stok, 0), 0,
          COALESCE(v_produk.stok_gudang, 0), COALESCE(v_produk.stok_gudang, 0), 0,
          v_klasifikasi, COALESCE(v_produk.harga_pokok_avco, 0),
          v_keterangan, v_sesi.id_pengguna, false
        );
      END IF;
    ELSE
      IF NOT v_dihitung THEN
        -- Belum dihitung: segarkan snapshot dan samakan fisik dengan stok
        -- terkini supaya tidak ada selisih palsu.
        UPDATE stok_opname
           SET tgl_opname = v_tgl,
               stok_sistem = COALESCE(v_produk.stok, 0),
               stok_fisik = COALESCE(v_produk.stok, 0),
               selisih = 0,
               stok_sistem_gudang = COALESCE(v_produk.stok_gudang, 0),
               stok_fisik_gudang = COALESCE(v_produk.stok_gudang, 0),
               selisih_gudang = 0,
               klasifikasi = v_klasifikasi,
               harga_pokok_snap = COALESCE(v_produk.harga_pokok_avco, 0),
               keterangan = v_keterangan,
               id_pengguna = v_sesi.id_pengguna,
               dihitung = false
         WHERE id = v_existing.id;
      ELSE
        -- Snapshot hanya diperbarui saat angka fisik berubah (hitung ulang)
        -- atau saat baris berubah dari belum dihitung menjadi dihitung.
        v_berubah := (NOT COALESCE(v_existing.dihitung, true))
                  OR (v_existing.stok_fisik IS DISTINCT FROM v_fisik)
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
                 id_pengguna = v_sesi.id_pengguna,
                 dihitung = true
           WHERE id = v_existing.id;
        ELSE
          UPDATE stok_opname
             SET tgl_opname = v_tgl,
                 stok_fisik = v_fisik,
                 stok_fisik_gudang = v_fisik_gudang,
                 klasifikasi = v_klasifikasi,
                 keterangan = v_keterangan,
                 id_pengguna = v_sesi.id_pengguna
           WHERE id = v_existing.id;
        END IF;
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

-- ============================================================
-- APPLY OPNAME (delta snapshot + dihitung=false + AVCO terkini)
-- ============================================================
CREATE OR REPLACE FUNCTION public.process_stok_opname_apply(p_id_sesi uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
AS $function$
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

    IF COALESCE(v_item.dihitung, true) = false THEN
      -- Baris belum dihitung: tidak ada koreksi, stok tidak diubah.
      v_fisik_display := v_stok_display;
      v_snap_display := v_stok_display;
      v_koreksi_display := 0;
      v_fisik_gudang := v_stok_gudang;
      v_snap_gudang := v_stok_gudang;
      v_koreksi_gudang := 0;
    ELSE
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
    END IF;

    -- Stok akhir = stok terkini + selisih saat dihitung.
    v_new_display := GREATEST(0, v_stok_display + v_koreksi_display);
    v_new_gudang := GREATEST(0, v_stok_gudang + v_koreksi_gudang);

    -- Perubahan aktual (setelah batas 0) untuk riwayat AVCO.
    v_total_koreksi := (v_new_display - v_stok_display) + (v_new_gudang - v_stok_gudang);

    v_total_stok_sebelum := v_stok_display + v_stok_gudang;
    v_total_stok_sesudah := v_new_display + v_new_gudang;

    -- Nilai persediaan selalu memakai AVCO terkini supaya
    -- nilai_persediaan = total stok x harga_pokok_avco.
    v_harga := COALESCE(NULLIF(v_item.harga_pokok_avco, 0), NULLIF(v_item.harga_pokok_snap, 0), 0);
    v_new_nilai := v_total_stok_sesudah * v_harga;

    UPDATE produk
    SET stok = v_new_display,
        stok_gudang = v_new_gudang,
        nilai_persediaan = v_new_nilai,
        updated_at = now()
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

      INSERT INTO mutasi_stok (
        tanggal, id_produk, jenis, qty, qty_gudang, qty_display,
        avco_sebelum, avco_sesudah, no_dokumen, id_referensi, keterangan, id_pengguna
      ) VALUES (
        now(), v_item.id_produk, 'STOK_OPNAME',
        v_total_koreksi,
        v_new_gudang - v_stok_gudang,
        v_new_display - v_stok_display,
        COALESCE(v_item.harga_pokok_avco, 0), COALESCE(v_item.harga_pokok_avco, 0),
        v_sesi.no_sesi, v_item.id,
        concat_ws(' · ', v_item.klasifikasi, NULLIF(v_item.keterangan, ''), NULLIF(v_sesi.keterangan, '')),
        v_sesi.id_pengguna::integer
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
$function$;

-- ============================================================
-- VOID TRANSAHKSI PENJUALAN (atomik & idempotent)
-- ============================================================
CREATE OR REPLACE FUNCTION public.void_transaction(
  p_id_transaksi integer,
  p_id_pengguna integer
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
AS $function$
DECLARE
  v_user RECORD;
  v_tx RECORD;
  v_detail RECORD;
  v_prod RECORD;
  v_qty NUMERIC;
  v_new_display NUMERIC;
  v_total_sebelum NUMERIC;
  v_total_sesudah NUMERIC;
  v_avco NUMERIC;
  v_new_nilai NUMERIC;
  v_nama_pelanggan TEXT;
BEGIN
  PERFORM pg_advisory_xact_lock(987654321);

  SELECT id, level INTO v_user
  FROM pengguna
  WHERE id = p_id_pengguna AND aktif = true;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('error', 'Pengguna tidak ditemukan atau tidak aktif');
  END IF;
  IF v_user.level NOT IN ('OWNER', 'DEV') THEN
    RETURN jsonb_build_object('error', 'Hanya Pemilik yang dapat membatalkan transaksi');
  END IF;

  SELECT * INTO v_tx
  FROM transaksi_keluar
  WHERE id = p_id_transaksi
  FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('error', 'Transaksi tidak ditemukan');
  END IF;
  IF v_tx.status = 'dibatalkan' THEN
    RETURN jsonb_build_object('error', 'Transaksi ini sudah dibatalkan');
  END IF;
  IF v_tx.status <> 'berhasil' THEN
    RETURN jsonb_build_object('error', 'Hanya transaksi berhasil yang dapat dibatalkan');
  END IF;

  SELECT nama_pelanggan INTO v_nama_pelanggan
  FROM pelanggan
  WHERE id = v_tx.id_pelanggan;

  FOR v_detail IN
    SELECT id_produk, qty, harga_pokok_satuan
    FROM detail_transaksi_keluar
    WHERE id_transaksi = p_id_transaksi
    ORDER BY id
  LOOP
    v_qty := COALESCE(v_detail.qty, 0);
    IF v_qty <= 0 THEN
      CONTINUE;
    END IF;

    SELECT id, nama_produk, stok, stok_gudang, harga_pokok_avco, hitung_stok
      INTO v_prod
      FROM produk
     WHERE id = v_detail.id_produk
     FOR UPDATE;
    IF NOT FOUND THEN
      CONTINUE;
    END IF;
    -- Restore hanya bila penjualan ini memang pernah memotong stok.
    -- Produk yang sekarang hitung_stok=false karena stoknya 0 tetap harus
    -- dikembalikan stoknya saat transaksi dibatalkan.
    IF NOT EXISTS (
      SELECT 1 FROM riwayat_avco
      WHERE id_produk = v_detail.id_produk
        AND id_referensi = p_id_transaksi
        AND jenis_mutasi = 'penjualan'
    ) AND NOT EXISTS (
      SELECT 1 FROM mutasi_stok
      WHERE id_produk = v_detail.id_produk
        AND id_referensi = p_id_transaksi
        AND jenis = 'PENJUALAN'
    ) THEN
      CONTINUE;
    END IF;

    v_total_sebelum := COALESCE(v_prod.stok, 0) + COALESCE(v_prod.stok_gudang, 0);
    v_new_display := COALESCE(v_prod.stok, 0) + v_qty;
    v_total_sesudah := v_new_display + COALESCE(v_prod.stok_gudang, 0);
    v_avco := COALESCE(v_prod.harga_pokok_avco, 0);
    v_new_nilai := v_total_sesudah * v_avco;

    UPDATE produk
       SET stok = v_new_display,
           nilai_persediaan = v_new_nilai,
           updated_at = now()
     WHERE id = v_prod.id;

    INSERT INTO riwayat_avco (
      id_produk, jenis_mutasi, id_referensi,
      qty_masuk, qty_keluar, harga_satuan_transaksi,
      stok_sebelum, avco_sebelum,
      stok_sesudah, avco_sesudah, nilai_persediaan_sesudah
    ) VALUES (
      v_prod.id,
      'retur_jual',
      p_id_transaksi,
      v_qty,
      NULL,
      COALESCE(v_detail.harga_pokok_satuan, v_avco),
      v_total_sebelum,
      v_avco,
      v_total_sesudah,
      v_avco,
      v_new_nilai
    );

    INSERT INTO mutasi_stok (
      tanggal, id_produk, jenis, qty, qty_gudang, qty_display,
      avco_sebelum, avco_sesudah, no_dokumen, id_referensi, keterangan,
      id_pelanggan, id_pengguna
    ) VALUES (
      now(),
      v_prod.id,
      'PEMBATALAN_PENJUALAN',
      v_qty,
      0,
      v_qty,
      v_avco,
      v_avco,
      COALESCE(NULLIF(v_tx.no_transaksi, ''), 'TRX-' || p_id_transaksi) || ' (VOID)',
      p_id_transaksi,
      COALESCE(v_nama_pelanggan, 'UMUM') || ' (VOID)',
      v_tx.id_pelanggan,
      p_id_pengguna
    );
  END LOOP;

  UPDATE transaksi_keluar
     SET status = 'dibatalkan'
   WHERE id = p_id_transaksi;

  RETURN jsonb_build_object('success', true, 'id', p_id_transaksi);
EXCEPTION WHEN OTHERS THEN
  RETURN jsonb_build_object('error', SQLERRM);
END;
$function$;

REVOKE ALL ON FUNCTION public.void_transaction(integer, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.void_transaction(integer, integer) TO service_role;

-- ============================================================
-- EDIT BARANG MASUK (pembalikan qty mengikuti stok tersedia)
-- ============================================================
CREATE OR REPLACE FUNCTION public.edit_barang_masuk(p_id integer, p_data jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
AS $function$
DECLARE
  v_bm                RECORD;
  v_old_prod          RECORD;
  v_new_prod          RECORD;
  v_old_id_produk     integer;
  v_new_id_produk     integer;
  v_new_id_supplier   integer;
  v_tgl_masuk         date;
  v_tgl_nota          date;
  v_tgl_jatuh_tempo   date;
  v_no_surat          text;
  v_no_nota           text;
  v_keterangan        text;
  v_supplied_qty      numeric;
  v_supplied_unit     text;
  v_total_cost        numeric;
  v_ratio             numeric;
  v_base_qty          numeric;
  v_per_piece         numeric;
  v_old_base_qty      numeric;
  v_old_per_piece     numeric;
  v_avco_sebelum      numeric;
  v_total_sebelum     numeric;
  v_total_sesudah     numeric;
  v_gudang_taken      numeric;
  v_display_taken     numeric;
  v_qty_terpakai      numeric;
  v_display_baru      numeric;
  v_gudang_baru       numeric;
  v_avco_baru         numeric;
  v_nilai_baru        numeric;
BEGIN
  PERFORM pg_advisory_xact_lock(987654322);

  SELECT * INTO v_bm
  FROM barang_masuk
  WHERE id = p_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('error', 'Barang masuk tidak ditemukan');
  END IF;

  IF v_bm.status = 'DIVOID' THEN
    RETURN jsonb_build_object('error', 'Barang masuk sudah dibatalkan — tidak bisa diedit');
  END IF;

  -- ================= Validasi input =================
  v_new_id_produk := COALESCE(NULLIF(p_data->>'id_produk', '')::integer, v_bm.id_produk);
  IF v_new_id_produk IS NULL OR v_new_id_produk <= 0 THEN
    RETURN jsonb_build_object('error', 'Produk harus dipilih');
  END IF;

  v_new_id_supplier := CASE
    WHEN p_data ? 'id_supplier' THEN NULLIF(p_data->>'id_supplier', '')::integer
    ELSE v_bm.id_supplier
  END;

  v_tgl_masuk := COALESCE(NULLIF(p_data->>'tgl_masuk', '')::date, v_bm.tgl_masuk);
  IF v_tgl_masuk IS NULL THEN
    RETURN jsonb_build_object('error', 'Tanggal harus diisi');
  END IF;

  v_supplied_qty := COALESCE(
    NULLIF(p_data->>'supplied_qty', '')::numeric,
    v_bm.supplied_qty,
    v_bm.jumlah
  );
  IF v_supplied_qty IS NULL OR v_supplied_qty <= 0 THEN
    RETURN jsonb_build_object('error', 'Qty suplai harus lebih dari 0');
  END IF;

  v_supplied_unit := NULLIF(TRIM(COALESCE(p_data->>'supplied_unit', v_bm.supplied_unit, '')), '');
  IF v_supplied_unit IS NULL THEN
    RETURN jsonb_build_object('error', 'Satuan suplai harus diisi');
  END IF;

  v_total_cost := COALESCE(
    NULLIF(p_data->>'total_cost', '')::numeric,
    v_bm.total_cost,
    v_bm.total
  );
  IF v_total_cost IS NULL OR v_total_cost < 0 THEN
    RETURN jsonb_build_object('error', 'Total harga tidak boleh negatif');
  END IF;

  v_no_surat := CASE
    WHEN p_data ? 'no_surat' THEN NULLIF(TRIM(p_data->>'no_surat'), '')
    ELSE v_bm.no_surat
  END;
  v_no_nota := CASE
    WHEN p_data ? 'no_nota' THEN NULLIF(TRIM(p_data->>'no_nota'), '')
    ELSE v_bm.no_nota
  END;
  v_tgl_nota := CASE
    WHEN p_data ? 'tgl_nota' THEN NULLIF(p_data->>'tgl_nota', '')::date
    ELSE v_bm.tgl_nota
  END;
  v_tgl_jatuh_tempo := CASE
    WHEN p_data ? 'tgl_jatuh_tempo' THEN NULLIF(p_data->>'tgl_jatuh_tempo', '')::date
    ELSE v_bm.tgl_jatuh_tempo
  END;
  v_keterangan := CASE
    WHEN p_data ? 'keterangan' THEN NULLIF(TRIM(p_data->>'keterangan'), '')
    ELSE v_bm.keterangan
  END;

  -- ================= Ambil produk lama & baru =================
  SELECT id, nama_produk, stok, stok_gudang, harga_pokok_avco, nilai_persediaan,
         harga_modal, COALESCE(conversion_ratio, 1) AS conversion_ratio, hitung_stok
  INTO v_old_prod
  FROM produk
  WHERE id = v_bm.id_produk
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('error', 'Produk lama tidak ditemukan');
  END IF;

  IF v_new_id_produk = v_bm.id_produk THEN
    v_new_prod := v_old_prod;
  ELSE
    SELECT id, nama_produk, stok, stok_gudang, harga_pokok_avco, nilai_persediaan,
           harga_modal, COALESCE(conversion_ratio, 1) AS conversion_ratio, hitung_stok
    INTO v_new_prod
    FROM produk
    WHERE id = v_new_id_produk
    FOR UPDATE;

    IF NOT FOUND THEN
      RETURN jsonb_build_object('error', 'Produk dengan ID ' || v_new_id_produk || ' tidak ditemukan');
    END IF;
  END IF;


  -- Rasio snapshot dipertahankan bila produk sama; produk baru pakai rasio produknya.
  IF v_new_id_produk = v_bm.id_produk AND v_bm.applied_conversion_ratio IS NOT NULL THEN
    v_ratio := v_bm.applied_conversion_ratio;
  ELSE
    v_ratio := COALESCE(v_new_prod.conversion_ratio, 1);
  END IF;

  v_base_qty  := v_supplied_qty * v_ratio;
  v_per_piece := CASE WHEN v_base_qty > 0 THEN v_total_cost / v_base_qty ELSE 0 END;

  -- ================= 1. Balikkan efek lama =================
  v_old_base_qty  := COALESCE(v_bm.base_qty_added, v_bm.jumlah, 0);
  v_old_per_piece := COALESCE(v_bm.base_cost_per_piece, v_bm.harga_beli, 0);

  v_total_sebelum := COALESCE(v_old_prod.stok, 0) + COALESCE(v_old_prod.stok_gudang, 0);
  v_avco_sebelum  := COALESCE(v_old_prod.harga_pokok_avco, 0);

  -- Barang masuk menambah stok gudang; pembalikan mengambil dari gudang
  -- dulu, sisanya dari display, maksimal sebesar stok yang tersedia.
  v_gudang_taken := LEAST(
    GREATEST(COALESCE(v_old_prod.stok_gudang, 0), 0),
    GREATEST(v_old_base_qty, 0)
  );
  v_display_taken := LEAST(
    GREATEST(COALESCE(v_old_prod.stok, 0), 0),
    GREATEST(v_old_base_qty - v_gudang_taken, 0)
  );
  v_qty_terpakai := v_gudang_taken + v_display_taken;
  v_total_sesudah := GREATEST(v_total_sebelum - v_qty_terpakai, 0);

  IF v_total_sesudah > 0 THEN
    v_avco_baru := GREATEST(
      ((v_total_sebelum * v_avco_sebelum) - (v_qty_terpakai * v_old_per_piece)) / v_total_sesudah,
      0
    );
  ELSE
    v_avco_baru := 0;
  END IF;

  v_display_baru := GREATEST(COALESCE(v_old_prod.stok, 0) - v_display_taken, 0);
  v_gudang_baru  := GREATEST(COALESCE(v_old_prod.stok_gudang, 0) - v_gudang_taken, 0);
  v_nilai_baru   := v_total_sesudah * v_avco_baru;

  UPDATE produk
  SET stok             = v_display_baru,
      stok_gudang      = v_gudang_baru,
      harga_pokok_avco = v_avco_baru,
      nilai_persediaan = v_nilai_baru,
      harga_modal      = CASE WHEN COALESCE(harga_modal, 0) = 0 THEN v_avco_baru ELSE harga_modal END,
      updated_at       = now()
  WHERE id = v_old_prod.id;

  INSERT INTO riwayat_avco (
    id_produk, jenis_mutasi, id_referensi,
    qty_masuk, qty_keluar, harga_satuan_transaksi,
    stok_sebelum, avco_sebelum,
    stok_sesudah, avco_sesudah, nilai_persediaan_sesudah
  ) VALUES (
    v_old_prod.id, 'koreksi', v_bm.id,
    NULL, v_qty_terpakai, v_old_per_piece,
    v_total_sebelum, v_avco_sebelum,
    v_total_sesudah, v_avco_baru, v_nilai_baru
  );

  IF v_qty_terpakai > 0 THEN
    INSERT INTO mutasi_stok (
      tanggal, id_produk, jenis, qty, qty_gudang, qty_display,
      avco_sebelum, avco_sesudah, no_dokumen, id_referensi, keterangan, id_supplier
    ) VALUES (
      now(), v_old_prod.id, 'KOREKSI_PEMBELIAN', -v_qty_terpakai,
      -v_gudang_taken, -v_display_taken,
      v_avco_sebelum, v_avco_baru,
      COALESCE(NULLIF(btrim(v_bm.no_surat), ''), 'BM-' || v_bm.id) || ' (EDIT)',
      v_bm.id, 'Pembalikan nilai lama (edit barang masuk)', v_bm.id_supplier
    );
  END IF;

  -- ================= 2. Terapkan nilai baru =================
  -- Bila produk sama, baca ulang angka produk setelah pembalikan.
  SELECT id, nama_produk, stok, stok_gudang, harga_pokok_avco, nilai_persediaan,
         harga_modal, COALESCE(conversion_ratio, 1) AS conversion_ratio, hitung_stok
  INTO v_new_prod
  FROM produk
  WHERE id = v_new_id_produk
  FOR UPDATE;

  v_total_sebelum := COALESCE(v_new_prod.stok, 0) + COALESCE(v_new_prod.stok_gudang, 0);
  v_avco_sebelum  := COALESCE(v_new_prod.harga_pokok_avco, 0);
  v_gudang_baru   := COALESCE(v_new_prod.stok_gudang, 0) + v_base_qty;

  IF (v_total_sebelum + v_base_qty) > 0 THEN
    v_avco_baru := ((v_total_sebelum * v_avco_sebelum) + v_total_cost)
                   / (v_total_sebelum + v_base_qty);
  ELSE
    v_avco_baru := 0;
  END IF;

  v_nilai_baru := (COALESCE(v_new_prod.stok, 0) + v_gudang_baru) * v_avco_baru;

  UPDATE produk
  SET stok_gudang      = v_gudang_baru,
      harga_pokok_avco = v_avco_baru,
      nilai_persediaan = v_nilai_baru,
      harga_modal      = CASE WHEN COALESCE(harga_modal, 0) = 0 THEN v_avco_baru ELSE harga_modal END,
      updated_at       = now()
  WHERE id = v_new_id_produk;

  INSERT INTO riwayat_avco (
    id_produk, jenis_mutasi, id_referensi,
    qty_masuk, qty_keluar, harga_satuan_transaksi,
    stok_sebelum, avco_sebelum,
    stok_sesudah, avco_sesudah, nilai_persediaan_sesudah
  ) VALUES (
    v_new_id_produk, 'pembelian', v_bm.id,
    v_base_qty, NULL, v_per_piece,
    v_total_sebelum, v_avco_sebelum,
    v_total_sebelum + v_base_qty, v_avco_baru, v_nilai_baru
  );

  IF v_base_qty > 0 THEN
    INSERT INTO mutasi_stok (
      tanggal, id_produk, jenis, qty, qty_gudang, qty_display,
      avco_sebelum, avco_sesudah, no_dokumen, id_referensi, keterangan, id_supplier
    ) VALUES (
      now(), v_new_id_produk, 'PEMBELIAN', v_base_qty, v_base_qty, 0,
      v_avco_sebelum, v_avco_baru,
      COALESCE(NULLIF(btrim(v_bm.no_surat), ''), 'BM-' || v_bm.id) || ' (EDIT)',
      v_bm.id, 'Nilai baru (edit barang masuk)', v_new_id_supplier
    );
  END IF;

  -- ================= 3. Update baris barang masuk =================
  UPDATE barang_masuk
  SET tgl_masuk                = v_tgl_masuk,
      id_supplier              = v_new_id_supplier,
      id_produk                = v_new_id_produk,
      harga_beli               = v_per_piece,
      jumlah                   = v_base_qty,
      total                    = v_total_cost,
      supplied_unit            = v_supplied_unit,
      supplied_qty             = v_supplied_qty,
      applied_conversion_ratio = v_ratio,
      base_qty_added           = v_base_qty,
      total_cost               = v_total_cost,
      base_cost_per_piece      = v_per_piece,
      no_surat                 = v_no_surat,
      no_nota                  = v_no_nota,
      tgl_nota                 = v_tgl_nota,
      tgl_jatuh_tempo          = v_tgl_jatuh_tempo,
      keterangan               = v_keterangan
  WHERE id = v_bm.id;

  RETURN jsonb_build_object(
    'success',          true,
    'id',               v_bm.id,
    'id_produk',        v_new_id_produk,
    'supplied_qty',     v_supplied_qty,
    'base_qty_added',   v_base_qty,
    'total_cost',       v_total_cost,
    'base_cost_per_piece', v_per_piece,
    'harga_pokok_avco', v_avco_baru
  );
END;
$function$;
