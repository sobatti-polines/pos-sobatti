-- Index bantu deteksi item terjual dengan HPP kosong / Rp 0.
-- Partial index: hanya baris yang harga_pokok_satuan NULL atau 0.

CREATE INDEX IF NOT EXISTS idx_detail_transaksi_keluar_hpp_nol
  ON public.detail_transaksi_keluar (id_transaksi)
  WHERE harga_pokok_satuan IS NULL OR harga_pokok_satuan = 0;
