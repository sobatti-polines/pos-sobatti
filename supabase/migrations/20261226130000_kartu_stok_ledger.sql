-- ============================================================
-- Tahap 2 Kartu Stok: ledger mutasi_stok + backfill + RPC pencatat.
-- Additive: tabel baru, index, RLS SELECT, isi data lama, dan
-- CREATE OR REPLACE fungsi stok agar menulis ledger dalam transaksi sama.
-- Aman dijalankan ulang untuk DDL; backfill hanya berjalan saat tabel kosong.
-- ============================================================

BEGIN;

-- ------------------------------------------------------------------
-- 1. Tabel ledger mutasi stok
-- ------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.mutasi_stok (
  id            bigserial PRIMARY KEY,
  tanggal       timestamptz NOT NULL DEFAULT now(),
  id_produk     integer NOT NULL REFERENCES public.produk(id) ON DELETE CASCADE,
  jenis         text NOT NULL,
  qty           numeric(15,3) NOT NULL DEFAULT 0,
  qty_gudang    numeric(15,3),
  qty_display   numeric(15,3),
  avco_sebelum  numeric,
  avco_sesudah  numeric,
  no_dokumen    text,
  id_referensi  bigint,
  ref_uuid      uuid,
  keterangan    text,
  id_pelanggan  integer,
  id_supplier   integer,
  id_pengguna   integer,
  created_at    timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE public.mutasi_stok IS
  'Ledger mutasi stok per produk. qty_gudang/qty_display NULL untuk penjualan lama yang tidak menyimpan pemisahan.';

CREATE INDEX IF NOT EXISTS idx_mutasi_stok_produk_tgl
  ON public.mutasi_stok (id_produk, tanggal);

-- ------------------------------------------------------------------
-- 2. RLS: SELECT untuk pengguna login. Tulis hanya lewat RPC/trigger
--    (SECURITY DEFINER) atau service role di server.
-- ------------------------------------------------------------------
ALTER TABLE public.mutasi_stok ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Authenticated users can select mutasi_stok" ON public.mutasi_stok;
CREATE POLICY "Authenticated users can select mutasi_stok"
  ON public.mutasi_stok FOR SELECT TO authenticated USING (true);

REVOKE INSERT, UPDATE, DELETE ON public.mutasi_stok FROM anon, authenticated;
GRANT SELECT ON public.mutasi_stok TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.mutasi_stok TO service_role;
GRANT USAGE, SELECT ON SEQUENCE public.mutasi_stok_id_seq TO service_role;

-- ------------------------------------------------------------------
-- 3. Backfill data lama (hanya jika tabel masih kosong)
-- ------------------------------------------------------------------
DO $$
BEGIN
  IF (SELECT count(*) FROM public.mutasi_stok) > 0 THEN
    RAISE NOTICE 'mutasi_stok sudah berisi data, backfill dilewati.';
    RETURN;
  END IF;

  -- 3.1 PEMBELIAN (semua barang masuk, termasuk yang kemudian DIVOID)
  INSERT INTO public.mutasi_stok (
    tanggal, id_produk, jenis, qty, qty_gudang, qty_display,
    avco_sebelum, avco_sesudah, no_dokumen, id_referensi, keterangan, id_supplier
  )
  SELECT
    (bm.tgl_masuk::timestamp AT TIME ZONE 'Asia/Jakarta'),
    bm.id_produk, 'PEMBELIAN',
    x.qty, x.qty, 0,
    av.avco_sebelum, av.avco_sesudah,
    COALESCE(NULLIF(btrim(bm.no_surat), ''), 'BM-' || bm.id),
    bm.id,
    concat_ws(' · ', s.nama_supplier,
      CASE bm.jenis_masuk WHEN 'BARU' THEN '(BARU)' WHEN 'RESTOCK' THEN '(RESTOCK)' END,
      NULLIF(bm.keterangan, '')),
    bm.id_supplier
  FROM barang_masuk bm
  CROSS JOIN LATERAL (
    SELECT COALESCE(NULLIF(bm.base_qty_added, 0), COALESCE(bm.jumlah, 0)) AS qty
  ) x
  LEFT JOIN supplier s ON s.id = bm.id_supplier
  LEFT JOIN LATERAL (
    SELECT ra.avco_sebelum, ra.avco_sesudah
    FROM riwayat_avco ra
    WHERE ra.id_produk = bm.id_produk
      AND ra.jenis_mutasi = 'pembelian'
      AND ra.id_referensi = bm.id
    ORDER BY ra.tanggal DESC, ra.id DESC
    LIMIT 1
  ) av ON true
  WHERE x.qty > 0;

  -- 3.2 PEMBATALAN PEMBELIAN (barang masuk DIVOID)
  INSERT INTO public.mutasi_stok (
    tanggal, id_produk, jenis, qty, qty_gudang, qty_display,
    avco_sebelum, avco_sesudah, no_dokumen, id_referensi, keterangan,
    id_supplier, id_pengguna
  )
  SELECT
    COALESCE(bm.voided_at, (bm.tgl_masuk::timestamp AT TIME ZONE 'Asia/Jakarta')),
    bm.id_produk, 'PEMBATALAN_PEMBELIAN',
    -x.qty, -x.qty, 0,
    av.avco_sebelum, av.avco_sesudah,
    COALESCE(NULLIF(btrim(bm.no_surat), ''), 'BM-' || bm.id) || ' (VOID)',
    bm.id,
    concat_ws(' · ', s.nama_supplier, '(VOID)', NULLIF(bm.alasan_void, '')),
    bm.id_supplier, bm.voided_by::integer
  FROM barang_masuk bm
  CROSS JOIN LATERAL (
    SELECT COALESCE(NULLIF(bm.base_qty_added, 0), COALESCE(bm.jumlah, 0)) AS qty
  ) x
  LEFT JOIN supplier s ON s.id = bm.id_supplier
  LEFT JOIN LATERAL (
    SELECT ra.avco_sebelum, ra.avco_sesudah
    FROM riwayat_avco ra
    WHERE ra.id_produk = bm.id_produk
      AND ra.jenis_mutasi = 'retur_beli'
      AND ra.id_referensi = bm.id
    ORDER BY ra.tanggal DESC, ra.id DESC
    LIMIT 1
  ) av ON true
  WHERE bm.status = 'DIVOID' AND x.qty > 0;

  -- 3.3 PENJUALAN (asal tetap tampil, termasuk transaksi yang dibatalkan).
  -- Hanya penjualan yang benar-benar memotong stok (punya riwayat_avco penjualan).
  INSERT INTO public.mutasi_stok (
    tanggal, id_produk, jenis, qty, qty_gudang, qty_display,
    avco_sebelum, avco_sesudah, no_dokumen, id_referensi, keterangan,
    id_pelanggan, id_pengguna
  )
  SELECT
    (t.tgl_transaksi AT TIME ZONE 'Asia/Jakarta'),
    d.id_produk, 'PENJUALAN',
    -d.qty, NULL, NULL,
    av.avco_sebelum, av.avco_sesudah,
    t.no_transaksi::text, t.id,
    concat_ws(' · ',
      COALESCE(p.nama_pelanggan, 'UMUM'),
      CASE WHEN d.satuan_jual IS NOT NULL
        THEN '(' || d.qty_satuan || ' ' || d.satuan_jual || ')' END),
    t.id_pelanggan, t.id_kasir
  FROM detail_transaksi_keluar d
  JOIN transaksi_keluar t ON t.id = d.id_transaksi
  LEFT JOIN pelanggan p ON p.id = t.id_pelanggan
  INNER JOIN LATERAL (
    SELECT ra.avco_sebelum, ra.avco_sesudah
    FROM riwayat_avco ra
    WHERE ra.id_produk = d.id_produk
      AND ra.jenis_mutasi = 'penjualan'
      AND ra.id_referensi = t.id
    ORDER BY ra.tanggal DESC, ra.id DESC
    LIMIT 1
  ) av ON true
  WHERE d.qty > 0;

  -- 3.4 PEMBATALAN PENJUALAN (void transaksi, dari riwayat_avco retur_jual)
  INSERT INTO public.mutasi_stok (
    tanggal, id_produk, jenis, qty, qty_gudang, qty_display,
    avco_sebelum, avco_sesudah, no_dokumen, id_referensi, keterangan, id_pelanggan
  )
  SELECT
    ra.tanggal, ra.id_produk, 'PEMBATALAN_PENJUALAN',
    q.qty, 0, q.qty,
    ra.avco_sebelum, ra.avco_sesudah,
    COALESCE(t.no_transaksi::text, 'TRX-' || ra.id_referensi) || ' (VOID)',
    ra.id_referensi,
    concat_ws(' · ', COALESCE(p.nama_pelanggan, 'UMUM'), '(VOID)'),
    t.id_pelanggan
  FROM riwayat_avco ra
  LEFT JOIN transaksi_keluar t ON t.id = ra.id_referensi
  LEFT JOIN pelanggan p ON p.id = t.id_pelanggan
  CROSS JOIN LATERAL (
    SELECT GREATEST(COALESCE(ra.qty_masuk, 0), COALESCE(ra.qty_keluar, 0)) AS qty
  ) q
  WHERE ra.jenis_mutasi = 'retur_jual'
    AND ra.id_referensi_uuid IS NULL
    AND ra.id_referensi IS NOT NULL
    AND q.qty > 0;

  -- 3.5 RETUR JUAL (aktif dan asal yang dibatalkan)
  INSERT INTO public.mutasi_stok (
    tanggal, id_produk, jenis, qty, qty_gudang, qty_display,
    avco_sebelum, avco_sesudah, no_dokumen, id_referensi, ref_uuid,
    keterangan, id_pelanggan
  )
  SELECT
    (r.tgl_retur::timestamp AT TIME ZONE 'Asia/Jakarta'),
    dr.id_produk, 'RETUR_JUAL',
    dr.qty_retur, 0, dr.qty_retur,
    av.avco_sebelum, av.avco_sesudah,
    COALESCE(r.no_retur, 'RETUR-JUAL'), r.id_transaksi, r.id,
    concat_ws(' · ', COALESCE(p.nama_pelanggan, 'UMUM'),
      CASE WHEN t.no_transaksi IS NOT NULL THEN 'No. ' || t.no_transaksi END),
    t.id_pelanggan
  FROM detail_retur_penjualan dr
  JOIN retur_penjualan r ON r.id = dr.id_retur
  LEFT JOIN transaksi_keluar t ON t.id = r.id_transaksi
  LEFT JOIN pelanggan p ON p.id = t.id_pelanggan
  LEFT JOIN LATERAL (
    SELECT ra.avco_sebelum, ra.avco_sesudah
    FROM riwayat_avco ra
    WHERE ra.id_produk = dr.id_produk
      AND ra.jenis_mutasi = 'retur_jual'
      AND ra.id_referensi_uuid = r.id
    ORDER BY ra.tanggal DESC, ra.id DESC
    LIMIT 1
  ) av ON true
  WHERE dr.qty_retur > 0 AND r.status IN ('AKTIF', 'DIBATALKAN');

  -- 3.6 PEMBATALAN RETUR JUAL
  INSERT INTO public.mutasi_stok (
    tanggal, id_produk, jenis, qty, qty_gudang, qty_display,
    avco_sebelum, avco_sesudah, no_dokumen, id_referensi, ref_uuid,
    keterangan, id_pelanggan, id_pengguna
  )
  SELECT
    COALESCE(r.voided_at, (r.tgl_retur::timestamp AT TIME ZONE 'Asia/Jakarta')),
    dr.id_produk, 'PEMBATALAN_RETUR_JUAL',
    -dr.qty_retur, NULL, NULL,
    av.avco_sebelum, av.avco_sesudah,
    COALESCE(r.no_retur, 'RETUR-JUAL') || ' (VOID)',
    r.id_transaksi, r.id,
    concat_ws(' · ', COALESCE(p.nama_pelanggan, 'UMUM'), '(VOID)', NULLIF(r.alasan_void, '')),
    t.id_pelanggan, r.voided_by
  FROM detail_retur_penjualan dr
  JOIN retur_penjualan r ON r.id = dr.id_retur
  LEFT JOIN transaksi_keluar t ON t.id = r.id_transaksi
  LEFT JOIN pelanggan p ON p.id = t.id_pelanggan
  LEFT JOIN LATERAL (
    SELECT ra.avco_sebelum, ra.avco_sesudah
    FROM riwayat_avco ra
    WHERE ra.id_produk = dr.id_produk
      AND ra.jenis_mutasi = 'koreksi'
      AND ra.id_referensi_uuid = r.id
    ORDER BY ra.tanggal DESC, ra.id DESC
    LIMIT 1
  ) av ON true
  WHERE dr.qty_retur > 0 AND r.status = 'DIBATALKAN';

  -- 3.7 RETUR BELI
  INSERT INTO public.mutasi_stok (
    tanggal, id_produk, jenis, qty, qty_gudang, qty_display,
    avco_sebelum, avco_sesudah, no_dokumen, id_referensi, ref_uuid,
    keterangan, id_supplier, id_pengguna
  )
  SELECT
    (r.tgl_retur::timestamp AT TIME ZONE 'Asia/Jakarta'),
    dr.id_produk::integer, 'RETUR_BELI',
    -dr.qty_retur, -dr.qty_retur, 0,
    av.avco_sebelum, av.avco_sesudah,
    COALESCE(r.no_retur, 'RETUR-BELI'), r.id_barang_masuk, r.id,
    concat_ws(' · ', s.nama_supplier, NULLIF(r.keterangan, '')),
    r.id_supplier::integer, r.id_pengguna::integer
  FROM detail_retur_pembelian dr
  JOIN retur_pembelian r ON r.id = dr.id_retur
  LEFT JOIN supplier s ON s.id = r.id_supplier
  LEFT JOIN LATERAL (
    SELECT ra.avco_sebelum, ra.avco_sesudah
    FROM riwayat_avco ra
    WHERE ra.id_produk = dr.id_produk
      AND ra.jenis_mutasi = 'retur_beli'
      AND ra.id_referensi_uuid = r.id
    ORDER BY ra.tanggal DESC, ra.id DESC
    LIMIT 1
  ) av ON true
  WHERE dr.qty_retur > 0;

  -- 3.8 PINDAH BARANG (asal semua status)
  INSERT INTO public.mutasi_stok (
    tanggal, id_produk, jenis, qty, qty_gudang, qty_display,
    no_dokumen, id_referensi, keterangan, id_pengguna
  )
  SELECT
    pb.created_at, dp.id_produk, 'PINDAH_BARANG',
    dp.qty_base,
    CASE WHEN pb.arah = 'GUDANG_KE_DISPLAY' THEN -dp.qty_base ELSE dp.qty_base END,
    CASE WHEN pb.arah = 'GUDANG_KE_DISPLAY' THEN dp.qty_base ELSE -dp.qty_base END,
    COALESCE(pb.nomor_do, 'DO-' || pb.id), pb.id,
    concat_ws(' · ',
      CASE WHEN pb.arah = 'GUDANG_KE_DISPLAY' THEN 'Gudang ke Display' ELSE 'Display ke Gudang' END,
      NULLIF(btrim(pb.keterangan), ''),
      NULLIF(btrim(dp.keterangan), ''),
      (SELECT nama FROM pengguna WHERE id = pb.id_pelaksana)),
    pb.id_pelaksana
  FROM detail_perpindahan_barang dp
  JOIN perpindahan_barang pb ON pb.id = dp.id_perpindahan
  WHERE dp.qty_base > 0;

  -- 3.9 PEMBATALAN PINDAH BARANG
  INSERT INTO public.mutasi_stok (
    tanggal, id_produk, jenis, qty, qty_gudang, qty_display,
    no_dokumen, id_referensi, keterangan, id_pengguna
  )
  SELECT
    COALESCE(pb.voided_at, pb.created_at), dp.id_produk, 'PEMBATALAN_PINDAH_BARANG',
    dp.qty_base,
    CASE WHEN pb.arah = 'GUDANG_KE_DISPLAY' THEN dp.qty_base ELSE -dp.qty_base END,
    CASE WHEN pb.arah = 'GUDANG_KE_DISPLAY' THEN -dp.qty_base ELSE dp.qty_base END,
    COALESCE(pb.nomor_do, 'DO-' || pb.id) || ' (VOID)', pb.id,
    concat_ws(' · ',
      CASE WHEN pb.arah = 'GUDANG_KE_DISPLAY' THEN 'Gudang ke Display' ELSE 'Display ke Gudang' END,
      '(VOID)', NULLIF(pb.alasan_void, '')),
    pb.voided_by
  FROM detail_perpindahan_barang dp
  JOIN perpindahan_barang pb ON pb.id = dp.id_perpindahan
  WHERE pb.status = 'DIVOID' AND dp.qty_base > 0;

  -- 3.10 STOK OPNAME (sesi SELESAI)
  INSERT INTO public.mutasi_stok (
    tanggal, id_produk, jenis, qty, qty_gudang, qty_display,
    avco_sebelum, avco_sesudah, no_dokumen, id_referensi, keterangan, id_pengguna
  )
  SELECT
    COALESCE(s.applied_at,
      (so.tgl_opname::timestamp AT TIME ZONE 'Asia/Jakarta'),
      (s.tgl_sesi::timestamp AT TIME ZONE 'Asia/Jakarta')),
    so.id_produk, 'STOK_OPNAME',
    COALESCE(so.selisih, 0) + COALESCE(so.selisih_gudang, 0),
    COALESCE(so.selisih_gudang, 0),
    COALESCE(so.selisih, 0),
    av.avco_sebelum, av.avco_sesudah,
    COALESCE(s.no_sesi, 'OPNAME-' || so.id), so.id,
    concat_ws(' · ', so.klasifikasi, NULLIF(so.keterangan, ''), NULLIF(s.keterangan, '')),
    s.id_pengguna::integer
  FROM stok_opname so
  JOIN sesi_stok_opname s ON s.id = so.id_sesi
  LEFT JOIN LATERAL (
    SELECT ra.avco_sebelum, ra.avco_sesudah
    FROM riwayat_avco ra
    WHERE ra.id_produk = so.id_produk
      AND ra.jenis_mutasi = 'koreksi'
      AND ra.id_referensi = so.id
    ORDER BY ra.tanggal DESC, ra.id DESC
    LIMIT 1
  ) av ON true
  WHERE s.status = 'SELESAI'
    AND (COALESCE(so.selisih, 0) + COALESCE(so.selisih_gudang, 0)) <> 0;

  -- 3.11 ISI STOK PAKET (hanya yang tercatat di riwayat_avco)
  INSERT INTO public.mutasi_stok (
    tanggal, id_produk, jenis, qty, qty_gudang, qty_display,
    avco_sebelum, avco_sesudah, no_dokumen, keterangan
  )
  SELECT
    ra.tanggal, ra.id_produk, 'ISI_STOK_PAKET',
    ra.qty_masuk, ra.qty_masuk, 0,
    ra.avco_sebelum, ra.avco_sesudah,
    'PAKET', 'Isi stok paket dari master'
  FROM riwayat_avco ra
  WHERE ra.jenis_mutasi = 'pembelian'
    AND ra.id_referensi IS NULL
    AND COALESCE(ra.qty_masuk, 0) > 0;
END $$;

-- ------------------------------------------------------------------
-- 4. RPC stok: tambah pencatatan ledger di transaksi yang sama.
--    Definisi berikut diambil dari database terbaru lalu ditambah
--    INSERT INTO mutasi_stok. Perilaku stok/AVCO tidak berubah.
-- ------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.cancel_barang_masuk(p_id_barang_masuk bigint, p_id_pengguna bigint, p_alasan text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
AS $function$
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

  IF v_qty_terpakai > 0 THEN
    INSERT INTO mutasi_stok (
      tanggal, id_produk, jenis, qty, qty_gudang, qty_display,
      avco_sebelum, avco_sesudah, no_dokumen, id_referensi, keterangan,
      id_supplier, id_pengguna
    ) VALUES (
      now(), v_produk.id, 'PEMBATALAN_PEMBELIAN', -v_qty_terpakai,
      -v_qty_gudang, -v_qty_display,
      v_avco_sebelum, v_new_avco,
      COALESCE(NULLIF(btrim(v_bm.no_surat), ''), 'BM-' || v_bm.id) || ' (VOID)',
      v_bm.id,
      concat_ws(' · ',
        (SELECT nama_supplier FROM supplier WHERE id = v_bm.id_supplier),
        '(VOID)', NULLIF(btrim(p_alasan), '')),
      v_bm.id_supplier, p_id_pengguna::integer
    );
  END IF;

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
$function$;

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

  IF v_old_base_qty > 0 THEN
    INSERT INTO mutasi_stok (
      tanggal, id_produk, jenis, qty, qty_gudang, qty_display,
      avco_sebelum, avco_sesudah, no_dokumen, id_referensi, keterangan, id_supplier
    ) VALUES (
      now(), v_old_prod.id, 'KOREKSI_PEMBELIAN', -v_old_base_qty, -v_old_base_qty, 0,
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

    -- Guard hitung_stok: tolak produk non-tracked (jasa/paket master)
    IF NOT COALESCE(v_prod.hitung_stok, true) THEN
      RAISE EXCEPTION 'Produk dengan ID % tidak terhitung stoknya — barang masuk ditolak', (v_item->>'id_produk')::integer;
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

CREATE OR REPLACE FUNCTION public.process_checkout(p_items jsonb, p_id_kasir integer, p_id_pelanggan integer DEFAULT NULL::integer, p_id_metode_bayar integer DEFAULT NULL::integer, p_diskon_persen numeric DEFAULT 0, p_bayar numeric DEFAULT 0, p_pajak_persen numeric DEFAULT 0, p_is_dp boolean DEFAULT false, p_tgl_transaksi timestamp with time zone DEFAULT NULL::timestamp with time zone)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
AS $function$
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
  v_sumber_hpp text;
  v_tgl_store timestamp without time zone;
  v_tgl_promo_date date;
BEGIN
  -- Acq lock to avoid duplicate no_transaksi
  PERFORM pg_advisory_xact_lock(987654321);

  IF p_tgl_transaksi IS NOT NULL
     AND p_tgl_transaksi > (now() + interval '5 minutes') THEN
    RAISE EXCEPTION 'Tanggal transaksi tidak boleh di masa depan';
  END IF;

  -- Jam dinding WIB tanpa zona, sama seperti now() AT TIME ZONE 'Asia/Jakarta'.
  v_tgl_store := COALESCE(p_tgl_transaksi, now()) AT TIME ZONE 'Asia/Jakarta';
  -- Saat tidak diisi, pakai current_date agar perilaku lama tidak berubah.
  v_tgl_promo_date := CASE
    WHEN p_tgl_transaksi IS NULL THEN current_date
    ELSE (p_tgl_transaksi AT TIME ZONE 'Asia/Jakarta')::date
  END;

  v_prefix := to_char(COALESCE(p_tgl_transaksi, now()) AT TIME ZONE 'Asia/Jakarta', 'YYYYMM');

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

    SELECT * INTO v_harga_efektif FROM get_harga_efektif_produk(v_prod.id, v_tgl_promo_date);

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
    v_tgl_store,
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

    SELECT * INTO v_harga_efektif FROM get_harga_efektif_produk(v_prod.id, v_tgl_promo_date);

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
    v_sumber_hpp := CASE WHEN v_hpp_item > 0 THEN 'avco' ELSE 'kosong' END;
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
      jual_ratio,
      sumber_hpp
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
      v_jual_ratio_snapshot,
      v_sumber_hpp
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
          v_prod.id, v_tgl_store, 'penjualan', v_id_transaksi,
          0, v_qty, (v_harga_jual - v_diskon_item),
          (v_stok_display + v_stok_gudang), COALESCE(v_prod.harga_pokok_avco, 0),
          (v_stok_display - v_kurang_display + v_stok_gudang - v_kurang_gudang), COALESCE(v_prod.harga_pokok_avco, 0),
          COALESCE(v_prod.harga_pokok_avco, v_prod.harga_modal, 0) * (v_stok_display - v_kurang_display + v_stok_gudang - v_kurang_gudang)
        );

        INSERT INTO mutasi_stok (
          tanggal, id_produk, jenis, qty, qty_gudang, qty_display,
          avco_sebelum, avco_sesudah, no_dokumen, id_referensi, keterangan,
          id_pelanggan, id_pengguna
        ) VALUES (
          v_tgl_store AT TIME ZONE 'Asia/Jakarta',
          v_prod.id, 'PENJUALAN', -v_qty, -v_kurang_gudang, -v_kurang_display,
          COALESCE(v_prod.harga_pokok_avco, 0), COALESCE(v_prod.harga_pokok_avco, 0),
          v_no_transaksi::text, v_id_transaksi,
          concat_ws(' · ',
            COALESCE((SELECT nama_pelanggan FROM pelanggan WHERE id = p_id_pelanggan), 'UMUM'),
            CASE WHEN v_satuan_jual IS NOT NULL THEN '(' || v_qty_satuan || ' ' || v_satuan_jual || ')' END),
          p_id_pelanggan, p_id_kasir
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
$function$;

CREATE OR REPLACE FUNCTION public.process_isi_stok_paket(p_id_paket integer, p_qty_paket numeric, p_total_berat numeric DEFAULT NULL::numeric)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
AS $function$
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

  INSERT INTO mutasi_stok (
    tanggal, id_produk, jenis, qty, qty_gudang, qty_display,
    avco_sebelum, avco_sesudah, no_dokumen, keterangan
  ) VALUES (
    now(), v_master.id, 'ISI_STOK_PAKET', -v_qty_total, -v_gudang_taken, -v_display_taken,
    COALESCE(v_master.harga_pokok_avco, 0), COALESCE(v_master.harga_pokok_avco, 0),
    'PAKET', 'Isi stok paket ' || v_paket.nama_produk
  );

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

  INSERT INTO mutasi_stok (
    tanggal, id_produk, jenis, qty, qty_gudang, qty_display,
    avco_sebelum, avco_sesudah, no_dokumen, keterangan
  ) VALUES (
    now(), v_paket.id, 'ISI_STOK_PAKET', p_qty_paket, p_qty_paket, 0,
    COALESCE(v_paket.harga_pokok_avco, 0),
    CASE WHEN v_paket.jenis_isi_paket = 'ACTUAL_WEIGHT' THEN v_avco_baru ELSE COALESCE(v_paket.harga_pokok_avco, 0) END,
    'PAKET', 'Isi stok paket dari ' || v_master.nama_produk
  );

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
$function$;

CREATE OR REPLACE FUNCTION public.process_perpindahan_barang(p_tgl date, p_arah text, p_id_pelaksana integer, p_id_admin integer, p_keterangan text, p_items jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
AS $function$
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

    INSERT INTO mutasi_stok (
      tanggal, id_produk, jenis, qty, qty_gudang, qty_display,
      avco_sebelum, avco_sesudah, no_dokumen, id_referensi, keterangan, id_pengguna
    ) VALUES (
      now(), v_produk.id, 'PINDAH_BARANG', v_qty_base,
      CASE WHEN p_arah = 'GUDANG_KE_DISPLAY' THEN -v_qty_base ELSE v_qty_base END,
      CASE WHEN p_arah = 'GUDANG_KE_DISPLAY' THEN v_qty_base ELSE -v_qty_base END,
      COALESCE(v_produk.harga_pokok_avco, 0), COALESCE(v_produk.harga_pokok_avco, 0),
      v_nomor, v_id,
      concat_ws(' · ',
        CASE WHEN p_arah = 'GUDANG_KE_DISPLAY' THEN 'Gudang ke Display' ELSE 'Display ke Gudang' END,
        NULLIF(btrim(p_keterangan), ''),
        NULLIF(btrim(v_item->>'keterangan'), ''),
        (SELECT nama FROM pengguna WHERE id = p_id_pelaksana)),
      p_id_pelaksana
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
$function$;

CREATE OR REPLACE FUNCTION public.process_retur_pembelian(p_id_barang_masuk bigint, p_id_pengguna bigint, p_items jsonb, p_keterangan text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
AS $function$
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

    INSERT INTO mutasi_stok (
      tanggal, id_produk, jenis, qty, qty_gudang, qty_display,
      avco_sebelum, avco_sesudah, no_dokumen, id_referensi, ref_uuid,
      keterangan, id_supplier, id_pengguna
    ) VALUES (
      now(), v_produk.id, 'RETUR_BELI', -v_qty, -v_qty, 0,
      v_avco_sebelum, v_new_avco, v_no_retur, v_bm.id, v_retur_id,
      concat_ws(' · ',
        (SELECT nama_supplier FROM supplier WHERE id = v_bm.id_supplier),
        NULLIF(btrim(p_keterangan), '')),
      v_bm.id_supplier, p_id_pengguna::integer
    );

    v_total := v_total + (v_qty * v_hpp);
  END LOOP;

  UPDATE retur_pembelian
  SET total_nilai = v_total
  WHERE id = v_retur_id;

  RETURN jsonb_build_object('success', true, 'no_retur', v_no_retur, 'id', v_retur_id);
END;
$function$;

CREATE OR REPLACE FUNCTION public.process_retur_penjualan(p_id_transaksi integer, p_items jsonb, p_id_pengguna integer, p_metode_refund text DEFAULT 'Tunai'::text, p_keterangan text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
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

      INSERT INTO mutasi_stok (
        tanggal, id_produk, jenis, qty, qty_gudang, qty_display,
        avco_sebelum, avco_sesudah, no_dokumen, id_referensi, ref_uuid,
        keterangan, id_pelanggan, id_pengguna
      ) VALUES (
        now(), v_prod.id, 'RETUR_JUAL', v_qty, 0, v_qty,
        v_avco_sebelum, v_avco_baru, v_no_retur,
        p_id_transaksi, v_retur_id,
        concat_ws(' · ',
          COALESCE((SELECT nama_pelanggan FROM pelanggan WHERE id = v_tx.id_pelanggan), 'UMUM'),
          'No. ' || v_tx.no_transaksi),
        v_tx.id_pelanggan, p_id_pengguna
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

CREATE OR REPLACE FUNCTION public.void_perpindahan_barang(p_id_perpindahan bigint, p_id_admin integer, p_alasan text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
AS $function$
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

    INSERT INTO mutasi_stok (
      tanggal, id_produk, jenis, qty, qty_gudang, qty_display,
      avco_sebelum, avco_sesudah, no_dokumen, id_referensi, keterangan, id_pengguna
    ) VALUES (
      now(), v_produk.id, 'PEMBATALAN_PINDAH_BARANG', v_detail.qty_base,
      CASE WHEN v_head.arah = 'GUDANG_KE_DISPLAY' THEN v_detail.qty_base ELSE -v_detail.qty_base END,
      CASE WHEN v_head.arah = 'GUDANG_KE_DISPLAY' THEN -v_detail.qty_base ELSE v_detail.qty_base END,
      COALESCE(v_produk.harga_pokok_avco, 0), COALESCE(v_produk.harga_pokok_avco, 0),
      COALESCE(v_head.nomor_do, 'DO-' || v_head.id) || ' (VOID)', v_head.id,
      concat_ws(' · ',
        CASE WHEN v_head.arah = 'GUDANG_KE_DISPLAY' THEN 'Gudang ke Display' ELSE 'Display ke Gudang' END,
        '(VOID)', NULLIF(btrim(p_alasan), '')),
      p_id_admin
    );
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
$function$;

CREATE OR REPLACE FUNCTION public.void_retur_penjualan(p_id_retur uuid, p_id_pengguna integer, p_alasan text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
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

      INSERT INTO mutasi_stok (
        tanggal, id_produk, jenis, qty, qty_gudang, qty_display,
        avco_sebelum, avco_sesudah, no_dokumen, id_referensi, ref_uuid,
        keterangan, id_pengguna
      ) VALUES (
        now(), v_prod.id, 'PEMBATALAN_RETUR_JUAL', -v_qty, -v_kurang_gudang, -v_kurang_display,
        v_avco_sebelum, v_avco_baru, COALESCE(v_retur.no_retur, 'RETUR-JUAL') || ' (VOID)',
        v_retur.id_transaksi, p_id_retur,
        concat_ws(' · ', '(VOID)', NULLIF(btrim(p_alasan), '')),
        p_id_pengguna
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

COMMIT;
