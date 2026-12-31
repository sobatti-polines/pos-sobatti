-- ============================================================
-- PERBAIKI LEDGER STOK OPNAME UNTUK PERPINDAHAN LOKASI
--
-- 1. process_stok_opname_apply sebelumnya hanya menulis mutasi_stok
--    bila total stok berubah. Jika opname hanya memindahkan stok
--    gudang <-> display (total tetap), ledger tidak tercatat.
-- 2. Backfill baris STOK_OPNAME yang hilang untuk sesi yang sudah
--    SELESAI dan hanya punya perubahan lokasi.
-- ============================================================

CREATE TABLE IF NOT EXISTS public._bak_20261231_mutasi_stok_v2 AS
SELECT * FROM public.mutasi_stok;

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
  v_actual_display NUMERIC;
  v_actual_gudang NUMERIC;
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

    -- Perubahan aktual (setelah batas 0).
    v_actual_display := v_new_display - v_stok_display;
    v_actual_gudang := v_new_gudang - v_stok_gudang;
    v_total_koreksi := v_actual_display + v_actual_gudang;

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
    END IF;

    -- Ledger dicatat juga saat total tetap tetapi lokasi berubah
    -- (mis. gudang -> display karena hasil hitung fisik).
    IF v_total_koreksi != 0 OR v_actual_gudang != 0 OR v_actual_display != 0 THEN
      INSERT INTO mutasi_stok (
        tanggal, id_produk, jenis, qty, qty_gudang, qty_display,
        avco_sebelum, avco_sesudah, no_dokumen, id_referensi, keterangan, id_pengguna
      ) VALUES (
        now(), v_item.id_produk, 'STOK_OPNAME',
        v_total_koreksi,
        v_actual_gudang,
        v_actual_display,
        COALESCE(v_item.harga_pokok_avco, 0), COALESCE(v_item.harga_pokok_avco, 0),
        v_sesi.no_sesi, v_item.id,
        concat_ws(' · ', v_item.klasifikasi, NULLIF(v_item.keterangan, ''), NULLIF(v_sesi.keterangan, '')),
        v_sesi.id_pengguna::integer
      );
    END IF;

    -- Simpan snapshot dan selisih koreksi.
    UPDATE stok_opname
    SET stok_sistem = v_snap_display,
        stok_sistem_gudang = v_snap_gudang,
        stok_fisik = v_fisik_display,
        stok_fisik_gudang = v_fisik_gudang,
        selisih_gudang = v_koreksi_gudang,
        harga_pokok_snap = v_harga
    WHERE id = v_item.id;

    v_total_item := v_total_item + 1;
    v_sesi_selisih := v_sesi_selisih + v_actual_display + v_actual_gudang;
    v_total_nilai := v_total_nilai + ((v_actual_display + v_actual_gudang) * v_harga);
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

-- Backfill baris ledger yang hilang untuk opname yang hanya memindahkan
-- stok gudang <-> display (total selisih nol).
INSERT INTO public.mutasi_stok (
  tanggal, id_produk, jenis, qty, qty_gudang, qty_display,
  avco_sebelum, avco_sesudah, no_dokumen, id_referensi, keterangan, id_pengguna
)
SELECT
  COALESCE(s.applied_at, so.created_at, now()),
  so.id_produk,
  'STOK_OPNAME',
  0,
  COALESCE(so.selisih_gudang, 0),
  COALESCE(so.selisih, 0),
  COALESCE(p.harga_pokok_avco, 0),
  COALESCE(p.harga_pokok_avco, 0),
  s.no_sesi,
  so.id,
  concat_ws(' · ', so.klasifikasi, NULLIF(so.keterangan, ''), NULLIF(s.keterangan, '')),
  s.id_pengguna::integer
FROM public.stok_opname so
JOIN public.sesi_stok_opname s ON s.id = so.id_sesi
JOIN public.produk p ON p.id = so.id_produk
WHERE s.status = 'SELESAI'
  AND COALESCE(so.dihitung, true) = true
  AND COALESCE(so.selisih, 0) + COALESCE(so.selisih_gudang, 0) = 0
  AND (COALESCE(so.selisih, 0) <> 0 OR COALESCE(so.selisih_gudang, 0) <> 0)
  AND NOT EXISTS (
    SELECT 1
    FROM public.mutasi_stok m
    WHERE m.id_produk = so.id_produk
      AND m.jenis = 'STOK_OPNAME'
      AND m.no_dokumen = s.no_sesi
  );
