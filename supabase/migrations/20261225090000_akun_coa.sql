-- Tahap 2D (risiko kecil): Daftar Akun (COA) sebagai data referensi.
-- Hanya CREATE TABLE + INSERT data referensi. Tidak ada DROP/DELETE/ubah tipe.
-- Tidak ada posting jurnal otomatis. Buku Jurnal dihitung dari data operasional.

CREATE TABLE IF NOT EXISTS public.akun (
  kode text PRIMARY KEY,
  nama text NOT NULL,
  kelompok text NOT NULL CHECK (
    kelompok IN (
      'ASET_LANCAR', 'ASET_TETAP', 'KEWAJIBAN_LANCAR',
      'KEWAJIBAN_JANGKA_PANJANG', 'EKUITAS', 'PENDAPATAN', 'HPP', 'BEBAN', 'LAINNYA'
    )
  ),
  saldo_normal text NOT NULL CHECK (saldo_normal IN ('DEBIT', 'KREDIT')),
  urutan integer NOT NULL DEFAULT 0,
  keterangan text,
  aktif boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.akun ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'akun' AND policyname = 'auth_select'
  ) THEN
    CREATE POLICY "auth_select" ON public.akun
      FOR SELECT TO authenticated USING (true);
  END IF;
END $$;

GRANT SELECT ON TABLE public.akun TO authenticated;
GRANT ALL ON TABLE public.akun TO service_role;

INSERT INTO public.akun (kode, nama, kelompok, saldo_normal, urutan, keterangan) VALUES
  ('1001', 'Kas', 'ASET_LANCAR', 'DEBIT', 10, 'Kas kasir (laci) + kas admin (operasional)'),
  ('1002', 'Bank', 'ASET_LANCAR', 'DEBIT', 20, 'Penjualan non-tunai dan transaksi bank/QRIS'),
  ('1101', 'Piutang Usaha', 'ASET_LANCAR', 'DEBIT', 30, 'Fitur piutang sudah dihapus'),
  ('1102', 'Piutang Lain-Lain', 'ASET_LANCAR', 'DEBIT', 40, 'Dari Saldo Awal'),
  ('1103', 'Persediaan Barang Jadi', 'ASET_LANCAR', 'DEBIT', 50, 'Dinilai dengan AVCO'),
  ('1104', 'Pajak Dibayar Dimuka', 'ASET_LANCAR', 'DEBIT', 60, 'Dari Saldo Awal'),
  ('1105', 'Biaya Dibayar Dimuka', 'ASET_LANCAR', 'DEBIT', 70, 'Dari Saldo Awal'),
  ('1201', 'Tanah', 'ASET_TETAP', 'DEBIT', 110, 'Dari Aset Tetap / Saldo Awal'),
  ('1202', 'Bangunan', 'ASET_TETAP', 'DEBIT', 120, 'Dari Aset Tetap / Saldo Awal'),
  ('1203', 'Perlengkapan Kantor', 'ASET_TETAP', 'DEBIT', 130, 'Dari Aset Tetap / Saldo Awal'),
  ('1204', 'Kendaraan', 'ASET_TETAP', 'DEBIT', 140, 'Dari Aset Tetap / Saldo Awal'),
  ('1205', 'Akumulasi Penyusutan', 'ASET_TETAP', 'KREDIT', 150, 'Angka manual dari Aset Tetap'),
  ('2001', 'Hutang Bank', 'KEWAJIBAN_LANCAR', 'KREDIT', 210, 'Dari data Kewajiban'),
  ('2002', 'Hutang Usaha', 'KEWAJIBAN_LANCAR', 'KREDIT', 220, 'Dari data Kewajiban'),
  ('2003', 'Hutang Pajak', 'KEWAJIBAN_LANCAR', 'KREDIT', 230, 'Akumulasi pajak penjualan + kewajiban pajak manual'),
  ('2004', 'Hutang Lain-Lain', 'KEWAJIBAN_LANCAR', 'KREDIT', 240, 'Dari data Kewajiban'),
  ('2101', 'Hutang Jangka Panjang', 'KEWAJIBAN_JANGKA_PANJANG', 'KREDIT', 250, 'Dari data Kewajiban'),
  ('3001', 'Modal', 'EKUITAS', 'KREDIT', 310, 'Modal awal + top-up owner'),
  ('3002', 'Saldo Laba Ditahan', 'EKUITAS', 'KREDIT', 320, 'Laba sebelum tahun buku berjalan'),
  ('3003', 'Laba Tahun Ini s/d Bulan Lalu', 'EKUITAS', 'KREDIT', 330, '1 Januari s/d akhir bulan lalu'),
  ('3004', 'Laba Bulan Berjalan', 'EKUITAS', 'KREDIT', 340, 'Awal bulan s/d tanggal laporan'),
  ('4001', 'Penjualan', 'PENDAPATAN', 'KREDIT', 410, 'Penjualan kotor (subtotal)'),
  ('4002', 'Retur Penjualan', 'PENDAPATAN', 'DEBIT', 420, 'Pengurang penjualan'),
  ('4003', 'Diskon Penjualan', 'PENDAPATAN', 'DEBIT', 430, 'Pengurang penjualan'),
  ('4101', 'Pendapatan di Luar Usaha', 'PENDAPATAN', 'KREDIT', 440, 'Pendapatan lain'),
  ('5001', 'Harga Pokok Penjualan', 'HPP', 'DEBIT', 510, 'HPP AVCO - HPP retur'),
  ('6001', 'Beban Operasional', 'BEBAN', 'DEBIT', 610, 'Pengeluaran operasional AKTIF'),
  ('9001', 'Selisih Pembulatan', 'LAINNYA', 'DEBIT', 910, 'Selisih uang diterima vs nilai transaksi'),
  ('9002', 'Pembelian Belum Tercatat', 'LAINNYA', 'KREDIT', 920, 'Barang masuk yang pembayarannya belum tercatat di kas atau hutang')
ON CONFLICT (kode) DO NOTHING;
