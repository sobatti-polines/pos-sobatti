-- 20261227100000_stok_display_pipa_aw_rucika.sql
--
-- Permintaan client:
--   PIPA AW RUCIKA 1/2 PUTIH -> stok display 5
--   PIPA AW RUCIKA 3/4 PUTIH -> stok display 5
--   PIPA AW RUCIKA 1"  PUTIH -> stok display 3
--   Sekaligus nyalakan lacak stok (hitung_stok = true) untuk ketiga produk.
--
-- Stok display diambil dari stok gudang lewat RPC process_perpindahan_barang
-- (dokumen DO GUDANG_KE_DISPLAY), sehingga total stok, AVCO, dan nilai
-- persediaan tidak berubah.
--
-- Guard:
--   - Produk dicocokkan berdasarkan id + nama_produk + SKU.
--   - Dibatalkan jika jumlah produk "PIPA AW RUCIKA%" di database bukan 3.
--   - Dibatalkan jika ada nama produk yang duplikat.
--   - Dibatalkan jika stok display sekarang lebih besar dari target.
--   - Dibatalkan jika stok gudang tidak cukup.
--   - Verifikasi akhir: hitung_stok = true, stok display = target,
--     total stok/AVCO/nilai_persediaan tidak berubah.
--   - Aman dijalankan ulang: jika display sudah di target, tidak memindah lagi.
--
-- Pelaksana & admin pencatat DO: ubah dua variabel id di blok DO jika berbeda.
--   11 = Adil (KARYAWAN), 6 = Stevan (OWNER).
--
-- File ini belum dijalankan ke database. Jalankan lewat Supabase SQL Editor
-- atau migration runner.

BEGIN;

DO $$
DECLARE
  v_targets jsonb := '[
    {"id": 4255, "nama": "PIPA AW RUCIKA 1/2 PUTIH", "sku": "PPRCK12P", "target": 5},
    {"id": 4256, "nama": "PIPA AW RUCIKA 3/4 PUTIH", "sku": "PPRCK34P", "target": 5},
    {"id": 4257, "nama": "PIPA AW RUCIKA 1\" PUTIH", "sku": "PPRCK1P", "target": 3}
  ]'::jsonb;
  v_id_pelaksana integer := 11;  -- Adil (KARYAWAN)
  v_id_admin     integer := 6;   -- Stevan (OWNER)
  v_tgl          date    := (now() AT TIME ZONE 'Asia/Jakarta')::date;

  v_item     jsonb;
  v_produk   record;
  v_id       integer;
  v_nama     text;
  v_sku      text;
  v_target   numeric;
  v_delta    numeric;
  v_rowcount integer;
  v_items    jsonb := '[]'::jsonb;
  v_sebelum  jsonb := '{}'::jsonb;
  v_res      jsonb;
BEGIN
  -- 1. Pastikan hanya ada 3 produk PIPA AW RUCIKA di database.
  IF (
    SELECT count(*)
    FROM public.produk
    WHERE upper(btrim(nama_produk)) LIKE 'PIPA AW RUCIKA%'
  ) <> jsonb_array_length(v_targets) THEN
    RAISE EXCEPTION 'Jumlah produk PIPA AW RUCIKA di database tidak sesuai target (harus 3). Dibatalkan.';
  END IF;

  IF NOT EXISTS (SELECT 1 FROM public.pengguna WHERE id = v_id_pelaksana) THEN
    RAISE EXCEPTION 'Pegawai pelaksana id % tidak ditemukan. Dibatalkan.', v_id_pelaksana;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.pengguna WHERE id = v_id_admin) THEN
    RAISE EXCEPTION 'Admin pencatat id % tidak ditemukan. Dibatalkan.', v_id_admin;
  END IF;

  -- 2. Cocokkan tiap produk, nyalakan hitung_stok, siapkan item perpindahan.
  FOR v_item IN SELECT * FROM jsonb_array_elements(v_targets)
  LOOP
    v_id     := (v_item->>'id')::int;
    v_nama   := v_item->>'nama';
    v_sku    := v_item->>'sku';
    v_target := (v_item->>'target')::numeric;

    SELECT * INTO v_produk
    FROM public.produk
    WHERE id = v_id
    FOR UPDATE;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'Produk id % tidak ditemukan. Dibatalkan.', v_id;
    END IF;
    IF v_produk.nama_produk <> v_nama THEN
      RAISE EXCEPTION 'Nama produk id % tidak cocok: database "%", target "%". Dibatalkan.',
        v_id, v_produk.nama_produk, v_nama;
    END IF;
    IF COALESCE(v_produk.sku, '') <> v_sku THEN
      RAISE EXCEPTION 'SKU produk id % tidak cocok: database "%", target "%". Dibatalkan.',
        v_id, COALESCE(v_produk.sku, ''), v_sku;
    END IF;
    IF v_produk.id_produk_master IS NOT NULL THEN
      RAISE EXCEPTION 'Produk id % adalah produk paket. Dibatalkan.', v_id;
    END IF;

    IF (
      SELECT count(*)
      FROM public.produk
      WHERE upper(btrim(nama_produk)) = upper(btrim(v_nama))
    ) <> 1 THEN
      RAISE EXCEPTION 'Ada lebih dari satu produk dengan nama "%". Dibatalkan.', v_nama;
    END IF;

    v_delta := v_target - COALESCE(v_produk.stok, 0);
    IF v_delta < 0 THEN
      RAISE EXCEPTION 'Stok display % sudah % (melebihi target %). Dibatalkan.',
        v_nama, COALESCE(v_produk.stok, 0), v_target;
    END IF;
    IF v_delta > COALESCE(v_produk.stok_gudang, 0) THEN
      RAISE EXCEPTION 'Stok gudang % tidak cukup: tersedia %, butuh %. Dibatalkan.',
        v_nama, COALESCE(v_produk.stok_gudang, 0), v_delta;
    END IF;

    v_sebelum := v_sebelum || jsonb_build_object(
      v_id::text,
      jsonb_build_object(
        'stok', COALESCE(v_produk.stok, 0),
        'stok_gudang', COALESCE(v_produk.stok_gudang, 0),
        'harga_pokok_avco', COALESCE(v_produk.harga_pokok_avco, 0),
        'nilai_persediaan', COALESCE(v_produk.nilai_persediaan, 0)
      )
    );

    IF v_produk.hitung_stok IS NOT TRUE THEN
      UPDATE public.produk
         SET hitung_stok = true,
             updated_at  = now()
       WHERE id = v_id
         AND nama_produk = v_nama
         AND sku = v_sku;
      GET DIAGNOSTICS v_rowcount = ROW_COUNT;
      IF v_rowcount <> 1 THEN
        RAISE EXCEPTION 'Gagal menyalakan lacak stok untuk % (baris terupdate %). Dibatalkan.',
          v_nama, v_rowcount;
      END IF;
    END IF;

    IF v_delta > 0 THEN
      v_items := v_items || jsonb_build_array(
        jsonb_build_object(
          'id_produk', v_id,
          'qty_input', v_delta,
          'satuan_input', COALESCE(
            (SELECT s.nama FROM public.satuan s WHERE s.id = v_produk.id_satuan),
            'Pcs'
          ),
          'conversion_ratio', 1,
          'keterangan', 'Stok display ' || v_target
        )
      );
    END IF;
  END LOOP;

  -- 3. Pindahkan stok gudang -> display lewat RPC resmi (tercatat sebagai DO).
  IF jsonb_array_length(v_items) > 0 THEN
    v_res := public.process_perpindahan_barang(
      v_tgl,
      'GUDANG_KE_DISPLAY',
      v_id_pelaksana,
      v_id_admin,
      'Aktivasi lacak stok + penetapan stok display sesuai permintaan client',
      v_items
    );

    IF v_res IS NULL OR COALESCE(v_res->>'error', '') <> '' THEN
      RAISE EXCEPTION 'Gagal mencatat perpindahan: %',
        COALESCE(v_res->>'error', 'hasil RPC kosong');
    END IF;

    RAISE NOTICE 'Dokumen perpindahan dibuat: %', v_res->>'nomor_do';
  END IF;

  -- 4. Verifikasi akhir.
  FOR v_item IN SELECT * FROM jsonb_array_elements(v_targets)
  LOOP
    v_id     := (v_item->>'id')::int;
    v_nama   := v_item->>'nama';
    v_target := (v_item->>'target')::numeric;

    SELECT * INTO v_produk FROM public.produk WHERE id = v_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Verifikasi gagal: produk id % hilang.', v_id;
    END IF;
    IF v_produk.hitung_stok IS NOT TRUE THEN
      RAISE EXCEPTION 'Verifikasi gagal: lacak stok % masih nonaktif.', v_nama;
    END IF;
    IF COALESCE(v_produk.stok, 0) <> v_target THEN
      RAISE EXCEPTION 'Verifikasi gagal: stok display % = %, seharusnya %.',
        v_nama, COALESCE(v_produk.stok, 0), v_target;
    END IF;
    IF COALESCE(v_produk.stok, 0) + COALESCE(v_produk.stok_gudang, 0)
       <> (v_sebelum -> (v_id::text) ->> 'stok')::numeric
          + (v_sebelum -> (v_id::text) ->> 'stok_gudang')::numeric THEN
      RAISE EXCEPTION 'Verifikasi gagal: total stok % berubah.', v_nama;
    END IF;
    IF COALESCE(v_produk.harga_pokok_avco, 0)
       <> (v_sebelum -> (v_id::text) ->> 'harga_pokok_avco')::numeric THEN
      RAISE EXCEPTION 'Verifikasi gagal: AVCO % berubah.', v_nama;
    END IF;
    IF COALESCE(v_produk.nilai_persediaan, 0)
       <> (v_sebelum -> (v_id::text) ->> 'nilai_persediaan')::numeric THEN
      RAISE EXCEPTION 'Verifikasi gagal: nilai persediaan % berubah.', v_nama;
    END IF;

    RAISE NOTICE 'OK: % | hitung_stok=% | display=% | gudang=%',
      v_nama, v_produk.hitung_stok,
      COALESCE(v_produk.stok, 0), COALESCE(v_produk.stok_gudang, 0);
  END LOOP;
END $$;

-- 5. Tampilkan hasil akhir.
SELECT
  id,
  nama_produk,
  sku,
  hitung_stok,
  stok AS stok_display,
  stok_gudang,
  harga_pokok_avco,
  nilai_persediaan
FROM public.produk
WHERE id IN (4255, 4256, 4257)
ORDER BY id;

-- 6. Tampilkan dokumen perpindahan terakhir untuk ketiga produk.
SELECT
  pb.nomor_do,
  pb.tgl_perpindahan,
  pb.arah,
  pb.status,
  p.nama_produk,
  d.qty_input,
  d.satuan_input,
  d.qty_base,
  d.stok_display_sebelum,
  d.stok_gudang_sebelum
FROM public.detail_perpindahan_barang d
JOIN public.perpindahan_barang pb ON pb.id = d.id_perpindahan
JOIN public.produk p ON p.id = d.id_produk
WHERE d.id_produk IN (4255, 4256, 4257)
ORDER BY pb.id DESC, d.id DESC;

COMMIT;
