-- Tahap 4B: modul retur penjualan
-- Idempotent: aman dijalankan ulang.

CREATE TABLE IF NOT EXISTS public.retur_penjualan (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  no_retur text NOT NULL UNIQUE,
  tgl_retur date NOT NULL DEFAULT ((now() AT TIME ZONE 'Asia/Jakarta')::date),
  id_transaksi integer NOT NULL REFERENCES public.transaksi_keluar(id),
  id_pengguna integer NOT NULL REFERENCES public.pengguna(id),
  metode_refund text NOT NULL DEFAULT 'Tunai'
    CHECK (metode_refund IN ('Tunai', 'Transfer', 'QRIS')),
  total_nilai numeric(15,2) NOT NULL DEFAULT 0 CHECK (total_nilai >= 0),
  total_hpp numeric(15,2) NOT NULL DEFAULT 0,
  keterangan text,
  status text NOT NULL DEFAULT 'AKTIF'
    CHECK (status IN ('AKTIF', 'DIBATALKAN')),
  created_at timestamptz NOT NULL DEFAULT now(),
  voided_at timestamptz,
  voided_by integer REFERENCES public.pengguna(id),
  alasan_void text
);

CREATE TABLE IF NOT EXISTS public.detail_retur_penjualan (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  id_retur uuid NOT NULL REFERENCES public.retur_penjualan(id) ON DELETE CASCADE,
  id_detail_transaksi integer NOT NULL REFERENCES public.detail_transaksi_keluar(id),
  id_produk integer NOT NULL REFERENCES public.produk(id),
  qty_retur numeric(15,3) NOT NULL CHECK (qty_retur > 0),
  nilai_retur numeric(15,2) NOT NULL DEFAULT 0,
  harga_pokok_satuan numeric(15,2) NOT NULL DEFAULT 0,
  total_hpp numeric(15,2) NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_retur_penjualan_tanggal
  ON public.retur_penjualan(tgl_retur DESC);
CREATE INDEX IF NOT EXISTS idx_retur_penjualan_transaksi
  ON public.retur_penjualan(id_transaksi);
CREATE INDEX IF NOT EXISTS idx_retur_penjualan_status
  ON public.retur_penjualan(status);
CREATE INDEX IF NOT EXISTS idx_detail_retur_penjualan_retur
  ON public.detail_retur_penjualan(id_retur);
CREATE INDEX IF NOT EXISTS idx_detail_retur_penjualan_detail
  ON public.detail_retur_penjualan(id_detail_transaksi);

ALTER TABLE public.retur_penjualan ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.detail_retur_penjualan ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "authenticated users can select retur_penjualan" ON public.retur_penjualan;
DROP POLICY IF EXISTS "authenticated users can insert retur_penjualan" ON public.retur_penjualan;
DROP POLICY IF EXISTS "authenticated users can update retur_penjualan" ON public.retur_penjualan;
DROP POLICY IF EXISTS "authenticated users can delete retur_penjualan" ON public.retur_penjualan;
CREATE POLICY "authenticated users can select retur_penjualan"
  ON public.retur_penjualan FOR SELECT TO authenticated USING (true);
CREATE POLICY "authenticated users can insert retur_penjualan"
  ON public.retur_penjualan FOR INSERT TO authenticated WITH CHECK (true);
CREATE POLICY "authenticated users can update retur_penjualan"
  ON public.retur_penjualan FOR UPDATE TO authenticated USING (true);
CREATE POLICY "authenticated users can delete retur_penjualan"
  ON public.retur_penjualan FOR DELETE TO authenticated USING (true);

DROP POLICY IF EXISTS "authenticated users can select detail_retur_penjualan" ON public.detail_retur_penjualan;
DROP POLICY IF EXISTS "authenticated users can insert detail_retur_penjualan" ON public.detail_retur_penjualan;
DROP POLICY IF EXISTS "authenticated users can update detail_retur_penjualan" ON public.detail_retur_penjualan;
DROP POLICY IF EXISTS "authenticated users can delete detail_retur_penjualan" ON public.detail_retur_penjualan;
CREATE POLICY "authenticated users can select detail_retur_penjualan"
  ON public.detail_retur_penjualan FOR SELECT TO authenticated USING (true);
CREATE POLICY "authenticated users can insert detail_retur_penjualan"
  ON public.detail_retur_penjualan FOR INSERT TO authenticated WITH CHECK (true);
CREATE POLICY "authenticated users can update detail_retur_penjualan"
  ON public.detail_retur_penjualan FOR UPDATE TO authenticated USING (true);
CREATE POLICY "authenticated users can delete detail_retur_penjualan"
  ON public.detail_retur_penjualan FOR DELETE TO authenticated USING (true);

GRANT SELECT, INSERT, UPDATE, DELETE ON public.retur_penjualan TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.detail_retur_penjualan TO authenticated;
GRANT ALL ON public.retur_penjualan TO service_role;
GRANT ALL ON public.detail_retur_penjualan TO service_role;

CREATE OR REPLACE FUNCTION public.process_retur_penjualan(
  p_id_transaksi integer,
  p_items jsonb,
  p_id_pengguna integer,
  p_metode_refund text DEFAULT 'Tunai',
  p_keterangan text DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
AS $function$
DECLARE
  v_user record;
  v_tx record;
  v_item jsonb;
  v_dt record;
  v_prod record;
  v_retur_id uuid;
  v_no_retur text;
  v_tgl date;
  v_count int;
  v_total_nilai numeric := 0;
  v_total_hpp numeric := 0;
  v_qty numeric;
  v_sudah numeric;
  v_nilai numeric;
  v_hpp numeric;
  v_total_item_hpp numeric;
  v_details jsonb := '[]'::jsonb;
  v_metode text;
  v_stok_sebelum numeric;
  v_stok_display numeric;
  v_stok_gudang numeric;
  v_stok_sesudah numeric;
  v_avco_sebelum numeric;
  v_avco_baru numeric;
  v_nilai_baru numeric;
BEGIN
  PERFORM pg_advisory_xact_lock(987654323);

  SELECT id, level INTO v_user
  FROM pengguna
  WHERE id = p_id_pengguna AND aktif = true;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('error', 'Pengguna tidak ditemukan atau tidak aktif');
  END IF;
  IF v_user.level NOT IN ('OWNER', 'DEV', 'ADMIN_KEUANGAN') THEN
    RETURN jsonb_build_object('error', 'Hanya Pemilik/Admin Keuangan yang dapat memproses retur penjualan');
  END IF;

  v_metode := COALESCE(NULLIF(TRIM(p_metode_refund), ''), 'Tunai');
  IF v_metode NOT IN ('Tunai', 'Transfer', 'QRIS') THEN
    RETURN jsonb_build_object('error', 'Metode refund tidak valid');
  END IF;

  IF p_items IS NULL OR jsonb_typeof(p_items) <> 'array' OR jsonb_array_length(p_items) = 0 THEN
    RETURN jsonb_build_object('error', 'Item retur tidak boleh kosong');
  END IF;

  SELECT * INTO v_tx
  FROM transaksi_keluar
  WHERE id = p_id_transaksi
  FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('error', 'Transaksi penjualan tidak ditemukan');
  END IF;
  IF COALESCE(v_tx.status, 'berhasil') <> 'berhasil' THEN
    RETURN jsonb_build_object('error', 'Hanya transaksi berhasil yang dapat diretur');
  END IF;

  IF EXISTS (
    SELECT 1
    FROM jsonb_array_elements(p_items) e
    GROUP BY (e->>'id_detail')
    HAVING count(*) > 1
  ) THEN
    RETURN jsonb_build_object('error', 'Item retur duplikat');
  END IF;

  FOR v_item IN SELECT * FROM jsonb_array_elements(p_items) LOOP
    IF (v_item->>'id_detail') IS NULL THEN
      RETURN jsonb_build_object('error', 'ID detail transaksi tidak valid');
    END IF;
    BEGIN
      v_qty := (v_item->>'qty_retur')::numeric;
    EXCEPTION WHEN others THEN
      RETURN jsonb_build_object('error', 'Qty retur tidak valid');
    END;
    IF v_qty IS NULL OR v_qty <= 0 THEN
      RETURN jsonb_build_object('error', 'Qty retur harus lebih dari 0');
    END IF;

    SELECT d.*, p.nama_produk
    INTO v_dt
    FROM detail_transaksi_keluar d
    JOIN produk p ON p.id = d.id_produk
    WHERE d.id = (v_item->>'id_detail')::integer
      AND d.id_transaksi = p_id_transaksi
    FOR UPDATE OF d;
    IF NOT FOUND THEN
      RETURN jsonb_build_object('error', 'Item transaksi tidak ditemukan pada transaksi ini');
    END IF;

    SELECT COALESCE(SUM(dr.qty_retur), 0) INTO v_sudah
    FROM detail_retur_penjualan dr
    JOIN retur_penjualan r ON r.id = dr.id_retur
    WHERE dr.id_detail_transaksi = v_dt.id
      AND r.status = 'AKTIF';

    IF v_qty > GREATEST(v_dt.qty - v_sudah, 0) + 0.000001 THEN
      RETURN jsonb_build_object(
        'error',
        'Qty retur melebihi sisa terjual untuk produk "' || v_dt.nama_produk || '" (sisa ' ||
        to_char(GREATEST(v_dt.qty - v_sudah, 0), 'FM999999990.999') || ')'
      );
    END IF;

    v_nilai := ROUND((v_dt.jumlah / NULLIF(v_dt.qty, 0)) * v_qty, 2);
    v_hpp := COALESCE(v_dt.harga_pokok_satuan, 0);
    v_total_item_hpp := ROUND(v_hpp * v_qty, 2);

    v_total_nilai := v_total_nilai + v_nilai;
    v_total_hpp := v_total_hpp + v_total_item_hpp;

    v_details := v_details || jsonb_build_array(jsonb_build_object(
      'id_detail_transaksi', v_dt.id,
      'id_produk', v_dt.id_produk,
      'qty_retur', v_qty,
      'nilai_retur', v_nilai,
      'harga_pokok_satuan', v_hpp,
      'total_hpp', v_total_item_hpp
    ));
  END LOOP;

  v_tgl := (now() AT TIME ZONE 'Asia/Jakarta')::date;
  SELECT COALESCE(COUNT(*), 0) + 1 INTO v_count
  FROM retur_penjualan
  WHERE tgl_retur = v_tgl;
  v_no_retur := 'RJ-' || to_char(v_tgl, 'YYYYMMDD') || '-' || lpad(v_count::text, 2, '0');

  INSERT INTO retur_penjualan (
    no_retur, tgl_retur, id_transaksi, id_pengguna,
    metode_refund, total_nilai, total_hpp, keterangan, status
  ) VALUES (
    v_no_retur, v_tgl, p_id_transaksi, p_id_pengguna,
    v_metode, v_total_nilai, v_total_hpp, NULLIF(TRIM(p_keterangan), ''), 'AKTIF'
  ) RETURNING id INTO v_retur_id;

  INSERT INTO detail_retur_penjualan (
    id_retur, id_detail_transaksi, id_produk, qty_retur,
    nilai_retur, harga_pokok_satuan, total_hpp
  )
  SELECT
    v_retur_id,
    (d->>'id_detail_transaksi')::integer,
    (d->>'id_produk')::integer,
    (d->>'qty_retur')::numeric,
    (d->>'nilai_retur')::numeric,
    (d->>'harga_pokok_satuan')::numeric,
    (d->>'total_hpp')::numeric
  FROM jsonb_array_elements(v_details) AS d;

  -- Kembalikan stok ke display dan hitung ulang AVCO.
  FOR v_item IN SELECT * FROM jsonb_array_elements(v_details) LOOP
    v_qty := (v_item->>'qty_retur')::numeric;
    v_hpp := (v_item->>'harga_pokok_satuan')::numeric;

    SELECT id, nama_produk, hitung_stok, stok, stok_gudang,
           harga_pokok_avco, nilai_persediaan, harga_modal
    INTO v_prod
    FROM produk
    WHERE id = (v_item->>'id_produk')::integer
    FOR UPDATE;

    IF FOUND AND v_prod.hitung_stok THEN
      v_stok_display := COALESCE(v_prod.stok, 0);
      v_stok_gudang := COALESCE(v_prod.stok_gudang, 0);
      v_stok_sebelum := v_stok_display + v_stok_gudang;
      v_stok_sesudah := v_stok_sebelum + v_qty;
      v_avco_sebelum := COALESCE(v_prod.harga_pokok_avco, 0);

      IF v_stok_sesudah > 0 THEN
        v_avco_baru := ((v_stok_sebelum * v_avco_sebelum) + (v_qty * v_hpp)) / v_stok_sesudah;
      ELSE
        v_avco_baru := 0;
      END IF;
      v_nilai_baru := v_stok_sesudah * v_avco_baru;

      UPDATE produk
      SET stok = v_stok_display + v_qty,
          harga_pokok_avco = v_avco_baru,
          nilai_persediaan = v_nilai_baru,
          harga_modal = CASE
            WHEN COALESCE(harga_modal, 0) = 0 AND v_avco_baru > 0 THEN v_avco_baru
            ELSE harga_modal
          END,
          updated_at = now()
      WHERE id = v_prod.id;

      INSERT INTO riwayat_avco (
        id_produk, tanggal, jenis_mutasi, id_referensi, id_referensi_uuid,
        qty_masuk, qty_keluar, harga_satuan_transaksi,
        stok_sebelum, avco_sebelum, stok_sesudah, avco_sesudah,
        nilai_persediaan_sesudah
      ) VALUES (
        v_prod.id, now() AT TIME ZONE 'Asia/Jakarta', 'retur_jual',
        p_id_transaksi, v_retur_id,
        v_qty, 0, v_hpp,
        v_stok_sebelum, v_avco_sebelum, v_stok_sesudah, v_avco_baru,
        v_nilai_baru
      );
    END IF;
  END LOOP;

  RETURN jsonb_build_object(
    'success', true,
    'id', v_retur_id,
    'no_retur', v_no_retur,
    'total_nilai', v_total_nilai,
    'total_hpp', v_total_hpp
  );
END;
$function$;

CREATE OR REPLACE FUNCTION public.void_retur_penjualan(
  p_id_retur uuid,
  p_id_pengguna integer,
  p_alasan text
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
AS $function$
DECLARE
  v_user record;
  v_retur record;
  v_item record;
  v_prod record;
  v_qty numeric;
  v_sisa numeric;
  v_kurang_display numeric;
  v_kurang_gudang numeric;
  v_stok_sebelum numeric;
  v_stok_sesudah numeric;
  v_avco_sebelum numeric;
  v_avco_baru numeric;
  v_nilai_baru numeric;
BEGIN
  PERFORM pg_advisory_xact_lock(987654323);

  SELECT id, level INTO v_user
  FROM pengguna
  WHERE id = p_id_pengguna AND aktif = true;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('error', 'Pengguna tidak ditemukan atau tidak aktif');
  END IF;
  IF v_user.level NOT IN ('OWNER', 'DEV', 'ADMIN_KEUANGAN') THEN
    RETURN jsonb_build_object('error', 'Hanya Pemilik/Admin Keuangan yang dapat membatalkan retur penjualan');
  END IF;
  IF p_alasan IS NULL OR btrim(p_alasan) = '' THEN
    RETURN jsonb_build_object('error', 'Alasan pembatalan retur wajib diisi');
  END IF;

  SELECT * INTO v_retur
  FROM retur_penjualan
  WHERE id = p_id_retur
  FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('error', 'Retur penjualan tidak ditemukan');
  END IF;
  IF v_retur.status <> 'AKTIF' THEN
    RETURN jsonb_build_object('error', 'Retur penjualan sudah dibatalkan sebelumnya');
  END IF;

  FOR v_item IN SELECT * FROM detail_retur_penjualan WHERE id_retur = p_id_retur LOOP
    SELECT id, nama_produk, hitung_stok, stok, stok_gudang,
           harga_pokok_avco, nilai_persediaan
    INTO v_prod
    FROM produk
    WHERE id = v_item.id_produk
    FOR UPDATE;

    IF FOUND AND v_prod.hitung_stok THEN
      v_qty := v_item.qty_retur;
      v_stok_sebelum := COALESCE(v_prod.stok, 0) + COALESCE(v_prod.stok_gudang, 0);
      IF v_stok_sebelum < v_qty THEN
        RETURN jsonb_build_object(
          'error',
          'Stok produk "' || v_prod.nama_produk || '" tidak mencukupi untuk membatalkan retur'
        );
      END IF;

      v_sisa := v_qty;
      v_kurang_display := LEAST(COALESCE(v_prod.stok, 0), v_sisa);
      v_sisa := v_sisa - v_kurang_display;
      v_kurang_gudang := v_sisa;

      v_stok_sesudah := v_stok_sebelum - v_qty;
      v_avco_sebelum := COALESCE(v_prod.harga_pokok_avco, 0);
      v_avco_baru := CASE WHEN v_stok_sesudah > 0 THEN v_avco_sebelum ELSE 0 END;
      v_nilai_baru := v_stok_sesudah * v_avco_baru;

      UPDATE produk
      SET stok = COALESCE(stok, 0) - v_kurang_display,
          stok_gudang = COALESCE(stok_gudang, 0) - v_kurang_gudang,
          harga_pokok_avco = v_avco_baru,
          nilai_persediaan = v_nilai_baru,
          updated_at = now()
      WHERE id = v_prod.id;

      INSERT INTO riwayat_avco (
        id_produk, tanggal, jenis_mutasi, id_referensi, id_referensi_uuid,
        qty_masuk, qty_keluar, harga_satuan_transaksi,
        stok_sebelum, avco_sebelum, stok_sesudah, avco_sesudah,
        nilai_persediaan_sesudah
      ) VALUES (
        v_prod.id, now() AT TIME ZONE 'Asia/Jakarta', 'koreksi',
        NULL, p_id_retur,
        0, v_qty, v_item.harga_pokok_satuan,
        v_stok_sebelum, v_avco_sebelum, v_stok_sesudah, v_avco_baru,
        v_nilai_baru
      );
    END IF;
  END LOOP;

  UPDATE retur_penjualan
  SET status = 'DIBATALKAN',
      voided_at = now(),
      voided_by = p_id_pengguna,
      alasan_void = btrim(p_alasan)
  WHERE id = p_id_retur;

  RETURN jsonb_build_object('success', true, 'id', p_id_retur);
END;
$function$;

GRANT EXECUTE ON FUNCTION public.process_retur_penjualan(integer, jsonb, integer, text, text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.process_retur_penjualan(integer, jsonb, integer, text, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.void_retur_penjualan(uuid, integer, text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.void_retur_penjualan(uuid, integer, text) TO service_role;
