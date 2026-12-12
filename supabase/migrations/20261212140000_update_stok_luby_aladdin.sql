-- 20261212140000_update_stok_luby_aladdin.sql
-- Set stok (display/rak) LAMPU LUBY NEW ALADDIN sesuai hitung fisik.
-- Dicocokkan lewat SKU agar tidak salah produk.

UPDATE produk p
SET stok = v.stok_baru,
    updated_at = now()
FROM (VALUES
  ('MLULAM01', 36),  -- LAMPU LUBY NEW ALADDIN 6W 6500K
  ('MLULAM02', 49),  -- LAMPU LUBY NEW ALADDIN 8W 6500K
  ('MLULAM03', 43),  -- LAMPU LUBY NEW ALADDIN 10W 6500K
  ('MLULAM04', 55),  -- LAMPU LUBY NEW ALADDIN 12W
  ('MLULAM05', 26),  -- LAMPU LUBY NEW ALADDIN 16W
  ('MLULAM06', 7)    -- LAMPU LUBY NEW ALADDIN 28W
) AS v(sku, stok_baru)
WHERE p.sku = v.sku;

-- Cek hasil
SELECT sku, nama_produk, stok, stok_gudang
FROM produk
WHERE sku IN ('MLULAM01','MLULAM02','MLULAM03',
              'MLULAM04','MLULAM05','MLULAM06')
ORDER BY nama_produk;
