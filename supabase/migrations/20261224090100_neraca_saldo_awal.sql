-- Tahap 2C Neraca: Saldo Awal, Aset Tetap, Kewajiban.
-- Hanya menambah tabel/kolom. Tidak ada DROP, DELETE, atau ubah tipe data.

-- B5 / C11: tanggal modal awal.
ALTER TABLE public.pengaturan_keuangan
  ADD COLUMN IF NOT EXISTS tanggal_modal_awal date;

-- C2: saldo awal akun manual (akun yang tidak lahir dari transaksi).
CREATE TABLE IF NOT EXISTS public.saldo_awal_akun (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tanggal date NOT NULL DEFAULT ((timezone('Asia/Jakarta', now()))::date),
  kode_akun text NOT NULL,
  nama_akun text,
  kelompok text NOT NULL CHECK (
    kelompok IN ('ASET_LANCAR', 'ASET_TETAP', 'KEWAJIBAN_LANCAR', 'KEWAJIBAN_JANGKA_PANJANG', 'EKUITAS')
  ),
  saldo numeric(15,2) NOT NULL DEFAULT 0,
  catatan text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT saldo_awal_akun_kode_akun_key UNIQUE (kode_akun)
);

-- C3: aset tetap (penyusutan masih manual).
CREATE TABLE IF NOT EXISTS public.aset_tetap (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  nama_aset text NOT NULL,
  kategori text NOT NULL CHECK (kategori IN ('TANAH', 'BANGUNAN', 'PERLENGKAPAN', 'KENDARAAN')),
  tanggal_perolehan date,
  nilai_perolehan numeric(15,2) NOT NULL DEFAULT 0,
  umur_ekonomis_tahun integer,
  nilai_residu numeric(15,2) NOT NULL DEFAULT 0,
  akumulasi_penyusutan numeric(15,2) NOT NULL DEFAULT 0,
  catatan text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- C4: kewajiban / hutang (saldo per tanggal, belum ada modul cicilan).
CREATE TABLE IF NOT EXISTS public.kewajiban (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  nama text NOT NULL,
  jenis text NOT NULL CHECK (jenis IN ('BANK', 'USAHA', 'PAJAK', 'LAINNYA')),
  kelompok text NOT NULL CHECK (kelompok IN ('LANCAR', 'JANGKA_PANJANG')),
  tanggal date,
  saldo numeric(15,2) NOT NULL DEFAULT 0,
  jatuh_tempo date,
  catatan text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- RLS mengikuti pola tabel lain: akses hanya untuk authenticated;
-- pembatasan role dilakukan di Server Actions.
ALTER TABLE public.saldo_awal_akun ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.aset_tetap ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.kewajiban ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'saldo_awal_akun' AND policyname = 'auth_all'
  ) THEN
    CREATE POLICY "auth_all" ON public.saldo_awal_akun
      FOR ALL TO authenticated USING (true) WITH CHECK (true);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'aset_tetap' AND policyname = 'auth_all'
  ) THEN
    CREATE POLICY "auth_all" ON public.aset_tetap
      FOR ALL TO authenticated USING (true) WITH CHECK (true);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'kewajiban' AND policyname = 'auth_all'
  ) THEN
    CREATE POLICY "auth_all" ON public.kewajiban
      FOR ALL TO authenticated USING (true) WITH CHECK (true);
  END IF;
END $$;

GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.saldo_awal_akun TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.aset_tetap TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.kewajiban TO authenticated;

GRANT ALL ON TABLE public.saldo_awal_akun TO service_role;
GRANT ALL ON TABLE public.aset_tetap TO service_role;
GRANT ALL ON TABLE public.kewajiban TO service_role;
