-- Indeks tambahan untuk laporan Kartu Stok (Tahap 1, additive, aman dijalankan ulang).
-- Laporan membaca satu produk per laporan dari tabel-tabel mutasi.
-- Belum dijalankan otomatis; jalankan manual bila performa query terasa lambat.

CREATE INDEX IF NOT EXISTS idx_detail_retur_penjualan_produk
  ON public.detail_retur_penjualan (id_produk);

CREATE INDEX IF NOT EXISTS idx_detail_retur_pembelian_produk
  ON public.detail_retur_pembelian (id_produk);

CREATE INDEX IF NOT EXISTS idx_stok_opname_produk_tgl
  ON public.stok_opname (id_produk, tgl_opname);
