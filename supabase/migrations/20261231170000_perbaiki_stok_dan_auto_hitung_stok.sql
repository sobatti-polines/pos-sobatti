-- ============================================================
-- PERBAIKAN STOK DARI RIWAYAT TRANSAKSI + AUTO HITUNG_STOK
--
-- 1. Koreksi penjualan yang terlewat setelah baris opname dibuat
--    (sesi OP-20261216-01): kurangi stok display lalu gudang,
--    catat riwayat_avco dan mutasi_stok.
-- 2. Aturan otomatis: stok display + gudang > 0 => hitung_stok = true;
--    stok display + gudang = 0 => hitung_stok = false (boleh dijual).
-- 3. process_barang_masuk: produk yang sedang hitung_stok = false
--    tetap boleh menerima barang masuk; stoknya langsung dilacak lagi.
-- ============================================================

-- ------------------------------------------------------------
-- 1. Koreksi penjualan terlewat setelah hitung opname
-- ------------------------------------------------------------
DO $$
DECLARE
  r RECORD;
  v_stok NUMERIC;
  v_gudang NUMERIC;
  v_avco NUMERIC;
  v_take_display NUMERIC;
  v_take_gudang NUMERIC;
  v_take NUMERIC;
  v_short NUMERIC;
  v_before NUMERIC;
  v_after NUMERIC;
  v_nilai NUMERIC;
BEGIN
  FOR r IN
    SELECT d.id AS detail_id,
           d.id_transaksi,
           d.id_produk,
           d.qty,
           d.harga_jual,
           COALESCE(d.diskon_item, 0) AS diskon_item,
           t.no_transaksi,
           t.tgl_transaksi,
           t.id_pelanggan
    FROM public.detail_transaksi_keluar d
    JOIN public.transaksi_keluar t
      ON t.id = d.id_transaksi AND t.status = 'berhasil'
    JOIN public.stok_opname so
      ON so.id_produk = d.id_produk
     AND so.id_sesi = 'de93853b-d801-4933-9478-11e021f16cb8'
    JOIN public.produk p
      ON p.id = d.id_produk
    WHERE t.tgl_transaksi > (so.created_at AT TIME ZONE 'Asia/Jakarta')
      AND COALESCE(d.qty, 0) > 0
      AND NOT EXISTS (
        SELECT 1 FROM public.mutasi_stok m
        WHERE m.jenis = 'PENJUALAN'
          AND m.id_referensi = t.id
          AND m.id_produk = d.id_produk
      )
      AND NOT EXISTS (
        SELECT 1 FROM public.riwayat_avco a
        WHERE a.jenis_mutasi = 'penjualan'
          AND a.id_referensi = t.id
          AND a.id_produk = d.id_produk
      )
      AND (COALESCE(p.hitung_stok, true)
           OR COALESCE(p.stok, 0) + COALESCE(p.stok_gudang, 0) > 0)
    ORDER BY d.id_produk, t.tgl_transaksi, d.id
  LOOP
    SELECT stok, stok_gudang, COALESCE(harga_pokok_avco, 0)
      INTO v_stok, v_gudang, v_avco
    FROM public.produk
    WHERE id = r.id_produk
    FOR UPDATE;

    v_take_display := LEAST(GREATEST(COALESCE(v_stok, 0), 0), r.qty);
    v_take_gudang := LEAST(
      GREATEST(COALESCE(v_gudang, 0), 0),
      GREATEST(r.qty - v_take_display, 0)
    );
    v_take := v_take_display + v_take_gudang;
    v_short := r.qty - v_take;
    v_before := COALESCE(v_stok, 0) + COALESCE(v_gudang, 0);
    v_stok := COALESCE(v_stok, 0) - v_take_display;
    v_gudang := COALESCE(v_gudang, 0) - v_take_gudang;
    v_after := v_stok + v_gudang;
    v_nilai := v_after * v_avco;

    UPDATE public.produk
       SET stok = v_stok,
           stok_gudang = v_gudang,
           nilai_persediaan = v_nilai,
           updated_at = now()
     WHERE id = r.id_produk;

    INSERT INTO public.riwayat_avco (
      id_produk, tanggal, jenis_mutasi, id_referensi,
      qty_masuk, qty_keluar, harga_satuan_transaksi,
      stok_sebelum, avco_sebelum,
      stok_sesudah, avco_sesudah, nilai_persediaan_sesudah
    ) VALUES (
      r.id_produk, r.tgl_transaksi, 'penjualan', r.id_transaksi,
      0, v_take, COALESCE(r.harga_jual, 0) - COALESCE(r.diskon_item, 0),
      v_before, v_avco,
      v_after, v_avco, v_nilai
    );

    INSERT INTO public.mutasi_stok (
      tanggal, id_produk, jenis, qty, qty_gudang, qty_display,
      avco_sebelum, avco_sesudah, no_dokumen, id_referensi,
      keterangan, id_pelanggan
    ) VALUES (
      r.tgl_transaksi AT TIME ZONE 'Asia/Jakarta',
      r.id_produk, 'PENJUALAN',
      -v_take, -v_take_gudang, -v_take_display,
      v_avco, v_avco,
      r.no_transaksi::text, r.id_transaksi,
      'Koreksi penjualan setelah opname'
        || CASE WHEN v_short > 0 THEN ' (stok kurang ' || v_short || ')' ELSE '' END,
      r.id_pelanggan
    );
  END LOOP;
END;
$$;

-- ------------------------------------------------------------
-- 2. Sinkronisasi otomatis hitung_stok dari stok fisik sistem
-- ------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.sync_hitung_stok_dari_stok()
RETURNS trigger
LANGUAGE plpgsql
AS $function$
BEGIN
  -- Stok > 0 => dilacak. Stok 0 => tidak dilacak supaya tetap bisa dijual.
  NEW.hitung_stok := (COALESCE(NEW.stok, 0) + COALESCE(NEW.stok_gudang, 0)) > 0;
  RETURN NEW;
END;
$function$;

DROP TRIGGER IF EXISTS trg_sync_hitung_stok_dari_stok ON public.produk;
CREATE TRIGGER trg_sync_hitung_stok_dari_stok
BEFORE INSERT OR UPDATE OF stok, stok_gudang ON public.produk
FOR EACH ROW
EXECUTE FUNCTION public.sync_hitung_stok_dari_stok();

-- Sinkronkan data lama: stok ada => hitung_stok true, stok 0 => false.
UPDATE public.produk
   SET hitung_stok = ((COALESCE(stok, 0) + COALESCE(stok_gudang, 0)) > 0);

-- ------------------------------------------------------------
-- 3. Barang masuk boleh menambah stok produk yang belum dilacak
-- ------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.process_barang_masuk(p_items jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
AS $function$
DECLARE
  v_item JSONB;
  v_barang_masuk_id INTEGER;
  v_prod RECORD;
  v_total_stok NUMERIC;
  v_nilai_sekarang NUMERIC;
  v_nilai_masuk NUMERIC;
  v_new_avco NUMERIC;
  v_new_nilai_persediaan NUMERIC;
  v_new_stok_gudang NUMERIC;

  -- UoM conversion vars
  v_is_uom           BOOLEAN;
  v_conversion_ratio NUMERIC;
  v_supplied_qty     NUMERIC;
  v_supplied_unit    VARCHAR;
  v_base_qty         NUMERIC;
  v_total_cost       NUMERIC;
  v_per_piece_cost   NUMERIC;

  v_results JSONB[] := '{}';
BEGIN
  PERFORM pg_advisory_xact_lock(987654322);

  FOR v_item IN SELECT * FROM jsonb_array_elements(p_items)
  LOOP
    v_is_uom := (v_item ? 'supplied_qty') AND (v_item->>'supplied_qty') IS NOT NULL;

    SELECT stok, stok_gudang, harga_pokok_avco, nilai_persediaan,
           COALESCE(conversion_ratio, 1) AS conversion_ratio,
           hitung_stok INTO v_prod
    FROM produk
    WHERE id = (v_item->>'id_produk')::integer
    FOR UPDATE;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'Produk dengan ID % tidak ditemukan', (v_item->>'id_produk')::integer;
    END IF;

    IF v_is_uom THEN
      v_supplied_qty     := (v_item->>'supplied_qty')::numeric;
      v_supplied_unit    := v_item->>'supplied_unit';
      v_conversion_ratio := v_prod.conversion_ratio;
      v_total_cost       := (v_item->>'total_cost')::numeric;

      v_base_qty := v_supplied_qty * v_conversion_ratio;

      IF v_base_qty > 0 THEN
        v_per_piece_cost := v_total_cost / v_base_qty;
      ELSE
        v_per_piece_cost := 0;
      END IF;

      INSERT INTO barang_masuk (
        tgl_masuk, id_supplier, id_produk,
        harga_beli, jumlah, total,
        supplied_unit, supplied_qty, applied_conversion_ratio,
        base_qty_added, total_cost, base_cost_per_piece,
        keterangan, no_surat, no_nota, tgl_nota, tgl_jatuh_tempo
      ) VALUES (
        (v_item->>'tgl_masuk')::date,
        (v_item->>'id_supplier')::integer,
        (v_item->>'id_produk')::integer,
        v_per_piece_cost,
        v_base_qty,
        v_total_cost,
        v_supplied_unit,
        v_supplied_qty,
        v_conversion_ratio,
        v_base_qty,
        v_total_cost,
        v_per_piece_cost,
        NULLIF(v_item->>'keterangan', ''),
        NULLIF(v_item->>'no_surat', ''),
        NULLIF(v_item->>'no_nota', ''),
        NULLIF(v_item->>'tgl_nota', '')::date,
        NULLIF(v_item->>'tgl_jatuh_tempo', '')::date
      )
      RETURNING id INTO v_barang_masuk_id;

      v_nilai_masuk    := v_total_cost;
      v_new_stok_gudang := COALESCE(v_prod.stok_gudang, 0) + v_base_qty;

      IF (COALESCE(v_prod.stok, 0) + COALESCE(v_prod.stok_gudang, 0) + v_base_qty) > 0 THEN
        v_new_avco := (
          ((COALESCE(v_prod.stok, 0) + COALESCE(v_prod.stok_gudang, 0)) * COALESCE(v_prod.harga_pokok_avco, 0))
          + v_total_cost
        ) / (COALESCE(v_prod.stok, 0) + COALESCE(v_prod.stok_gudang, 0) + v_base_qty);
      ELSE
        v_new_avco := 0;
      END IF;

      v_new_nilai_persediaan := (COALESCE(v_prod.stok, 0) + v_new_stok_gudang) * v_new_avco;

    ELSE
      INSERT INTO barang_masuk (
        tgl_masuk, id_supplier, id_produk, harga_beli, jumlah, total,
        keterangan, no_surat, no_nota, tgl_nota, tgl_jatuh_tempo
      ) VALUES (
        (v_item->>'tgl_masuk')::date,
        (v_item->>'id_supplier')::integer,
        (v_item->>'id_produk')::integer,
        (v_item->>'harga_beli')::numeric,
        (v_item->>'jumlah')::numeric,
        (v_item->>'total')::numeric,
        NULLIF(v_item->>'keterangan', ''),
        NULLIF(v_item->>'no_surat', ''),
        NULLIF(v_item->>'no_nota', ''),
        NULLIF(v_item->>'tgl_nota', '')::date,
        NULLIF(v_item->>'tgl_jatuh_tempo', '')::date
      )
      RETURNING id INTO v_barang_masuk_id;

      v_total_stok     := COALESCE(v_prod.stok, 0) + COALESCE(v_prod.stok_gudang, 0);
      v_nilai_masuk    := (v_item->>'jumlah')::numeric * (v_item->>'harga_beli')::numeric;
      v_new_stok_gudang := COALESCE(v_prod.stok_gudang, 0) + (v_item->>'jumlah')::numeric;

      IF (v_total_stok + (v_item->>'jumlah')::numeric) > 0 THEN
        v_new_avco := (
          (v_total_stok * COALESCE(v_prod.harga_pokok_avco, 0))
          + v_nilai_masuk
        ) / (v_total_stok + (v_item->>'jumlah')::numeric);
      ELSE
        v_new_avco := 0;
      END IF;

      v_new_nilai_persediaan := (v_total_stok + (v_item->>'jumlah')::numeric) * v_new_avco;
    END IF;

    INSERT INTO riwayat_avco (
      id_produk, jenis_mutasi, id_referensi,
      qty_masuk, harga_satuan_transaksi,
      stok_sebelum, avco_sebelum,
      stok_sesudah, avco_sesudah, nilai_persediaan_sesudah
    ) VALUES (
      (v_item->>'id_produk')::integer,
      'pembelian',
      v_barang_masuk_id,
      COALESCE(v_base_qty, (v_item->>'jumlah')::numeric),
      CASE WHEN v_is_uom THEN v_per_piece_cost ELSE (v_item->>'harga_beli')::numeric END,
      COALESCE(v_prod.stok, 0) + COALESCE(v_prod.stok_gudang, 0),
      COALESCE(v_prod.harga_pokok_avco, 0),
      COALESCE(v_prod.stok, 0) + v_new_stok_gudang,
      v_new_avco,
      v_new_nilai_persediaan
    );

    UPDATE produk
    SET
      stok_gudang      = v_new_stok_gudang,
      harga_pokok_avco = v_new_avco,
      nilai_persediaan = v_new_nilai_persediaan,
      harga_modal      = CASE WHEN COALESCE(harga_modal, 0) = 0 THEN v_new_avco ELSE harga_modal END,
      hitung_stok      = true,
      updated_at       = now()
    WHERE id = (v_item->>'id_produk')::integer;

    INSERT INTO mutasi_stok (
      tanggal, id_produk, jenis, qty, qty_gudang, qty_display,
      avco_sebelum, avco_sesudah, no_dokumen, id_referensi, keterangan, id_supplier
    ) VALUES (
      ((v_item->>'tgl_masuk')::date)::timestamp AT TIME ZONE 'Asia/Jakarta',
      (v_item->>'id_produk')::integer,
      'PEMBELIAN',
      CASE WHEN v_is_uom THEN v_base_qty ELSE (v_item->>'jumlah')::numeric END,
      CASE WHEN v_is_uom THEN v_base_qty ELSE (v_item->>'jumlah')::numeric END,
      0,
      COALESCE(v_prod.harga_pokok_avco, 0), v_new_avco,
      COALESCE(NULLIF(btrim(v_item->>'no_surat'), ''), 'BM-' || v_barang_masuk_id),
      v_barang_masuk_id,
      concat_ws(' · ',
        (SELECT nama_supplier FROM supplier WHERE id = (v_item->>'id_supplier')::integer),
        CASE v_item->>'jenis_masuk' WHEN 'BARU' THEN '(BARU)' WHEN 'RESTOCK' THEN '(RESTOCK)' END,
        NULLIF(btrim(v_item->>'keterangan'), '')),
      (v_item->>'id_supplier')::integer
    );

    v_results := v_results || jsonb_build_object(
      'id',         v_barang_masuk_id,
      'id_produk',  (v_item->>'id_produk')::integer,
      'jumlah',     COALESCE(v_base_qty, (v_item->>'jumlah')::numeric),
      'harga_beli', CASE WHEN v_is_uom THEN v_per_piece_cost ELSE (v_item->>'harga_beli')::numeric END
    );
  END LOOP;

  RETURN jsonb_build_object(
    'success',  true,
    'inserted', to_jsonb(v_results)
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.process_barang_masuk(jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.process_barang_masuk(jsonb) TO authenticated;
GRANT EXECUTE ON FUNCTION public.process_barang_masuk(jsonb) TO service_role;
