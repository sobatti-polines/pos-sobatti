-- Kategori beban standar untuk laporan laba rugi.
-- Aman dijalankan ulang: hanya menambah kolom aktif (jika belum ada) dan INSERT
-- kategori standar dengan ON CONFLICT DO NOTHING. Data lama tidak dihapus/diubah.

ALTER TABLE public.kategori_beban
  ADD COLUMN IF NOT EXISTS aktif boolean NOT NULL DEFAULT true;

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
