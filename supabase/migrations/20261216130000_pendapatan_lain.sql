-- Tahap 4C: pendapatan di luar usaha
-- Idempotent: aman dijalankan ulang.

CREATE TABLE IF NOT EXISTS public.pendapatan_lain (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tanggal date NOT NULL DEFAULT ((now() AT TIME ZONE 'Asia/Jakarta')::date),
  nama_pendapatan text NOT NULL,
  jumlah numeric(15,2) NOT NULL CHECK (jumlah > 0),
  metode_bayar text NOT NULL DEFAULT 'Tunai'
    CHECK (metode_bayar IN ('Tunai', 'Transfer', 'QRIS')),
  keterangan text,
  id_pengguna integer NOT NULL REFERENCES public.pengguna(id),
  status text NOT NULL DEFAULT 'AKTIF'
    CHECK (status IN ('AKTIF', 'DIBATALKAN')),
  created_at timestamptz NOT NULL DEFAULT now(),
  voided_at timestamptz,
  voided_by integer REFERENCES public.pengguna(id),
  alasan_void text
);

CREATE INDEX IF NOT EXISTS idx_pendapatan_lain_tanggal
  ON public.pendapatan_lain(tanggal DESC);
CREATE INDEX IF NOT EXISTS idx_pendapatan_lain_status
  ON public.pendapatan_lain(status);

ALTER TABLE public.pendapatan_lain ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "authenticated users can select pendapatan_lain" ON public.pendapatan_lain;
DROP POLICY IF EXISTS "authenticated users can insert pendapatan_lain" ON public.pendapatan_lain;
DROP POLICY IF EXISTS "authenticated users can update pendapatan_lain" ON public.pendapatan_lain;
DROP POLICY IF EXISTS "authenticated users can delete pendapatan_lain" ON public.pendapatan_lain;
CREATE POLICY "authenticated users can select pendapatan_lain"
  ON public.pendapatan_lain FOR SELECT TO authenticated USING (true);
CREATE POLICY "authenticated users can insert pendapatan_lain"
  ON public.pendapatan_lain FOR INSERT TO authenticated WITH CHECK (true);
CREATE POLICY "authenticated users can update pendapatan_lain"
  ON public.pendapatan_lain FOR UPDATE TO authenticated USING (true);
CREATE POLICY "authenticated users can delete pendapatan_lain"
  ON public.pendapatan_lain FOR DELETE TO authenticated USING (true);

GRANT SELECT, INSERT, UPDATE, DELETE ON public.pendapatan_lain TO authenticated;
GRANT ALL ON public.pendapatan_lain TO service_role;
