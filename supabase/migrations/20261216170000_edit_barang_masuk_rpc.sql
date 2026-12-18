-- ============================================================
-- Edit barang masuk (OWNER / ADMIN KEUANGAN) secara atomik.
--
-- Cara kerja:
--   1. Balikkan efek lama (stok gudang, AVCO, nilai persediaan) memakai
--      snapshot qty & harga per pcs pada baris barang_masuk.
--   2. Terapkan nilai baru (produk, supplier, tanggal, qty suplai,
--      satuan suplai, total harga, nota, keterangan).
--   3. HPP/AVCO dihitung ulang otomatis dari stok & AVCO saat ini.
--   4. Semua perubahan produk/barang_masuk/riwayat_avco dalam 1 transaksi.
--
-- Perubahan qty/harga tercatat di riwayat_avco sebagai:
--   - 'koreksi'   : pembalikan nilai lama (qty keluar)
--   - 'pembelian' : penerapan nilai baru (qty masuk)
-- ============================================================

CREATE OR REPLACE FUNCTION "public"."edit_barang_masuk"(p_id integer, p_data jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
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

  IF NOT COALESCE(v_new_prod.hitung_stok, true) THEN
    RETURN jsonb_build_object('error', 'Produk tidak terhitung stoknya — barang masuk ditolak');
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
  v_total_sesudah := GREATEST(v_total_sebelum - v_old_base_qty, 0);

  IF v_total_sesudah > 0 THEN
    v_avco_baru := GREATEST(
      ((v_total_sebelum * v_avco_sebelum) - (v_old_base_qty * v_old_per_piece)) / v_total_sesudah,
      0
    );
  ELSE
    v_avco_baru := 0;
  END IF;

  v_gudang_baru := GREATEST(COALESCE(v_old_prod.stok_gudang, 0) - v_old_base_qty, 0);
  v_nilai_baru  := v_total_sesudah * v_avco_baru;

  UPDATE produk
  SET stok_gudang      = v_gudang_baru,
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
    NULL, v_old_base_qty, v_old_per_piece,
    v_total_sebelum, v_avco_sebelum,
    v_total_sesudah, v_avco_baru, v_nilai_baru
  );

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
$$;

ALTER FUNCTION "public"."edit_barang_masuk"(integer, jsonb) OWNER TO "postgres";

GRANT ALL ON FUNCTION "public"."edit_barang_masuk"(integer, jsonb) TO "authenticated";
GRANT ALL ON FUNCTION "public"."edit_barang_masuk"(integer, jsonb) TO "service_role";
