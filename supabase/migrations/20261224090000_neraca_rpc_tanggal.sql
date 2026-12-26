-- Perbaikan batas tanggal RPC get_inventory_value_at_date.
-- Tanggal lampau memakai batas awal hari WIB (timestamptz), bukan +1 day UTC.
-- Tanggal hari ini / masa depan memakai snapshot kolom produk.
-- Signature tidak berubah supaya GRANT yang ada tetap menempel.

CREATE OR REPLACE FUNCTION public.get_inventory_value_at_date(p_date date)
RETURNS numeric
LANGUAGE plpgsql
STABLE
AS $$
DECLARE
  v_total numeric;
  v_hari_ini date := (timezone('Asia/Jakarta', now()))::date;
  v_batas timestamptz;
BEGIN
  IF p_date >= v_hari_ini THEN
    SELECT COALESCE(SUM(nilai_persediaan), 0) INTO v_total
    FROM public.produk;
    RETURN v_total;
  END IF;

  -- p_date + 1 hari pukul 00:00 WIB, dikonversi ke timestamptz.
  v_batas := ((p_date + 1)::timestamp) AT TIME ZONE 'Asia/Jakarta';

  SELECT COALESCE(SUM(nilai_persediaan_sesudah), 0) INTO v_total
  FROM (
    SELECT DISTINCT ON (id_produk) nilai_persediaan_sesudah
    FROM public.riwayat_avco
    WHERE tanggal < v_batas
    ORDER BY id_produk, tanggal DESC
  ) AS latest_values;

  RETURN v_total;
END;
$$;

GRANT ALL ON FUNCTION public.get_inventory_value_at_date(date) TO authenticated;
