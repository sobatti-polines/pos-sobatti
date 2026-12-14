-- Update stok alat rumah tangga - 71 item (satu file, gabungan)
-- Sumber angka: hitungan fisik dari client, dicocokkan lewat SKU.
-- Semua angka client = stok display/rak. `stok_gudang` di-set 0 untuk item ini.
-- Jalankan di Supabase SQL Editor, lalu jalankan bagian CEK di bawah.

BEGIN;

UPDATE produk AS p
SET stok = v.stok,
    stok_gudang = 0,
    updated_at = now()
FROM (VALUES
  ('SRGP16CM', 3),   -- SARINGAN PLASTIK 16CM
  ('SRGP12CM', 3),   -- SARINGAN PLASTIK 12CM
  ('SRGP10CM', 3),   -- SARINGAN PLASTIK 10CM
  ('SRGP8CM', 3),    -- SARINGAN PLASTIK 8CM
  ('SRGP6CM', 2),    -- SARINGAN PLASTIK 6CM
  ('MNORAK01', 3),   -- RAK SIKAT GIGI BESAR
  ('MNORAK02', 2),   -- RAK SIKAT GIGI MEDIUM
  ('MNOGAY01', 12),  -- GAYUNG HYPER
  ('RAKDPSB', 5),    -- RAK WASTAFEL PLASTIK SERBAGUNA
  ('MNORAK03', 3),   -- RAK CUCI PIRING
  ('SAPUCLA', 6),    -- SAPU IJUK CLEAN ART
  ('SPIJVIC', 2),    -- SAPU IJUK VICTORY
  ('SPIJ2MC', 4),    -- SAPU IJUK 2 MACAN
  ('SAPKASUR', 3),   -- KEBASAN SAPU KASUR
  ('KMCG2MCN', 3),   -- KEMOCENG 2 MACAN
  ('MNOSIK14', 3),   -- SIKAT GAGANG PREM
  ('MNOSIK15', 13),  -- SIKAT GAGANG HYPER
  ('SKDPGHY', 11),   -- SIKAT DAPUR GAGANG HYPER
  ('MNOWIP01', 11),  -- WIPER GAGANG TANGGUNG HYPER
  ('MNOSIK16', 1),   -- SIKAT DORONG + WIPER HYPER
  ('MNOSIK17', 11),  -- SIKAT DORONG TANGGUNG HYPER
  ('LAPMCFBR', 6),   -- LAP MICRO FIBER
  ('MNOPEN03', 8),   -- PENGKI ZELIG PREM
  ('SSMZHYPR', 28),  -- SISIR MEGUMI ZELIG HYPER PRINT
  ('SSMZHYPL', 36),  -- SISIR MEGUMI ZELIG HYPER POLOS
  ('MNOPEN05', 13),  -- PENGKI + SAPU MINI PREM
  ('MNOPEN06', 4),   -- PENGKI + SAPU MINI HYPER
  ('JPRMSGPD', 32),  -- JEPIT RAMBUT SANGJA PENDEK
  ('JPRMZIZH', 30),  -- JEPIT RAMBUT ZIZI HYPER
  ('JPRMSGP', 42),   -- JEPIT RAMBUT SANGJA PANJANG
  ('BOXBKLAG', 11),  -- TEMPAT BEKAL WARNA AGOGO
  ('TEKOP21L', 2),   -- TEKO AIR PLASTIK 2,1 LT LION STAR
  ('TEKOP15L', 2),   -- TEKO AIR PLASTIK 1,5 LT LION STAR
  ('GLTMCP23', 12),  -- GELAS TUMBLER ZELIG CP 23
  ('GLCP15HY', 12),  -- GELAS GG ZELIG CP 15 HYPER
  ('KESETSRB', 3),   -- KESET SERABUT
  ('KESETMPR', 2),   -- KESET MIKA PRINT
  ('KESHANMO', 4),   -- KESET HANDUK MOTIF
  ('KESKAPER', 4),   -- KESET KAIN PERCA
  ('KESETCND', 0),   -- KESET CENDOL
  ('KERSBGKC', 1),   -- KERANJANG SERBAGUNA KECIL
  ('KERSBGNM', 3),   -- KERANJANG SERBAGUNA NAMPAN
  ('CKRALVIO', 3),   -- CANGKIR ALUMINIUM VIOLIN 11 CM
  ('GELPLLU', 3),    -- GELAS PLASTIK LUCKY
  ('KERSBGBS', 4),   -- KERANJANG SERBAGUNA BESAR
  ('BOTMIPL1', 2),   -- BOTOL MINUM PLASTIK 1 L
  ('BOTMIP8', 3),    -- BOTOL MINUM PLASTIK 800 ML
  ('FOLHG30', 2),    -- FOLDING HANGER 30 STICK LION STAR
  ('FOLHG24', 2),    -- FOLDING HANGER 24 STICK LION STAR
  ('FOLHG20', 2),    -- FOLDING HANGER 20 STICK LION STAR
  ('MNOHAN01', 36),  -- HANGER WARNA ZELIG
  ('SKWCBH2S', 10),  -- SIKAT WC BULAT 2 SISI HYPER
  ('KJGRTPRT', 2),   -- KERANJANG ROTANO PREM + TUTUP
  ('MNOKUR04', 35),  -- KURSI SENDER LOVE POLOS HYPER
  ('TSIN20LH', 5),   -- TONG SAMPAH INJAK 20L HYPER
  ('TSPI20PR', 7),   -- TONG SAMPAH INJAK 20L PREM
  ('TSPI40PR', 2),   -- TONG SAMPAH INJAK 40L PREM
  ('MNORAK04', 3),   -- RAK SEPATU PREM 3 SUSUN
  ('MNORAK05', 3),   -- RAK SEPATU PREM 4 SUSUN
  ('MNOKER11', 2),   -- KERANJANG SAMPAH 121 TR05 HYPER
  ('MNOKER10', 2),   -- KERANJANG SAMPAH 121 TR05 PREM
  ('MNOKER12', 3),   -- KERANJANG SAMPAH TR06 HYPER
  ('MNOKER13', 3),   -- KERANJANG SAMPAH TR06 PREM
  ('KRJGFELH', 6),   -- KERANJANG FELICIA HYPER
  ('BTSCZ201', 12),  -- no 11  BOTOL SABUN CAIR ZELIG BP201 (client: "Tempat sabun hyper zeliq")
  ('KESETBL', 2),    -- no 40  KESET BULU (client: "Keset motif bulu halus")
  ('TPLZEL5L', 12),  -- no 57  TOPLES ZELIG 5L (client: "Toples kecil")
  ('TPLZEL11', 12),  -- no 58  TOPLES ZELIG 11L (client: "Toples tanggung")
  ('TPLZEL16', 12),  -- no 59  TOPLES ZELIG 16L (client: "Toples besar")
  ('MNOLEM06', 1),   -- no 66  LEMARI SUSUN 3 PREM (client: "Lemari sachi zeliq susun 3")
  ('MNOTEM02', 2)    -- no 78  TEMPAT SAMPAH 10L PREM CHOCO (client: "Tong sampah chocho")
) AS v(sku, stok)
WHERE p.sku = v.sku;

COMMIT;

-- ============================================================
-- CEK: harus keluar 71 baris, dan angka `stok` = angka di atas,
--      `stok_gudang` harus 0 semua.
-- ============================================================
SELECT p.sku, p.nama_produk, p.stok, p.stok_gudang, p.hitung_stok
FROM produk p
WHERE p.sku IN (
  'SRGP16CM', 'SRGP12CM', 'SRGP10CM', 'SRGP8CM', 'SRGP6CM',
  'MNORAK01', 'MNORAK02', 'MNOGAY01', 'RAKDPSB', 'MNORAK03',
  'SAPUCLA', 'SPIJVIC', 'SPIJ2MC', 'SAPKASUR', 'KMCG2MCN',
  'MNOSIK14', 'MNOSIK15', 'SKDPGHY', 'MNOWIP01', 'MNOSIK16',
  'MNOSIK17', 'LAPMCFBR', 'MNOPEN03', 'SSMZHYPR', 'SSMZHYPL',
  'MNOPEN05', 'MNOPEN06', 'JPRMSGPD', 'JPRMZIZH', 'JPRMSGP',
  'BOXBKLAG', 'TEKOP21L', 'TEKOP15L', 'GLTMCP23', 'GLCP15HY',
  'KESETSRB', 'KESETMPR', 'KESHANMO', 'KESKAPER', 'KESETCND',
  'KERSBGKC', 'KERSBGNM', 'CKRALVIO', 'GELPLLU', 'KERSBGBS',
  'BOTMIPL1', 'BOTMIP8', 'FOLHG30', 'FOLHG24', 'FOLHG20',
  'MNOHAN01', 'SKWCBH2S', 'KJGRTPRT', 'MNOKUR04', 'TSIN20LH',
  'TSPI20PR', 'TSPI40PR', 'MNORAK04', 'MNORAK05', 'MNOKER11',
  'MNOKER10', 'MNOKER12', 'MNOKER13', 'KRJGFELH', 'BTSCZ201',
  'KESETBL', 'TPLZEL5L', 'TPLZEL11', 'TPLZEL16', 'MNOLEM06',
  'MNOTEM02'
)
ORDER BY p.sku;

-- ============================================================
-- CATATAN
-- 1) Angka client semuanya stok display. `stok_gudang` di-set 0 untuk 71 item
--    ini, termasuk 13 item yang tadinya punya isi gudang:
--    MNOSIK15, LAPMCFBR, MNOPEN03, MNOPEN05, BOXBKLAG, KESETSRB, KESETMPR,
--    CKRALVIO, GELPLLU, FOLHG30, FOLHG24, FOLHG20, KJGRTPRT.
--    KESETBL juga: gudang 2 -> 0, display jadi 2.
-- 2) Nama di daftar client beda dengan nama di database, tapi sudah dikonfirmasi
--    client bahwa barangnya sama:
--      no 11 "Tempat sabun hyper zeliq"   -> BTSCZ201 BOTOL SABUN CAIR ZELIG BP201
--      no 40 "Keset motif bulu halus"     -> KESETBL KESET BULU
--      no 57/58/59 "Toples kecil/tanggung/besar" -> TPLZEL5L / TPLZEL11 / TPLZEL16
--      no 66 "Lemari sachi zeliq susun 3" -> MNOLEM06 LEMARI SUSUN 3 PREM
--      no 78 "Tong sampah chocho"         -> MNOTEM02 TEMPAT SAMPAH 10L PREM CHOCO
-- 3) 5 item punya hitung_stok = false, jadi stoknya tidak berkurang saat
--    transaksi POS: SAPKASUR, KERSBGKC, KERSBGNM, KERSBGBS, MNOKUR04.
-- 4) Belum dipakai: no 65 (Lemari susun 2 = 3; bisa MNOLEM03 HYPER atau
--    MNOLEM05 PREM), no 67 (Lemari susun 4 = 3; bisa MNOLEM04 HYPER atau
--    MNOLEM07 PREM), dan no 68-72 (Keranjang sampah TR01-TR04, tidak ada di DB).
-- ============================================================
