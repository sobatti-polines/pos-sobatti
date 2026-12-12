-- 20261212130000_update_stok_luby_classic_sumo.sql
-- Set stok (display/rak) LAMPU LUBY CLASSIC dan LAMPU LUBY SUMO sesuai hitung fisik.
-- Dicocokkan lewat SKU agar tidak salah produk.

-- ============ LUBY CLASSIC ============
UPDATE produk p
SET stok = v.stok_baru,
    updated_at = now()
FROM (VALUES
  ('MLULAM21', 38),  -- LAMPU LUBY CLASSIC 5W 6500K
  ('MLULAM22', 39),  -- LAMPU LUBY CLASSIC 7W 6500K
  ('MLULAM23', 44),  -- LAMPU LUBY CLASSIC 9W 6500K
  ('MLULAM24', 32),  -- LAMPU LUBY CLASSIC 12W 6500K
  ('MLULAM25', 39),  -- LAMPU LUBY CLASSIC 15W 6500K
  ('MLULAM26', 46),  -- LAMPU LUBY CLASSIC 18W 6500K
  ('MLULAM27', 12),  -- LAMPU LUBY CLASSIC 24W 6500K
  ('MLULAM28', 14),  -- LAMPU LUBY CLASSIC 30W 6500K
  ('MLULAM29', 4),   -- LAMPU LUBY CLASSIC 40W 6500K
  ('MLULAM30', 10)   -- LAMPU LUBY CLASSIC 50W 6500K
) AS v(sku, stok_baru)
WHERE p.sku = v.sku;

-- ============ LUBY SUMO ============
UPDATE produk p
SET stok = v.stok_baru,
    updated_at = now()
FROM (VALUES
  ('MLULAM07', 24),  -- LAMPU LUBY SUMO 12W
  ('MLULAM08', 48),  -- LAMPU LUBY SUMO 16W
  ('MLULAM09', 46),  -- LAMPU LUBY SUMO 22W
  ('MLULAM10', 25),  -- LAMPU LUBY SUMO 30W
  ('MLULAM11', 9),   -- LAMPU LUBY SUMO 40W
  ('MLULAM12', 18),  -- LAMPU LUBY SUMO 48W
  ('LLUBSM58', 16)   -- LAMPU LUBY SUMO 58W
) AS v(sku, stok_baru)
WHERE p.sku = v.sku;

-- Cek hasil
SELECT sku, nama_produk, stok, stok_gudang
FROM produk
WHERE sku IN ('MLULAM21','MLULAM22','MLULAM23','MLULAM24','MLULAM25',
              'MLULAM26','MLULAM27','MLULAM28','MLULAM29','MLULAM30',
              'MLULAM07','MLULAM08','MLULAM09','MLULAM10','MLULAM11',
              'MLULAM12','LLUBSM58')
ORDER BY nama_produk;
