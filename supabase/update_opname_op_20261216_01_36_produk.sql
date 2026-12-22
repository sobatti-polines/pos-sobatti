-- Update 36 baris fisik pada sesi stok opname OP-20261216-01.
-- Sesi: de93853b-d801-4933-9478-11e021f16cb8 (status harus DRAFT).
-- Hanya Ban Mati (2 display + 3 gudang) dan Ban Komplit (3 display + 1 gudang)
-- yang memakai kolom gudang. Sisanya full display.
-- Jalankan manual di Supabase SQL Editor.

-- 1) Update atomik 36 baris opname + hitung ulang total sesi.
-- Jika sesi bukan DRAFT, atau jumlah baris yang kena bukan 36,
-- seluruh perubahan dibatalkan.
DO $$
DECLARE
  v_sesi uuid := 'de93853b-d801-4933-9478-11e021f16cb8';
  v_status text;
  v_updated int := 0;
  v_total_item bigint;
  v_total_selisih numeric;
  v_total_nilai numeric;
BEGIN
  SELECT status INTO v_status
    FROM sesi_stok_opname
   WHERE id = v_sesi
   FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Sesi opname tidak ditemukan';
  END IF;

  IF v_status <> 'DRAFT' THEN
    RAISE EXCEPTION 'Sesi bukan DRAFT (status: %)', v_status;
  END IF;

  UPDATE stok_opname o
     SET stok_fisik        = v.fisik,
         stok_fisik_gudang = v.fisik_gudang,
         selisih           = v.fisik - COALESCE(o.stok_sistem, 0),
         selisih_gudang    = v.fisik_gudang - COALESCE(o.stok_sistem_gudang, 0)
    FROM (VALUES
      -- Cable ties Hioshi Mix Color (display)
      (990,  23, 0),
      (991,  22, 0),
      (992,  24, 0),
      (993,   7, 0),
      (994,   9, 0),
      -- Gembok oval Hioshi
      (204,  11, 0),  -- 30 panjang
      (1019, 11, 0),  -- 40 panjang
      (205,   4, 0),  -- 50 panjang
      (201,  12, 0),  -- 30 pendek
      (202,  11, 0),  -- 40 pendek
      (203,   9, 0),  -- 50 pendek
      -- Gembok jodoh Hioshi
      (212,   9, 0),  -- 30 panjang
      (214,   9, 0),  -- 40 panjang
      (216,   3, 0),  -- 50 panjang
      (218,   3, 0),  -- 60 panjang
      (211,  11, 0),  -- 30 pendek
      (213,  11, 0),  -- 40 pendek
      (215,   5, 0),  -- 50 pendek
      (217,   4, 0),  -- 60 pendek
      -- Pompa injak cab
      (2551,  5, 0),
      -- Ban
      (748,   2, 3),  -- mati: 2 display + 3 gudang
      (76,    3, 1),  -- komplit: 3 display + 1 gudang
      (46,    8, 0),  -- dalam
      (79,    4, 0),  -- luar
      -- Rel laci huben FE-37
      (3871, 19, 0),
      (3872, 19, 0),
      (3873, 15, 0),
      (2981, 18, 0),
      (3874, 18, 0),
      (3875, 19, 0),
      -- Rel laci roda huben RLH
      (3942, 24, 0),
      (3943, 24, 0),
      (3944, 24, 0),
      (3945, 24, 0),
      (3946, 25, 0),
      (3947, 25, 0)
    ) AS v(id_produk, fisik, fisik_gudang)
   WHERE o.id_sesi = v_sesi
     AND o.id_produk = v.id_produk;

  GET DIAGNOSTICS v_updated = ROW_COUNT;
  IF v_updated <> 36 THEN
    RAISE EXCEPTION 'Baris terupdate %, seharusnya 36. Semua perubahan dibatalkan.', v_updated;
  END IF;

  SELECT COUNT(*),
         COALESCE(SUM(selisih + COALESCE(selisih_gudang, 0)), 0),
         COALESCE(SUM((selisih + COALESCE(selisih_gudang, 0)) * COALESCE(harga_pokok_snap, 0)), 0)
    INTO v_total_item, v_total_selisih, v_total_nilai
    FROM stok_opname
   WHERE id_sesi = v_sesi;

  UPDATE sesi_stok_opname
     SET total_item    = v_total_item,
         total_selisih = v_total_selisih,
         total_nilai   = v_total_nilai
   WHERE id = v_sesi;

  RAISE NOTICE 'Berhasil update % baris. total_item=%, total_selisih=%, total_nilai=%',
    v_updated, v_total_item, v_total_selisih, v_total_nilai;
END $$;

-- 2) Cek hasil 36 baris.
SELECT
  o.id_produk,
  p.nama_produk,
  o.stok_sistem,
  o.stok_fisik,
  o.selisih,
  o.stok_sistem_gudang,
  o.stok_fisik_gudang,
  o.selisih_gudang
FROM stok_opname o
JOIN produk p ON p.id = o.id_produk
WHERE o.id_sesi = 'de93853b-d801-4933-9478-11e021f16cb8'
  AND o.id_produk IN (
    990,991,992,993,994,
    204,1019,205,201,202,203,
    212,214,216,218,211,213,215,217,
    2551,748,76,46,79,
    3871,3872,3873,2981,3874,3875,
    3942,3943,3944,3945,3946,3947
  )
ORDER BY p.nama_produk;

-- 3) Cek total sesi.
SELECT no_sesi, status, total_item, total_selisih, total_nilai
FROM sesi_stok_opname
WHERE id = 'de93853b-d801-4933-9478-11e021f16cb8';
