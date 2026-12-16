-- =============================================================================
-- SQL MANUAL UNTUK SUPABASE CLOUD (SQL Editor)
-- Tanggal: 2026-12-16
-- Tujuan:
--   1. Menambah kolom kategori_beban.aktif untuk nonaktifkan kategori.
--   2. Menambah kategori beban standar (INSERT saja, data lama tidak disentuh).
--   3. Menambah partial index bantu deteksi HPP kosong.
-- Sifat: idempotent (aman dijalankan lebih dari sekali).
-- =============================================================================

-- 1. Kolom aktif pada kategori_beban
ALTER TABLE public.kategori_beban
  ADD COLUMN IF NOT EXISTS aktif boolean NOT NULL DEFAULT true;

-- 2. Kategori beban standar
INSERT INTO public.kategori_beban (nama, kelompok, aktif) VALUES
  ('Gaji & Tunjangan', 'Gaji & Tunjangan', true),
  ('Sewa', 'Sewa', true),
  ('Listrik & Air', 'Listrik & Air', true),
  ('Transport & Perjalanan', 'Transport & Perjalanan', true),
  ('ATK', 'ATK', true),
  ('Konsumsi', 'Konsumsi', true),
  ('Kebersihan', 'Kebersihan', true),
  ('Perawatan', 'Perawatan', true),
  ('Lain-lain', 'Lain-lain', true)
ON CONFLICT (nama) DO NOTHING;

-- 3. Index bantu deteksi HPP kosong / 0
CREATE INDEX IF NOT EXISTS idx_detail_transaksi_keluar_hpp_nol
  ON public.detail_transaksi_keluar (id_transaksi)
  WHERE harga_pokok_satuan IS NULL OR harga_pokok_satuan = 0;

-- Verifikasi:
-- SELECT id, nama, kelompok, aktif FROM public.kategori_beban ORDER BY kelompok, nama;
-- SELECT indexname FROM pg_indexes WHERE indexname = 'idx_detail_transaksi_keluar_hpp_nol';
