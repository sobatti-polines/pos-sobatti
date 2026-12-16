


SET statement_timeout = 0;
SET lock_timeout = 0;
SET idle_in_transaction_session_timeout = 0;
SET client_encoding = 'UTF8';
SET standard_conforming_strings = on;
SELECT pg_catalog.set_config('search_path', '', false);
SET check_function_bodies = false;
SET xmloption = content;
SET client_min_messages = warning;
SET row_security = off;


CREATE SCHEMA IF NOT EXISTS "public";


ALTER SCHEMA "public" OWNER TO "pg_database_owner";


COMMENT ON SCHEMA "public" IS 'standard public schema';



CREATE OR REPLACE FUNCTION "public"."batalkan_sesi_stok_opname"("p_id_sesi" "uuid") RETURNS "jsonb"
    LANGUAGE "plpgsql" SECURITY DEFINER
    AS $$
DECLARE
  v_sesi RECORD;
BEGIN
  SELECT * INTO v_sesi FROM sesi_stok_opname WHERE id = p_id_sesi;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('error', 'Sesi opname tidak ditemukan');
  END IF;

  IF v_sesi.status != 'DRAFT' THEN
    RETURN jsonb_build_object('error', 'Hanya sesi DRAFT yang bisa dibatalkan');
  END IF;

  UPDATE sesi_stok_opname SET status = 'DIBATALKAN' WHERE id = p_id_sesi;
  DELETE FROM stok_opname WHERE id_sesi = p_id_sesi;

  RETURN jsonb_build_object('success', true);
END;
$$;


ALTER FUNCTION "public"."batalkan_sesi_stok_opname"("p_id_sesi" "uuid") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."bulk_adjust_product_prices"("p_id_merk" integer, "p_jenis_barang" "text" DEFAULT 'ALL'::"text", "p_direction" "text" DEFAULT 'NAIK'::"text", "p_percentage" numeric DEFAULT 0, "p_rounding" numeric DEFAULT 500, "p_update_retail" boolean DEFAULT false, "p_update_grosir" boolean DEFAULT false, "p_update_promo" boolean DEFAULT false, "p_update_big_retail" boolean DEFAULT false, "p_update_big_grosir" boolean DEFAULT false, "p_update_big_promo" boolean DEFAULT false, "p_apply" boolean DEFAULT false, "p_selected_product_ids" integer[] DEFAULT NULL::integer[]) RETURNS "jsonb"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
DECLARE
  v_role text;
  v_username text;
  v_jenis text := upper(coalesce(p_jenis_barang, 'ALL'));
  v_direction text := upper(coalesce(p_direction, 'NAIK'));
  v_multiplier numeric;
  v_count integer := 0;
  v_products jsonb := '[]'::jsonb;
  v_updated integer := 0;
BEGIN
  v_username := split_part(coalesce(auth.jwt() ->> 'email', ''), '@', 1);

  SELECT level INTO v_role
  FROM pengguna
  WHERE username = v_username
  LIMIT 1;

  IF v_role NOT IN ('OWNER', 'DEV') THEN
    RAISE EXCEPTION 'Hanya owner yang dapat mengubah harga massal';
  END IF;

  IF p_id_merk IS NULL OR p_id_merk <= 0 THEN
    RAISE EXCEPTION 'Merk wajib dipilih';
  END IF;

  IF v_jenis NOT IN ('ALL', 'MASTER', 'PAKET') THEN
    RAISE EXCEPTION 'Jenis barang tidak valid';
  END IF;

  IF v_direction NOT IN ('NAIK', 'TURUN') THEN
    RAISE EXCEPTION 'Arah perubahan harga tidak valid';
  END IF;

  IF p_percentage IS NULL OR p_percentage < 0 THEN
    RAISE EXCEPTION 'Persentase harus 0 atau lebih';
  END IF;

  IF p_rounding IS NULL OR p_rounding <= 0 THEN
    RAISE EXCEPTION 'Pembulatan harus lebih dari 0';
  END IF;

  IF NOT (
    p_update_retail OR p_update_grosir OR p_update_promo OR
    p_update_big_retail OR p_update_big_grosir OR p_update_big_promo
  ) THEN
    RAISE EXCEPTION 'Pilih minimal satu harga yang ingin diubah';
  END IF;

  IF p_apply AND coalesce(cardinality(p_selected_product_ids), 0) = 0 THEN
    RAISE EXCEPTION 'Pilih minimal 1 produk';
  END IF;

  v_multiplier := CASE
    WHEN v_direction = 'NAIK' THEN 1 + (p_percentage / 100)
    ELSE 1 - (p_percentage / 100)
  END;

  DROP TABLE IF EXISTS pg_temp.bulk_price_calc;

  CREATE TEMP TABLE bulk_price_calc ON COMMIT DROP AS
  SELECT
    p.id,
    p.nama_produk,
    p.sku,
    p.jual_satuan,
    p.harga_jual_satuan AS old_retail,
    p.harga_jual_grosir AS old_grosir,
    p.harga_jual_promo AS old_promo,
    p.harga_jual_besar_satuan AS old_big_retail,
    p.harga_jual_besar_grosir AS old_big_grosir,
    p.harga_jual_besar_promo AS old_big_promo,
    CASE
      WHEN p.harga_jual_satuan IS NULL THEN NULL
      WHEN p.harga_jual_satuan = 0 THEN 0
      ELSE ceil(greatest(p.harga_jual_satuan * v_multiplier, 0) / p_rounding) * p_rounding
    END AS new_retail,
    CASE
      WHEN p.harga_jual_grosir IS NULL THEN NULL
      WHEN p.harga_jual_grosir = 0 THEN 0
      ELSE ceil(greatest(p.harga_jual_grosir * v_multiplier, 0) / p_rounding) * p_rounding
    END AS new_grosir,
    CASE
      WHEN p.harga_jual_promo IS NULL THEN NULL
      WHEN p.harga_jual_promo = 0 THEN 0
      ELSE ceil(greatest(p.harga_jual_promo * v_multiplier, 0) / p_rounding) * p_rounding
    END AS new_promo,
    CASE
      WHEN p.harga_jual_besar_satuan IS NULL THEN NULL
      WHEN p.harga_jual_besar_satuan = 0 THEN 0
      ELSE ceil(greatest(p.harga_jual_besar_satuan * v_multiplier, 0) / p_rounding) * p_rounding
    END AS new_big_retail,
    CASE
      WHEN p.harga_jual_besar_grosir IS NULL THEN NULL
      WHEN p.harga_jual_besar_grosir = 0 THEN 0
      ELSE ceil(greatest(p.harga_jual_besar_grosir * v_multiplier, 0) / p_rounding) * p_rounding
    END AS new_big_grosir,
    CASE
      WHEN p.harga_jual_besar_promo IS NULL THEN NULL
      WHEN p.harga_jual_besar_promo = 0 THEN 0
      ELSE ceil(greatest(p.harga_jual_besar_promo * v_multiplier, 0) / p_rounding) * p_rounding
    END AS new_big_promo
  FROM produk p
  WHERE p.id_merk = p_id_merk
    AND (
      v_jenis = 'ALL'
      OR (v_jenis = 'MASTER' AND p.id_produk_master IS NULL)
      OR (v_jenis = 'PAKET' AND p.id_produk_master IS NOT NULL)
    );

  SELECT count(*) INTO v_count FROM bulk_price_calc;

  IF NOT p_apply THEN
    SELECT coalesce(
      jsonb_agg(
        jsonb_build_object(
          'id', id,
          'nama_produk', nama_produk,
          'sku', sku,
          'old_retail', old_retail,
          'new_retail', CASE WHEN p_update_retail THEN new_retail ELSE old_retail END,
          'old_grosir', old_grosir,
          'new_grosir', CASE WHEN p_update_grosir THEN new_grosir ELSE old_grosir END,
          'old_promo', old_promo,
          'new_promo', CASE WHEN p_update_promo THEN new_promo ELSE old_promo END,
          'old_big_retail', old_big_retail,
          'new_big_retail', CASE WHEN p_update_big_retail THEN new_big_retail ELSE old_big_retail END,
          'old_big_grosir', old_big_grosir,
          'new_big_grosir', CASE WHEN p_update_big_grosir THEN new_big_grosir ELSE old_big_grosir END,
          'old_big_promo', old_big_promo,
          'new_big_promo', CASE WHEN p_update_big_promo THEN new_big_promo ELSE old_big_promo END
        ) ORDER BY nama_produk, id
      ),
      '[]'::jsonb
    ) INTO v_products
    FROM bulk_price_calc;
  END IF;

  IF p_apply THEN
    UPDATE produk p
    SET
      harga_jual_satuan = CASE WHEN p_update_retail THEN c.new_retail ELSE p.harga_jual_satuan END,
      harga_jual_grosir = CASE WHEN p_update_grosir THEN c.new_grosir ELSE p.harga_jual_grosir END,
      harga_jual_promo = CASE WHEN p_update_promo THEN c.new_promo ELSE p.harga_jual_promo END,
      harga_jual_besar_satuan = CASE
        WHEN p_update_big_retail THEN c.new_big_retail
        WHEN p.jual_satuan IS NOT NULL AND (p_update_retail OR p_update_grosir OR p_update_promo) THEN c.old_big_retail
        ELSE p.harga_jual_besar_satuan
      END,
      harga_jual_besar_grosir = CASE
        WHEN p_update_big_grosir THEN c.new_big_grosir
        WHEN p.jual_satuan IS NOT NULL AND (p_update_retail OR p_update_grosir OR p_update_promo) THEN c.old_big_grosir
        ELSE p.harga_jual_besar_grosir
      END,
      harga_jual_besar_promo = CASE
        WHEN p_update_big_promo THEN c.new_big_promo
        WHEN p.jual_satuan IS NOT NULL AND (p_update_retail OR p_update_grosir OR p_update_promo) THEN c.old_big_promo
        ELSE p.harga_jual_besar_promo
      END,
      harga_jual_besar_manual = CASE
        WHEN p.jual_satuan IS NOT NULL AND (
          p_update_big_retail OR p_update_big_grosir OR p_update_big_promo OR
          p_update_retail OR p_update_grosir OR p_update_promo
        ) THEN true
        ELSE p.harga_jual_besar_manual
      END,
      updated_at = now()
    FROM bulk_price_calc c
    WHERE p.id = c.id
      AND p.id = ANY (p_selected_product_ids);

    GET DIAGNOSTICS v_updated = ROW_COUNT;
  END IF;

  RETURN jsonb_build_object(
    'affected_count', v_count,
    'updated_count', v_updated,
    'products', v_products
  );
END;
$$;


ALTER FUNCTION "public"."bulk_adjust_product_prices"("p_id_merk" integer, "p_jenis_barang" "text", "p_direction" "text", "p_percentage" numeric, "p_rounding" numeric, "p_update_retail" boolean, "p_update_grosir" boolean, "p_update_promo" boolean, "p_update_big_retail" boolean, "p_update_big_grosir" boolean, "p_update_big_promo" boolean, "p_apply" boolean, "p_selected_product_ids" integer[]) OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."cancel_barang_masuk"("p_id_barang_masuk" bigint, "p_id_pengguna" bigint, "p_alasan" "text" DEFAULT NULL::"text") RETURNS "jsonb"
    LANGUAGE "plpgsql" SECURITY DEFINER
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


ALTER FUNCTION "public"."cancel_barang_masuk"("p_id_barang_masuk" bigint, "p_id_pengguna" bigint, "p_alasan" "text") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."cek_overlap_event_promo"() RETURNS "trigger"
    LANGUAGE "plpgsql"
    AS $$
DECLARE
    v_tanggal_mulai date;
    v_tanggal_selesai date;
BEGIN
    SELECT tanggal_mulai, tanggal_selesai INTO v_tanggal_mulai, v_tanggal_selesai
    FROM event_promo WHERE id = NEW.id_event_promo;

    IF EXISTS (
        SELECT 1 FROM event_promo_produk epp
        JOIN event_promo ep ON ep.id = epp.id_event_promo
        WHERE epp.id_produk = NEW.id_produk
          AND epp.id_event_promo != NEW.id_event_promo
          AND ep.aktif = true
          AND (v_tanggal_mulai <= ep.tanggal_selesai AND v_tanggal_selesai >= ep.tanggal_mulai)
    ) THEN
        RAISE EXCEPTION 'Produk ini sudah terdaftar di event promo lain yang aktif pada tanggal yang sama';
    END IF;
    RETURN NEW;
END;
$$;


ALTER FUNCTION "public"."cek_overlap_event_promo"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."finalize_po_custom"("p_id_po" bigint, "p_id_pengguna" integer, "p_id_metode_bayar" integer) RETURNS "jsonb"
    LANGUAGE "plpgsql" SECURITY DEFINER
    AS $$
DECLARE
  v_po public.po_custom%ROWTYPE;
  v_produk RECORD;
  v_total_dibayar NUMERIC := 0;
  v_prefix TEXT;
  v_last BIGINT;
  v_seq INTEGER;
  v_no_transaksi BIGINT;
  v_tx_id INTEGER;
  v_qty NUMERIC;
  v_harga_jual NUMERIC;
  v_hpp_satuan NUMERIC;
  v_total_hpp NUMERIC;
  v_laba_kotor NUMERIC;
  v_stok_total_sebelum NUMERIC;
  v_stok_total_sesudah NUMERIC;
  v_new_stok NUMERIC;
  v_new_stok_gudang NUMERIC;
BEGIN
  IF p_id_po IS NULL OR p_id_po <= 0 THEN
    RAISE EXCEPTION 'PO custom tidak valid';
  END IF;

  IF p_id_pengguna IS NULL OR p_id_pengguna <= 0 THEN
    RAISE EXCEPTION 'Pengguna tidak valid';
  END IF;

  PERFORM 1
  FROM public.pengguna
  WHERE id = p_id_pengguna
    AND level IN ('ADMIN', 'OWNER');

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Anda tidak memiliki izin untuk finalisasi PO custom';
  END IF;

  IF p_id_metode_bayar IS NULL OR p_id_metode_bayar <= 0 THEN
    RAISE EXCEPTION 'Metode bayar transaksi wajib dipilih';
  END IF;

  PERFORM pg_advisory_xact_lock(987654321);

  SELECT *
  INTO v_po
  FROM public.po_custom
  WHERE id = p_id_po
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'PO custom tidak ditemukan';
  END IF;

  IF v_po.id_transaksi_keluar IS NOT NULL THEN
    RAISE EXCEPTION 'PO custom sudah pernah difinalisasi';
  END IF;

  IF v_po.status = 'BATAL' THEN
    RAISE EXCEPTION 'PO custom batal tidak bisa difinalisasi';
  END IF;

  IF v_po.id_produk IS NULL THEN
    RAISE EXCEPTION 'Produk inventaris wajib dipilih sebelum finalisasi';
  END IF;

  IF COALESCE(v_po.harga_total, 0) <= 0 THEN
    RAISE EXCEPTION 'Harga total PO wajib lebih dari 0';
  END IF;

  v_qty := COALESCE(v_po.qty, 0);
  IF v_qty <= 0 THEN
    RAISE EXCEPTION 'Qty PO wajib lebih dari 0';
  END IF;

  SELECT COALESCE(SUM(jumlah_bayar), 0)
  INTO v_total_dibayar
  FROM public.po_custom_pembayaran
  WHERE id_po = v_po.id;

  IF v_total_dibayar < v_po.harga_total THEN
    RAISE EXCEPTION 'PO custom harus lunas sebelum finalisasi. Sisa pembayaran: %',
      v_po.harga_total - v_total_dibayar;
  END IF;

  PERFORM 1 FROM public.metode_bayar WHERE id = p_id_metode_bayar;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Metode bayar tidak ditemukan';
  END IF;

  SELECT id, nama_produk, hitung_stok, stok, stok_gudang,
         harga_modal, harga_pokok_avco, nilai_persediaan
  INTO v_produk
  FROM public.produk
  WHERE id = v_po.id_produk
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Produk inventaris PO tidak ditemukan';
  END IF;

  IF COALESCE(v_produk.hitung_stok, TRUE) THEN
    IF v_qty > COALESCE(v_produk.stok, 0) + COALESCE(v_produk.stok_gudang, 0) THEN
      RAISE EXCEPTION 'Stok tidak mencukupi untuk produk "%" (tersedia %, diminta %)',
        v_produk.nama_produk,
        COALESCE(v_produk.stok, 0) + COALESCE(v_produk.stok_gudang, 0),
        v_qty;
    END IF;
  END IF;

  v_prefix := to_char(now() AT TIME ZONE 'Asia/Jakarta', 'YYYYMM');

  SELECT COALESCE(MAX(no_transaksi), 0)
  INTO v_last
  FROM public.transaksi_keluar
  WHERE no_transaksi::text LIKE v_prefix || '%';

  IF v_last = 0 THEN
    v_seq := 1;
  ELSE
    v_seq := (v_last % 10000)::INTEGER + 1;
  END IF;

  v_no_transaksi := (v_prefix || lpad(v_seq::TEXT, 4, '0'))::BIGINT;
  v_harga_jual := ROUND(v_po.harga_total / v_qty, 2);
  v_hpp_satuan := COALESCE(NULLIF(v_produk.harga_pokok_avco, 0), v_produk.harga_modal, 0);
  v_total_hpp := ROUND(v_hpp_satuan * v_qty, 2);
  v_laba_kotor := v_po.harga_total - v_total_hpp;

  INSERT INTO public.transaksi_keluar (
    no_transaksi,
    tgl_transaksi,
    id_kasir,
    id_pelanggan,
    id_metode_bayar,
    subtotal,
    diskon_persen,
    diskon_nominal,
    pajak_persen,
    pajak_nominal,
    total,
    bayar,
    kembali,
    dp,
    sisa,
    total_hpp,
    laba_kotor,
    status
  ) VALUES (
    v_no_transaksi,
    now(),
    p_id_pengguna,
    v_po.id_pelanggan,
    p_id_metode_bayar,
    v_po.harga_total,
    0,
    0,
    0,
    0,
    v_po.harga_total,
    v_po.harga_total,
    0,
    0,
    0,
    v_total_hpp,
    v_laba_kotor,
    'berhasil'
  )
  RETURNING id INTO v_tx_id;

  INSERT INTO public.detail_transaksi_keluar (
    id_transaksi,
    id_produk,
    type_harga_jual,
    harga_modal,
    harga_jual,
    diskon_item,
    qty,
    satuan_jual,
    qty_satuan,
    jual_ratio,
    jumlah,
    kas_masuk,
    profit,
    harga_pokok_satuan,
    total_harga_pokok
  ) VALUES (
    v_tx_id,
    v_po.id_produk,
    'SATUAN',
    COALESCE(v_produk.harga_modal, 0),
    v_harga_jual,
    0,
    v_qty,
    NULL,
    NULL,
    1,
    v_po.harga_total,
    v_po.harga_total,
    v_laba_kotor,
    v_hpp_satuan,
    v_total_hpp
  );

  IF COALESCE(v_produk.hitung_stok, TRUE) THEN
    v_stok_total_sebelum := COALESCE(v_produk.stok, 0) + COALESCE(v_produk.stok_gudang, 0);
    v_stok_total_sesudah := v_stok_total_sebelum - v_qty;
    v_new_stok := GREATEST(COALESCE(v_produk.stok, 0) - v_qty, 0);
    v_new_stok_gudang := COALESCE(v_produk.stok_gudang, 0)
      - (v_qty - (COALESCE(v_produk.stok, 0) - v_new_stok));

    INSERT INTO public.riwayat_avco (
      id_produk,
      jenis_mutasi,
      id_referensi,
      qty_keluar,
      harga_satuan_transaksi,
      stok_sebelum,
      avco_sebelum,
      stok_sesudah,
      avco_sesudah,
      nilai_persediaan_sesudah
    ) VALUES (
      v_po.id_produk,
      'penjualan',
      v_tx_id,
      v_qty,
      v_hpp_satuan,
      v_stok_total_sebelum,
      COALESCE(v_produk.harga_pokok_avco, 0),
      v_stok_total_sesudah,
      COALESCE(v_produk.harga_pokok_avco, 0),
      v_stok_total_sesudah * COALESCE(v_produk.harga_pokok_avco, 0)
    );

    UPDATE public.produk
    SET stok = v_new_stok,
        stok_gudang = v_new_stok_gudang,
        nilai_persediaan = v_stok_total_sesudah * COALESCE(harga_pokok_avco, 0)
    WHERE id = v_po.id_produk;
  END IF;

  UPDATE public.po_custom
  SET id_transaksi_keluar = v_tx_id,
      finalized_at = now(),
      finalized_by = p_id_pengguna,
      status = 'SELESAI'
  WHERE id = v_po.id;

  RETURN jsonb_build_object(
    'success', true,
    'id_transaksi_keluar', v_tx_id,
    'no_transaksi', v_no_transaksi,
    'total', v_po.harga_total
  );
END;
$$;


ALTER FUNCTION "public"."finalize_po_custom"("p_id_po" bigint, "p_id_pengguna" integer, "p_id_metode_bayar" integer) OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."fn_hitung_selisih_opname"() RETURNS "trigger"
    LANGUAGE "plpgsql"
    AS $$
BEGIN
    NEW.selisih := NEW.stok_fisik - NEW.stok_sistem;
    RETURN NEW;
END;
$$;


ALTER FUNCTION "public"."fn_hitung_selisih_opname"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."generate_no_transaksi"() RETURNS bigint
    LANGUAGE "plpgsql"
    AS $$
DECLARE
  v_prefix text;
  v_last   bigint;
  v_seq    int;
  v_result bigint;
BEGIN
  -- Acquire an advisory lock so only one call runs at a time
  PERFORM pg_advisory_xact_lock(12345678);

  v_prefix := to_char(now() AT TIME ZONE 'Asia/Jakarta', 'YYYYMM');

  SELECT COALESCE(MAX(no_transaksi), 0) INTO v_last
  FROM transaksi_keluar
  WHERE no_transaksi::text LIKE v_prefix || '%';

  IF v_last = 0 THEN
    v_seq := 1;
  ELSE
    v_seq := (v_last % 10000)::int + 1;
  END IF;

  v_result := (v_prefix || lpad(v_seq::text, 4, '0'))::bigint;
  RETURN v_result;
END;
$$;


ALTER FUNCTION "public"."generate_no_transaksi"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."get_dashboard_summary"("p_today" "date" DEFAULT CURRENT_DATE, "p_days" integer DEFAULT 14, "p_exclude_dev" boolean DEFAULT true) RETURNS "jsonb"
    LANGUAGE "plpgsql" STABLE SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
DECLARE
  v_today_start timestamp := (p_today::timestamp);
  v_today_end timestamp := (p_today::timestamp + interval '1 day' - interval '1 second');
  v_yesterday date := (p_today - 1);
  v_yesterday_start timestamp := (v_yesterday::timestamp);
  v_yesterday_end timestamp := (v_yesterday::timestamp + interval '1 day' - interval '1 second');
  v_today_rev numeric := 0;
  v_yesterday_rev numeric := 0;
  v_today_orders integer := 0;
  v_spark jsonb := '[]'::jsonb;
  v_recent_tx jsonb := '[]'::jsonb;
  v_activity jsonb := '[]'::jsonb;
BEGIN
  SELECT COALESCE(SUM(total), 0) INTO v_today_rev
  FROM public.transaksi_keluar
  WHERE status = 'berhasil'
    AND tgl_transaksi >= v_today_start
    AND tgl_transaksi <= v_today_end;

  SELECT COALESCE(SUM(total), 0) INTO v_yesterday_rev
  FROM public.transaksi_keluar
  WHERE status = 'berhasil'
    AND tgl_transaksi >= v_yesterday_start
    AND tgl_transaksi <= v_yesterday_end;

  SELECT COUNT(*) INTO v_today_orders
  FROM public.transaksi_keluar
  WHERE status = 'berhasil'
    AND tgl_transaksi >= v_today_start
    AND tgl_transaksi <= v_today_end;

  SELECT COALESCE(jsonb_agg(day_total ORDER BY day), '[]'::jsonb) INTO v_spark
  FROM (
    SELECT d.day::date AS day, COALESCE(SUM(t.total), 0) AS day_total
    FROM generate_series(
      (p_today - (p_days - 1))::timestamp,
      p_today::timestamp,
      interval '1 day'
    ) AS d(day)
    LEFT JOIN public.transaksi_keluar t
      ON t.status = 'berhasil'
     AND t.tgl_transaksi >= d.day
     AND t.tgl_transaksi < (d.day + interval '1 day')
    GROUP BY d.day
  ) s;

  SELECT COALESCE(jsonb_agg(row_to_json(r) ORDER BY r.tgl_transaksi DESC), '[]'::jsonb)
    INTO v_recent_tx
  FROM (
    SELECT
      t.no_transaksi,
      t.tgl_transaksi,
      t.total,
      t.bayar,
      pl.nama_pelanggan AS customer_name,
      COALESCE(dt.item_count, 0) AS item_count
    FROM public.transaksi_keluar t
    LEFT JOIN public.pelanggan pl ON pl.id = t.id_pelanggan
    LEFT JOIN (
      SELECT id_transaksi, SUM(qty) AS item_count
      FROM public.detail_transaksi_keluar
      GROUP BY id_transaksi
    ) dt ON dt.id_transaksi = t.id
    WHERE t.status = 'berhasil'
    ORDER BY t.tgl_transaksi DESC
    LIMIT 5
  ) r;

  SELECT COALESCE(jsonb_agg(row_to_json(a) ORDER BY a.created_at DESC), '[]'::jsonb)
    INTO v_activity
  FROM (
    SELECT
      l.id::text AS id,
      l.aksi,
      l.entitas,
      l.deskripsi,
      l.created_at,
      pg.nama AS pengguna_nama,
      pg.username AS pengguna_username
    FROM public.log_aktivitas l
    JOIN public.pengguna pg ON pg.id = l.id_pengguna
    WHERE (NOT p_exclude_dev OR pg.level <> 'DEV')
    ORDER BY l.created_at DESC
    LIMIT 10
  ) a;

  RETURN jsonb_build_object(
    'today_revenue', v_today_rev,
    'yesterday_revenue', v_yesterday_rev,
    'today_orders', v_today_orders,
    'sparkline', v_spark,
    'recent_transactions', v_recent_tx,
    'recent_activity', v_activity
  );
END;
$$;


ALTER FUNCTION "public"."get_dashboard_summary"("p_today" "date", "p_days" integer, "p_exclude_dev" boolean) OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."get_harga_efektif_produk"("p_id_produk" integer, "p_tanggal" "date" DEFAULT CURRENT_DATE) RETURNS TABLE("harga_jual_satuan" numeric, "harga_jual_grosir" numeric, "harga_jual_promo" numeric, "harga_jual_besar_satuan" numeric, "harga_jual_besar_grosir" numeric, "harga_jual_besar_promo" numeric, "id_event_promo" "uuid", "nama_event" character varying)
    LANGUAGE "plpgsql"
    AS $$
DECLARE
    v_tipe text;
    v_nilai numeric;
    v_id_event uuid;
    v_nama varchar;
    v_prod record;
BEGIN
    -- Ambil event aktif
    SELECT ep.id, ep.nama, ep.tipe_diskon, ep.nilai_diskon
    INTO v_id_event, v_nama, v_tipe, v_nilai
    FROM event_promo_produk epp
    JOIN event_promo ep ON ep.id = epp.id_event_promo
    WHERE epp.id_produk = p_id_produk
      AND ep.aktif = true
      AND p_tanggal BETWEEN ep.tanggal_mulai AND ep.tanggal_selesai
    LIMIT 1;

    -- Ambil harga asli produk
    SELECT p.harga_jual_satuan, p.harga_jual_grosir, p.harga_jual_promo,
           p.harga_jual_besar_satuan, p.harga_jual_besar_grosir, p.harga_jual_besar_promo
    INTO v_prod
    FROM produk p
    WHERE p.id = p_id_produk;

    IF FOUND AND v_id_event IS NOT NULL THEN
        IF v_tipe = 'persen' THEN
            harga_jual_satuan := GREATEST(v_prod.harga_jual_satuan * (1 - v_nilai/100), 0);
            harga_jual_grosir := GREATEST(v_prod.harga_jual_grosir * (1 - v_nilai/100), 0);
            harga_jual_promo := GREATEST(v_prod.harga_jual_promo * (1 - v_nilai/100), 0);
            harga_jual_besar_satuan := GREATEST(v_prod.harga_jual_besar_satuan * (1 - v_nilai/100), 0);
            harga_jual_besar_grosir := GREATEST(v_prod.harga_jual_besar_grosir * (1 - v_nilai/100), 0);
            harga_jual_besar_promo := GREATEST(v_prod.harga_jual_besar_promo * (1 - v_nilai/100), 0);
        ELSE
            harga_jual_satuan := GREATEST(v_prod.harga_jual_satuan - v_nilai, 0);
            harga_jual_grosir := GREATEST(v_prod.harga_jual_grosir - v_nilai, 0);
            harga_jual_promo := GREATEST(v_prod.harga_jual_promo - v_nilai, 0);
            harga_jual_besar_satuan := GREATEST(v_prod.harga_jual_besar_satuan - v_nilai, 0);
            harga_jual_besar_grosir := GREATEST(v_prod.harga_jual_besar_grosir - v_nilai, 0);
            harga_jual_besar_promo := GREATEST(v_prod.harga_jual_besar_promo - v_nilai, 0);
        END IF;
        id_event_promo := v_id_event;
        nama_event := v_nama;
    ELSE
        harga_jual_satuan := v_prod.harga_jual_satuan;
        harga_jual_grosir := v_prod.harga_jual_grosir;
        harga_jual_promo := v_prod.harga_jual_promo;
        harga_jual_besar_satuan := v_prod.harga_jual_besar_satuan;
        harga_jual_besar_grosir := v_prod.harga_jual_besar_grosir;
        harga_jual_besar_promo := v_prod.harga_jual_besar_promo;
        id_event_promo := NULL;
        nama_event := NULL;
    END IF;
    RETURN NEXT;
END;
$$;


ALTER FUNCTION "public"."get_harga_efektif_produk"("p_id_produk" integer, "p_tanggal" "date") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."get_inventory_value_at_date"("p_date" "date") RETURNS numeric
    LANGUAGE "plpgsql"
    AS $$
DECLARE
  v_total NUMERIC;
BEGIN
  -- Ambil nilai persediaan terakhir untuk setiap produk pada atau sebelum tanggal tersebut
  SELECT SUM(nilai_persediaan_sesudah) INTO v_total
  FROM (
    SELECT DISTINCT ON (id_produk) nilai_persediaan_sesudah
    FROM riwayat_avco
    WHERE tanggal <= (p_date + interval '1 day') -- Mengcover seluruh hari pada p_date
    ORDER BY id_produk, tanggal DESC
  ) AS latest_values;
  
  RETURN COALESCE(v_total, 0);
END;
$$;


ALTER FUNCTION "public"."get_inventory_value_at_date"("p_date" "date") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."get_low_stock_preview"("p_limit" integer DEFAULT 50) RETURNS TABLE("id" integer, "nama_produk" character varying, "stok" numeric, "stok_gudang" numeric, "stok_minimum" integer, "stok_minimum_gudang" numeric, "display_low" boolean, "gudang_low" boolean, "satuan_nama" character varying)
    LANGUAGE "sql" STABLE SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
  SELECT
    p.id,
    p.nama_produk,
    COALESCE(p.stok, 0) AS stok,
    COALESCE(p.stok_gudang, 0) AS stok_gudang,
    p.stok_minimum,
    p.stok_minimum_gudang,
    (p.stok > 0 AND p.stok_minimum IS NOT NULL AND p.stok <= p.stok_minimum) AS display_low,
    (p.stok_minimum_gudang IS NOT NULL AND COALESCE(p.stok_gudang, 0) <= p.stok_minimum_gudang) AS gudang_low,
    s.nama AS satuan_nama
  FROM public.produk p
  LEFT JOIN public.satuan s ON s.id = p.id_satuan
  WHERE p.hitung_stok = true
    AND (
      (p.stok > 0 AND p.stok_minimum IS NOT NULL AND p.stok <= p.stok_minimum)
      OR (p.stok_minimum_gudang IS NOT NULL AND COALESCE(p.stok_gudang, 0) <= p.stok_minimum_gudang)
    )
  ORDER BY LEAST(
    CASE WHEN (p.stok > 0 AND p.stok_minimum IS NOT NULL AND p.stok <= p.stok_minimum)
      THEN COALESCE(p.stok, 999999999) ELSE 999999999 END,
    CASE WHEN (p.stok_minimum_gudang IS NOT NULL AND COALESCE(p.stok_gudang, 0) <= p.stok_minimum_gudang)
      THEN COALESCE(p.stok_gudang, 999999999) ELSE 999999999 END
  ) ASC
  LIMIT GREATEST(p_limit, 1);
$$;


ALTER FUNCTION "public"."get_low_stock_preview"("p_limit" integer) OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."get_stockin_stats"() RETURNS TABLE("id_produk" integer, "cnt" bigint, "last_date" "date")
    LANGUAGE "sql" STABLE SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
  SELECT id_produk, COUNT(*) AS cnt, MAX(tgl_masuk) AS last_date
  FROM public.barang_masuk
  WHERE id_produk IS NOT NULL
  GROUP BY id_produk;
$$;


ALTER FUNCTION "public"."get_stockin_stats"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."guard_produk_paket"() RETURNS "trigger"
    LANGUAGE "plpgsql"
    AS $$
BEGIN
  IF NEW.id_produk_master IS NOT NULL THEN
    IF NEW.id_produk_master = NEW.id THEN
      RAISE EXCEPTION 'Produk tidak boleh menjadi master dirinya sendiri';
    END IF;

    IF EXISTS (SELECT 1 FROM produk WHERE id = NEW.id_produk_master AND id_produk_master IS NOT NULL) THEN
      RAISE EXCEPTION 'Master tidak boleh berupa produk paket';
    END IF;

    IF NEW.qty_per_unit IS NULL OR NEW.qty_per_unit <= 0 THEN
      RAISE EXCEPTION 'qty_per_unit wajib diisi dan lebih dari 0 untuk produk paket';
    END IF;

    IF NEW.jenis_isi_paket IS NULL THEN
      RAISE EXCEPTION 'Jenis isi paket wajib dipilih (FIXED_RATIO atau ACTUAL_WEIGHT)';
    END IF;

    -- Removed the exception for hitung_stok = true
  ELSE
    IF NEW.qty_per_unit IS NOT NULL THEN
      RAISE EXCEPTION 'qty_per_unit hanya boleh diisi untuk produk paket';
    END IF;
    IF NEW.jenis_isi_paket IS NOT NULL THEN
      RAISE EXCEPTION 'jenis_isi_paket hanya boleh diisi untuk produk paket';
    END IF;
    IF NEW.isi_satuan IS NOT NULL THEN
      RAISE EXCEPTION 'isi_satuan hanya boleh diisi untuk produk paket';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;


ALTER FUNCTION "public"."guard_produk_paket"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."increment_point"("row_id" integer, "points" integer) RETURNS "void"
    LANGUAGE "plpgsql" SECURITY DEFINER
    AS $$
BEGIN
  UPDATE pelanggan
  SET point = COALESCE(point, 0) + points
  WHERE id = row_id;
END;
$$;


ALTER FUNCTION "public"."increment_point"("row_id" integer, "points" integer) OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."process_attendance_checkin"("p_token" "text", "p_id_pengguna" integer, "p_device_info" "text" DEFAULT NULL::"text", "p_tolerance_minutes" integer DEFAULT 10, "p_fallback_start" time without time zone DEFAULT '09:00:00'::time without time zone) RETURNS "jsonb"
    LANGUAGE "plpgsql"
    SET "search_path" TO ''
    AS $$
DECLARE
  v_qr public.qr_session%ROWTYPE;
  v_existing public.absensi%ROWTYPE;
  v_now timestamptz := clock_timestamp();
  v_today date := timezone('Asia/Jakarta', v_now)::date;
  v_now_wib timestamp := timezone('Asia/Jakarta', v_now);
  v_opening_minutes integer;
  v_now_minutes integer;
  v_status varchar(20) := 'HADIR';
  v_telat integer := 0;
BEGIN
  IF COALESCE(btrim(p_token), '') = '' THEN
    RETURN jsonb_build_object('success', false, 'code', 'INVALID_TOKEN', 'error', 'Kode QR tidak valid atau sudah digunakan');
  END IF;

  SELECT * INTO v_qr
  FROM public.qr_session
  WHERE token = p_token
  FOR UPDATE;

  IF NOT FOUND OR NOT COALESCE(v_qr.is_active, false) THEN
    RETURN jsonb_build_object('success', false, 'code', 'INVALID_TOKEN', 'error', 'Kode QR tidak valid atau sudah digunakan');
  END IF;

  IF v_qr.expired_at <= v_now THEN
    UPDATE public.qr_session SET is_active = false WHERE id = v_qr.id;
    RETURN jsonb_build_object('success', false, 'code', 'TOKEN_EXPIRED', 'error', 'Kode QR sudah kedaluwarsa');
  END IF;

  SELECT * INTO v_existing
  FROM public.absensi
  WHERE id_pengguna = p_id_pengguna AND tanggal = v_today
  FOR UPDATE;

  IF FOUND THEN
    IF v_existing.sumber = 'MANUAL' THEN
      RETURN jsonb_build_object(
        'success', false,
        'code', 'MANUAL_ATTENDANCE_LOCKED',
        'error', 'Absensi hari ini telah dicatat manual oleh owner. Hubungi owner untuk koreksi.'
      );
    END IF;
    RETURN jsonb_build_object('success', false, 'code', 'ALREADY_CHECKED_IN', 'error', 'Anda sudah melakukan check-in hari ini');
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM public.jadwal_karyawan jk
    JOIN public.jadwal_mingguan jm ON jm.id = jk.id_jadwal_mingguan
    WHERE jk.id_pengguna = p_id_pengguna
      AND jk.tanggal = v_today
      AND jk.tipe_jadwal IN ('PAGI', 'SORE', 'FULL')
      AND jm.status = 'TERBIT'
  ) THEN
    RETURN jsonb_build_object(
      'success', false,
      'code', 'NO_WORK_SCHEDULE',
      'error', 'Anda tidak memiliki jadwal kerja terbit hari ini'
    );
  END IF;

  v_opening_minutes := extract(hour FROM timezone('Asia/Jakarta', v_qr.created_at))::integer * 60
    + extract(minute FROM timezone('Asia/Jakarta', v_qr.created_at))::integer;
  v_now_minutes := extract(hour FROM v_now_wib)::integer * 60
    + extract(minute FROM v_now_wib)::integer;

  IF v_now_minutes > v_opening_minutes + GREATEST(COALESCE(p_tolerance_minutes, 10), 0) THEN
    v_status := 'TELAT';
    v_telat := GREATEST(v_now_minutes - v_opening_minutes, 0);
  END IF;

  BEGIN
    INSERT INTO public.absensi (
      id_pengguna, tanggal, jam_masuk, status, telat_menit,
      device_info, sumber, dicatat_oleh, catatan_manual, updated_at
    ) VALUES (
      p_id_pengguna, v_today, v_now_wib, v_status, v_telat,
      NULLIF(left(COALESCE(p_device_info, ''), 500), ''), 'QR', NULL, NULL, v_now
    );
  EXCEPTION WHEN unique_violation THEN
    SELECT * INTO v_existing
    FROM public.absensi
    WHERE id_pengguna = p_id_pengguna AND tanggal = v_today;

    IF v_existing.sumber = 'MANUAL' THEN
      RETURN jsonb_build_object(
        'success', false,
        'code', 'MANUAL_ATTENDANCE_LOCKED',
        'error', 'Absensi hari ini telah dicatat manual oleh owner. Hubungi owner untuk koreksi.'
      );
    END IF;
    RETURN jsonb_build_object('success', false, 'code', 'ALREADY_CHECKED_IN', 'error', 'Anda sudah melakukan check-in hari ini');
  END;

  UPDATE public.qr_session SET is_active = false WHERE id = v_qr.id;

  RETURN jsonb_build_object(
    'success', true,
    'message', 'Check-in berhasil',
    'status', v_status,
    'telat_menit', v_telat
  );
END;
$$;


ALTER FUNCTION "public"."process_attendance_checkin"("p_token" "text", "p_id_pengguna" integer, "p_device_info" "text", "p_tolerance_minutes" integer, "p_fallback_start" time without time zone) OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."process_barang_masuk"("p_items" "jsonb") RETURNS "jsonb"
    LANGUAGE "plpgsql" SECURITY DEFINER
    AS $$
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
  v_has_cost         BOOLEAN;
  v_jenis_masuk      TEXT;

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

    -- Guard hitung_stok: tolak produk non-tracked (jasa/paket master)
    IF NOT COALESCE(v_prod.hitung_stok, true) THEN
      RAISE EXCEPTION 'Produk dengan ID % tidak terhitung stoknya — barang masuk ditolak', (v_item->>'id_produk')::integer;
    END IF;

    -- Jenis masuk: belum pernah ada catatan untuk produk ini → BARU.
    -- Baris DIVOID tetap dihitung riwayat (label bersifat permanen).
    -- advisory lock di atas memastikan batch yang sama tidak balapan.
    IF EXISTS (
      SELECT 1 FROM barang_masuk
      WHERE id_produk = (v_item->>'id_produk')::integer
    ) THEN
      v_jenis_masuk := 'RESTOCK';
    ELSE
      v_jenis_masuk := 'BARU';
    END IF;

    IF v_is_uom THEN
      v_supplied_qty     := (v_item->>'supplied_qty')::numeric;
      v_supplied_unit    := v_item->>'supplied_unit';
      v_conversion_ratio := v_prod.conversion_ratio;
      v_total_cost       := COALESCE((v_item->>'total_cost')::numeric, 0);

      v_base_qty := v_supplied_qty * v_conversion_ratio;

      v_has_cost := v_total_cost > 0;

      IF v_base_qty > 0 AND v_has_cost THEN
        v_per_piece_cost := v_total_cost / v_base_qty;
      ELSE
        v_per_piece_cost := 0;
      END IF;

      INSERT INTO barang_masuk (
        tgl_masuk, id_supplier, id_produk,
        harga_beli, jumlah, total,
        supplied_unit, supplied_qty, applied_conversion_ratio,
        base_qty_added, total_cost, base_cost_per_piece,
        keterangan, no_surat, jenis_masuk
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
        v_jenis_masuk
      )
      RETURNING id INTO v_barang_masuk_id;

      v_new_stok_gudang := COALESCE(v_prod.stok_gudang, 0) + v_base_qty;

      IF v_has_cost THEN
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
        -- Tanpa harga: pertahankan AVCO & nilai persediaan yang lama
        v_new_avco := COALESCE(v_prod.harga_pokok_avco, 0);
        v_new_nilai_persediaan := COALESCE(v_prod.nilai_persediaan, 0);
      END IF;

    ELSE
      -- Legacy branch
      v_total_cost := COALESCE((v_item->>'harga_beli')::numeric, 0) * COALESCE((v_item->>'jumlah')::numeric, 0);
      v_has_cost := v_total_cost > 0;

      INSERT INTO barang_masuk (
        tgl_masuk, id_supplier, id_produk, harga_beli, jumlah, total, keterangan, jenis_masuk
      ) VALUES (
        (v_item->>'tgl_masuk')::date,
        (v_item->>'id_supplier')::integer,
        (v_item->>'id_produk')::integer,
        CASE WHEN v_has_cost THEN (v_item->>'harga_beli')::numeric ELSE 0 END,
        (v_item->>'jumlah')::numeric,
        v_total_cost,
        NULLIF(v_item->>'keterangan', ''),
        v_jenis_masuk
      )
      RETURNING id INTO v_barang_masuk_id;

      v_total_stok     := COALESCE(v_prod.stok, 0) + COALESCE(v_prod.stok_gudang, 0);
      v_new_stok_gudang := COALESCE(v_prod.stok_gudang, 0) + (v_item->>'jumlah')::numeric;

      IF v_has_cost THEN
        v_nilai_masuk := (v_item->>'jumlah')::numeric * (v_item->>'harga_beli')::numeric;

        IF (v_total_stok + (v_item->>'jumlah')::numeric) > 0 THEN
          v_new_avco := (
            (v_total_stok * COALESCE(v_prod.harga_pokok_avco, 0))
            + v_nilai_masuk
          ) / (v_total_stok + (v_item->>'jumlah')::numeric);
        ELSE
          v_new_avco := 0;
        END IF;
        v_new_nilai_persediaan := (v_total_stok + (v_item->>'jumlah')::numeric) * v_new_avco;
      ELSE
        v_new_avco := COALESCE(v_prod.harga_pokok_avco, 0);
        v_new_nilai_persediaan := COALESCE(v_prod.nilai_persediaan, 0);
      END IF;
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
      harga_pokok_avco = CASE WHEN v_has_cost THEN v_new_avco ELSE COALESCE(harga_pokok_avco, 0) END,
      nilai_persediaan = CASE WHEN v_has_cost THEN v_new_nilai_persediaan ELSE COALESCE(nilai_persediaan, 0) END,
      harga_modal      = CASE WHEN v_has_cost AND COALESCE(harga_modal, 0) = 0 THEN v_new_avco ELSE harga_modal END,
      updated_at       = now()
    WHERE id = (v_item->>'id_produk')::integer;

    -- Tandai harga_ditentukan di barang_masuk
    UPDATE barang_masuk
    SET harga_ditentukan = v_has_cost
    WHERE id = v_barang_masuk_id;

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
$$;


ALTER FUNCTION "public"."process_barang_masuk"("p_items" "jsonb") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."process_checkout"("p_items" "jsonb", "p_id_kasir" integer, "p_id_pelanggan" integer DEFAULT NULL::integer, "p_id_metode_bayar" integer DEFAULT NULL::integer, "p_diskon_persen" numeric DEFAULT 0, "p_bayar" numeric DEFAULT 0, "p_pajak_persen" numeric DEFAULT 0, "p_is_dp" boolean DEFAULT false) RETURNS "jsonb"
    LANGUAGE "plpgsql" SECURITY DEFINER
    AS $$
DECLARE
  v_prefix text;
  v_last bigint;
  v_seq int;
  v_no_transaksi bigint;
  v_subtotal numeric := 0;
  v_diskon_nominal numeric := 0;
  v_pajak_nominal numeric := 0;
  v_total numeric := 0;
  v_item jsonb;
  v_prod record;
  v_qty numeric;
  v_qty_satuan numeric;
  v_harga_jual numeric;
  v_type_harga text;
  v_diskon_item numeric;
  v_id_transaksi integer;
  v_satuan_jual text;
  v_jual_ratio_snapshot numeric;
  v_sisa numeric := 0;
  v_total_hpp numeric := 0;
  v_hpp_item numeric := 0;
  v_profit numeric := 0;
  v_harga_efektif record;
  v_harga_jual_custom numeric;
  v_update_price numeric;
BEGIN
  -- Acq lock to avoid duplicate no_transaksi
  PERFORM pg_advisory_xact_lock(987654321);

  v_prefix := to_char(now() AT TIME ZONE 'Asia/Jakarta', 'YYYYMM');

  SELECT COALESCE(MAX(no_transaksi), 0) INTO v_last
  FROM transaksi_keluar
  WHERE no_transaksi::text LIKE v_prefix || '%';

  IF v_last = 0 THEN
    v_seq := 1;
  ELSE
    v_seq := (v_last % 10000)::int + 1;
  END IF;

  v_no_transaksi := (v_prefix || lpad(v_seq::text, 4, '0'))::bigint;

  -- === PASS 1: Validasi stok & hitung subtotal ===
  FOR v_item IN SELECT * FROM jsonb_array_elements(p_items)
  LOOP
    SELECT id, nama_produk, harga_modal,
           harga_jual_satuan, harga_jual_grosir, harga_jual_promo,
           harga_jual_besar_satuan, harga_jual_besar_grosir, harga_jual_besar_promo,
           hitung_stok, stok, stok_gudang, harga_pokok_avco, nilai_persediaan,
           jual_satuan, conversion_ratio
    INTO v_prod
    FROM produk
    WHERE id = (v_item->>'id_produk')::integer;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'Produk dengan ID % tidak ditemukan', (v_item->>'id_produk')::integer;
    END IF;

    SELECT * INTO v_harga_efektif FROM get_harga_efektif_produk(v_prod.id, current_date);

    v_type_harga        := upper(COALESCE(v_item->>'type_harga_jual', 'SATUAN'));
    v_diskon_item       := COALESCE((v_item->>'diskon_item')::numeric, 0);
    v_satuan_jual       := NULLIF(TRIM(COALESCE(v_item->>'satuan_jual', '')), '');
    v_harga_jual_custom := (v_item->>'harga_jual_custom')::numeric;

    v_qty_satuan := (v_item->>'qty_satuan')::numeric;

    IF v_qty_satuan IS NULL OR v_qty_satuan <= 0 THEN
      v_qty_satuan := (v_item->>'qty')::numeric;
    END IF;

    IF v_qty_satuan <= 0 THEN
      RAISE EXCEPTION 'Qty tidak valid untuk produk "%"', v_prod.nama_produk;
    END IF;

    IF v_satuan_jual IS NOT NULL AND v_prod.jual_satuan IS NOT NULL
       AND UPPER(v_satuan_jual) = UPPER(v_prod.jual_satuan)
    THEN
      v_jual_ratio_snapshot := COALESCE(v_prod.conversion_ratio, 1);
      v_qty := v_qty_satuan * v_jual_ratio_snapshot;
    ELSE
      v_jual_ratio_snapshot := 1;
      v_qty_satuan := v_qty;
      v_qty := (v_item->>'qty')::numeric;
      IF v_qty IS NULL OR v_qty <= 0 THEN
        v_qty := v_qty_satuan;
      END IF;
      v_qty_satuan := v_qty;
      v_satuan_jual := NULL;
    END IF;

    IF v_qty <= 0 THEN
      RAISE EXCEPTION 'Qty tidak valid untuk produk "%"', v_prod.nama_produk;
    END IF;

    IF v_prod.hitung_stok THEN
      IF v_qty > COALESCE(v_prod.stok, 0) + COALESCE(v_prod.stok_gudang, 0) THEN
        RAISE EXCEPTION 'Stok tidak mencukupi untuk produk "%" (tersedia %, diminta %)',
          v_prod.nama_produk,
          COALESCE(v_prod.stok, 0) + COALESCE(v_prod.stok_gudang, 0),
          v_qty;
      END IF;
    END IF;

    IF v_satuan_jual IS NOT NULL AND UPPER(v_satuan_jual) = UPPER(v_prod.jual_satuan) THEN
      v_harga_jual := COALESCE(v_harga_efektif.harga_jual_besar_satuan, 0);
      IF v_type_harga = 'GROSIR' AND v_harga_efektif.harga_jual_besar_grosir IS NOT NULL THEN
        v_harga_jual := v_harga_efektif.harga_jual_besar_grosir;
      END IF;
      IF v_type_harga = 'PROMO' AND v_harga_efektif.harga_jual_besar_promo IS NOT NULL THEN
        v_harga_jual := v_harga_efektif.harga_jual_besar_promo;
      END IF;
    ELSE
      v_harga_jual := v_harga_efektif.harga_jual_satuan;
      IF v_type_harga = 'GROSIR' THEN v_harga_jual := v_harga_efektif.harga_jual_grosir; END IF;
      IF v_type_harga = 'PROMO' AND v_harga_efektif.harga_jual_promo IS NOT NULL THEN
        v_harga_jual := v_harga_efektif.harga_jual_promo;
      END IF;
    END IF;

    -- === KUSTOMISASI HARGA UNTUK PRODUK DENGAN HARGA 0 ===
    IF COALESCE(v_harga_jual, 0) = 0 AND v_harga_jual_custom IS NOT NULL AND v_harga_jual_custom >= 0 THEN
      v_harga_jual := v_harga_jual_custom;

      -- Hitung mundur harga per unit kecil
      v_update_price := v_harga_jual_custom;
      IF v_satuan_jual IS NOT NULL AND UPPER(v_satuan_jual) = UPPER(v_prod.jual_satuan) THEN
         v_update_price := ROUND(v_harga_jual_custom / COALESCE(v_prod.conversion_ratio, 1));
      END IF;

      -- Simpan harga ini secara permanen ke produk!
      IF v_type_harga = 'GROSIR' THEN
         UPDATE produk SET harga_jual_grosir = v_update_price WHERE id = v_prod.id;
      ELSIF v_type_harga = 'PROMO' THEN
         UPDATE produk SET harga_jual_promo = v_update_price WHERE id = v_prod.id;
      ELSE
         UPDATE produk SET harga_jual_satuan = v_update_price WHERE id = v_prod.id;
      END IF;
    END IF;

    v_subtotal := v_subtotal + ((v_harga_jual - v_diskon_item) * v_qty_satuan);
    v_hpp_item := COALESCE(NULLIF(v_prod.harga_pokok_avco, 0), v_prod.harga_modal, 0);
    v_total_hpp := v_total_hpp + (v_hpp_item * v_qty);
  END LOOP;

  v_diskon_nominal := ROUND((v_subtotal * COALESCE(p_diskon_persen, 0)) / 100);
  v_total := v_subtotal - v_diskon_nominal;
  v_pajak_nominal := ROUND((v_total * COALESCE(p_pajak_persen, 0)) / 100);
  v_total := v_total + v_pajak_nominal;

  IF NOT p_is_dp AND p_bayar < v_total THEN
    RAISE EXCEPTION 'Jumlah bayar kurang. Total: %, Bayar: %', v_total, p_bayar;
  END IF;

  v_sisa := p_bayar - v_total;
  IF p_is_dp THEN
    v_sisa := v_total - p_bayar; 
  END IF;

  INSERT INTO transaksi_keluar (
    no_transaksi,
    tgl_transaksi,
    id_kasir,
    id_pelanggan,
    id_metode_bayar,
    subtotal,
    diskon_persen,
    diskon_nominal,
    pajak_persen,
    pajak_nominal,
    total,
    bayar,
    kembali,
    dp,
    sisa,
    total_hpp,
    laba_kotor
  ) VALUES (
    v_no_transaksi,
    now() AT TIME ZONE 'Asia/Jakarta',
    p_id_kasir,
    p_id_pelanggan,
    p_id_metode_bayar,
    v_subtotal,
    COALESCE(p_diskon_persen, 0),
    v_diskon_nominal,
    COALESCE(p_pajak_persen, 0),
    v_pajak_nominal,
    v_total,
    p_bayar,
    CASE WHEN NOT p_is_dp THEN v_sisa ELSE 0 END,
    CASE WHEN p_is_dp THEN p_bayar ELSE 0 END,
    CASE WHEN p_is_dp THEN v_sisa ELSE 0 END,
    v_total_hpp,
    (v_total - v_pajak_nominal - v_total_hpp)
  ) RETURNING id INTO v_id_transaksi;

  -- === PASS 2: Deduct stock, insert detail & AVCO history ===
  FOR v_item IN SELECT * FROM jsonb_array_elements(p_items)
  LOOP
    SELECT id, harga_modal,
           harga_jual_satuan, harga_jual_grosir, harga_jual_promo,
           harga_jual_besar_satuan, harga_jual_besar_grosir, harga_jual_besar_promo,
           hitung_stok, stok, stok_gudang, harga_pokok_avco, nilai_persediaan,
           jual_satuan, conversion_ratio
    INTO v_prod
    FROM produk
    WHERE id = (v_item->>'id_produk')::integer;
    
    SELECT * INTO v_harga_efektif FROM get_harga_efektif_produk(v_prod.id, current_date);

    v_type_harga  := upper(COALESCE(v_item->>'type_harga_jual', 'SATUAN'));
    v_diskon_item := COALESCE((v_item->>'diskon_item')::numeric, 0);
    v_satuan_jual := NULLIF(TRIM(COALESCE(v_item->>'satuan_jual', '')), '');
    v_harga_jual_custom := (v_item->>'harga_jual_custom')::numeric;

    IF v_satuan_jual IS NOT NULL AND v_prod.jual_satuan IS NOT NULL
       AND UPPER(v_satuan_jual) = UPPER(v_prod.jual_satuan)
    THEN
      v_jual_ratio_snapshot := COALESCE(v_prod.conversion_ratio, 1);
      v_qty_satuan := (v_item->>'qty_satuan')::numeric;
      IF v_qty_satuan IS NULL OR v_qty_satuan <= 0 THEN v_qty_satuan := (v_item->>'qty')::numeric; END IF;
      v_qty := v_qty_satuan * v_jual_ratio_snapshot;

      v_harga_jual := COALESCE(v_harga_efektif.harga_jual_besar_satuan, 0);
      IF v_type_harga = 'GROSIR' AND v_harga_efektif.harga_jual_besar_grosir IS NOT NULL THEN
        v_harga_jual := v_harga_efektif.harga_jual_besar_grosir;
      END IF;
      IF v_type_harga = 'PROMO' AND v_harga_efektif.harga_jual_besar_promo IS NOT NULL THEN
        v_harga_jual := v_harga_efektif.harga_jual_besar_promo;
      END IF;
    ELSE
      v_jual_ratio_snapshot := 1;
      v_qty := (v_item->>'qty')::numeric;
      IF v_qty IS NULL OR v_qty <= 0 THEN v_qty := (v_item->>'qty_satuan')::numeric; END IF;
      v_qty_satuan := v_qty;
      v_satuan_jual := NULL;

      v_harga_jual := v_harga_efektif.harga_jual_satuan;
      IF v_type_harga = 'GROSIR' THEN v_harga_jual := v_harga_efektif.harga_jual_grosir; END IF;
      IF v_type_harga = 'PROMO' AND v_harga_efektif.harga_jual_promo IS NOT NULL THEN
        v_harga_jual := v_harga_efektif.harga_jual_promo;
      END IF;
    END IF;

    -- Apply custom price if original was 0
    IF COALESCE(v_harga_jual, 0) = 0 AND v_harga_jual_custom IS NOT NULL AND v_harga_jual_custom >= 0 THEN
      v_harga_jual := v_harga_jual_custom;
    END IF;

    v_hpp_item := COALESCE(NULLIF(v_prod.harga_pokok_avco, 0), v_prod.harga_modal, 0);
    v_profit := ((v_harga_jual - v_diskon_item) * v_qty_satuan) - (v_hpp_item * v_qty);

    INSERT INTO detail_transaksi_keluar (
      id_transaksi,
      id_produk,
      type_harga_jual,
      harga_modal,
      harga_jual,
      diskon_item,
      qty,
      jumlah,
      kas_masuk,
      profit,
      harga_pokok_satuan,
      total_harga_pokok,
      satuan_jual,
      qty_satuan,
      jual_ratio
    ) VALUES (
      v_id_transaksi,
      v_prod.id,
      v_type_harga,
      COALESCE(v_prod.harga_modal, 0),
      v_harga_jual,
      v_diskon_item,
      v_qty,
      (v_harga_jual - v_diskon_item) * v_qty_satuan,
      (v_harga_jual - v_diskon_item) * v_qty_satuan,
      v_profit,
      v_hpp_item,
      v_hpp_item * v_qty,
      v_satuan_jual,
      v_qty_satuan,
      v_jual_ratio_snapshot
    );

    IF v_prod.hitung_stok THEN
      DECLARE
        v_sisa_qty numeric := v_qty;
        v_stok_display numeric := COALESCE(v_prod.stok, 0);
        v_stok_gudang numeric := COALESCE(v_prod.stok_gudang, 0);
        v_kurang_display numeric := 0;
        v_kurang_gudang numeric := 0;
      BEGIN
        IF v_stok_display >= v_sisa_qty THEN
          v_kurang_display := v_sisa_qty;
          v_sisa_qty := 0;
        ELSE
          v_kurang_display := v_stok_display;
          v_sisa_qty := v_sisa_qty - v_stok_display;
        END IF;

        IF v_sisa_qty > 0 THEN
          IF v_stok_gudang >= v_sisa_qty THEN
            v_kurang_gudang := v_sisa_qty;
            v_sisa_qty := 0;
          ELSE
            RAISE EXCEPTION 'Race condition stok';
          END IF;
        END IF;

        UPDATE produk
        SET 
          stok = stok - v_kurang_display,
          stok_gudang = stok_gudang - v_kurang_gudang,
          nilai_persediaan = COALESCE(harga_pokok_avco, harga_modal, 0) * (COALESCE(stok, 0) - v_kurang_display + COALESCE(stok_gudang, 0) - v_kurang_gudang)
        WHERE id = v_prod.id;

        INSERT INTO riwayat_avco (
          id_produk, tanggal, jenis_mutasi, id_referensi,
          qty_masuk, qty_keluar, harga_satuan_transaksi,
          stok_sebelum, avco_sebelum,
          stok_sesudah, avco_sesudah, nilai_persediaan_sesudah
        ) VALUES (
          v_prod.id, now() AT TIME ZONE 'Asia/Jakarta', 'penjualan', v_id_transaksi,
          0, v_qty, (v_harga_jual - v_diskon_item),
          (v_stok_display + v_stok_gudang), COALESCE(v_prod.harga_pokok_avco, 0),
          (v_stok_display - v_kurang_display + v_stok_gudang - v_kurang_gudang), COALESCE(v_prod.harga_pokok_avco, 0),
          COALESCE(v_prod.harga_pokok_avco, v_prod.harga_modal, 0) * (v_stok_display - v_kurang_display + v_stok_gudang - v_kurang_gudang)
        );
      END;
    END IF;
  END LOOP;

  RETURN jsonb_build_object(
    'success', true,
    'id', v_id_transaksi,
    'no_transaksi', v_no_transaksi,
    'total', v_total,
    'kembali', CASE WHEN NOT p_is_dp THEN v_sisa ELSE 0 END,
    'sisa', CASE WHEN p_is_dp THEN v_sisa ELSE 0 END
  );
END;
$$;


ALTER FUNCTION "public"."process_checkout"("p_items" "jsonb", "p_id_kasir" integer, "p_id_pelanggan" integer, "p_id_metode_bayar" integer, "p_diskon_persen" numeric, "p_bayar" numeric, "p_pajak_persen" numeric, "p_is_dp" boolean) OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."process_isi_stok_paket"("p_id_paket" integer, "p_qty_paket" numeric, "p_total_berat" numeric DEFAULT NULL::numeric) RETURNS "jsonb"
    LANGUAGE "plpgsql" SECURITY DEFINER
    AS $$
DECLARE
  v_paket RECORD;
  v_master RECORD;
  v_qty_total NUMERIC;
  v_display_taken NUMERIC;
  v_gudang_taken NUMERIC;
  v_qty_per_unit NUMERIC;
  v_error_text TEXT;
  v_master_harga_pokok NUMERIC;
  v_nilai_masuk NUMERIC;
  v_avco_baru NUMERIC;
  v_nilai_paket_baru NUMERIC;
BEGIN
  PERFORM pg_advisory_xact_lock(987654325);

  IF p_qty_paket IS NULL OR p_qty_paket <= 0 THEN
    RETURN jsonb_build_object('error', 'Jumlah paket harus lebih dari 0');
  END IF;

  SELECT * INTO v_paket FROM produk WHERE id = p_id_paket;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('error', 'Produk paket tidak ditemukan');
  END IF;

  IF v_paket.id_produk_master IS NULL THEN
    RETURN jsonb_build_object('error', 'Produk bukan produk paket');
  END IF;

  v_qty_per_unit := v_paket.qty_per_unit;

  -- Tentukan qty total berdasarkan jenis isi paket
  IF v_paket.jenis_isi_paket = 'ACTUAL_WEIGHT' THEN
    IF p_total_berat IS NULL OR p_total_berat <= 0 THEN
      RETURN jsonb_build_object('error', 'Total berat harus lebih dari 0 untuk paket tipe ACTUAL_WEIGHT');
    END IF;
    v_qty_total := p_total_berat;
  ELSE
    -- FIXED_RATIO (default)
    v_qty_total := p_qty_paket * v_qty_per_unit;
  END IF;

  SELECT * INTO v_master FROM produk WHERE id = v_paket.id_produk_master;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('error', 'Produk master tidak ditemukan');
  END IF;

  IF COALESCE(v_master.stok, 0) + COALESCE(v_master.stok_gudang, 0) < v_qty_total THEN
    IF v_paket.jenis_isi_paket = 'ACTUAL_WEIGHT' THEN
      v_error_text := format(
        'Stok master tidak mencukupi. Diperlukan %s satuan, tersedia %s',
        v_qty_total,
        COALESCE(v_master.stok, 0) + COALESCE(v_master.stok_gudang, 0)
      );
    ELSE
      v_error_text := format(
        'Stok master tidak mencukupi. Diperlukan %s satuan (%s paket x %s), tersedia %s',
        v_qty_total, p_qty_paket, v_qty_per_unit,
        COALESCE(v_master.stok, 0) + COALESCE(v_master.stok_gudang, 0)
      );
    END IF;
    RETURN jsonb_build_object('error', v_error_text);
  END IF;

  -- Kurangi master dari gudang dulu, baru display (Pilihan A)
  v_gudang_taken := LEAST(COALESCE(v_master.stok_gudang, 0), v_qty_total);
  v_display_taken := v_qty_total - v_gudang_taken;

  UPDATE produk SET stok_gudang = COALESCE(stok_gudang, 0) - v_gudang_taken WHERE id = v_master.id;
  IF v_display_taken > 0 THEN
    UPDATE produk SET stok = COALESCE(stok, 0) - v_display_taken WHERE id = v_master.id;
  END IF;

  -- Update nilai_persediaan master (kurangi proporsional)
  v_master_harga_pokok := COALESCE(v_master.harga_pokok_avco, v_master.harga_modal, 0);
  IF COALESCE(v_master.nilai_persediaan, 0) > 0 AND (COALESCE(v_master.stok, 0) + COALESCE(v_master.stok_gudang, 0)) > 0 THEN
    v_master_harga_pokok := v_master.nilai_persediaan / (COALESCE(v_master.stok, 0) + COALESCE(v_master.stok_gudang, 0));
  END IF;
  v_nilai_masuk := v_qty_total * v_master_harga_pokok;

  UPDATE produk SET
    nilai_persediaan = GREATEST(COALESCE(nilai_persediaan, 0) - v_nilai_masuk, 0)
  WHERE id = v_master.id;

  -- Stok paket ditambah ke GUDANG
  UPDATE produk SET stok_gudang = COALESCE(stok_gudang, 0) + p_qty_paket WHERE id = v_paket.id;

  -- Untuk ACTUAL_WEIGHT: update AVCO paket (rata-rata berat)
  IF v_paket.jenis_isi_paket = 'ACTUAL_WEIGHT' THEN
    v_avco_baru := v_qty_total * v_master_harga_pokok / p_qty_paket;
    v_nilai_paket_baru := COALESCE(v_paket.stok_gudang, 0) * COALESCE(v_paket.harga_pokok_avco, 0)
                         + p_qty_paket * v_avco_baru;

    UPDATE produk SET
      harga_pokok_avco = v_avco_baru,
      nilai_persediaan = v_nilai_paket_baru
    WHERE id = v_paket.id;

    -- Catat riwayat AVCO paket
    INSERT INTO riwayat_avco (
      id_produk, jenis_mutasi, qty_masuk,
      harga_satuan_transaksi,
      stok_sebelum, avco_sebelum,
      stok_sesudah, avco_sesudah,
      nilai_persediaan_sesudah
    ) VALUES (
      v_paket.id, 'pembelian', p_qty_paket,
      v_avco_baru,
      COALESCE(v_paket.stok_gudang, 0) - p_qty_paket, COALESCE(v_paket.harga_pokok_avco, 0),
      COALESCE(v_paket.stok_gudang, 0), v_avco_baru,
      v_nilai_paket_baru
    );
  END IF;

  RETURN jsonb_build_object(
    'success', true,
    'jenis_isi_paket', v_paket.jenis_isi_paket,
    'paket_stok_gudang_baru', COALESCE(v_paket.stok_gudang, 0) + p_qty_paket,
    'paket_stok_display_baru', COALESCE(v_paket.stok, 0),
    'master_gudang_taken', v_gudang_taken,
    'master_display_taken', v_display_taken,
    'total_master_kurang', v_qty_total,
    'harga_pokok_per_paket', CASE WHEN v_paket.jenis_isi_paket = 'ACTUAL_WEIGHT' THEN v_avco_baru ELSE NULL END
  );
END;
$$;


ALTER FUNCTION "public"."process_isi_stok_paket"("p_id_paket" integer, "p_qty_paket" numeric, "p_total_berat" numeric) OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."process_perpindahan_barang"("p_tgl" "date", "p_arah" "text", "p_id_pelaksana" integer, "p_id_admin" integer, "p_keterangan" "text", "p_items" "jsonb") RETURNS "jsonb"
    LANGUAGE "plpgsql" SECURITY DEFINER
    AS $_$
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
  -- Lock yang sama untuk semua mutasi stok agar tidak balapan.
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

  -- Nomor DO: DO-YYYYMMDD-NNN, urut per tanggal dokumen.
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

    IF v_produk.hitung_stok IS FALSE THEN
      RAISE EXCEPTION 'Produk % tidak memakai stok, tidak bisa dipindah', v_produk.nama_produk;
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
      IF v_stok_gudang < v_qty_base THEN
        RAISE EXCEPTION 'Stok gudang % tidak cukup. Tersedia %, diminta %',
          v_produk.nama_produk, v_stok_gudang, v_qty_base;
      END IF;

      UPDATE produk
         SET stok        = v_stok_display + v_qty_base,
             stok_gudang = v_stok_gudang - v_qty_base,
             updated_at  = now()
       WHERE id = v_produk.id;
    ELSE
      IF v_stok_display < v_qty_base THEN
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
  -- Semua perubahan di transaksi ini dibatalkan, termasuk header.
  RETURN jsonb_build_object('error', SQLERRM);
END;
$_$;


ALTER FUNCTION "public"."process_perpindahan_barang"("p_tgl" "date", "p_arah" "text", "p_id_pelaksana" integer, "p_id_admin" integer, "p_keterangan" "text", "p_items" "jsonb") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."process_retur_pembelian"("p_id_barang_masuk" bigint, "p_id_pengguna" bigint, "p_items" "jsonb", "p_keterangan" "text" DEFAULT NULL::"text") RETURNS "jsonb"
    LANGUAGE "plpgsql" SECURITY DEFINER
    AS $$
DECLARE
  v_bm  RECORD;
  v_item JSONB;
  v_produk RECORD;
  v_retur_id UUID;
  v_no_retur TEXT;
  v_tgl_wib DATE;
  v_count   INT;
  v_total   NUMERIC := 0;
  v_qty     NUMERIC;
  v_hpp     NUMERIC;
  v_avco_sebelum NUMERIC;
  v_total_stok_sebelum NUMERIC;
  v_new_avco NUMERIC;
  v_new_nilai NUMERIC;
BEGIN
  PERFORM pg_advisory_xact_lock(987654322);

  -- Tanggal retur mengikuti WIB (Asia/Jakarta), bukan UTC server
  v_tgl_wib := (now() AT TIME ZONE 'Asia/Jakarta')::date;

  SELECT * INTO v_bm
  FROM barang_masuk
  WHERE id = p_id_barang_masuk
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('error', 'Barang masuk tidak ditemukan');
  END IF;

  IF v_bm.status = 'DIVOID' THEN
    RETURN jsonb_build_object('error', 'Barang masuk sudah dibatalkan — tidak bisa dibuat retur');
  END IF;

  IF p_items IS NULL OR jsonb_typeof(p_items) != 'array' OR jsonb_array_length(p_items) = 0 THEN
    RETURN jsonb_build_object('error', 'Item retur tidak boleh kosong');
  END IF;

  -- Pass 1: validasi semua item sebelum menulis apapun (hindari header parsial)
  FOR v_item IN SELECT * FROM jsonb_array_elements(p_items) LOOP
    SELECT * INTO v_produk
    FROM produk
    WHERE id = (v_item->>'id_produk')::BIGINT
    FOR UPDATE;

    IF NOT FOUND THEN
      RETURN jsonb_build_object('error', 'Produk tidak ditemukan');
    END IF;

    v_qty := (v_item->>'qty_retur')::NUMERIC;

    IF v_qty <= 0 THEN
      RETURN jsonb_build_object('error', 'Qty retur harus lebih dari 0 untuk produk: ' || v_produk.nama_produk);
    END IF;

    IF COALESCE(v_produk.stok_gudang, 0) < v_qty THEN
      RETURN jsonb_build_object('error', 'Stok gudang tidak mencukupi untuk produk: ' || v_produk.nama_produk);
    END IF;
  END LOOP;

  -- no_retur: RB-YYYYMMDD-NN (urutan per hari WIB)
  SELECT COALESCE(count(*), 0) + 1 INTO v_count
  FROM retur_pembelian
  WHERE tgl_retur = v_tgl_wib;

  v_no_retur := 'RB-' || to_char(v_tgl_wib, 'YYYYMMDD') || '-' || lpad(v_count::text, 2, '0');

  INSERT INTO retur_pembelian (
    no_retur, tgl_retur, id_barang_masuk, id_supplier, id_pengguna, keterangan
  ) VALUES (
    v_no_retur, v_tgl_wib, v_bm.id, v_bm.id_supplier, p_id_pengguna, p_keterangan
  )
  RETURNING id INTO v_retur_id;

  -- Pass 2: proses tiap item — reverse AVCO, update stok gudang, catat detail & riwayat
  FOR v_item IN SELECT * FROM jsonb_array_elements(p_items) LOOP
    SELECT * INTO v_produk
    FROM produk
    WHERE id = (v_item->>'id_produk')::BIGINT
    FOR UPDATE;

    v_qty := (v_item->>'qty_retur')::NUMERIC;
    v_hpp := COALESCE(v_produk.harga_pokok_avco, v_produk.harga_modal, 0);

    v_total_stok_sebelum := COALESCE(v_produk.stok, 0) + COALESCE(v_produk.stok_gudang, 0);
    v_avco_sebelum       := COALESCE(v_produk.harga_pokok_avco, 0);

    IF (v_total_stok_sebelum - v_qty) <= 0 THEN
      v_new_avco := 0;
    ELSE
      v_new_avco := ((v_total_stok_sebelum * v_avco_sebelum) - (v_qty * v_hpp)) / (v_total_stok_sebelum - v_qty);
      IF v_new_avco < 0 THEN
        v_new_avco := 0;
      END IF;
    END IF;

    v_new_nilai := (v_total_stok_sebelum - v_qty) * v_new_avco;

    UPDATE produk
    SET stok_gudang      = GREATEST(COALESCE(v_produk.stok_gudang, 0) - v_qty, 0),
        harga_pokok_avco = v_new_avco,
        nilai_persediaan = v_new_nilai,
        harga_modal      = CASE WHEN COALESCE(harga_modal, 0) = 0 THEN v_new_avco ELSE harga_modal END,
        updated_at       = now()
    WHERE id = v_produk.id;

    INSERT INTO detail_retur_pembelian (
      id_retur, id_produk, qty_retur, harga_pokok, jumlah, keterangan
    ) VALUES (
      v_retur_id, v_produk.id, v_qty, v_hpp, v_qty * v_hpp, v_item->>'keterangan'
    );

    INSERT INTO riwayat_avco (
      id_produk, jenis_mutasi, id_referensi, id_referensi_uuid,
      qty_masuk, qty_keluar, harga_satuan_transaksi,
      stok_sebelum, avco_sebelum,
      stok_sesudah, avco_sesudah, nilai_persediaan_sesudah
    ) VALUES (
      v_produk.id, 'retur_beli', NULL, v_retur_id,
      NULL, v_qty, v_hpp,
      v_total_stok_sebelum, v_avco_sebelum,
      v_total_stok_sebelum - v_qty, v_new_avco, v_new_nilai
    );

    v_total := v_total + (v_qty * v_hpp);
  END LOOP;

  UPDATE retur_pembelian
  SET total_nilai = v_total
  WHERE id = v_retur_id;

  RETURN jsonb_build_object('success', true, 'no_retur', v_no_retur, 'id', v_retur_id);
END;
$$;


ALTER FUNCTION "public"."process_retur_pembelian"("p_id_barang_masuk" bigint, "p_id_pengguna" bigint, "p_items" "jsonb", "p_keterangan" "text") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."process_stock_opname"("p_items" "jsonb") RETURNS "jsonb"
    LANGUAGE "plpgsql" SECURITY DEFINER
    AS $$
DECLARE
  v_item JSONB;
  v_opname_id INTEGER;
  v_prod RECORD;
  v_selisih NUMERIC;
  v_total_stok_sebelum NUMERIC;
  v_total_stok_sesudah NUMERIC;
  v_new_nilai_persediaan NUMERIC;
  v_qty_masuk NUMERIC;
  v_qty_keluar NUMERIC;
  v_results JSONB[] := '{}';
BEGIN
  -- Serialise concurrent stock opname calls (lock ID 987654323)
  PERFORM pg_advisory_xact_lock(987654323);

  FOR v_item IN SELECT * FROM jsonb_array_elements(p_items)
  LOOP
    -- Lock and read current product row
    SELECT id, stok, stok_gudang, harga_pokok_avco, nilai_persediaan
    INTO v_prod
    FROM produk
    WHERE id = (v_item->>'id_produk')::integer
    FOR UPDATE;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'Produk dengan ID % tidak ditemukan', (v_item->>'id_produk')::integer;
    END IF;

    -- Calculate values
    v_selisih := (v_item->>'stok_fisik')::numeric - COALESCE(v_prod.stok, 0);
    v_total_stok_sebelum := COALESCE(v_prod.stok, 0) + COALESCE(v_prod.stok_gudang, 0);
    v_total_stok_sesudah := (v_item->>'stok_fisik')::numeric + COALESCE(v_prod.stok_gudang, 0);
    v_new_nilai_persediaan := v_total_stok_sesudah * COALESCE(v_prod.harga_pokok_avco, 0);

    -- Determine qty_masuk/qty_keluar for AVCO history
    IF v_selisih > 0 THEN
      v_qty_masuk := v_selisih;
      v_qty_keluar := NULL;
    ELSIF v_selisih < 0 THEN
      v_qty_masuk := NULL;
      v_qty_keluar := ABS(v_selisih);
    ELSE
      v_qty_masuk := NULL;
      v_qty_keluar := NULL;
    END IF;

    -- Insert into stok_opname
    INSERT INTO stok_opname (
      tgl_opname, id_produk, stok_sistem, stok_fisik, selisih, keterangan
    ) VALUES (
      (v_item->>'tgl_opname')::date,
      (v_item->>'id_produk')::integer,
      COALESCE(v_prod.stok, 0),
      (v_item->>'stok_fisik')::numeric,
      v_selisih,
      NULLIF(v_item->>'keterangan', '')
    )
    RETURNING id INTO v_opname_id;

    -- Insert AVCO history only if there's a difference
    IF v_selisih != 0 THEN
      INSERT INTO riwayat_avco (
        id_produk, jenis_mutasi, id_referensi,
        qty_masuk, qty_keluar, harga_satuan_transaksi,
        stok_sebelum, avco_sebelum,
        stok_sesudah, avco_sesudah, nilai_persediaan_sesudah
      ) VALUES (
        (v_item->>'id_produk')::integer,
        'koreksi',
        v_opname_id,
        v_qty_masuk,
        v_qty_keluar,
        COALESCE(v_prod.harga_pokok_avco, 0),
        v_total_stok_sebelum,
        COALESCE(v_prod.harga_pokok_avco, 0),
        v_total_stok_sesudah,
        COALESCE(v_prod.harga_pokok_avco, 0),
        v_new_nilai_persediaan
      );
    END IF;

    -- Update product display stock and nilai_persediaan
    UPDATE produk
    SET
      stok = (v_item->>'stok_fisik')::numeric,
      nilai_persediaan = v_new_nilai_persediaan,
      updated_at = now()
    WHERE id = (v_item->>'id_produk')::integer;

    -- Collect result
    v_results := v_results || jsonb_build_object(
      'id',        v_opname_id,
      'id_produk', (v_item->>'id_produk')::integer,
      'selisih',   v_selisih
    );
  END LOOP;

  RETURN jsonb_build_object(
    'success',  true,
    'inserted', to_jsonb(v_results)
  );
END;
$$;


ALTER FUNCTION "public"."process_stock_opname"("p_items" "jsonb") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."process_stok_opname_apply"("p_id_sesi" "uuid") RETURNS "jsonb"
    LANGUAGE "plpgsql" SECURITY DEFINER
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


ALTER FUNCTION "public"."process_stok_opname_apply"("p_id_sesi" "uuid") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."reset_pelanggan_id_seq"() RETURNS "void"
    LANGUAGE "plpgsql" SECURITY DEFINER
    AS $$
DECLARE
  max_id INTEGER;
BEGIN
  SELECT COALESCE(MAX(id), 0) + 1 INTO max_id FROM pelanggan;
  PERFORM setval('pelanggan_id_seq', max_id, false);
END;
$$;


ALTER FUNCTION "public"."reset_pelanggan_id_seq"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."rls_auto_enable"() RETURNS "event_trigger"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'pg_catalog'
    AS $$
DECLARE
  cmd record;
BEGIN
  FOR cmd IN
    SELECT *
    FROM pg_event_trigger_ddl_commands()
    WHERE command_tag IN ('CREATE TABLE', 'CREATE TABLE AS', 'SELECT INTO')
      AND object_type IN ('table','partitioned table')
  LOOP
     IF cmd.schema_name IS NOT NULL AND cmd.schema_name IN ('public') AND cmd.schema_name NOT IN ('pg_catalog','information_schema') AND cmd.schema_name NOT LIKE 'pg_toast%' AND cmd.schema_name NOT LIKE 'pg_temp%' THEN
      BEGIN
        EXECUTE format('alter table if exists %s enable row level security', cmd.object_identity);
        RAISE LOG 'rls_auto_enable: enabled RLS on %', cmd.object_identity;
      EXCEPTION
        WHEN OTHERS THEN
          RAISE LOG 'rls_auto_enable: failed to enable RLS on %', cmd.object_identity;
      END;
     ELSE
        RAISE LOG 'rls_auto_enable: skip % (either system schema or not in enforced list: %.)', cmd.object_identity, cmd.schema_name;
     END IF;
  END LOOP;
END;
$$;


ALTER FUNCTION "public"."rls_auto_enable"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."save_manual_attendance"("p_actor_id" integer, "p_rows" "jsonb") RETURNS "jsonb"
    LANGUAGE "plpgsql"
    SET "search_path" TO ''
    AS $_$
DECLARE
  v_item jsonb;
  v_today date := timezone('Asia/Jakarta', clock_timestamp())::date;
  v_employee_id integer;
  v_status varchar(20);
  v_entry_source varchar(10);
  v_jam_masuk_text text;
  v_jam_masuk time;
  v_telat integer;
  v_catatan text;
  v_existing public.absensi%ROWTYPE;
  v_saved_id bigint;
  v_count integer := 0;
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM public.pengguna
    WHERE id = p_actor_id AND aktif = true AND level IN ('OWNER', 'DEV')
  ) THEN
    RAISE EXCEPTION 'Hanya owner yang dapat mencatat absensi manual';
  END IF;

  IF p_rows IS NULL OR jsonb_typeof(p_rows) <> 'array' OR jsonb_array_length(p_rows) = 0 THEN
    RAISE EXCEPTION 'Tidak ada perubahan absensi untuk disimpan';
  END IF;

  IF jsonb_array_length(p_rows) > 500 THEN
    RAISE EXCEPTION 'Jumlah perubahan absensi terlalu banyak';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM jsonb_array_elements(p_rows) AS row_item
    GROUP BY row_item->>'id_pengguna'
    HAVING count(*) > 1
  ) THEN
    RAISE EXCEPTION 'Pegawai yang sama tidak boleh dikirim lebih dari sekali';
  END IF;

  FOR v_item IN SELECT * FROM jsonb_array_elements(p_rows)
  LOOP
    IF COALESCE(v_item->>'id_pengguna', '') !~ '^[0-9]+$' THEN
      RAISE EXCEPTION 'ID pegawai tidak valid';
    END IF;

    v_employee_id := (v_item->>'id_pengguna')::integer;
    v_status := upper(btrim(COALESCE(v_item->>'status', '')));
    v_entry_source := upper(btrim(COALESCE(v_item->>'sumber', 'MANUAL')));
    v_jam_masuk_text := NULLIF(btrim(COALESCE(v_item->>'jam_masuk', '')), '');
    v_catatan := NULLIF(left(btrim(COALESCE(v_item->>'catatan_manual', '')), 500), '');

    IF v_entry_source <> 'MANUAL' THEN
      RAISE EXCEPTION 'Sumber absensi manual tidak valid';
    END IF;

    IF v_status NOT IN ('HADIR', 'TELAT', 'TIDAK_HADIR') THEN
      RAISE EXCEPTION 'Status absensi manual tidak valid';
    END IF;

    IF NOT EXISTS (
      SELECT 1
      FROM public.jadwal_karyawan jk
      JOIN public.jadwal_mingguan jm ON jm.id = jk.id_jadwal_mingguan
      WHERE jk.id_pengguna = v_employee_id
        AND jk.tanggal = v_today
        AND jk.tipe_jadwal IN ('PAGI', 'SORE', 'FULL')
        AND jm.status = 'TERBIT'
    ) THEN
      RAISE EXCEPTION 'Pegawai tidak memiliki jadwal kerja terbit hari ini';
    END IF;

    IF v_status = 'TIDAK_HADIR' THEN
      v_jam_masuk := NULL;
      v_telat := 0;
    ELSE
      IF v_jam_masuk_text IS NULL OR v_jam_masuk_text !~ '^([01][0-9]|2[0-3]):[0-5][0-9]$' THEN
        RAISE EXCEPTION 'Jam masuk wajib diisi dengan format HH:mm';
      END IF;
      v_jam_masuk := v_jam_masuk_text::time;

      IF v_status = 'TELAT' THEN
        IF COALESCE(v_item->>'telat_menit', '') !~ '^[0-9]+$' THEN
          RAISE EXCEPTION 'Menit terlambat wajib berupa angka';
        END IF;
        v_telat := (v_item->>'telat_menit')::integer;
        IF v_telat < 1 THEN
          RAISE EXCEPTION 'Menit terlambat minimal 1 menit';
        END IF;
      ELSE
        v_telat := 0;
      END IF;
    END IF;

    SELECT * INTO v_existing
    FROM public.absensi
    WHERE id_pengguna = v_employee_id AND tanggal = v_today
    FOR UPDATE;

    IF FOUND AND v_existing.sumber = 'QR' THEN
      RAISE EXCEPTION 'Absensi QR tidak dapat diubah dari halaman absen manual';
    END IF;

    v_saved_id := NULL;
    INSERT INTO public.absensi (
      id_pengguna, tanggal, jam_masuk, jam_pulang, status, telat_menit,
      device_info, sumber, dicatat_oleh, catatan_manual, updated_at
    ) VALUES (
      v_employee_id,
      v_today,
      CASE WHEN v_jam_masuk IS NULL THEN NULL ELSE v_today + v_jam_masuk END,
      NULL,
      v_status,
      v_telat,
      NULL,
      'MANUAL',
      p_actor_id,
      v_catatan,
      now()
    )
    ON CONFLICT (id_pengguna, tanggal) DO UPDATE
    SET jam_masuk = EXCLUDED.jam_masuk,
        jam_pulang = NULL,
        status = EXCLUDED.status,
        telat_menit = EXCLUDED.telat_menit,
        device_info = NULL,
        sumber = 'MANUAL',
        dicatat_oleh = EXCLUDED.dicatat_oleh,
        catatan_manual = EXCLUDED.catatan_manual,
        updated_at = now()
    WHERE public.absensi.sumber = 'MANUAL'
    RETURNING id INTO v_saved_id;

    IF v_saved_id IS NULL THEN
      RAISE EXCEPTION 'Absensi QR tidak dapat diubah dari halaman absen manual';
    END IF;

    v_count := v_count + 1;
  END LOOP;

  RETURN jsonb_build_object('success', true, 'count', v_count, 'tanggal', v_today);
END;
$_$;


ALTER FUNCTION "public"."save_manual_attendance"("p_actor_id" integer, "p_rows" "jsonb") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."save_stok_opname_draft"("p_id_sesi" "uuid", "p_items" "jsonb") RETURNS "jsonb"
    LANGUAGE "plpgsql" SECURITY DEFINER
    AS $_$
DECLARE
  v_sesi RECORD;
  v_item JSONB;
  v_id_produk INTEGER;
  v_ids INTEGER[] := '{}';
  v_fisik NUMERIC;
  v_fisik_gudang NUMERIC;
  v_klasifikasi TEXT;
  v_produk_ada INT;
  v_hitung_stok BOOLEAN;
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

  -- Produk harus ada dan dihitung stoknya.
  FOR v_id_produk IN SELECT unnest(v_ids) LOOP
    SELECT p.id, p.hitung_stok INTO v_produk_ada, v_hitung_stok FROM produk p WHERE p.id = v_id_produk;
    IF NOT FOUND THEN
      RETURN jsonb_build_object('error', 'Ada produk yang tidak ditemukan');
    END IF;
    IF v_hitung_stok IS FALSE THEN
      RETURN jsonb_build_object('error', 'Ada produk yang tidak dihitung stoknya (hitung_stok = false)');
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
$_$;


ALTER FUNCTION "public"."save_stok_opname_draft"("p_id_sesi" "uuid", "p_items" "jsonb") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."set_jadwal_updated_at"() RETURNS "trigger"
    LANGUAGE "plpgsql"
    AS $$
BEGIN
  NEW.updated_at = now();
  RETURN NEW;
END;
$$;


ALTER FUNCTION "public"."set_jadwal_updated_at"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."set_po_custom_updated_at"() RETURNS "trigger"
    LANGUAGE "plpgsql"
    AS $$
BEGIN
  NEW.updated_at = now();
  RETURN NEW;
END;
$$;


ALTER FUNCTION "public"."set_po_custom_updated_at"() OWNER TO "postgres";

SET default_tablespace = '';

SET default_table_access_method = "heap";


CREATE TABLE IF NOT EXISTS "public"."produk" (
    "id" integer NOT NULL,
    "nama_produk" character varying(200) NOT NULL,
    "id_kategori" integer,
    "id_satuan" integer,
    "hitung_stok" boolean DEFAULT true NOT NULL,
    "harga_modal" numeric(15,2) DEFAULT 0 NOT NULL,
    "harga_jual_satuan" numeric(15,2) DEFAULT 0 NOT NULL,
    "harga_jual_grosir" numeric(15,2),
    "harga_jual_promo" numeric(15,2),
    "diskon" numeric(5,2) DEFAULT 0 NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "updated_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "stok_minimum" integer DEFAULT 10 NOT NULL,
    "barcode" "text",
    "stok" numeric DEFAULT 0,
    "harga_pokok_avco" numeric DEFAULT 0,
    "nilai_persediaan" numeric DEFAULT 0,
    "stok_gudang" numeric DEFAULT 0,
    "sku" character varying,
    "id_merk" integer,
    "default_purchase_unit" character varying,
    "conversion_ratio" numeric DEFAULT 1 NOT NULL,
    "jual_satuan" "text",
    "harga_jual_besar_satuan" numeric,
    "harga_jual_besar_grosir" numeric,
    "harga_jual_besar_promo" numeric,
    "id_produk_master" integer,
    "qty_per_unit" numeric,
    "id_lokasi_area" integer,
    "jenis_isi_paket" "text",
    "isi_satuan" "text",
    "stok_minimum_gudang" numeric,
    "harga_jual_besar_manual" boolean DEFAULT false NOT NULL,
    CONSTRAINT "produk_jenis_isi_paket_check" CHECK (("jenis_isi_paket" = ANY (ARRAY['FIXED_RATIO'::"text", 'ACTUAL_WEIGHT'::"text"])))
);


ALTER TABLE "public"."produk" OWNER TO "postgres";


COMMENT ON COLUMN "public"."produk"."default_purchase_unit" IS 'Satuan pembelian default dari supplier (contoh: lusin, roll)';



COMMENT ON COLUMN "public"."produk"."conversion_ratio" IS 'Jumlah base_unit dalam 1 purchase_unit (contoh: 12 untuk lusin)';



COMMENT ON COLUMN "public"."produk"."jual_satuan" IS 'Nama satuan jual besar (contoh: ROLL). NULL = hanya base unit.';



COMMENT ON COLUMN "public"."produk"."harga_jual_besar_satuan" IS 'Harga jual per satuan besar — tier Satuan';



COMMENT ON COLUMN "public"."produk"."harga_jual_besar_grosir" IS 'Harga jual per satuan besar — tier Grosir';



COMMENT ON COLUMN "public"."produk"."harga_jual_besar_promo" IS 'Harga jual per satuan besar — tier Promo';



COMMENT ON COLUMN "public"."produk"."id_produk_master" IS 'ID produk master. NULL = produk normal. Terisi = produk paket/turunan.';



COMMENT ON COLUMN "public"."produk"."qty_per_unit" IS 'Jumlah satuan master dalam 1 satuan paket (mis: 3 pcs per bungkus)';



COMMENT ON COLUMN "public"."produk"."stok_minimum_gudang" IS 'Ambang batas peringatan stok gudang menipis (satuan inventory). NULL = nonaktif.';



COMMENT ON COLUMN "public"."produk"."harga_jual_besar_manual" IS 'false = harga kecil x rasio; true = gunakan harga_jual_besar_* manual';



CREATE OR REPLACE FUNCTION "public"."snapshot_harga_produk"("p_produk" "public"."produk", "p_source" "text" DEFAULT 'trigger'::"text", "p_effective_from" timestamp with time zone DEFAULT "now"()) RETURNS "void"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
BEGIN
  INSERT INTO public.riwayat_harga_produk (
    id_produk, effective_from, source,
    harga_jual_satuan, harga_jual_grosir, harga_jual_promo,
    jual_satuan, conversion_ratio,
    harga_jual_besar_satuan, harga_jual_besar_grosir, harga_jual_besar_promo
  ) VALUES (
    p_produk.id,
    COALESCE(p_effective_from, now()),
    COALESCE(p_source, 'trigger'),
    COALESCE(p_produk.harga_jual_satuan, 0),
    p_produk.harga_jual_grosir,
    p_produk.harga_jual_promo,
    p_produk.jual_satuan,
    COALESCE(NULLIF(p_produk.conversion_ratio, 0), 1),
    p_produk.harga_jual_besar_satuan,
    p_produk.harga_jual_besar_grosir,
    p_produk.harga_jual_besar_promo
  );
END;
$$;


ALTER FUNCTION "public"."snapshot_harga_produk"("p_produk" "public"."produk", "p_source" "text", "p_effective_from" timestamp with time zone) OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."sync_harga_jual_besar"() RETURNS "trigger"
    LANGUAGE "plpgsql"
    AS $$
BEGIN
  IF NEW.jual_satuan IS NULL THEN
    NEW.harga_jual_besar_manual := false;
    NEW.harga_jual_besar_satuan := NULL;
    NEW.harga_jual_besar_grosir := NULL;
    NEW.harga_jual_besar_promo := NULL;
  ELSIF COALESCE(NEW.conversion_ratio, 0) <= 0 THEN
    RAISE EXCEPTION 'Rasio satuan besar harus lebih dari 0';
  ELSIF COALESCE(NEW.harga_jual_besar_manual, false) THEN
    -- Mode manual: harga besar opsional, boleh 0 atau kosong
    -- Tidak ada validasi harga > 0
    IF NEW.harga_jual_promo IS NULL THEN
      NEW.harga_jual_besar_promo := NULL;
    END IF;
  ELSE
    -- Mode otomatis: harga besar = harga kecil × conversion_ratio
    NEW.harga_jual_besar_satuan := ROUND(NEW.harga_jual_satuan * NEW.conversion_ratio);
    NEW.harga_jual_besar_grosir := ROUND(NEW.harga_jual_grosir * NEW.conversion_ratio);
    NEW.harga_jual_besar_promo := CASE
      WHEN NEW.harga_jual_promo IS NOT NULL
        THEN ROUND(NEW.harga_jual_promo * NEW.conversion_ratio)
      ELSE NULL
    END;
  END IF;
  RETURN NEW;
END;
$$;


ALTER FUNCTION "public"."sync_harga_jual_besar"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."tambah_log_aktivitas"("p_id_pengguna" integer, "p_aksi" "text", "p_entitas" "text", "p_id_entitas" integer DEFAULT NULL::integer, "p_deskripsi" "text" DEFAULT ''::"text", "p_data_lama" "jsonb" DEFAULT NULL::"jsonb", "p_data_baru" "jsonb" DEFAULT NULL::"jsonb", "p_ip_address" "text" DEFAULT NULL::"text") RETURNS "uuid"
    LANGUAGE "plpgsql" SECURITY DEFINER
    AS $$
DECLARE
  v_id UUID;
BEGIN
  INSERT INTO log_aktivitas (
    id_pengguna, aksi, entitas, id_entitas,
    deskripsi, data_lama, data_baru, ip_address
  ) VALUES (
    p_id_pengguna, p_aksi, p_entitas, p_id_entitas,
    p_deskripsi, p_data_lama, p_data_baru, p_ip_address
  )
  RETURNING id INTO v_id;

  RETURN v_id;
END;
$$;


ALTER FUNCTION "public"."tambah_log_aktivitas"("p_id_pengguna" integer, "p_aksi" "text", "p_entitas" "text", "p_id_entitas" integer, "p_deskripsi" "text", "p_data_lama" "jsonb", "p_data_baru" "jsonb", "p_ip_address" "text") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."trg_snapshot_harga_produk"() RETURNS "trigger"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    PERFORM public.snapshot_harga_produk(NEW, 'initial', COALESCE(NEW.created_at, now())::timestamptz);
    RETURN NEW;
  END IF;

  IF TG_OP = 'UPDATE' AND (
    OLD.harga_jual_satuan IS DISTINCT FROM NEW.harga_jual_satuan OR
    OLD.harga_jual_grosir IS DISTINCT FROM NEW.harga_jual_grosir OR
    OLD.harga_jual_promo IS DISTINCT FROM NEW.harga_jual_promo OR
    OLD.jual_satuan IS DISTINCT FROM NEW.jual_satuan OR
    OLD.conversion_ratio IS DISTINCT FROM NEW.conversion_ratio OR
    OLD.harga_jual_besar_manual IS DISTINCT FROM NEW.harga_jual_besar_manual OR
    OLD.harga_jual_besar_satuan IS DISTINCT FROM NEW.harga_jual_besar_satuan OR
    OLD.harga_jual_besar_grosir IS DISTINCT FROM NEW.harga_jual_besar_grosir OR
    OLD.harga_jual_besar_promo IS DISTINCT FROM NEW.harga_jual_besar_promo
  ) THEN
    PERFORM public.snapshot_harga_produk(NEW, 'trigger', now());
  END IF;

  RETURN NEW;
END;
$$;


ALTER FUNCTION "public"."trg_snapshot_harga_produk"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."void_perpindahan_barang"("p_id_perpindahan" bigint, "p_id_admin" integer, "p_alasan" "text") RETURNS "jsonb"
    LANGUAGE "plpgsql" SECURITY DEFINER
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
      IF v_stok_display < v_detail.qty_base THEN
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
      IF v_stok_gudang < v_detail.qty_base THEN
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


ALTER FUNCTION "public"."void_perpindahan_barang"("p_id_perpindahan" bigint, "p_id_admin" integer, "p_alasan" "text") OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."absensi" (
    "id" bigint NOT NULL,
    "id_pengguna" integer NOT NULL,
    "tanggal" "date" NOT NULL,
    "jam_masuk" timestamp without time zone,
    "jam_pulang" timestamp without time zone,
    "status" character varying(20) DEFAULT 'HADIR'::character varying NOT NULL,
    "telat_menit" integer DEFAULT 0,
    "latitude" numeric(10,7),
    "longitude" numeric(10,7),
    "foto_masuk" "text",
    "foto_pulang" "text",
    "device_info" "text",
    "created_at" timestamp with time zone DEFAULT "now"(),
    "sumber" character varying(10) DEFAULT 'QR'::character varying NOT NULL,
    "dicatat_oleh" integer,
    "catatan_manual" "text",
    "updated_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    CONSTRAINT "absensi_sumber_check" CHECK ((("sumber")::"text" = ANY ((ARRAY['QR'::character varying, 'MANUAL'::character varying])::"text"[])))
);


ALTER TABLE "public"."absensi" OWNER TO "postgres";


COMMENT ON COLUMN "public"."absensi"."sumber" IS 'Sumber pencatatan absensi: QR atau MANUAL.';



COMMENT ON COLUMN "public"."absensi"."dicatat_oleh" IS 'Owner/DEV yang mencatat atau mengubah absensi manual.';



COMMENT ON COLUMN "public"."absensi"."catatan_manual" IS 'Catatan opsional dari owner untuk absensi manual.';



CREATE SEQUENCE IF NOT EXISTS "public"."absensi_id_seq"
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


ALTER SEQUENCE "public"."absensi_id_seq" OWNER TO "postgres";


ALTER SEQUENCE "public"."absensi_id_seq" OWNED BY "public"."absensi"."id";



CREATE TABLE IF NOT EXISTS "public"."barang_masuk" (
    "id" integer NOT NULL,
    "tgl_masuk" "date" DEFAULT CURRENT_DATE NOT NULL,
    "id_supplier" integer,
    "id_produk" integer NOT NULL,
    "harga_beli" numeric(15,2) DEFAULT 0 NOT NULL,
    "jumlah" numeric(15,3) DEFAULT 0 NOT NULL,
    "total" numeric(15,2) DEFAULT 0 NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "keterangan" "text",
    "supplied_unit" character varying,
    "supplied_qty" numeric,
    "applied_conversion_ratio" numeric,
    "base_qty_added" numeric,
    "total_cost" numeric,
    "base_cost_per_piece" numeric,
    "no_surat" "text",
    "status" "text" DEFAULT 'AKTIF'::"text" NOT NULL,
    "voided_at" timestamp with time zone,
    "voided_by" bigint,
    "alasan_void" "text",
    "harga_ditentukan" boolean DEFAULT false,
    "jenis_masuk" "text" DEFAULT 'RESTOCK'::"text" NOT NULL,
    CONSTRAINT "barang_masuk_jenis_masuk_check" CHECK (("jenis_masuk" = ANY (ARRAY['BARU'::"text", 'RESTOCK'::"text"]))),
    CONSTRAINT "barang_masuk_status_check" CHECK (("status" = ANY (ARRAY['AKTIF'::"text", 'DIVOID'::"text"])))
);


ALTER TABLE "public"."barang_masuk" OWNER TO "postgres";


COMMENT ON COLUMN "public"."barang_masuk"."supplied_unit" IS 'Satuan saat barang diterima (contoh: lusin)';



COMMENT ON COLUMN "public"."barang_masuk"."supplied_qty" IS 'Jumlah dalam satuan suplai';



COMMENT ON COLUMN "public"."barang_masuk"."applied_conversion_ratio" IS 'Rasio konversi yg dipakai saat transaksi (snapshot)';



COMMENT ON COLUMN "public"."barang_masuk"."base_qty_added" IS 'supplied_qty * applied_conversion_ratio';



COMMENT ON COLUMN "public"."barang_masuk"."total_cost" IS 'Total harga beli dari supplier';



COMMENT ON COLUMN "public"."barang_masuk"."base_cost_per_piece" IS 'HPP per base_unit = total_cost / base_qty_added';



COMMENT ON COLUMN "public"."barang_masuk"."no_surat" IS 'No. faktur/nota/DO dari supplier (opsional)';



COMMENT ON COLUMN "public"."barang_masuk"."status" IS 'Status barang masuk: AKTIF atau DIVOID (logical delete)';



COMMENT ON COLUMN "public"."barang_masuk"."voided_at" IS 'Waktu transaksi di-void';



COMMENT ON COLUMN "public"."barang_masuk"."voided_by" IS 'ID pengguna yang melakukan void';



COMMENT ON COLUMN "public"."barang_masuk"."alasan_void" IS 'Alasan pembatalan (wajib diisi saat void)';



COMMENT ON COLUMN "public"."barang_masuk"."jenis_masuk" IS 'BARU = penerimaan pertama untuk produk itu; RESTOCK = pembelian ulangan. Ditentukan otomatis oleh process_barang_masuk.';



CREATE SEQUENCE IF NOT EXISTS "public"."barang_masuk_id_seq"
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


ALTER SEQUENCE "public"."barang_masuk_id_seq" OWNER TO "postgres";


ALTER SEQUENCE "public"."barang_masuk_id_seq" OWNED BY "public"."barang_masuk"."id";



CREATE TABLE IF NOT EXISTS "public"."detail_perpindahan_barang" (
    "id" bigint NOT NULL,
    "id_perpindahan" bigint NOT NULL,
    "id_produk" integer NOT NULL,
    "qty_input" numeric(15,3) NOT NULL,
    "satuan_input" character varying(50) NOT NULL,
    "conversion_ratio" numeric(15,3) DEFAULT 1 NOT NULL,
    "qty_base" numeric(15,3) NOT NULL,
    "stok_gudang_sebelum" numeric(15,3),
    "stok_display_sebelum" numeric(15,3),
    "keterangan" "text",
    CONSTRAINT "detail_perpindahan_barang_conversion_ratio_check" CHECK (("conversion_ratio" > (0)::numeric)),
    CONSTRAINT "detail_perpindahan_barang_qty_base_check" CHECK (("qty_base" > (0)::numeric)),
    CONSTRAINT "detail_perpindahan_barang_qty_input_check" CHECK (("qty_input" > (0)::numeric))
);


ALTER TABLE "public"."detail_perpindahan_barang" OWNER TO "postgres";


COMMENT ON TABLE "public"."detail_perpindahan_barang" IS 'Baris barang di dalam satu DO perpindahan';



COMMENT ON COLUMN "public"."detail_perpindahan_barang"."qty_input" IS 'Jumlah seperti tertulis di kertas, dalam satuan_input';



COMMENT ON COLUMN "public"."detail_perpindahan_barang"."conversion_ratio" IS 'Isi 1 satuan_input dalam satuan kecil, disimpan apa adanya saat transaksi';



COMMENT ON COLUMN "public"."detail_perpindahan_barang"."qty_base" IS 'qty_input x conversion_ratio. Inilah jumlah yang mengubah stok';



COMMENT ON COLUMN "public"."detail_perpindahan_barang"."stok_gudang_sebelum" IS 'Sisa stok gudang sebelum perpindahan (untuk audit)';



COMMENT ON COLUMN "public"."detail_perpindahan_barang"."stok_display_sebelum" IS 'Sisa stok display sebelum perpindahan (untuk audit)';



CREATE SEQUENCE IF NOT EXISTS "public"."detail_perpindahan_barang_id_seq"
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


ALTER SEQUENCE "public"."detail_perpindahan_barang_id_seq" OWNER TO "postgres";


ALTER SEQUENCE "public"."detail_perpindahan_barang_id_seq" OWNED BY "public"."detail_perpindahan_barang"."id";



CREATE TABLE IF NOT EXISTS "public"."detail_retur_pembelian" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "id_retur" "uuid" NOT NULL,
    "id_produk" bigint NOT NULL,
    "qty_retur" numeric NOT NULL,
    "harga_pokok" numeric NOT NULL,
    "jumlah" numeric NOT NULL,
    "keterangan" "text",
    CONSTRAINT "detail_retur_pembelian_qty_retur_check" CHECK (("qty_retur" > (0)::numeric))
);


ALTER TABLE "public"."detail_retur_pembelian" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."detail_transaksi_keluar" (
    "id" integer NOT NULL,
    "id_transaksi" integer NOT NULL,
    "id_produk" integer NOT NULL,
    "type_harga_jual" character varying(20),
    "harga_modal" numeric(15,2) DEFAULT 0 NOT NULL,
    "harga_jual" numeric(15,2) DEFAULT 0 NOT NULL,
    "diskon_item" numeric(5,2) DEFAULT 0 NOT NULL,
    "qty" numeric(15,3) DEFAULT 0 NOT NULL,
    "jumlah" numeric(15,2) DEFAULT 0 NOT NULL,
    "kas_masuk" numeric(15,2) DEFAULT 0 NOT NULL,
    "profit" numeric(15,2) DEFAULT 0 NOT NULL,
    "harga_pokok_satuan" numeric(15,2) DEFAULT 0,
    "total_harga_pokok" numeric(15,2) DEFAULT 0,
    "satuan_jual" "text",
    "qty_satuan" integer,
    "jual_ratio" numeric
);


ALTER TABLE "public"."detail_transaksi_keluar" OWNER TO "postgres";


COMMENT ON COLUMN "public"."detail_transaksi_keluar"."satuan_jual" IS 'Satuan yang dipilih saat menjual (METER/ROLL)';



COMMENT ON COLUMN "public"."detail_transaksi_keluar"."qty_satuan" IS 'Jumlah dalam satuan jual (mis: 2 roll)';



COMMENT ON COLUMN "public"."detail_transaksi_keluar"."jual_ratio" IS 'Snapshot rasio jual saat transaksi';



CREATE SEQUENCE IF NOT EXISTS "public"."detail_transaksi_keluar_id_seq"
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


ALTER SEQUENCE "public"."detail_transaksi_keluar_id_seq" OWNER TO "postgres";


ALTER SEQUENCE "public"."detail_transaksi_keluar_id_seq" OWNED BY "public"."detail_transaksi_keluar"."id";



CREATE TABLE IF NOT EXISTS "public"."event_promo" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "nama" character varying NOT NULL,
    "tanggal_mulai" "date" NOT NULL,
    "tanggal_selesai" "date" NOT NULL,
    "tipe_diskon" "text" NOT NULL,
    "nilai_diskon" numeric NOT NULL,
    "aktif" boolean DEFAULT true NOT NULL,
    "keterangan" "text",
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "updated_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    CONSTRAINT "event_promo_nilai_persen_check" CHECK (((("tipe_diskon" = 'persen'::"text") AND ("nilai_diskon" > (0)::numeric) AND ("nilai_diskon" <= (100)::numeric)) OR (("tipe_diskon" = 'nominal'::"text") AND ("nilai_diskon" > (0)::numeric)))),
    CONSTRAINT "event_promo_tanggal_check" CHECK (("tanggal_selesai" >= "tanggal_mulai")),
    CONSTRAINT "event_promo_tipe_diskon_check" CHECK (("tipe_diskon" = ANY (ARRAY['persen'::"text", 'nominal'::"text"])))
);


ALTER TABLE "public"."event_promo" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."event_promo_produk" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "id_event_promo" "uuid" NOT NULL,
    "id_produk" integer NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL
);


ALTER TABLE "public"."event_promo_produk" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."jadwal_karyawan" (
    "id" bigint NOT NULL,
    "id_jadwal_mingguan" bigint NOT NULL,
    "tanggal" "date" NOT NULL,
    "id_pengguna" integer NOT NULL,
    "tipe_jadwal" "text" NOT NULL,
    "id_shift" bigint,
    "catatan" "text",
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "updated_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    CONSTRAINT "jadwal_karyawan_shift_check" CHECK (((("tipe_jadwal" = 'LIBUR'::"text") AND ("id_shift" IS NULL)) OR (("tipe_jadwal" = ANY (ARRAY['PAGI'::"text", 'SORE'::"text", 'FULL'::"text"])) AND ("id_shift" IS NOT NULL)))),
    CONSTRAINT "jadwal_karyawan_tipe_check" CHECK (("tipe_jadwal" = ANY (ARRAY['PAGI'::"text", 'SORE'::"text", 'FULL'::"text", 'LIBUR'::"text"])))
);


ALTER TABLE "public"."jadwal_karyawan" OWNER TO "postgres";


COMMENT ON TABLE "public"."jadwal_karyawan" IS 'Detail jadwal karyawan per tanggal dalam minggu tertentu.';



CREATE SEQUENCE IF NOT EXISTS "public"."jadwal_karyawan_id_seq"
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


ALTER SEQUENCE "public"."jadwal_karyawan_id_seq" OWNER TO "postgres";


ALTER SEQUENCE "public"."jadwal_karyawan_id_seq" OWNED BY "public"."jadwal_karyawan"."id";



CREATE TABLE IF NOT EXISTS "public"."jadwal_mingguan" (
    "id" bigint NOT NULL,
    "minggu_mulai" "date" NOT NULL,
    "kebutuhan_pagi" integer DEFAULT 1 NOT NULL,
    "kebutuhan_sore" integer DEFAULT 1 NOT NULL,
    "status" "text" DEFAULT 'DRAFT'::"text" NOT NULL,
    "created_by" integer,
    "updated_by" integer,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "updated_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "catatan_seragam" "jsonb",
    CONSTRAINT "jadwal_mingguan_kebutuhan_pagi_check" CHECK (("kebutuhan_pagi" >= 0)),
    CONSTRAINT "jadwal_mingguan_kebutuhan_sore_check" CHECK (("kebutuhan_sore" >= 0)),
    CONSTRAINT "jadwal_mingguan_status_check" CHECK (("status" = ANY (ARRAY['DRAFT'::"text", 'TERBIT'::"text"])))
);


ALTER TABLE "public"."jadwal_mingguan" OWNER TO "postgres";


COMMENT ON TABLE "public"."jadwal_mingguan" IS 'Header jadwal karyawan per minggu.';



COMMENT ON COLUMN "public"."jadwal_mingguan"."catatan_seragam" IS 'Catatan seragam per hari dalam format JSONB: { tanggal: "jenis seragam" }. Contoh: {"2026-09-01":"Batik","2026-09-02":"Kemeja"}';



CREATE SEQUENCE IF NOT EXISTS "public"."jadwal_mingguan_id_seq"
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


ALTER SEQUENCE "public"."jadwal_mingguan_id_seq" OWNER TO "postgres";


ALTER SEQUENCE "public"."jadwal_mingguan_id_seq" OWNED BY "public"."jadwal_mingguan"."id";



CREATE TABLE IF NOT EXISTS "public"."kas_admin_topup" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "tanggal" "date" NOT NULL,
    "jumlah" numeric(15,2) NOT NULL,
    "keterangan" "text",
    "id_pengguna" integer,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    CONSTRAINT "kas_admin_topup_jumlah_check" CHECK (("jumlah" > (0)::numeric))
);


ALTER TABLE "public"."kas_admin_topup" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."kategori" (
    "id" integer NOT NULL,
    "nama" character varying(100) NOT NULL
);


ALTER TABLE "public"."kategori" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."kategori_beban" (
    "id" integer NOT NULL,
    "nama" character varying NOT NULL,
    "kelompok" "text"
);


ALTER TABLE "public"."kategori_beban" OWNER TO "postgres";


CREATE SEQUENCE IF NOT EXISTS "public"."kategori_beban_id_seq"
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


ALTER SEQUENCE "public"."kategori_beban_id_seq" OWNER TO "postgres";


ALTER SEQUENCE "public"."kategori_beban_id_seq" OWNED BY "public"."kategori_beban"."id";



CREATE SEQUENCE IF NOT EXISTS "public"."kategori_id_seq"
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


ALTER SEQUENCE "public"."kategori_id_seq" OWNER TO "postgres";


ALTER SEQUENCE "public"."kategori_id_seq" OWNED BY "public"."kategori"."id";



CREATE TABLE IF NOT EXISTS "public"."log_aktivitas" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "id_pengguna" integer NOT NULL,
    "aksi" "text" NOT NULL,
    "entitas" "text" NOT NULL,
    "id_entitas" integer,
    "deskripsi" "text" NOT NULL,
    "data_lama" "jsonb",
    "data_baru" "jsonb",
    "ip_address" "text",
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    CONSTRAINT "log_aktivitas_aksi_check" CHECK (("aksi" = ANY (ARRAY['CREATE'::"text", 'UPDATE'::"text", 'DELETE'::"text"])))
);


ALTER TABLE "public"."log_aktivitas" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."lokasi_area" (
    "id" integer NOT NULL,
    "nama" character varying NOT NULL
);


ALTER TABLE "public"."lokasi_area" OWNER TO "postgres";


CREATE SEQUENCE IF NOT EXISTS "public"."lokasi_area_id_seq"
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


ALTER SEQUENCE "public"."lokasi_area_id_seq" OWNER TO "postgres";


ALTER SEQUENCE "public"."lokasi_area_id_seq" OWNED BY "public"."lokasi_area"."id";



CREATE TABLE IF NOT EXISTS "public"."merk" (
    "id" integer NOT NULL,
    "nama" character varying NOT NULL,
    "kode" character varying(4) NOT NULL
);


ALTER TABLE "public"."merk" OWNER TO "postgres";


CREATE SEQUENCE IF NOT EXISTS "public"."merk_id_seq"
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


ALTER SEQUENCE "public"."merk_id_seq" OWNER TO "postgres";


ALTER SEQUENCE "public"."merk_id_seq" OWNED BY "public"."merk"."id";



CREATE TABLE IF NOT EXISTS "public"."metode_bayar" (
    "id" integer NOT NULL,
    "nama" character varying(50) NOT NULL
);


ALTER TABLE "public"."metode_bayar" OWNER TO "postgres";


CREATE SEQUENCE IF NOT EXISTS "public"."metode_bayar_id_seq"
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


ALTER SEQUENCE "public"."metode_bayar_id_seq" OWNER TO "postgres";


ALTER SEQUENCE "public"."metode_bayar_id_seq" OWNED BY "public"."metode_bayar"."id";



CREATE TABLE IF NOT EXISTS "public"."pelanggan" (
    "id" integer NOT NULL,
    "nama_pelanggan" character varying(200) NOT NULL,
    "alamat" "text",
    "no_hp" character varying(30),
    "email" character varying(150),
    "keterangan" "text",
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "point" integer DEFAULT 0 NOT NULL
);


ALTER TABLE "public"."pelanggan" OWNER TO "postgres";


CREATE SEQUENCE IF NOT EXISTS "public"."pelanggan_id_seq"
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


ALTER SEQUENCE "public"."pelanggan_id_seq" OWNER TO "postgres";


ALTER SEQUENCE "public"."pelanggan_id_seq" OWNED BY "public"."pelanggan"."id";



CREATE TABLE IF NOT EXISTS "public"."pengaturan" (
    "id" integer DEFAULT 1 NOT NULL,
    "nama_toko" character varying(200),
    "alamat" "text",
    "telepon" character varying(30),
    "email" character varying(150),
    "nama_kasir_aktif" character varying(100),
    "metode_diskon" character varying(20) DEFAULT 'Nominal'::character varying,
    "bank1_nama" character varying(100),
    "bank1_rekening" character varying(50),
    "bank1_atas_nama" character varying(100),
    "bank2_nama" character varying(100),
    "bank2_rekening" character varying(50),
    "bank2_atas_nama" character varying(100),
    "footer_struk_1" character varying(255),
    "footer_struk_2" character varying(255),
    "footer_struk_3" character varying(255),
    "footer_invoice_1" character varying(255),
    "footer_invoice_2" character varying(255),
    "footer_invoice_3" character varying(255),
    "updated_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "pajak_persen" numeric DEFAULT 0,
    "jenis_nota" "text" DEFAULT 'Invoice'::"text",
    "metode_cetak" "text" DEFAULT 'Preview'::"text",
    "logo_nota" boolean DEFAULT false,
    "hormat_kami_nama" "text",
    "poin_min_pembelian" numeric DEFAULT 100000 NOT NULL,
    CONSTRAINT "pengaturan_id_check" CHECK (("id" = 1))
);


ALTER TABLE "public"."pengaturan" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."pengaturan_keuangan" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "modal_awal" numeric(15,2) DEFAULT 0 NOT NULL,
    "tanggal_mulai" "date" NOT NULL,
    "nama_pemilik" "text",
    "npwp" "text",
    "updated_at" timestamp with time zone DEFAULT "now"()
);


ALTER TABLE "public"."pengaturan_keuangan" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."pengeluaran" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "tanggal" "date" NOT NULL,
    "id_kategori_beban" integer NOT NULL,
    "nama_pengeluaran" "text" NOT NULL,
    "jumlah" numeric NOT NULL,
    "metode_bayar" "text" DEFAULT 'Tunai'::"text" NOT NULL,
    "id_pengguna" integer NOT NULL,
    "keterangan" "text",
    "status" "text" DEFAULT 'AKTIF'::"text" NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "voided_at" timestamp with time zone,
    "voided_by" integer,
    "alasan_void" "text",
    CONSTRAINT "pengeluaran_jumlah_check" CHECK (("jumlah" > (0)::numeric)),
    CONSTRAINT "pengeluaran_metode_bayar_check" CHECK (("metode_bayar" = ANY (ARRAY['Tunai'::"text", 'Transfer'::"text", 'QRIS'::"text"]))),
    CONSTRAINT "pengeluaran_status_check" CHECK (("status" = ANY (ARRAY['AKTIF'::"text", 'DIVOID'::"text"])))
);


ALTER TABLE "public"."pengeluaran" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."pengguna" (
    "id" integer NOT NULL,
    "username" character varying(100) NOT NULL,
    "password" character varying(255) NOT NULL,
    "level" character varying(50) DEFAULT 'KASIR'::character varying NOT NULL,
    "aktif" boolean DEFAULT true NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "nama" "text"
);


ALTER TABLE "public"."pengguna" OWNER TO "postgres";


CREATE SEQUENCE IF NOT EXISTS "public"."pengguna_id_seq"
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


ALTER SEQUENCE "public"."pengguna_id_seq" OWNER TO "postgres";


ALTER SEQUENCE "public"."pengguna_id_seq" OWNED BY "public"."pengguna"."id";



CREATE TABLE IF NOT EXISTS "public"."permintaan_libur" (
    "id" bigint NOT NULL,
    "id_jadwal_mingguan" bigint NOT NULL,
    "id_pengguna" integer NOT NULL,
    "tanggal" "date" NOT NULL,
    "status" "text" DEFAULT 'MENUNGGU'::"text" NOT NULL,
    "tipe_jadwal_sebelumnya" "text",
    "id_shift_sebelumnya" bigint,
    "ditinjau_oleh" integer,
    "ditinjau_pada" timestamp with time zone,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "updated_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    CONSTRAINT "permintaan_libur_status_check" CHECK (("status" = ANY (ARRAY['MENUNGGU'::"text", 'DISETUJUI'::"text", 'DITOLAK'::"text", 'DIBATALKAN'::"text"]))),
    CONSTRAINT "permintaan_libur_tipe_sebelumnya_check" CHECK ((("tipe_jadwal_sebelumnya" IS NULL) OR ("tipe_jadwal_sebelumnya" = ANY (ARRAY['PAGI'::"text", 'SORE'::"text", 'FULL'::"text"]))))
);


ALTER TABLE "public"."permintaan_libur" OWNER TO "postgres";


COMMENT ON TABLE "public"."permintaan_libur" IS 'Booking satu hari libur pegawai pada draft jadwal mingguan.';



CREATE SEQUENCE IF NOT EXISTS "public"."permintaan_libur_id_seq"
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


ALTER SEQUENCE "public"."permintaan_libur_id_seq" OWNER TO "postgres";


ALTER SEQUENCE "public"."permintaan_libur_id_seq" OWNED BY "public"."permintaan_libur"."id";



CREATE TABLE IF NOT EXISTS "public"."perpindahan_barang" (
    "id" bigint NOT NULL,
    "nomor_do" "text" NOT NULL,
    "tgl_perpindahan" "date" DEFAULT CURRENT_DATE NOT NULL,
    "arah" "text" NOT NULL,
    "id_pelaksana" integer NOT NULL,
    "id_admin" integer NOT NULL,
    "keterangan" "text",
    "status" "text" DEFAULT 'AKTIF'::"text" NOT NULL,
    "voided_at" timestamp with time zone,
    "voided_by" integer,
    "alasan_void" "text",
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "updated_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    CONSTRAINT "perpindahan_barang_arah_check" CHECK (("arah" = ANY (ARRAY['GUDANG_KE_DISPLAY'::"text", 'DISPLAY_KE_GUDANG'::"text"]))),
    CONSTRAINT "perpindahan_barang_status_check" CHECK (("status" = ANY (ARRAY['AKTIF'::"text", 'DIVOID'::"text"])))
);


ALTER TABLE "public"."perpindahan_barang" OWNER TO "postgres";


COMMENT ON TABLE "public"."perpindahan_barang" IS 'Kepala dokumen perpindahan barang gudang <-> display (DO)';



COMMENT ON COLUMN "public"."perpindahan_barang"."nomor_do" IS 'Nomor dokumen, contoh DO-20261212-001. Dibuat otomatis oleh process_perpindahan_barang';



COMMENT ON COLUMN "public"."perpindahan_barang"."tgl_perpindahan" IS 'Tanggal yang tertulis di kertas DO. Boleh tanggal lampau';



COMMENT ON COLUMN "public"."perpindahan_barang"."arah" IS 'GUDANG_KE_DISPLAY atau DISPLAY_KE_GUDANG';



COMMENT ON COLUMN "public"."perpindahan_barang"."id_pelaksana" IS 'Pegawai yang menulis DO dan membawa barang';



COMMENT ON COLUMN "public"."perpindahan_barang"."id_admin" IS 'Admin yang mencatat dokumen ke sistem (diambil dari sesi login)';



COMMENT ON COLUMN "public"."perpindahan_barang"."status" IS 'AKTIF atau DIVOID (logical delete, stok dikembalikan)';



CREATE SEQUENCE IF NOT EXISTS "public"."perpindahan_barang_id_seq"
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


ALTER SEQUENCE "public"."perpindahan_barang_id_seq" OWNER TO "postgres";


ALTER SEQUENCE "public"."perpindahan_barang_id_seq" OWNED BY "public"."perpindahan_barang"."id";



CREATE TABLE IF NOT EXISTS "public"."po_custom" (
    "id" bigint NOT NULL,
    "no_po" "text" NOT NULL,
    "id_pelanggan" integer NOT NULL,
    "id_produk" integer,
    "tanggal_po" "date" DEFAULT CURRENT_DATE NOT NULL,
    "nama_pesanan" "text" NOT NULL,
    "spesifikasi" "text",
    "atribut_custom" "jsonb" DEFAULT '{}'::"jsonb" NOT NULL,
    "qty" numeric(15,3) DEFAULT 1 NOT NULL,
    "harga_total" numeric(15,2) DEFAULT 0 NOT NULL,
    "target_selesai" "date",
    "status" "text" DEFAULT 'MENUNGGU_DP'::"text" NOT NULL,
    "catatan_internal" "text",
    "created_by" integer,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "updated_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "id_transaksi_keluar" integer,
    "finalized_at" timestamp with time zone,
    "finalized_by" integer,
    CONSTRAINT "po_custom_atribut_object_check" CHECK (("jsonb_typeof"("atribut_custom") = 'object'::"text")),
    CONSTRAINT "po_custom_harga_total_check" CHECK (("harga_total" >= (0)::numeric)),
    CONSTRAINT "po_custom_qty_check" CHECK (("qty" > (0)::numeric)),
    CONSTRAINT "po_custom_status_check" CHECK (("status" = ANY (ARRAY['DRAFT'::"text", 'MENUNGGU_DP'::"text", 'DIPROSES'::"text", 'SIAP_KIRIM'::"text", 'SELESAI'::"text", 'BATAL'::"text"])))
);


ALTER TABLE "public"."po_custom" OWNER TO "postgres";


COMMENT ON TABLE "public"."po_custom" IS 'Pesanan custom pelanggan yang terhubung ke produk inventaris dan pembayaran DP/sisa.';



COMMENT ON COLUMN "public"."po_custom"."atribut_custom" IS 'Spesifikasi fleksibel per pesanan, contoh: {"Model":"Minimalis","Ukuran":"80x210","Bahan":"Kayu"}.';



COMMENT ON COLUMN "public"."po_custom"."id_transaksi_keluar" IS 'Transaksi penjualan yang dibuat saat PO Custom difinalisasi.';



COMMENT ON COLUMN "public"."po_custom"."finalized_at" IS 'Waktu PO Custom difinalisasi menjadi transaksi penjualan.';



COMMENT ON COLUMN "public"."po_custom"."finalized_by" IS 'Pengguna yang melakukan finalisasi PO Custom.';



CREATE SEQUENCE IF NOT EXISTS "public"."po_custom_id_seq"
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


ALTER SEQUENCE "public"."po_custom_id_seq" OWNER TO "postgres";


ALTER SEQUENCE "public"."po_custom_id_seq" OWNED BY "public"."po_custom"."id";



CREATE TABLE IF NOT EXISTS "public"."po_custom_pembayaran" (
    "id" bigint NOT NULL,
    "id_po" bigint NOT NULL,
    "tanggal_bayar" "date" DEFAULT CURRENT_DATE NOT NULL,
    "jumlah_bayar" numeric(15,2) NOT NULL,
    "id_metode_bayar" integer,
    "jenis_pembayaran" "text" DEFAULT 'TAMBAHAN'::"text" NOT NULL,
    "keterangan" "text",
    "created_by" integer,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    CONSTRAINT "po_custom_pembayaran_jenis_check" CHECK (("jenis_pembayaran" = ANY (ARRAY['DP'::"text", 'PELUNASAN'::"text", 'TAMBAHAN'::"text"]))),
    CONSTRAINT "po_custom_pembayaran_jumlah_check" CHECK (("jumlah_bayar" > (0)::numeric))
);


ALTER TABLE "public"."po_custom_pembayaran" OWNER TO "postgres";


CREATE SEQUENCE IF NOT EXISTS "public"."po_custom_pembayaran_id_seq"
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


ALTER SEQUENCE "public"."po_custom_pembayaran_id_seq" OWNER TO "postgres";


ALTER SEQUENCE "public"."po_custom_pembayaran_id_seq" OWNED BY "public"."po_custom_pembayaran"."id";



CREATE SEQUENCE IF NOT EXISTS "public"."produk_id_seq"
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


ALTER SEQUENCE "public"."produk_id_seq" OWNER TO "postgres";


ALTER SEQUENCE "public"."produk_id_seq" OWNED BY "public"."produk"."id";



CREATE TABLE IF NOT EXISTS "public"."qr_session" (
    "id" bigint NOT NULL,
    "token" "text" NOT NULL,
    "expired_at" timestamp with time zone NOT NULL,
    "is_active" boolean DEFAULT true,
    "created_by" integer,
    "created_at" timestamp with time zone DEFAULT "now"()
);


ALTER TABLE "public"."qr_session" OWNER TO "postgres";


CREATE SEQUENCE IF NOT EXISTS "public"."qr_session_id_seq"
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


ALTER SEQUENCE "public"."qr_session_id_seq" OWNER TO "postgres";


ALTER SEQUENCE "public"."qr_session_id_seq" OWNED BY "public"."qr_session"."id";



CREATE TABLE IF NOT EXISTS "public"."retur_pembelian" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "no_retur" "text" NOT NULL,
    "tgl_retur" "date" NOT NULL,
    "id_barang_masuk" bigint NOT NULL,
    "id_supplier" bigint,
    "id_pengguna" bigint,
    "total_nilai" numeric DEFAULT 0,
    "keterangan" "text",
    "created_at" timestamp with time zone DEFAULT "now"()
);


ALTER TABLE "public"."retur_pembelian" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."riwayat_avco" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "id_produk" integer NOT NULL,
    "tanggal" timestamp with time zone DEFAULT "now"() NOT NULL,
    "jenis_mutasi" "text" NOT NULL,
    "id_referensi" integer,
    "qty_masuk" numeric(12,3),
    "qty_keluar" numeric(12,3),
    "harga_satuan_transaksi" numeric,
    "stok_sebelum" numeric(12,3) NOT NULL,
    "avco_sebelum" numeric NOT NULL,
    "stok_sesudah" numeric(12,3) NOT NULL,
    "avco_sesudah" numeric NOT NULL,
    "nilai_persediaan_sesudah" numeric NOT NULL,
    "id_referensi_uuid" "uuid",
    CONSTRAINT "riwayat_avco_jenis_mutasi_check" CHECK (("jenis_mutasi" = ANY (ARRAY['pembelian'::"text", 'penjualan'::"text", 'koreksi'::"text", 'retur_beli'::"text", 'retur_jual'::"text"])))
);


ALTER TABLE "public"."riwayat_avco" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."riwayat_harga_produk" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "id_produk" integer NOT NULL,
    "effective_from" timestamp with time zone DEFAULT "now"() NOT NULL,
    "source" "text" DEFAULT 'trigger'::"text" NOT NULL,
    "id_pengguna" integer,
    "harga_jual_satuan" numeric(15,2) DEFAULT 0 NOT NULL,
    "harga_jual_grosir" numeric(15,2),
    "harga_jual_promo" numeric(15,2),
    "jual_satuan" "text",
    "conversion_ratio" numeric DEFAULT 1 NOT NULL,
    "harga_jual_besar_satuan" numeric(15,2),
    "harga_jual_besar_grosir" numeric(15,2),
    "harga_jual_besar_promo" numeric(15,2),
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    CONSTRAINT "riwayat_harga_produk_source_check" CHECK (("source" = ANY (ARRAY['trigger'::"text", 'backfill_log'::"text", 'initial'::"text"])))
);


ALTER TABLE "public"."riwayat_harga_produk" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."saldo_kas_harian" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "tanggal" "date" NOT NULL,
    "saldo_awal" numeric(15,2) DEFAULT 0 NOT NULL,
    "total_masuk" numeric(15,2) DEFAULT 0 NOT NULL,
    "total_keluar" numeric(15,2) DEFAULT 0 NOT NULL,
    "saldo_akhir" numeric(15,2) GENERATED ALWAYS AS ((("saldo_awal" + "total_masuk") - "total_keluar")) STORED,
    "uang_aktual" numeric(15,2),
    "selisih" numeric(15,2),
    "dikonfirmasi" boolean DEFAULT false,
    "id_pengguna" integer,
    "created_at" timestamp with time zone DEFAULT "now"(),
    "uang_awal" numeric(15,2)
);


ALTER TABLE "public"."saldo_kas_harian" OWNER TO "postgres";


COMMENT ON COLUMN "public"."saldo_kas_harian"."uang_awal" IS 'Uang awal (float) kas kasir yang dimasukkan saat buka sesi untuk kembalian';



CREATE TABLE IF NOT EXISTS "public"."satuan" (
    "id" integer NOT NULL,
    "nama" character varying(50) NOT NULL
);


ALTER TABLE "public"."satuan" OWNER TO "postgres";


CREATE SEQUENCE IF NOT EXISTS "public"."satuan_id_seq"
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


ALTER SEQUENCE "public"."satuan_id_seq" OWNER TO "postgres";


ALTER SEQUENCE "public"."satuan_id_seq" OWNED BY "public"."satuan"."id";



CREATE TABLE IF NOT EXISTS "public"."sesi_stok_opname" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "no_sesi" "text" NOT NULL,
    "tgl_sesi" "date" NOT NULL,
    "status" "text" DEFAULT 'DRAFT'::"text" NOT NULL,
    "id_pengguna" bigint,
    "total_item" integer DEFAULT 0,
    "total_selisih" numeric DEFAULT 0,
    "total_nilai" numeric DEFAULT 0,
    "keterangan" "text",
    "created_at" timestamp with time zone DEFAULT "now"(),
    "applied_at" timestamp with time zone,
    CONSTRAINT "sesi_stok_opname_status_check" CHECK (("status" = ANY (ARRAY['DRAFT'::"text", 'SELESAI'::"text", 'DIBATALKAN'::"text"])))
);


ALTER TABLE "public"."sesi_stok_opname" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."shift_kerja" (
    "id" bigint NOT NULL,
    "kode" "text" NOT NULL,
    "nama" "text" NOT NULL,
    "jam_mulai" time without time zone NOT NULL,
    "jam_selesai" time without time zone NOT NULL,
    "aktif" boolean DEFAULT true NOT NULL,
    "urutan" integer DEFAULT 0 NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "updated_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    CONSTRAINT "shift_kerja_kode_check" CHECK (("kode" = ANY (ARRAY['PAGI'::"text", 'SORE'::"text", 'FULL'::"text"])))
);


ALTER TABLE "public"."shift_kerja" OWNER TO "postgres";


COMMENT ON TABLE "public"."shift_kerja" IS 'Definisi shift kerja Pagi, Sore, dan Full untuk jadwal karyawan.';



CREATE SEQUENCE IF NOT EXISTS "public"."shift_kerja_id_seq"
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


ALTER SEQUENCE "public"."shift_kerja_id_seq" OWNER TO "postgres";


ALTER SEQUENCE "public"."shift_kerja_id_seq" OWNED BY "public"."shift_kerja"."id";



CREATE TABLE IF NOT EXISTS "public"."stok_opname" (
    "id" integer NOT NULL,
    "tgl_opname" "date" DEFAULT CURRENT_DATE NOT NULL,
    "id_produk" integer NOT NULL,
    "stok_sistem" numeric(15,3) DEFAULT 0 NOT NULL,
    "stok_fisik" numeric(15,3) DEFAULT 0 NOT NULL,
    "selisih" numeric(15,3) DEFAULT 0 NOT NULL,
    "keterangan" "text",
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "id_sesi" "uuid",
    "id_pengguna" bigint,
    "klasifikasi" "text",
    "harga_pokok_snap" numeric,
    "stok_sistem_gudang" numeric DEFAULT 0,
    "stok_fisik_gudang" numeric,
    "selisih_gudang" numeric,
    CONSTRAINT "stok_opname_klasifikasi_check" CHECK (("klasifikasi" = ANY (ARRAY['KELEBIHAN'::"text", 'SALAH_CATAT'::"text", 'RUSAK'::"text", 'HILANG'::"text", 'LAINNYA'::"text"])))
);


ALTER TABLE "public"."stok_opname" OWNER TO "postgres";


CREATE SEQUENCE IF NOT EXISTS "public"."stok_opname_id_seq"
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


ALTER SEQUENCE "public"."stok_opname_id_seq" OWNER TO "postgres";


ALTER SEQUENCE "public"."stok_opname_id_seq" OWNED BY "public"."stok_opname"."id";



CREATE TABLE IF NOT EXISTS "public"."supplier" (
    "id" integer NOT NULL,
    "nama_supplier" character varying(200) NOT NULL,
    "alamat" "text",
    "telepon" character varying(30),
    "email" character varying(150),
    "keterangan" "text",
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL
);


ALTER TABLE "public"."supplier" OWNER TO "postgres";


CREATE SEQUENCE IF NOT EXISTS "public"."supplier_id_seq"
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


ALTER SEQUENCE "public"."supplier_id_seq" OWNER TO "postgres";


ALTER SEQUENCE "public"."supplier_id_seq" OWNED BY "public"."supplier"."id";



CREATE TABLE IF NOT EXISTS "public"."transaksi_keluar" (
    "id" integer NOT NULL,
    "no_transaksi" bigint NOT NULL,
    "tgl_transaksi" timestamp without time zone DEFAULT "now"() NOT NULL,
    "id_kasir" integer NOT NULL,
    "id_pelanggan" integer,
    "id_metode_bayar" integer,
    "subtotal" numeric(15,2) DEFAULT 0 NOT NULL,
    "diskon_persen" numeric(5,2) DEFAULT 0 NOT NULL,
    "diskon_nominal" numeric(15,2) DEFAULT 0 NOT NULL,
    "pajak_persen" numeric(5,2) DEFAULT 0 NOT NULL,
    "pajak_nominal" numeric(15,2) DEFAULT 0 NOT NULL,
    "total" numeric(15,2) DEFAULT 0 NOT NULL,
    "bayar" numeric(15,2) DEFAULT 0 NOT NULL,
    "kembali" numeric(15,2) DEFAULT 0 NOT NULL,
    "dp" numeric(15,2) DEFAULT 0 NOT NULL,
    "sisa" numeric(15,2) DEFAULT 0 NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "total_hpp" numeric(15,2) DEFAULT 0,
    "laba_kotor" numeric(15,2) DEFAULT 0,
    "status" character varying DEFAULT 'berhasil'::character varying
);


ALTER TABLE "public"."transaksi_keluar" OWNER TO "postgres";


CREATE SEQUENCE IF NOT EXISTS "public"."transaksi_keluar_id_seq"
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


ALTER SEQUENCE "public"."transaksi_keluar_id_seq" OWNER TO "postgres";


ALTER SEQUENCE "public"."transaksi_keluar_id_seq" OWNED BY "public"."transaksi_keluar"."id";



CREATE OR REPLACE VIEW "public"."v_katalog_publik" AS
 SELECT "p"."id",
    "p"."nama_produk",
    "p"."sku",
    "p"."barcode",
    "k"."nama" AS "kategori",
    "m"."nama" AS "merk",
    "s"."nama" AS "satuan",
    "p"."jual_satuan",
    "p"."conversion_ratio",
    "p"."qty_per_unit",
    "p"."harga_jual_satuan",
    "p"."harga_jual_grosir",
    "p"."harga_jual_promo",
    "p"."harga_jual_besar_satuan",
    "p"."harga_jual_besar_grosir",
    "p"."harga_jual_besar_promo",
    "p"."diskon",
    "p"."stok",
    "p"."stok_gudang",
    ("p"."id_produk_master" IS NOT NULL) AS "is_paket",
    "p"."updated_at"
   FROM ((("public"."produk" "p"
     LEFT JOIN "public"."kategori" "k" ON (("k"."id" = "p"."id_kategori")))
     LEFT JOIN "public"."merk" "m" ON (("m"."id" = "p"."id_merk")))
     LEFT JOIN "public"."satuan" "s" ON (("s"."id" = "p"."id_satuan")));


ALTER VIEW "public"."v_katalog_publik" OWNER TO "postgres";


COMMENT ON VIEW "public"."v_katalog_publik" IS 'Katalog publik read-only untuk landing page. Tidak memuat harga modal/AVCO.';



CREATE OR REPLACE VIEW "public"."v_stok_produk" WITH ("security_invoker"='on') AS
 SELECT "p"."id",
    "p"."nama_produk",
    "p"."hitung_stok",
    "p"."harga_modal",
    COALESCE("sum"("bm"."jumlah"), (0)::numeric) AS "total_masuk",
    COALESCE("sum"("dtk"."qty"), (0)::numeric) AS "total_keluar",
    COALESCE("sum"("so"."selisih"), (0)::numeric) AS "koreksi_opname",
        CASE
            WHEN ("p"."hitung_stok" = false) THEN (0)::numeric
            ELSE ((COALESCE("sum"("bm"."jumlah"), (0)::numeric) - COALESCE("sum"("dtk"."qty"), (0)::numeric)) + COALESCE("sum"("so"."selisih"), (0)::numeric))
        END AS "stok_saat_ini",
    ("p"."harga_modal" *
        CASE
            WHEN ("p"."hitung_stok" = false) THEN (0)::numeric
            ELSE ((COALESCE("sum"("bm"."jumlah"), (0)::numeric) - COALESCE("sum"("dtk"."qty"), (0)::numeric)) + COALESCE("sum"("so"."selisih"), (0)::numeric))
        END) AS "nilai_stok"
   FROM ((("public"."produk" "p"
     LEFT JOIN "public"."barang_masuk" "bm" ON (("bm"."id_produk" = "p"."id")))
     LEFT JOIN "public"."detail_transaksi_keluar" "dtk" ON (("dtk"."id_produk" = "p"."id")))
     LEFT JOIN "public"."stok_opname" "so" ON (("so"."id_produk" = "p"."id")))
  GROUP BY "p"."id", "p"."nama_produk", "p"."hitung_stok", "p"."harga_modal";


ALTER VIEW "public"."v_stok_produk" OWNER TO "postgres";


ALTER TABLE ONLY "public"."absensi" ALTER COLUMN "id" SET DEFAULT "nextval"('"public"."absensi_id_seq"'::"regclass");



ALTER TABLE ONLY "public"."barang_masuk" ALTER COLUMN "id" SET DEFAULT "nextval"('"public"."barang_masuk_id_seq"'::"regclass");



ALTER TABLE ONLY "public"."detail_perpindahan_barang" ALTER COLUMN "id" SET DEFAULT "nextval"('"public"."detail_perpindahan_barang_id_seq"'::"regclass");



ALTER TABLE ONLY "public"."detail_transaksi_keluar" ALTER COLUMN "id" SET DEFAULT "nextval"('"public"."detail_transaksi_keluar_id_seq"'::"regclass");



ALTER TABLE ONLY "public"."jadwal_karyawan" ALTER COLUMN "id" SET DEFAULT "nextval"('"public"."jadwal_karyawan_id_seq"'::"regclass");



ALTER TABLE ONLY "public"."jadwal_mingguan" ALTER COLUMN "id" SET DEFAULT "nextval"('"public"."jadwal_mingguan_id_seq"'::"regclass");



ALTER TABLE ONLY "public"."kategori" ALTER COLUMN "id" SET DEFAULT "nextval"('"public"."kategori_id_seq"'::"regclass");



ALTER TABLE ONLY "public"."kategori_beban" ALTER COLUMN "id" SET DEFAULT "nextval"('"public"."kategori_beban_id_seq"'::"regclass");



ALTER TABLE ONLY "public"."lokasi_area" ALTER COLUMN "id" SET DEFAULT "nextval"('"public"."lokasi_area_id_seq"'::"regclass");



ALTER TABLE ONLY "public"."merk" ALTER COLUMN "id" SET DEFAULT "nextval"('"public"."merk_id_seq"'::"regclass");



ALTER TABLE ONLY "public"."metode_bayar" ALTER COLUMN "id" SET DEFAULT "nextval"('"public"."metode_bayar_id_seq"'::"regclass");



ALTER TABLE ONLY "public"."pelanggan" ALTER COLUMN "id" SET DEFAULT "nextval"('"public"."pelanggan_id_seq"'::"regclass");



ALTER TABLE ONLY "public"."pengguna" ALTER COLUMN "id" SET DEFAULT "nextval"('"public"."pengguna_id_seq"'::"regclass");



ALTER TABLE ONLY "public"."permintaan_libur" ALTER COLUMN "id" SET DEFAULT "nextval"('"public"."permintaan_libur_id_seq"'::"regclass");



ALTER TABLE ONLY "public"."perpindahan_barang" ALTER COLUMN "id" SET DEFAULT "nextval"('"public"."perpindahan_barang_id_seq"'::"regclass");



ALTER TABLE ONLY "public"."po_custom" ALTER COLUMN "id" SET DEFAULT "nextval"('"public"."po_custom_id_seq"'::"regclass");



ALTER TABLE ONLY "public"."po_custom_pembayaran" ALTER COLUMN "id" SET DEFAULT "nextval"('"public"."po_custom_pembayaran_id_seq"'::"regclass");



ALTER TABLE ONLY "public"."produk" ALTER COLUMN "id" SET DEFAULT "nextval"('"public"."produk_id_seq"'::"regclass");



ALTER TABLE ONLY "public"."qr_session" ALTER COLUMN "id" SET DEFAULT "nextval"('"public"."qr_session_id_seq"'::"regclass");



ALTER TABLE ONLY "public"."satuan" ALTER COLUMN "id" SET DEFAULT "nextval"('"public"."satuan_id_seq"'::"regclass");



ALTER TABLE ONLY "public"."shift_kerja" ALTER COLUMN "id" SET DEFAULT "nextval"('"public"."shift_kerja_id_seq"'::"regclass");



ALTER TABLE ONLY "public"."stok_opname" ALTER COLUMN "id" SET DEFAULT "nextval"('"public"."stok_opname_id_seq"'::"regclass");



ALTER TABLE ONLY "public"."supplier" ALTER COLUMN "id" SET DEFAULT "nextval"('"public"."supplier_id_seq"'::"regclass");



ALTER TABLE ONLY "public"."transaksi_keluar" ALTER COLUMN "id" SET DEFAULT "nextval"('"public"."transaksi_keluar_id_seq"'::"regclass");



ALTER TABLE ONLY "public"."absensi"
    ADD CONSTRAINT "absensi_id_pengguna_tanggal_key" UNIQUE ("id_pengguna", "tanggal");



ALTER TABLE ONLY "public"."absensi"
    ADD CONSTRAINT "absensi_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."barang_masuk"
    ADD CONSTRAINT "barang_masuk_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."detail_perpindahan_barang"
    ADD CONSTRAINT "detail_perpindahan_barang_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."detail_retur_pembelian"
    ADD CONSTRAINT "detail_retur_pembelian_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."detail_transaksi_keluar"
    ADD CONSTRAINT "detail_transaksi_keluar_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."event_promo"
    ADD CONSTRAINT "event_promo_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."event_promo_produk"
    ADD CONSTRAINT "event_promo_produk_id_event_promo_id_produk_key" UNIQUE ("id_event_promo", "id_produk");



ALTER TABLE ONLY "public"."event_promo_produk"
    ADD CONSTRAINT "event_promo_produk_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."jadwal_karyawan"
    ADD CONSTRAINT "jadwal_karyawan_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."jadwal_karyawan"
    ADD CONSTRAINT "jadwal_karyawan_unique_detail" UNIQUE ("id_jadwal_mingguan", "id_pengguna", "tanggal");



ALTER TABLE ONLY "public"."jadwal_karyawan"
    ADD CONSTRAINT "jadwal_karyawan_unique_pengguna_tanggal" UNIQUE ("id_pengguna", "tanggal");



ALTER TABLE ONLY "public"."jadwal_mingguan"
    ADD CONSTRAINT "jadwal_mingguan_minggu_mulai_key" UNIQUE ("minggu_mulai");



ALTER TABLE ONLY "public"."jadwal_mingguan"
    ADD CONSTRAINT "jadwal_mingguan_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."kas_admin_topup"
    ADD CONSTRAINT "kas_admin_topup_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."kategori_beban"
    ADD CONSTRAINT "kategori_beban_nama_key" UNIQUE ("nama");



ALTER TABLE ONLY "public"."kategori_beban"
    ADD CONSTRAINT "kategori_beban_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."kategori"
    ADD CONSTRAINT "kategori_nama_key" UNIQUE ("nama");



ALTER TABLE ONLY "public"."kategori"
    ADD CONSTRAINT "kategori_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."log_aktivitas"
    ADD CONSTRAINT "log_aktivitas_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."lokasi_area"
    ADD CONSTRAINT "lokasi_area_nama_key" UNIQUE ("nama");



ALTER TABLE ONLY "public"."lokasi_area"
    ADD CONSTRAINT "lokasi_area_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."merk"
    ADD CONSTRAINT "merk_kode_key" UNIQUE ("kode");



ALTER TABLE ONLY "public"."merk"
    ADD CONSTRAINT "merk_nama_key" UNIQUE ("nama");



ALTER TABLE ONLY "public"."merk"
    ADD CONSTRAINT "merk_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."metode_bayar"
    ADD CONSTRAINT "metode_bayar_nama_key" UNIQUE ("nama");



ALTER TABLE ONLY "public"."metode_bayar"
    ADD CONSTRAINT "metode_bayar_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."pelanggan"
    ADD CONSTRAINT "pelanggan_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."pengaturan_keuangan"
    ADD CONSTRAINT "pengaturan_keuangan_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."pengaturan"
    ADD CONSTRAINT "pengaturan_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."pengeluaran"
    ADD CONSTRAINT "pengeluaran_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."pengguna"
    ADD CONSTRAINT "pengguna_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."pengguna"
    ADD CONSTRAINT "pengguna_username_key" UNIQUE ("username");



ALTER TABLE ONLY "public"."permintaan_libur"
    ADD CONSTRAINT "permintaan_libur_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."perpindahan_barang"
    ADD CONSTRAINT "perpindahan_barang_nomor_do_key" UNIQUE ("nomor_do");



ALTER TABLE ONLY "public"."perpindahan_barang"
    ADD CONSTRAINT "perpindahan_barang_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."po_custom"
    ADD CONSTRAINT "po_custom_no_po_key" UNIQUE ("no_po");



ALTER TABLE ONLY "public"."po_custom_pembayaran"
    ADD CONSTRAINT "po_custom_pembayaran_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."po_custom"
    ADD CONSTRAINT "po_custom_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."produk"
    ADD CONSTRAINT "produk_barcode_key" UNIQUE ("barcode");



ALTER TABLE ONLY "public"."produk"
    ADD CONSTRAINT "produk_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."produk"
    ADD CONSTRAINT "produk_sku_key" UNIQUE ("sku");



ALTER TABLE ONLY "public"."qr_session"
    ADD CONSTRAINT "qr_session_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."qr_session"
    ADD CONSTRAINT "qr_session_token_key" UNIQUE ("token");



ALTER TABLE ONLY "public"."retur_pembelian"
    ADD CONSTRAINT "retur_pembelian_no_retur_key" UNIQUE ("no_retur");



ALTER TABLE ONLY "public"."retur_pembelian"
    ADD CONSTRAINT "retur_pembelian_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."riwayat_avco"
    ADD CONSTRAINT "riwayat_avco_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."riwayat_harga_produk"
    ADD CONSTRAINT "riwayat_harga_produk_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."saldo_kas_harian"
    ADD CONSTRAINT "saldo_kas_harian_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."saldo_kas_harian"
    ADD CONSTRAINT "saldo_kas_harian_tanggal_key" UNIQUE ("tanggal");



ALTER TABLE ONLY "public"."satuan"
    ADD CONSTRAINT "satuan_nama_key" UNIQUE ("nama");



ALTER TABLE ONLY "public"."satuan"
    ADD CONSTRAINT "satuan_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."sesi_stok_opname"
    ADD CONSTRAINT "sesi_stok_opname_no_sesi_key" UNIQUE ("no_sesi");



ALTER TABLE ONLY "public"."sesi_stok_opname"
    ADD CONSTRAINT "sesi_stok_opname_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."shift_kerja"
    ADD CONSTRAINT "shift_kerja_kode_key" UNIQUE ("kode");



ALTER TABLE ONLY "public"."shift_kerja"
    ADD CONSTRAINT "shift_kerja_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."stok_opname"
    ADD CONSTRAINT "stok_opname_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."supplier"
    ADD CONSTRAINT "supplier_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."transaksi_keluar"
    ADD CONSTRAINT "transaksi_keluar_no_transaksi_key" UNIQUE ("no_transaksi");



ALTER TABLE ONLY "public"."transaksi_keluar"
    ADD CONSTRAINT "transaksi_keluar_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."absensi"
    ADD CONSTRAINT "unique_absensi_per_hari" UNIQUE ("id_pengguna", "tanggal");



CREATE INDEX "idx_absensi_pengguna" ON "public"."absensi" USING "btree" ("id_pengguna");



CREATE INDEX "idx_absensi_tanggal" ON "public"."absensi" USING "btree" ("tanggal");



CREATE INDEX "idx_barang_masuk_harga_ditentukan" ON "public"."barang_masuk" USING "btree" ("harga_ditentukan") WHERE ("status" = 'AKTIF'::"text");



CREATE INDEX "idx_barang_masuk_no_surat" ON "public"."barang_masuk" USING "btree" ("no_surat");



CREATE INDEX "idx_barang_masuk_produk_status" ON "public"."barang_masuk" USING "btree" ("id_produk", "status");



CREATE INDEX "idx_barang_masuk_status" ON "public"."barang_masuk" USING "btree" ("status");



CREATE INDEX "idx_barang_masuk_tgl_id" ON "public"."barang_masuk" USING "btree" ("tgl_masuk", "id");



CREATE INDEX "idx_bm_produk" ON "public"."barang_masuk" USING "btree" ("id_produk");



CREATE INDEX "idx_bm_tgl" ON "public"."barang_masuk" USING "btree" ("tgl_masuk");



CREATE INDEX "idx_detail_perpindahan_barang_induk" ON "public"."detail_perpindahan_barang" USING "btree" ("id_perpindahan");



CREATE INDEX "idx_detail_perpindahan_barang_produk" ON "public"."detail_perpindahan_barang" USING "btree" ("id_produk");



CREATE INDEX "idx_detail_produk" ON "public"."detail_transaksi_keluar" USING "btree" ("id_produk");



CREATE INDEX "idx_detail_trx" ON "public"."detail_transaksi_keluar" USING "btree" ("id_transaksi");



CREATE INDEX "idx_event_promo_aktif" ON "public"."event_promo" USING "btree" ("aktif");



CREATE INDEX "idx_event_promo_produk_id_produk" ON "public"."event_promo_produk" USING "btree" ("id_produk");



CREATE INDEX "idx_event_promo_tanggal" ON "public"."event_promo" USING "btree" ("tanggal_mulai", "tanggal_selesai");



CREATE INDEX "idx_jadwal_karyawan_mingguan" ON "public"."jadwal_karyawan" USING "btree" ("id_jadwal_mingguan");



CREATE INDEX "idx_jadwal_karyawan_pengguna_tanggal" ON "public"."jadwal_karyawan" USING "btree" ("id_pengguna", "tanggal");



CREATE INDEX "idx_jadwal_karyawan_tanggal" ON "public"."jadwal_karyawan" USING "btree" ("tanggal");



CREATE INDEX "idx_kas_admin_topup_tanggal" ON "public"."kas_admin_topup" USING "btree" ("tanggal" DESC);



CREATE INDEX "idx_log_aktivitas_created_at" ON "public"."log_aktivitas" USING "btree" ("created_at" DESC);



CREATE INDEX "idx_log_aktivitas_entitas" ON "public"."log_aktivitas" USING "btree" ("entitas");



CREATE INDEX "idx_log_aktivitas_pengguna" ON "public"."log_aktivitas" USING "btree" ("id_pengguna");



CREATE INDEX "idx_opname_produk" ON "public"."stok_opname" USING "btree" ("id_produk");



CREATE INDEX "idx_pengeluaran_created_at" ON "public"."pengeluaran" USING "btree" ("created_at" DESC);



CREATE INDEX "idx_pengeluaran_kategori" ON "public"."pengeluaran" USING "btree" ("id_kategori_beban");



CREATE INDEX "idx_pengeluaran_status" ON "public"."pengeluaran" USING "btree" ("status");



CREATE INDEX "idx_pengeluaran_tanggal" ON "public"."pengeluaran" USING "btree" ("tanggal" DESC);



CREATE INDEX "idx_permintaan_libur_jadwal_tanggal" ON "public"."permintaan_libur" USING "btree" ("id_jadwal_mingguan", "tanggal") WHERE ("status" = ANY (ARRAY['MENUNGGU'::"text", 'DISETUJUI'::"text"]));



CREATE INDEX "idx_perpindahan_barang_admin" ON "public"."perpindahan_barang" USING "btree" ("id_admin");



CREATE INDEX "idx_perpindahan_barang_pelaksana" ON "public"."perpindahan_barang" USING "btree" ("id_pelaksana");



CREATE INDEX "idx_perpindahan_barang_status" ON "public"."perpindahan_barang" USING "btree" ("status");



CREATE INDEX "idx_perpindahan_barang_tgl" ON "public"."perpindahan_barang" USING "btree" ("tgl_perpindahan" DESC);



CREATE INDEX "idx_po_custom_finalized_at" ON "public"."po_custom" USING "btree" ("finalized_at") WHERE ("finalized_at" IS NOT NULL);



CREATE UNIQUE INDEX "idx_po_custom_id_transaksi_keluar" ON "public"."po_custom" USING "btree" ("id_transaksi_keluar") WHERE ("id_transaksi_keluar" IS NOT NULL);



CREATE INDEX "idx_po_custom_pelanggan" ON "public"."po_custom" USING "btree" ("id_pelanggan");



CREATE INDEX "idx_po_custom_pembayaran_po" ON "public"."po_custom_pembayaran" USING "btree" ("id_po");



CREATE INDEX "idx_po_custom_produk" ON "public"."po_custom" USING "btree" ("id_produk");



CREATE INDEX "idx_po_custom_status" ON "public"."po_custom" USING "btree" ("status");



CREATE INDEX "idx_po_custom_target_selesai" ON "public"."po_custom" USING "btree" ("target_selesai");



CREATE INDEX "idx_produk_hitung_stok" ON "public"."produk" USING "btree" ("hitung_stok") WHERE ("hitung_stok" = true);



CREATE INDEX "idx_produk_id_lokasi_area" ON "public"."produk" USING "btree" ("id_lokasi_area");



CREATE INDEX "idx_produk_id_merk" ON "public"."produk" USING "btree" ("id_merk");



CREATE INDEX "idx_produk_kategori" ON "public"."produk" USING "btree" ("id_kategori");



CREATE INDEX "idx_produk_satuan" ON "public"."produk" USING "btree" ("id_satuan");



CREATE INDEX "idx_produk_sku" ON "public"."produk" USING "btree" ("sku");



CREATE INDEX "idx_produk_stockin_lookup" ON "public"."produk" USING "btree" ("hitung_stok", "id_produk_master", "nama_produk");



CREATE INDEX "idx_qr_session_expired" ON "public"."qr_session" USING "btree" ("expired_at");



CREATE INDEX "idx_qr_session_token" ON "public"."qr_session" USING "btree" ("token");



CREATE INDEX "idx_retur_pembelian_supplier" ON "public"."retur_pembelian" USING "btree" ("id_supplier");



CREATE INDEX "idx_retur_pembelian_tgl" ON "public"."retur_pembelian" USING "btree" ("tgl_retur");



CREATE INDEX "idx_riwayat_avco_produk" ON "public"."riwayat_avco" USING "btree" ("id_produk", "tanggal" DESC);



CREATE INDEX "idx_riwayat_harga_produk_produk_tanggal" ON "public"."riwayat_harga_produk" USING "btree" ("id_produk", "effective_from" DESC);



CREATE INDEX "idx_sesi_stok_opname_status" ON "public"."sesi_stok_opname" USING "btree" ("status");



CREATE INDEX "idx_sesi_stok_opname_tgl" ON "public"."sesi_stok_opname" USING "btree" ("tgl_sesi");



CREATE INDEX "idx_stok_opname_id_sesi" ON "public"."stok_opname" USING "btree" ("id_sesi");



CREATE INDEX "idx_stok_opname_klasifikasi" ON "public"."stok_opname" USING "btree" ("klasifikasi");



CREATE INDEX "idx_transaksi_keluar_status" ON "public"."transaksi_keluar" USING "btree" ("status");



CREATE INDEX "idx_transaksi_keluar_status_tgl" ON "public"."transaksi_keluar" USING "btree" ("status", "tgl_transaksi" DESC);



CREATE INDEX "idx_trx_kasir" ON "public"."transaksi_keluar" USING "btree" ("id_kasir");



CREATE INDEX "idx_trx_tgl" ON "public"."transaksi_keluar" USING "btree" ("tgl_transaksi");



CREATE UNIQUE INDEX "permintaan_libur_unique_aktif" ON "public"."permintaan_libur" USING "btree" ("id_jadwal_mingguan", "id_pengguna") WHERE ("status" = ANY (ARRAY['MENUNGGU'::"text", 'DISETUJUI'::"text"]));



CREATE OR REPLACE TRIGGER "trg_absensi_updated_at" BEFORE UPDATE ON "public"."absensi" FOR EACH ROW EXECUTE FUNCTION "private"."set_absensi_updated_at"();



CREATE OR REPLACE TRIGGER "trg_cek_overlap_event_promo" BEFORE INSERT OR UPDATE ON "public"."event_promo_produk" FOR EACH ROW EXECUTE FUNCTION "public"."cek_overlap_event_promo"();



CREATE OR REPLACE TRIGGER "trg_guard_produk_paket" BEFORE INSERT OR UPDATE OF "id_produk_master", "qty_per_unit", "hitung_stok", "jenis_isi_paket", "isi_satuan" ON "public"."produk" FOR EACH ROW EXECUTE FUNCTION "public"."guard_produk_paket"();



CREATE OR REPLACE TRIGGER "trg_jadwal_karyawan_updated_at" BEFORE UPDATE ON "public"."jadwal_karyawan" FOR EACH ROW EXECUTE FUNCTION "public"."set_jadwal_updated_at"();



CREATE OR REPLACE TRIGGER "trg_jadwal_mingguan_updated_at" BEFORE UPDATE ON "public"."jadwal_mingguan" FOR EACH ROW EXECUTE FUNCTION "public"."set_jadwal_updated_at"();



CREATE OR REPLACE TRIGGER "trg_selisih_opname" BEFORE INSERT OR UPDATE ON "public"."stok_opname" FOR EACH ROW EXECUTE FUNCTION "public"."fn_hitung_selisih_opname"();



CREATE OR REPLACE TRIGGER "trg_set_po_custom_updated_at" BEFORE UPDATE ON "public"."po_custom" FOR EACH ROW EXECUTE FUNCTION "public"."set_po_custom_updated_at"();



CREATE OR REPLACE TRIGGER "trg_shift_kerja_updated_at" BEFORE UPDATE ON "public"."shift_kerja" FOR EACH ROW EXECUTE FUNCTION "public"."set_jadwal_updated_at"();



CREATE OR REPLACE TRIGGER "trg_snapshot_harga_produk" AFTER INSERT OR UPDATE ON "public"."produk" FOR EACH ROW EXECUTE FUNCTION "public"."trg_snapshot_harga_produk"();



CREATE OR REPLACE TRIGGER "trg_sync_harga_jual_besar" BEFORE INSERT OR UPDATE OF "harga_jual_satuan", "harga_jual_grosir", "harga_jual_promo", "conversion_ratio", "jual_satuan", "harga_jual_besar_manual", "harga_jual_besar_satuan", "harga_jual_besar_grosir", "harga_jual_besar_promo" ON "public"."produk" FOR EACH ROW EXECUTE FUNCTION "public"."sync_harga_jual_besar"();



CREATE OR REPLACE TRIGGER "trg_validasi_permintaan_libur" BEFORE INSERT OR UPDATE ON "public"."permintaan_libur" FOR EACH ROW EXECUTE FUNCTION "private"."validasi_permintaan_libur"();



ALTER TABLE ONLY "public"."absensi"
    ADD CONSTRAINT "absensi_dicatat_oleh_fkey" FOREIGN KEY ("dicatat_oleh") REFERENCES "public"."pengguna"("id") ON DELETE SET NULL;



ALTER TABLE ONLY "public"."absensi"
    ADD CONSTRAINT "absensi_id_pengguna_fkey" FOREIGN KEY ("id_pengguna") REFERENCES "public"."pengguna"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."barang_masuk"
    ADD CONSTRAINT "barang_masuk_id_produk_fkey" FOREIGN KEY ("id_produk") REFERENCES "public"."produk"("id");



ALTER TABLE ONLY "public"."barang_masuk"
    ADD CONSTRAINT "barang_masuk_id_supplier_fkey" FOREIGN KEY ("id_supplier") REFERENCES "public"."supplier"("id");



ALTER TABLE ONLY "public"."barang_masuk"
    ADD CONSTRAINT "barang_masuk_voided_by_fkey" FOREIGN KEY ("voided_by") REFERENCES "public"."pengguna"("id");



ALTER TABLE ONLY "public"."detail_perpindahan_barang"
    ADD CONSTRAINT "detail_perpindahan_barang_id_perpindahan_fkey" FOREIGN KEY ("id_perpindahan") REFERENCES "public"."perpindahan_barang"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."detail_perpindahan_barang"
    ADD CONSTRAINT "detail_perpindahan_barang_id_produk_fkey" FOREIGN KEY ("id_produk") REFERENCES "public"."produk"("id");



ALTER TABLE ONLY "public"."detail_retur_pembelian"
    ADD CONSTRAINT "detail_retur_pembelian_id_produk_fkey" FOREIGN KEY ("id_produk") REFERENCES "public"."produk"("id");



ALTER TABLE ONLY "public"."detail_retur_pembelian"
    ADD CONSTRAINT "detail_retur_pembelian_id_retur_fkey" FOREIGN KEY ("id_retur") REFERENCES "public"."retur_pembelian"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."detail_transaksi_keluar"
    ADD CONSTRAINT "detail_transaksi_keluar_id_produk_fkey" FOREIGN KEY ("id_produk") REFERENCES "public"."produk"("id");



ALTER TABLE ONLY "public"."detail_transaksi_keluar"
    ADD CONSTRAINT "detail_transaksi_keluar_id_transaksi_fkey" FOREIGN KEY ("id_transaksi") REFERENCES "public"."transaksi_keluar"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."event_promo_produk"
    ADD CONSTRAINT "event_promo_produk_id_event_promo_fkey" FOREIGN KEY ("id_event_promo") REFERENCES "public"."event_promo"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."event_promo_produk"
    ADD CONSTRAINT "event_promo_produk_id_produk_fkey" FOREIGN KEY ("id_produk") REFERENCES "public"."produk"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."produk"
    ADD CONSTRAINT "fk_produk_id_produk_master" FOREIGN KEY ("id_produk_master") REFERENCES "public"."produk"("id");



ALTER TABLE ONLY "public"."jadwal_karyawan"
    ADD CONSTRAINT "jadwal_karyawan_id_jadwal_mingguan_fkey" FOREIGN KEY ("id_jadwal_mingguan") REFERENCES "public"."jadwal_mingguan"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."jadwal_karyawan"
    ADD CONSTRAINT "jadwal_karyawan_id_pengguna_fkey" FOREIGN KEY ("id_pengguna") REFERENCES "public"."pengguna"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."jadwal_karyawan"
    ADD CONSTRAINT "jadwal_karyawan_id_shift_fkey" FOREIGN KEY ("id_shift") REFERENCES "public"."shift_kerja"("id");



ALTER TABLE ONLY "public"."jadwal_mingguan"
    ADD CONSTRAINT "jadwal_mingguan_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "public"."pengguna"("id");



ALTER TABLE ONLY "public"."jadwal_mingguan"
    ADD CONSTRAINT "jadwal_mingguan_updated_by_fkey" FOREIGN KEY ("updated_by") REFERENCES "public"."pengguna"("id");



ALTER TABLE ONLY "public"."kas_admin_topup"
    ADD CONSTRAINT "kas_admin_topup_id_pengguna_fkey" FOREIGN KEY ("id_pengguna") REFERENCES "public"."pengguna"("id");



ALTER TABLE ONLY "public"."log_aktivitas"
    ADD CONSTRAINT "log_aktivitas_id_pengguna_fkey" FOREIGN KEY ("id_pengguna") REFERENCES "public"."pengguna"("id");



ALTER TABLE ONLY "public"."pengeluaran"
    ADD CONSTRAINT "pengeluaran_id_kategori_beban_fkey" FOREIGN KEY ("id_kategori_beban") REFERENCES "public"."kategori_beban"("id");



ALTER TABLE ONLY "public"."pengeluaran"
    ADD CONSTRAINT "pengeluaran_id_pengguna_fkey" FOREIGN KEY ("id_pengguna") REFERENCES "public"."pengguna"("id");



ALTER TABLE ONLY "public"."pengeluaran"
    ADD CONSTRAINT "pengeluaran_voided_by_fkey" FOREIGN KEY ("voided_by") REFERENCES "public"."pengguna"("id");



ALTER TABLE ONLY "public"."permintaan_libur"
    ADD CONSTRAINT "permintaan_libur_ditinjau_oleh_fkey" FOREIGN KEY ("ditinjau_oleh") REFERENCES "public"."pengguna"("id");



ALTER TABLE ONLY "public"."permintaan_libur"
    ADD CONSTRAINT "permintaan_libur_id_jadwal_mingguan_fkey" FOREIGN KEY ("id_jadwal_mingguan") REFERENCES "public"."jadwal_mingguan"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."permintaan_libur"
    ADD CONSTRAINT "permintaan_libur_id_pengguna_fkey" FOREIGN KEY ("id_pengguna") REFERENCES "public"."pengguna"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."permintaan_libur"
    ADD CONSTRAINT "permintaan_libur_id_shift_sebelumnya_fkey" FOREIGN KEY ("id_shift_sebelumnya") REFERENCES "public"."shift_kerja"("id");



ALTER TABLE ONLY "public"."perpindahan_barang"
    ADD CONSTRAINT "perpindahan_barang_id_admin_fkey" FOREIGN KEY ("id_admin") REFERENCES "public"."pengguna"("id");



ALTER TABLE ONLY "public"."perpindahan_barang"
    ADD CONSTRAINT "perpindahan_barang_id_pelaksana_fkey" FOREIGN KEY ("id_pelaksana") REFERENCES "public"."pengguna"("id");



ALTER TABLE ONLY "public"."perpindahan_barang"
    ADD CONSTRAINT "perpindahan_barang_voided_by_fkey" FOREIGN KEY ("voided_by") REFERENCES "public"."pengguna"("id");



ALTER TABLE ONLY "public"."po_custom"
    ADD CONSTRAINT "po_custom_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "public"."pengguna"("id");



ALTER TABLE ONLY "public"."po_custom"
    ADD CONSTRAINT "po_custom_finalized_by_fkey" FOREIGN KEY ("finalized_by") REFERENCES "public"."pengguna"("id");



ALTER TABLE ONLY "public"."po_custom"
    ADD CONSTRAINT "po_custom_id_pelanggan_fkey" FOREIGN KEY ("id_pelanggan") REFERENCES "public"."pelanggan"("id");



ALTER TABLE ONLY "public"."po_custom"
    ADD CONSTRAINT "po_custom_id_produk_fkey" FOREIGN KEY ("id_produk") REFERENCES "public"."produk"("id");



ALTER TABLE ONLY "public"."po_custom"
    ADD CONSTRAINT "po_custom_id_transaksi_keluar_fkey" FOREIGN KEY ("id_transaksi_keluar") REFERENCES "public"."transaksi_keluar"("id");



ALTER TABLE ONLY "public"."po_custom_pembayaran"
    ADD CONSTRAINT "po_custom_pembayaran_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "public"."pengguna"("id");



ALTER TABLE ONLY "public"."po_custom_pembayaran"
    ADD CONSTRAINT "po_custom_pembayaran_id_metode_bayar_fkey" FOREIGN KEY ("id_metode_bayar") REFERENCES "public"."metode_bayar"("id");



ALTER TABLE ONLY "public"."po_custom_pembayaran"
    ADD CONSTRAINT "po_custom_pembayaran_id_po_fkey" FOREIGN KEY ("id_po") REFERENCES "public"."po_custom"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."produk"
    ADD CONSTRAINT "produk_id_kategori_fkey" FOREIGN KEY ("id_kategori") REFERENCES "public"."kategori"("id");



ALTER TABLE ONLY "public"."produk"
    ADD CONSTRAINT "produk_id_lokasi_area_fkey" FOREIGN KEY ("id_lokasi_area") REFERENCES "public"."lokasi_area"("id");



ALTER TABLE ONLY "public"."produk"
    ADD CONSTRAINT "produk_id_merk_fkey" FOREIGN KEY ("id_merk") REFERENCES "public"."merk"("id");



ALTER TABLE ONLY "public"."produk"
    ADD CONSTRAINT "produk_id_satuan_fkey" FOREIGN KEY ("id_satuan") REFERENCES "public"."satuan"("id");



ALTER TABLE ONLY "public"."qr_session"
    ADD CONSTRAINT "qr_session_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "public"."pengguna"("id") ON DELETE SET NULL;



ALTER TABLE ONLY "public"."retur_pembelian"
    ADD CONSTRAINT "retur_pembelian_id_barang_masuk_fkey" FOREIGN KEY ("id_barang_masuk") REFERENCES "public"."barang_masuk"("id");



ALTER TABLE ONLY "public"."retur_pembelian"
    ADD CONSTRAINT "retur_pembelian_id_pengguna_fkey" FOREIGN KEY ("id_pengguna") REFERENCES "public"."pengguna"("id");



ALTER TABLE ONLY "public"."retur_pembelian"
    ADD CONSTRAINT "retur_pembelian_id_supplier_fkey" FOREIGN KEY ("id_supplier") REFERENCES "public"."supplier"("id");



ALTER TABLE ONLY "public"."riwayat_avco"
    ADD CONSTRAINT "riwayat_avco_id_produk_fkey" FOREIGN KEY ("id_produk") REFERENCES "public"."produk"("id");



ALTER TABLE ONLY "public"."riwayat_harga_produk"
    ADD CONSTRAINT "riwayat_harga_produk_id_pengguna_fkey" FOREIGN KEY ("id_pengguna") REFERENCES "public"."pengguna"("id");



ALTER TABLE ONLY "public"."riwayat_harga_produk"
    ADD CONSTRAINT "riwayat_harga_produk_id_produk_fkey" FOREIGN KEY ("id_produk") REFERENCES "public"."produk"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."saldo_kas_harian"
    ADD CONSTRAINT "saldo_kas_harian_id_pengguna_fkey" FOREIGN KEY ("id_pengguna") REFERENCES "public"."pengguna"("id");



ALTER TABLE ONLY "public"."sesi_stok_opname"
    ADD CONSTRAINT "sesi_stok_opname_id_pengguna_fkey" FOREIGN KEY ("id_pengguna") REFERENCES "public"."pengguna"("id");



ALTER TABLE ONLY "public"."stok_opname"
    ADD CONSTRAINT "stok_opname_id_pengguna_fkey" FOREIGN KEY ("id_pengguna") REFERENCES "public"."pengguna"("id");



ALTER TABLE ONLY "public"."stok_opname"
    ADD CONSTRAINT "stok_opname_id_produk_fkey" FOREIGN KEY ("id_produk") REFERENCES "public"."produk"("id");



ALTER TABLE ONLY "public"."stok_opname"
    ADD CONSTRAINT "stok_opname_id_sesi_fkey" FOREIGN KEY ("id_sesi") REFERENCES "public"."sesi_stok_opname"("id") ON DELETE SET NULL;



ALTER TABLE ONLY "public"."transaksi_keluar"
    ADD CONSTRAINT "transaksi_keluar_id_kasir_fkey" FOREIGN KEY ("id_kasir") REFERENCES "public"."pengguna"("id");



ALTER TABLE ONLY "public"."transaksi_keluar"
    ADD CONSTRAINT "transaksi_keluar_id_metode_bayar_fkey" FOREIGN KEY ("id_metode_bayar") REFERENCES "public"."metode_bayar"("id");



ALTER TABLE ONLY "public"."transaksi_keluar"
    ADD CONSTRAINT "transaksi_keluar_id_pelanggan_fkey" FOREIGN KEY ("id_pelanggan") REFERENCES "public"."pelanggan"("id");



CREATE POLICY "Authenticated users can insert riwayat_avco" ON "public"."riwayat_avco" FOR INSERT TO "authenticated" WITH CHECK (true);



CREATE POLICY "Authenticated users can select riwayat_avco" ON "public"."riwayat_avco" FOR SELECT TO "authenticated" USING (true);



CREATE POLICY "Enable DELETE on event_promo" ON "public"."event_promo" FOR DELETE TO "authenticated" USING (true);



CREATE POLICY "Enable DELETE on event_promo_produk" ON "public"."event_promo_produk" FOR DELETE TO "authenticated" USING (true);



CREATE POLICY "Enable INSERT on event_promo" ON "public"."event_promo" FOR INSERT TO "authenticated" WITH CHECK (true);



CREATE POLICY "Enable INSERT on event_promo_produk" ON "public"."event_promo_produk" FOR INSERT TO "authenticated" WITH CHECK (true);



CREATE POLICY "Enable SELECT on event_promo" ON "public"."event_promo" FOR SELECT TO "authenticated" USING (true);



CREATE POLICY "Enable SELECT on event_promo_produk" ON "public"."event_promo_produk" FOR SELECT TO "authenticated" USING (true);



CREATE POLICY "Enable UPDATE on event_promo" ON "public"."event_promo" FOR UPDATE TO "authenticated" USING (true) WITH CHECK (true);



CREATE POLICY "Enable UPDATE on event_promo_produk" ON "public"."event_promo_produk" FOR UPDATE TO "authenticated" USING (true) WITH CHECK (true);



ALTER TABLE "public"."absensi" ENABLE ROW LEVEL SECURITY;


CREATE POLICY "absensi_select_self_or_owner" ON "public"."absensi" FOR SELECT TO "authenticated" USING ((("id_pengguna" = ( SELECT "private"."current_pengguna_id"() AS "current_pengguna_id")) OR ( SELECT "private"."current_can_manage_attendance"() AS "current_can_manage_attendance")));



CREATE POLICY "auth_all" ON "public"."barang_masuk" TO "authenticated" USING (true) WITH CHECK (true);



CREATE POLICY "auth_all" ON "public"."detail_perpindahan_barang" TO "authenticated", "anon" USING (true) WITH CHECK (true);



CREATE POLICY "auth_all" ON "public"."detail_transaksi_keluar" TO "authenticated" USING (true) WITH CHECK (true);



CREATE POLICY "auth_all" ON "public"."kategori" TO "authenticated" USING (true) WITH CHECK (true);



CREATE POLICY "auth_all" ON "public"."metode_bayar" TO "authenticated" USING (true) WITH CHECK (true);



CREATE POLICY "auth_all" ON "public"."pelanggan" TO "authenticated" USING (true) WITH CHECK (true);



CREATE POLICY "auth_all" ON "public"."pengaturan" TO "authenticated" USING (true) WITH CHECK (true);



CREATE POLICY "auth_all" ON "public"."pengguna" TO "authenticated" USING (true) WITH CHECK (true);



CREATE POLICY "auth_all" ON "public"."perpindahan_barang" TO "authenticated", "anon" USING (true) WITH CHECK (true);



CREATE POLICY "auth_all" ON "public"."po_custom" TO "authenticated" USING (true) WITH CHECK (true);



CREATE POLICY "auth_all" ON "public"."po_custom_pembayaran" TO "authenticated" USING (true) WITH CHECK (true);



CREATE POLICY "auth_all" ON "public"."produk" TO "authenticated" USING (true) WITH CHECK (true);



CREATE POLICY "auth_all" ON "public"."satuan" TO "authenticated" USING (true) WITH CHECK (true);



CREATE POLICY "auth_all" ON "public"."supplier" TO "authenticated" USING (true) WITH CHECK (true);



CREATE POLICY "auth_all" ON "public"."transaksi_keluar" TO "authenticated" USING (true) WITH CHECK (true);



CREATE POLICY "auth_can_select_log_aktivitas" ON "public"."log_aktivitas" FOR SELECT TO "authenticated" USING (true);



CREATE POLICY "authenticated users can delete kas_admin_topup" ON "public"."kas_admin_topup" FOR DELETE TO "authenticated" USING (true);



CREATE POLICY "authenticated users can delete kategori_beban" ON "public"."kategori_beban" FOR DELETE TO "authenticated" USING (true);



CREATE POLICY "authenticated users can delete lokasi_area" ON "public"."lokasi_area" FOR DELETE TO "authenticated" USING (true);



CREATE POLICY "authenticated users can delete merk" ON "public"."merk" FOR DELETE TO "authenticated" USING (true);



CREATE POLICY "authenticated users can delete pengaturan_keuangan" ON "public"."pengaturan_keuangan" FOR DELETE TO "authenticated" USING (true);



CREATE POLICY "authenticated users can delete pengeluaran" ON "public"."pengeluaran" FOR DELETE TO "authenticated" USING (true);



CREATE POLICY "authenticated users can delete saldo_kas_harian" ON "public"."saldo_kas_harian" FOR DELETE TO "authenticated" USING (true);



CREATE POLICY "authenticated users can insert detail_retur_pembelian" ON "public"."detail_retur_pembelian" FOR INSERT TO "authenticated" WITH CHECK (true);



CREATE POLICY "authenticated users can insert kas_admin_topup" ON "public"."kas_admin_topup" FOR INSERT TO "authenticated" WITH CHECK (true);



CREATE POLICY "authenticated users can insert kategori_beban" ON "public"."kategori_beban" FOR INSERT TO "authenticated" WITH CHECK (true);



CREATE POLICY "authenticated users can insert lokasi_area" ON "public"."lokasi_area" FOR INSERT TO "authenticated" WITH CHECK (true);



CREATE POLICY "authenticated users can insert merk" ON "public"."merk" FOR INSERT TO "authenticated" WITH CHECK (true);



CREATE POLICY "authenticated users can insert pengaturan_keuangan" ON "public"."pengaturan_keuangan" FOR INSERT TO "authenticated" WITH CHECK (true);



CREATE POLICY "authenticated users can insert pengeluaran" ON "public"."pengeluaran" FOR INSERT TO "authenticated" WITH CHECK (true);



CREATE POLICY "authenticated users can insert retur_pembelian" ON "public"."retur_pembelian" FOR INSERT TO "authenticated" WITH CHECK (true);



CREATE POLICY "authenticated users can insert saldo_kas_harian" ON "public"."saldo_kas_harian" FOR INSERT TO "authenticated" WITH CHECK (true);



CREATE POLICY "authenticated users can select detail_retur_pembelian" ON "public"."detail_retur_pembelian" FOR SELECT TO "authenticated" USING (true);



CREATE POLICY "authenticated users can select kas_admin_topup" ON "public"."kas_admin_topup" FOR SELECT TO "authenticated" USING (true);



CREATE POLICY "authenticated users can select kategori_beban" ON "public"."kategori_beban" FOR SELECT TO "authenticated" USING (true);



CREATE POLICY "authenticated users can select lokasi_area" ON "public"."lokasi_area" FOR SELECT TO "authenticated" USING (true);



CREATE POLICY "authenticated users can select merk" ON "public"."merk" FOR SELECT TO "authenticated" USING (true);



CREATE POLICY "authenticated users can select pengaturan_keuangan" ON "public"."pengaturan_keuangan" FOR SELECT TO "authenticated" USING (true);



CREATE POLICY "authenticated users can select pengeluaran" ON "public"."pengeluaran" FOR SELECT TO "authenticated" USING (true);



CREATE POLICY "authenticated users can select retur_pembelian" ON "public"."retur_pembelian" FOR SELECT TO "authenticated" USING (true);



CREATE POLICY "authenticated users can select saldo_kas_harian" ON "public"."saldo_kas_harian" FOR SELECT TO "authenticated" USING (true);



CREATE POLICY "authenticated users can update kas_admin_topup" ON "public"."kas_admin_topup" FOR UPDATE TO "authenticated" USING (true);



CREATE POLICY "authenticated users can update kategori_beban" ON "public"."kategori_beban" FOR UPDATE TO "authenticated" USING (true);



CREATE POLICY "authenticated users can update lokasi_area" ON "public"."lokasi_area" FOR UPDATE TO "authenticated" USING (true) WITH CHECK (true);



CREATE POLICY "authenticated users can update merk" ON "public"."merk" FOR UPDATE TO "authenticated" USING (true) WITH CHECK (true);



CREATE POLICY "authenticated users can update pengaturan_keuangan" ON "public"."pengaturan_keuangan" FOR UPDATE TO "authenticated" USING (true) WITH CHECK (true);



CREATE POLICY "authenticated users can update pengeluaran" ON "public"."pengeluaran" FOR UPDATE TO "authenticated" USING (true);



CREATE POLICY "authenticated users can update saldo_kas_harian" ON "public"."saldo_kas_harian" FOR UPDATE TO "authenticated" USING (true) WITH CHECK (true);



ALTER TABLE "public"."barang_masuk" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."detail_perpindahan_barang" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."detail_retur_pembelian" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."detail_transaksi_keluar" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."event_promo" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."event_promo_produk" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."jadwal_karyawan" ENABLE ROW LEVEL SECURITY;


CREATE POLICY "jadwal_karyawan_delete_owner" ON "public"."jadwal_karyawan" FOR DELETE TO "authenticated" USING (( SELECT "private"."current_is_owner"() AS "current_is_owner"));



CREATE POLICY "jadwal_karyawan_insert_owner" ON "public"."jadwal_karyawan" FOR INSERT TO "authenticated" WITH CHECK (( SELECT "private"."current_is_owner"() AS "current_is_owner"));



CREATE POLICY "jadwal_karyawan_select_authenticated" ON "public"."jadwal_karyawan" FOR SELECT TO "authenticated" USING (true);



CREATE POLICY "jadwal_karyawan_update_owner" ON "public"."jadwal_karyawan" FOR UPDATE TO "authenticated" USING (( SELECT "private"."current_is_owner"() AS "current_is_owner")) WITH CHECK (( SELECT "private"."current_is_owner"() AS "current_is_owner"));



ALTER TABLE "public"."jadwal_mingguan" ENABLE ROW LEVEL SECURITY;


CREATE POLICY "jadwal_mingguan_delete_owner" ON "public"."jadwal_mingguan" FOR DELETE TO "authenticated" USING (( SELECT "private"."current_is_owner"() AS "current_is_owner"));



CREATE POLICY "jadwal_mingguan_insert_owner" ON "public"."jadwal_mingguan" FOR INSERT TO "authenticated" WITH CHECK (( SELECT "private"."current_is_owner"() AS "current_is_owner"));



CREATE POLICY "jadwal_mingguan_select_authenticated" ON "public"."jadwal_mingguan" FOR SELECT TO "authenticated" USING (true);



CREATE POLICY "jadwal_mingguan_update_owner" ON "public"."jadwal_mingguan" FOR UPDATE TO "authenticated" USING (( SELECT "private"."current_is_owner"() AS "current_is_owner")) WITH CHECK (( SELECT "private"."current_is_owner"() AS "current_is_owner"));



ALTER TABLE "public"."kas_admin_topup" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."kategori" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."kategori_beban" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."log_aktivitas" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."lokasi_area" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."merk" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."metode_bayar" ENABLE ROW LEVEL SECURITY;


CREATE POLICY "owner_all_sesi_stok_opname" ON "public"."sesi_stok_opname" TO "authenticated" USING (( SELECT "private"."current_is_owner"() AS "current_is_owner")) WITH CHECK (( SELECT "private"."current_is_owner"() AS "current_is_owner"));



CREATE POLICY "owner_all_stok_opname" ON "public"."stok_opname" TO "authenticated" USING (( SELECT "private"."current_is_owner"() AS "current_is_owner")) WITH CHECK (( SELECT "private"."current_is_owner"() AS "current_is_owner"));



ALTER TABLE "public"."pelanggan" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."pengaturan" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."pengaturan_keuangan" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."pengeluaran" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."pengguna" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."permintaan_libur" ENABLE ROW LEVEL SECURITY;


CREATE POLICY "permintaan_libur_insert_sendiri" ON "public"."permintaan_libur" FOR INSERT TO "authenticated" WITH CHECK ((("id_pengguna" = ( SELECT "private"."current_pengguna_id"() AS "current_pengguna_id")) AND ("status" = 'MENUNGGU'::"text")));



CREATE POLICY "permintaan_libur_select_booking_aktif" ON "public"."permintaan_libur" FOR SELECT TO "authenticated" USING ((("status" = ANY (ARRAY['MENUNGGU'::"text", 'DISETUJUI'::"text"])) AND (EXISTS ( SELECT 1
   FROM "public"."jadwal_karyawan" "jk"
  WHERE (("jk"."id_jadwal_mingguan" = "permintaan_libur"."id_jadwal_mingguan") AND ("jk"."id_pengguna" = ( SELECT "private"."current_pengguna_id"() AS "current_pengguna_id")))))));



CREATE POLICY "permintaan_libur_select_owner" ON "public"."permintaan_libur" FOR SELECT TO "authenticated" USING (( SELECT "private"."current_is_owner"() AS "current_is_owner"));



CREATE POLICY "permintaan_libur_select_sendiri" ON "public"."permintaan_libur" FOR SELECT TO "authenticated" USING (("id_pengguna" = ( SELECT "private"."current_pengguna_id"() AS "current_pengguna_id")));



CREATE POLICY "permintaan_libur_update_owner" ON "public"."permintaan_libur" FOR UPDATE TO "authenticated" USING (( SELECT "private"."current_is_owner"() AS "current_is_owner")) WITH CHECK (( SELECT "private"."current_is_owner"() AS "current_is_owner"));



CREATE POLICY "permintaan_libur_update_sendiri" ON "public"."permintaan_libur" FOR UPDATE TO "authenticated" USING ((("id_pengguna" = ( SELECT "private"."current_pengguna_id"() AS "current_pengguna_id")) AND ("status" = 'MENUNGGU'::"text"))) WITH CHECK ((("id_pengguna" = ( SELECT "private"."current_pengguna_id"() AS "current_pengguna_id")) AND ("status" = ANY (ARRAY['MENUNGGU'::"text", 'DIBATALKAN'::"text"]))));



ALTER TABLE "public"."perpindahan_barang" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."po_custom" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."po_custom_pembayaran" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."produk" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."qr_session" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."retur_pembelian" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."riwayat_avco" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."riwayat_harga_produk" ENABLE ROW LEVEL SECURITY;


CREATE POLICY "riwayat_harga_produk_select_authenticated" ON "public"."riwayat_harga_produk" FOR SELECT TO "authenticated" USING (true);



ALTER TABLE "public"."saldo_kas_harian" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."satuan" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."sesi_stok_opname" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."shift_kerja" ENABLE ROW LEVEL SECURITY;


CREATE POLICY "shift_kerja_delete_owner" ON "public"."shift_kerja" FOR DELETE TO "authenticated" USING (( SELECT "private"."current_is_owner"() AS "current_is_owner"));



CREATE POLICY "shift_kerja_insert_owner" ON "public"."shift_kerja" FOR INSERT TO "authenticated" WITH CHECK (( SELECT "private"."current_is_owner"() AS "current_is_owner"));



CREATE POLICY "shift_kerja_select_authenticated" ON "public"."shift_kerja" FOR SELECT TO "authenticated" USING (true);



CREATE POLICY "shift_kerja_update_owner" ON "public"."shift_kerja" FOR UPDATE TO "authenticated" USING (( SELECT "private"."current_is_owner"() AS "current_is_owner")) WITH CHECK (( SELECT "private"."current_is_owner"() AS "current_is_owner"));



ALTER TABLE "public"."stok_opname" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."supplier" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."transaksi_keluar" ENABLE ROW LEVEL SECURITY;


GRANT USAGE ON SCHEMA "public" TO "postgres";
GRANT USAGE ON SCHEMA "public" TO "anon";
GRANT USAGE ON SCHEMA "public" TO "authenticated";
GRANT USAGE ON SCHEMA "public" TO "service_role";



REVOKE ALL ON FUNCTION "public"."batalkan_sesi_stok_opname"("p_id_sesi" "uuid") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."batalkan_sesi_stok_opname"("p_id_sesi" "uuid") TO "service_role";



REVOKE ALL ON FUNCTION "public"."bulk_adjust_product_prices"("p_id_merk" integer, "p_jenis_barang" "text", "p_direction" "text", "p_percentage" numeric, "p_rounding" numeric, "p_update_retail" boolean, "p_update_grosir" boolean, "p_update_promo" boolean, "p_update_big_retail" boolean, "p_update_big_grosir" boolean, "p_update_big_promo" boolean, "p_apply" boolean, "p_selected_product_ids" integer[]) FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."bulk_adjust_product_prices"("p_id_merk" integer, "p_jenis_barang" "text", "p_direction" "text", "p_percentage" numeric, "p_rounding" numeric, "p_update_retail" boolean, "p_update_grosir" boolean, "p_update_promo" boolean, "p_update_big_retail" boolean, "p_update_big_grosir" boolean, "p_update_big_promo" boolean, "p_apply" boolean, "p_selected_product_ids" integer[]) TO "anon";
GRANT ALL ON FUNCTION "public"."bulk_adjust_product_prices"("p_id_merk" integer, "p_jenis_barang" "text", "p_direction" "text", "p_percentage" numeric, "p_rounding" numeric, "p_update_retail" boolean, "p_update_grosir" boolean, "p_update_promo" boolean, "p_update_big_retail" boolean, "p_update_big_grosir" boolean, "p_update_big_promo" boolean, "p_apply" boolean, "p_selected_product_ids" integer[]) TO "authenticated";
GRANT ALL ON FUNCTION "public"."bulk_adjust_product_prices"("p_id_merk" integer, "p_jenis_barang" "text", "p_direction" "text", "p_percentage" numeric, "p_rounding" numeric, "p_update_retail" boolean, "p_update_grosir" boolean, "p_update_promo" boolean, "p_update_big_retail" boolean, "p_update_big_grosir" boolean, "p_update_big_promo" boolean, "p_apply" boolean, "p_selected_product_ids" integer[]) TO "service_role";



REVOKE ALL ON FUNCTION "public"."cancel_barang_masuk"("p_id_barang_masuk" bigint, "p_id_pengguna" bigint, "p_alasan" "text") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."cancel_barang_masuk"("p_id_barang_masuk" bigint, "p_id_pengguna" bigint, "p_alasan" "text") TO "authenticated";
GRANT ALL ON FUNCTION "public"."cancel_barang_masuk"("p_id_barang_masuk" bigint, "p_id_pengguna" bigint, "p_alasan" "text") TO "service_role";



GRANT ALL ON FUNCTION "public"."cek_overlap_event_promo"() TO "anon";
GRANT ALL ON FUNCTION "public"."cek_overlap_event_promo"() TO "authenticated";
GRANT ALL ON FUNCTION "public"."cek_overlap_event_promo"() TO "service_role";



GRANT ALL ON FUNCTION "public"."finalize_po_custom"("p_id_po" bigint, "p_id_pengguna" integer, "p_id_metode_bayar" integer) TO "anon";
GRANT ALL ON FUNCTION "public"."finalize_po_custom"("p_id_po" bigint, "p_id_pengguna" integer, "p_id_metode_bayar" integer) TO "authenticated";
GRANT ALL ON FUNCTION "public"."finalize_po_custom"("p_id_po" bigint, "p_id_pengguna" integer, "p_id_metode_bayar" integer) TO "service_role";



GRANT ALL ON FUNCTION "public"."fn_hitung_selisih_opname"() TO "anon";
GRANT ALL ON FUNCTION "public"."fn_hitung_selisih_opname"() TO "authenticated";
GRANT ALL ON FUNCTION "public"."fn_hitung_selisih_opname"() TO "service_role";



GRANT ALL ON FUNCTION "public"."generate_no_transaksi"() TO "anon";
GRANT ALL ON FUNCTION "public"."generate_no_transaksi"() TO "authenticated";
GRANT ALL ON FUNCTION "public"."generate_no_transaksi"() TO "service_role";



GRANT ALL ON FUNCTION "public"."get_dashboard_summary"("p_today" "date", "p_days" integer, "p_exclude_dev" boolean) TO "anon";
GRANT ALL ON FUNCTION "public"."get_dashboard_summary"("p_today" "date", "p_days" integer, "p_exclude_dev" boolean) TO "authenticated";
GRANT ALL ON FUNCTION "public"."get_dashboard_summary"("p_today" "date", "p_days" integer, "p_exclude_dev" boolean) TO "service_role";



GRANT ALL ON FUNCTION "public"."get_harga_efektif_produk"("p_id_produk" integer, "p_tanggal" "date") TO "anon";
GRANT ALL ON FUNCTION "public"."get_harga_efektif_produk"("p_id_produk" integer, "p_tanggal" "date") TO "authenticated";
GRANT ALL ON FUNCTION "public"."get_harga_efektif_produk"("p_id_produk" integer, "p_tanggal" "date") TO "service_role";



GRANT ALL ON FUNCTION "public"."get_inventory_value_at_date"("p_date" "date") TO "anon";
GRANT ALL ON FUNCTION "public"."get_inventory_value_at_date"("p_date" "date") TO "authenticated";
GRANT ALL ON FUNCTION "public"."get_inventory_value_at_date"("p_date" "date") TO "service_role";



GRANT ALL ON FUNCTION "public"."get_low_stock_preview"("p_limit" integer) TO "anon";
GRANT ALL ON FUNCTION "public"."get_low_stock_preview"("p_limit" integer) TO "authenticated";
GRANT ALL ON FUNCTION "public"."get_low_stock_preview"("p_limit" integer) TO "service_role";



GRANT ALL ON FUNCTION "public"."get_stockin_stats"() TO "anon";
GRANT ALL ON FUNCTION "public"."get_stockin_stats"() TO "authenticated";
GRANT ALL ON FUNCTION "public"."get_stockin_stats"() TO "service_role";



GRANT ALL ON FUNCTION "public"."guard_produk_paket"() TO "anon";
GRANT ALL ON FUNCTION "public"."guard_produk_paket"() TO "authenticated";
GRANT ALL ON FUNCTION "public"."guard_produk_paket"() TO "service_role";



GRANT ALL ON FUNCTION "public"."increment_point"("row_id" integer, "points" integer) TO "anon";
GRANT ALL ON FUNCTION "public"."increment_point"("row_id" integer, "points" integer) TO "authenticated";
GRANT ALL ON FUNCTION "public"."increment_point"("row_id" integer, "points" integer) TO "service_role";



REVOKE ALL ON FUNCTION "public"."process_attendance_checkin"("p_token" "text", "p_id_pengguna" integer, "p_device_info" "text", "p_tolerance_minutes" integer, "p_fallback_start" time without time zone) FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."process_attendance_checkin"("p_token" "text", "p_id_pengguna" integer, "p_device_info" "text", "p_tolerance_minutes" integer, "p_fallback_start" time without time zone) TO "service_role";



GRANT ALL ON FUNCTION "public"."process_barang_masuk"("p_items" "jsonb") TO "anon";
GRANT ALL ON FUNCTION "public"."process_barang_masuk"("p_items" "jsonb") TO "authenticated";
GRANT ALL ON FUNCTION "public"."process_barang_masuk"("p_items" "jsonb") TO "service_role";



GRANT ALL ON FUNCTION "public"."process_checkout"("p_items" "jsonb", "p_id_kasir" integer, "p_id_pelanggan" integer, "p_id_metode_bayar" integer, "p_diskon_persen" numeric, "p_bayar" numeric, "p_pajak_persen" numeric, "p_is_dp" boolean) TO "anon";
GRANT ALL ON FUNCTION "public"."process_checkout"("p_items" "jsonb", "p_id_kasir" integer, "p_id_pelanggan" integer, "p_id_metode_bayar" integer, "p_diskon_persen" numeric, "p_bayar" numeric, "p_pajak_persen" numeric, "p_is_dp" boolean) TO "authenticated";
GRANT ALL ON FUNCTION "public"."process_checkout"("p_items" "jsonb", "p_id_kasir" integer, "p_id_pelanggan" integer, "p_id_metode_bayar" integer, "p_diskon_persen" numeric, "p_bayar" numeric, "p_pajak_persen" numeric, "p_is_dp" boolean) TO "service_role";



GRANT ALL ON FUNCTION "public"."process_isi_stok_paket"("p_id_paket" integer, "p_qty_paket" numeric, "p_total_berat" numeric) TO "anon";
GRANT ALL ON FUNCTION "public"."process_isi_stok_paket"("p_id_paket" integer, "p_qty_paket" numeric, "p_total_berat" numeric) TO "authenticated";
GRANT ALL ON FUNCTION "public"."process_isi_stok_paket"("p_id_paket" integer, "p_qty_paket" numeric, "p_total_berat" numeric) TO "service_role";



GRANT ALL ON FUNCTION "public"."process_perpindahan_barang"("p_tgl" "date", "p_arah" "text", "p_id_pelaksana" integer, "p_id_admin" integer, "p_keterangan" "text", "p_items" "jsonb") TO "anon";
GRANT ALL ON FUNCTION "public"."process_perpindahan_barang"("p_tgl" "date", "p_arah" "text", "p_id_pelaksana" integer, "p_id_admin" integer, "p_keterangan" "text", "p_items" "jsonb") TO "authenticated";
GRANT ALL ON FUNCTION "public"."process_perpindahan_barang"("p_tgl" "date", "p_arah" "text", "p_id_pelaksana" integer, "p_id_admin" integer, "p_keterangan" "text", "p_items" "jsonb") TO "service_role";



GRANT ALL ON FUNCTION "public"."process_retur_pembelian"("p_id_barang_masuk" bigint, "p_id_pengguna" bigint, "p_items" "jsonb", "p_keterangan" "text") TO "anon";
GRANT ALL ON FUNCTION "public"."process_retur_pembelian"("p_id_barang_masuk" bigint, "p_id_pengguna" bigint, "p_items" "jsonb", "p_keterangan" "text") TO "authenticated";
GRANT ALL ON FUNCTION "public"."process_retur_pembelian"("p_id_barang_masuk" bigint, "p_id_pengguna" bigint, "p_items" "jsonb", "p_keterangan" "text") TO "service_role";



GRANT ALL ON FUNCTION "public"."process_stock_opname"("p_items" "jsonb") TO "anon";
GRANT ALL ON FUNCTION "public"."process_stock_opname"("p_items" "jsonb") TO "authenticated";
GRANT ALL ON FUNCTION "public"."process_stock_opname"("p_items" "jsonb") TO "service_role";



REVOKE ALL ON FUNCTION "public"."process_stok_opname_apply"("p_id_sesi" "uuid") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."process_stok_opname_apply"("p_id_sesi" "uuid") TO "service_role";



GRANT ALL ON FUNCTION "public"."reset_pelanggan_id_seq"() TO "anon";
GRANT ALL ON FUNCTION "public"."reset_pelanggan_id_seq"() TO "authenticated";
GRANT ALL ON FUNCTION "public"."reset_pelanggan_id_seq"() TO "service_role";



GRANT ALL ON FUNCTION "public"."rls_auto_enable"() TO "anon";
GRANT ALL ON FUNCTION "public"."rls_auto_enable"() TO "authenticated";
GRANT ALL ON FUNCTION "public"."rls_auto_enable"() TO "service_role";



REVOKE ALL ON FUNCTION "public"."save_manual_attendance"("p_actor_id" integer, "p_rows" "jsonb") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."save_manual_attendance"("p_actor_id" integer, "p_rows" "jsonb") TO "service_role";



REVOKE ALL ON FUNCTION "public"."save_stok_opname_draft"("p_id_sesi" "uuid", "p_items" "jsonb") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."save_stok_opname_draft"("p_id_sesi" "uuid", "p_items" "jsonb") TO "service_role";



GRANT ALL ON FUNCTION "public"."set_jadwal_updated_at"() TO "anon";
GRANT ALL ON FUNCTION "public"."set_jadwal_updated_at"() TO "authenticated";
GRANT ALL ON FUNCTION "public"."set_jadwal_updated_at"() TO "service_role";



GRANT ALL ON FUNCTION "public"."set_po_custom_updated_at"() TO "anon";
GRANT ALL ON FUNCTION "public"."set_po_custom_updated_at"() TO "authenticated";
GRANT ALL ON FUNCTION "public"."set_po_custom_updated_at"() TO "service_role";



GRANT ALL ON TABLE "public"."produk" TO "anon";
GRANT ALL ON TABLE "public"."produk" TO "authenticated";
GRANT ALL ON TABLE "public"."produk" TO "service_role";



GRANT ALL ON FUNCTION "public"."snapshot_harga_produk"("p_produk" "public"."produk", "p_source" "text", "p_effective_from" timestamp with time zone) TO "anon";
GRANT ALL ON FUNCTION "public"."snapshot_harga_produk"("p_produk" "public"."produk", "p_source" "text", "p_effective_from" timestamp with time zone) TO "authenticated";
GRANT ALL ON FUNCTION "public"."snapshot_harga_produk"("p_produk" "public"."produk", "p_source" "text", "p_effective_from" timestamp with time zone) TO "service_role";



GRANT ALL ON FUNCTION "public"."sync_harga_jual_besar"() TO "anon";
GRANT ALL ON FUNCTION "public"."sync_harga_jual_besar"() TO "authenticated";
GRANT ALL ON FUNCTION "public"."sync_harga_jual_besar"() TO "service_role";



GRANT ALL ON FUNCTION "public"."tambah_log_aktivitas"("p_id_pengguna" integer, "p_aksi" "text", "p_entitas" "text", "p_id_entitas" integer, "p_deskripsi" "text", "p_data_lama" "jsonb", "p_data_baru" "jsonb", "p_ip_address" "text") TO "anon";
GRANT ALL ON FUNCTION "public"."tambah_log_aktivitas"("p_id_pengguna" integer, "p_aksi" "text", "p_entitas" "text", "p_id_entitas" integer, "p_deskripsi" "text", "p_data_lama" "jsonb", "p_data_baru" "jsonb", "p_ip_address" "text") TO "authenticated";
GRANT ALL ON FUNCTION "public"."tambah_log_aktivitas"("p_id_pengguna" integer, "p_aksi" "text", "p_entitas" "text", "p_id_entitas" integer, "p_deskripsi" "text", "p_data_lama" "jsonb", "p_data_baru" "jsonb", "p_ip_address" "text") TO "service_role";



GRANT ALL ON FUNCTION "public"."trg_snapshot_harga_produk"() TO "anon";
GRANT ALL ON FUNCTION "public"."trg_snapshot_harga_produk"() TO "authenticated";
GRANT ALL ON FUNCTION "public"."trg_snapshot_harga_produk"() TO "service_role";



GRANT ALL ON FUNCTION "public"."void_perpindahan_barang"("p_id_perpindahan" bigint, "p_id_admin" integer, "p_alasan" "text") TO "anon";
GRANT ALL ON FUNCTION "public"."void_perpindahan_barang"("p_id_perpindahan" bigint, "p_id_admin" integer, "p_alasan" "text") TO "authenticated";
GRANT ALL ON FUNCTION "public"."void_perpindahan_barang"("p_id_perpindahan" bigint, "p_id_admin" integer, "p_alasan" "text") TO "service_role";



GRANT ALL ON TABLE "public"."absensi" TO "service_role";
GRANT SELECT ON TABLE "public"."absensi" TO "authenticated";



GRANT ALL ON SEQUENCE "public"."absensi_id_seq" TO "service_role";



GRANT ALL ON TABLE "public"."barang_masuk" TO "anon";
GRANT ALL ON TABLE "public"."barang_masuk" TO "authenticated";
GRANT ALL ON TABLE "public"."barang_masuk" TO "service_role";



GRANT ALL ON SEQUENCE "public"."barang_masuk_id_seq" TO "anon";
GRANT ALL ON SEQUENCE "public"."barang_masuk_id_seq" TO "authenticated";
GRANT ALL ON SEQUENCE "public"."barang_masuk_id_seq" TO "service_role";



GRANT ALL ON TABLE "public"."detail_perpindahan_barang" TO "anon";
GRANT ALL ON TABLE "public"."detail_perpindahan_barang" TO "authenticated";
GRANT ALL ON TABLE "public"."detail_perpindahan_barang" TO "service_role";



GRANT ALL ON SEQUENCE "public"."detail_perpindahan_barang_id_seq" TO "anon";
GRANT ALL ON SEQUENCE "public"."detail_perpindahan_barang_id_seq" TO "authenticated";
GRANT ALL ON SEQUENCE "public"."detail_perpindahan_barang_id_seq" TO "service_role";



GRANT ALL ON TABLE "public"."detail_retur_pembelian" TO "anon";
GRANT ALL ON TABLE "public"."detail_retur_pembelian" TO "authenticated";
GRANT ALL ON TABLE "public"."detail_retur_pembelian" TO "service_role";



GRANT ALL ON TABLE "public"."detail_transaksi_keluar" TO "anon";
GRANT ALL ON TABLE "public"."detail_transaksi_keluar" TO "authenticated";
GRANT ALL ON TABLE "public"."detail_transaksi_keluar" TO "service_role";



GRANT ALL ON SEQUENCE "public"."detail_transaksi_keluar_id_seq" TO "anon";
GRANT ALL ON SEQUENCE "public"."detail_transaksi_keluar_id_seq" TO "authenticated";
GRANT ALL ON SEQUENCE "public"."detail_transaksi_keluar_id_seq" TO "service_role";



GRANT ALL ON TABLE "public"."event_promo" TO "anon";
GRANT ALL ON TABLE "public"."event_promo" TO "authenticated";
GRANT ALL ON TABLE "public"."event_promo" TO "service_role";



GRANT ALL ON TABLE "public"."event_promo_produk" TO "anon";
GRANT ALL ON TABLE "public"."event_promo_produk" TO "authenticated";
GRANT ALL ON TABLE "public"."event_promo_produk" TO "service_role";



GRANT ALL ON TABLE "public"."jadwal_karyawan" TO "service_role";
GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE "public"."jadwal_karyawan" TO "authenticated";



GRANT ALL ON SEQUENCE "public"."jadwal_karyawan_id_seq" TO "anon";
GRANT ALL ON SEQUENCE "public"."jadwal_karyawan_id_seq" TO "authenticated";
GRANT ALL ON SEQUENCE "public"."jadwal_karyawan_id_seq" TO "service_role";



GRANT ALL ON TABLE "public"."jadwal_mingguan" TO "service_role";
GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE "public"."jadwal_mingguan" TO "authenticated";



GRANT ALL ON SEQUENCE "public"."jadwal_mingguan_id_seq" TO "anon";
GRANT ALL ON SEQUENCE "public"."jadwal_mingguan_id_seq" TO "authenticated";
GRANT ALL ON SEQUENCE "public"."jadwal_mingguan_id_seq" TO "service_role";



GRANT ALL ON TABLE "public"."kas_admin_topup" TO "anon";
GRANT ALL ON TABLE "public"."kas_admin_topup" TO "authenticated";
GRANT ALL ON TABLE "public"."kas_admin_topup" TO "service_role";



GRANT ALL ON TABLE "public"."kategori" TO "anon";
GRANT ALL ON TABLE "public"."kategori" TO "authenticated";
GRANT ALL ON TABLE "public"."kategori" TO "service_role";



GRANT ALL ON TABLE "public"."kategori_beban" TO "anon";
GRANT ALL ON TABLE "public"."kategori_beban" TO "authenticated";
GRANT ALL ON TABLE "public"."kategori_beban" TO "service_role";



GRANT ALL ON SEQUENCE "public"."kategori_beban_id_seq" TO "anon";
GRANT ALL ON SEQUENCE "public"."kategori_beban_id_seq" TO "authenticated";
GRANT ALL ON SEQUENCE "public"."kategori_beban_id_seq" TO "service_role";



GRANT ALL ON SEQUENCE "public"."kategori_id_seq" TO "anon";
GRANT ALL ON SEQUENCE "public"."kategori_id_seq" TO "authenticated";
GRANT ALL ON SEQUENCE "public"."kategori_id_seq" TO "service_role";



GRANT ALL ON TABLE "public"."log_aktivitas" TO "anon";
GRANT ALL ON TABLE "public"."log_aktivitas" TO "authenticated";
GRANT ALL ON TABLE "public"."log_aktivitas" TO "service_role";



GRANT ALL ON TABLE "public"."lokasi_area" TO "anon";
GRANT ALL ON TABLE "public"."lokasi_area" TO "authenticated";
GRANT ALL ON TABLE "public"."lokasi_area" TO "service_role";



GRANT ALL ON SEQUENCE "public"."lokasi_area_id_seq" TO "anon";
GRANT ALL ON SEQUENCE "public"."lokasi_area_id_seq" TO "authenticated";
GRANT ALL ON SEQUENCE "public"."lokasi_area_id_seq" TO "service_role";



GRANT ALL ON TABLE "public"."merk" TO "anon";
GRANT ALL ON TABLE "public"."merk" TO "authenticated";
GRANT ALL ON TABLE "public"."merk" TO "service_role";



GRANT ALL ON SEQUENCE "public"."merk_id_seq" TO "anon";
GRANT ALL ON SEQUENCE "public"."merk_id_seq" TO "authenticated";
GRANT ALL ON SEQUENCE "public"."merk_id_seq" TO "service_role";



GRANT ALL ON TABLE "public"."metode_bayar" TO "anon";
GRANT ALL ON TABLE "public"."metode_bayar" TO "authenticated";
GRANT ALL ON TABLE "public"."metode_bayar" TO "service_role";



GRANT ALL ON SEQUENCE "public"."metode_bayar_id_seq" TO "anon";
GRANT ALL ON SEQUENCE "public"."metode_bayar_id_seq" TO "authenticated";
GRANT ALL ON SEQUENCE "public"."metode_bayar_id_seq" TO "service_role";



GRANT ALL ON TABLE "public"."pelanggan" TO "anon";
GRANT ALL ON TABLE "public"."pelanggan" TO "authenticated";
GRANT ALL ON TABLE "public"."pelanggan" TO "service_role";



GRANT ALL ON SEQUENCE "public"."pelanggan_id_seq" TO "anon";
GRANT ALL ON SEQUENCE "public"."pelanggan_id_seq" TO "authenticated";
GRANT ALL ON SEQUENCE "public"."pelanggan_id_seq" TO "service_role";



GRANT ALL ON TABLE "public"."pengaturan" TO "anon";
GRANT ALL ON TABLE "public"."pengaturan" TO "authenticated";
GRANT ALL ON TABLE "public"."pengaturan" TO "service_role";



GRANT ALL ON TABLE "public"."pengaturan_keuangan" TO "anon";
GRANT ALL ON TABLE "public"."pengaturan_keuangan" TO "authenticated";
GRANT ALL ON TABLE "public"."pengaturan_keuangan" TO "service_role";



GRANT ALL ON TABLE "public"."pengeluaran" TO "anon";
GRANT ALL ON TABLE "public"."pengeluaran" TO "authenticated";
GRANT ALL ON TABLE "public"."pengeluaran" TO "service_role";



GRANT ALL ON TABLE "public"."pengguna" TO "anon";
GRANT ALL ON TABLE "public"."pengguna" TO "authenticated";
GRANT ALL ON TABLE "public"."pengguna" TO "service_role";



GRANT ALL ON SEQUENCE "public"."pengguna_id_seq" TO "anon";
GRANT ALL ON SEQUENCE "public"."pengguna_id_seq" TO "authenticated";
GRANT ALL ON SEQUENCE "public"."pengguna_id_seq" TO "service_role";



GRANT ALL ON TABLE "public"."permintaan_libur" TO "service_role";
GRANT SELECT,INSERT,UPDATE ON TABLE "public"."permintaan_libur" TO "authenticated";



GRANT ALL ON SEQUENCE "public"."permintaan_libur_id_seq" TO "service_role";
GRANT SELECT,USAGE ON SEQUENCE "public"."permintaan_libur_id_seq" TO "authenticated";



GRANT ALL ON TABLE "public"."perpindahan_barang" TO "anon";
GRANT ALL ON TABLE "public"."perpindahan_barang" TO "authenticated";
GRANT ALL ON TABLE "public"."perpindahan_barang" TO "service_role";



GRANT ALL ON SEQUENCE "public"."perpindahan_barang_id_seq" TO "anon";
GRANT ALL ON SEQUENCE "public"."perpindahan_barang_id_seq" TO "authenticated";
GRANT ALL ON SEQUENCE "public"."perpindahan_barang_id_seq" TO "service_role";



GRANT ALL ON TABLE "public"."po_custom" TO "anon";
GRANT ALL ON TABLE "public"."po_custom" TO "authenticated";
GRANT ALL ON TABLE "public"."po_custom" TO "service_role";



GRANT ALL ON SEQUENCE "public"."po_custom_id_seq" TO "anon";
GRANT ALL ON SEQUENCE "public"."po_custom_id_seq" TO "authenticated";
GRANT ALL ON SEQUENCE "public"."po_custom_id_seq" TO "service_role";



GRANT ALL ON TABLE "public"."po_custom_pembayaran" TO "anon";
GRANT ALL ON TABLE "public"."po_custom_pembayaran" TO "authenticated";
GRANT ALL ON TABLE "public"."po_custom_pembayaran" TO "service_role";



GRANT ALL ON SEQUENCE "public"."po_custom_pembayaran_id_seq" TO "anon";
GRANT ALL ON SEQUENCE "public"."po_custom_pembayaran_id_seq" TO "authenticated";
GRANT ALL ON SEQUENCE "public"."po_custom_pembayaran_id_seq" TO "service_role";



GRANT ALL ON SEQUENCE "public"."produk_id_seq" TO "anon";
GRANT ALL ON SEQUENCE "public"."produk_id_seq" TO "authenticated";
GRANT ALL ON SEQUENCE "public"."produk_id_seq" TO "service_role";



GRANT ALL ON TABLE "public"."qr_session" TO "service_role";



GRANT ALL ON SEQUENCE "public"."qr_session_id_seq" TO "service_role";



GRANT ALL ON TABLE "public"."retur_pembelian" TO "anon";
GRANT ALL ON TABLE "public"."retur_pembelian" TO "authenticated";
GRANT ALL ON TABLE "public"."retur_pembelian" TO "service_role";



GRANT ALL ON TABLE "public"."riwayat_avco" TO "anon";
GRANT ALL ON TABLE "public"."riwayat_avco" TO "authenticated";
GRANT ALL ON TABLE "public"."riwayat_avco" TO "service_role";



GRANT ALL ON TABLE "public"."riwayat_harga_produk" TO "anon";
GRANT ALL ON TABLE "public"."riwayat_harga_produk" TO "authenticated";
GRANT ALL ON TABLE "public"."riwayat_harga_produk" TO "service_role";



GRANT ALL ON TABLE "public"."saldo_kas_harian" TO "anon";
GRANT ALL ON TABLE "public"."saldo_kas_harian" TO "authenticated";
GRANT ALL ON TABLE "public"."saldo_kas_harian" TO "service_role";



GRANT ALL ON TABLE "public"."satuan" TO "anon";
GRANT ALL ON TABLE "public"."satuan" TO "authenticated";
GRANT ALL ON TABLE "public"."satuan" TO "service_role";



GRANT ALL ON SEQUENCE "public"."satuan_id_seq" TO "anon";
GRANT ALL ON SEQUENCE "public"."satuan_id_seq" TO "authenticated";
GRANT ALL ON SEQUENCE "public"."satuan_id_seq" TO "service_role";



GRANT ALL ON TABLE "public"."sesi_stok_opname" TO "anon";
GRANT ALL ON TABLE "public"."sesi_stok_opname" TO "authenticated";
GRANT ALL ON TABLE "public"."sesi_stok_opname" TO "service_role";



GRANT ALL ON TABLE "public"."shift_kerja" TO "service_role";
GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE "public"."shift_kerja" TO "authenticated";



GRANT ALL ON SEQUENCE "public"."shift_kerja_id_seq" TO "anon";
GRANT ALL ON SEQUENCE "public"."shift_kerja_id_seq" TO "authenticated";
GRANT ALL ON SEQUENCE "public"."shift_kerja_id_seq" TO "service_role";



GRANT ALL ON TABLE "public"."stok_opname" TO "anon";
GRANT ALL ON TABLE "public"."stok_opname" TO "authenticated";
GRANT ALL ON TABLE "public"."stok_opname" TO "service_role";



GRANT ALL ON SEQUENCE "public"."stok_opname_id_seq" TO "anon";
GRANT ALL ON SEQUENCE "public"."stok_opname_id_seq" TO "authenticated";
GRANT ALL ON SEQUENCE "public"."stok_opname_id_seq" TO "service_role";



GRANT ALL ON TABLE "public"."supplier" TO "anon";
GRANT ALL ON TABLE "public"."supplier" TO "authenticated";
GRANT ALL ON TABLE "public"."supplier" TO "service_role";



GRANT ALL ON SEQUENCE "public"."supplier_id_seq" TO "anon";
GRANT ALL ON SEQUENCE "public"."supplier_id_seq" TO "authenticated";
GRANT ALL ON SEQUENCE "public"."supplier_id_seq" TO "service_role";



GRANT ALL ON TABLE "public"."transaksi_keluar" TO "anon";
GRANT ALL ON TABLE "public"."transaksi_keluar" TO "authenticated";
GRANT ALL ON TABLE "public"."transaksi_keluar" TO "service_role";



GRANT ALL ON SEQUENCE "public"."transaksi_keluar_id_seq" TO "anon";
GRANT ALL ON SEQUENCE "public"."transaksi_keluar_id_seq" TO "authenticated";
GRANT ALL ON SEQUENCE "public"."transaksi_keluar_id_seq" TO "service_role";



GRANT ALL ON TABLE "public"."v_katalog_publik" TO "anon";
GRANT ALL ON TABLE "public"."v_katalog_publik" TO "authenticated";
GRANT ALL ON TABLE "public"."v_katalog_publik" TO "service_role";



GRANT ALL ON TABLE "public"."v_stok_produk" TO "anon";
GRANT ALL ON TABLE "public"."v_stok_produk" TO "authenticated";
GRANT ALL ON TABLE "public"."v_stok_produk" TO "service_role";



ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT ALL ON SEQUENCES TO "postgres";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT ALL ON SEQUENCES TO "anon";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT ALL ON SEQUENCES TO "authenticated";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT ALL ON SEQUENCES TO "service_role";






ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT ALL ON FUNCTIONS TO "postgres";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT ALL ON FUNCTIONS TO "anon";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT ALL ON FUNCTIONS TO "authenticated";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT ALL ON FUNCTIONS TO "service_role";






ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT ALL ON TABLES TO "postgres";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT ALL ON TABLES TO "anon";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT ALL ON TABLES TO "authenticated";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT ALL ON TABLES TO "service_role";







