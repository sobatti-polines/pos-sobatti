-- 20261212120000_update_stok_luby_capsule.sql
-- Set stok (display/rak) LAMPU LUBY CAPSULE sesuai hitung fisik.
-- Dicocokkan lewat SKU agar tidak salah produk.

UPDATE produk p
SET stok = v.stok_baru,
    updated_at = now()
FROM (VALUES
  ('MLULAM13', 44),  -- LUBY CAPSULE 5W
  ('MLULAM14', 41),  -- LUBY CAPSULE 10W
  ('MLULAM15', 44),  -- LUBY CAPSULE 14W
  ('MLULAM16', 36),  -- LUBY CAPSULE 18W
  ('MLULAM17', 39),  -- LUBY CAPSULE 28W
  ('MLULAM18', 24),  -- LUBY CAPSULE 38W
  ('MLULAM19', 22),  -- LUBY CAPSULE 45W
  ('MLULAM20', 18)   -- LUBY CAPSULE 50W
) AS v(sku, stok_baru)
WHERE p.sku = v.sku;

-- Cek hasil
SELECT sku, nama_produk, stok, stok_gudang
FROM produk
WHERE sku IN ('MLULAM13','MLULAM14','MLULAM15','MLULAM16',
              'MLULAM17','MLULAM18','MLULAM19','MLULAM20')
ORDER BY id;
