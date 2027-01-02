-- Perbaiki void_transaction: kolom transaksi_keluar.no_transaksi bertipe bigint,
-- sehingga NULLIF(v_tx.no_transaksi, '') gagal dengan
-- "invalid input syntax for type bigint: """.
-- No. transaksi diubah ke text sebelum dipakai di no_dokumen mutasi_stok.
-- Perilaku lain (restore stok display, AVCO, ledger, status dibatalkan) tetap.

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
      COALESCE(v_tx.no_transaksi::text, 'TRX-' || p_id_transaksi) || ' (VOID)',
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
