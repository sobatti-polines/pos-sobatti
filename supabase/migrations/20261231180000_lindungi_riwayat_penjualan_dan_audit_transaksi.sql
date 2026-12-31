-- Melindungi riwayat penjualan dari penghapusan paksa produk.
-- Sebelumnya forceDeleteProduct/deleteProducts menghapus detail_transaksi_keluar,
-- sehingga header transaksi berhasil tetap ada tetapi rincian barangnya hilang.
-- Migration ini:
--   1. Menolak DELETE detail transaksi untuk transaksi berstatus 'berhasil'.
--   2. Menolak DELETE header transaksi berstatus 'berhasil'.
--   3. Menyediakan view audit transaksi tidak lengkap yang sudah terlanjur rusak.

CREATE OR REPLACE FUNCTION public.cegah_hapus_detail_transaksi_berhasil()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_status text;
BEGIN
  SELECT status INTO v_status
  FROM transaksi_keluar
  WHERE id = OLD.id_transaksi;

  IF v_status = 'berhasil' THEN
    RAISE EXCEPTION 'Detail transaksi penjualan berhasil tidak dapat dihapus. Riwayat penjualan harus dipertahankan.';
  END IF;

  RETURN OLD;
END;
$$;

DROP TRIGGER IF EXISTS trg_lindungi_detail_transaksi_berhasil ON public.detail_transaksi_keluar;
CREATE TRIGGER trg_lindungi_detail_transaksi_berhasil
BEFORE DELETE ON public.detail_transaksi_keluar
FOR EACH ROW
EXECUTE FUNCTION public.cegah_hapus_detail_transaksi_berhasil();

CREATE OR REPLACE FUNCTION public.cegah_hapus_transaksi_berhasil()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF OLD.status = 'berhasil' THEN
    RAISE EXCEPTION 'Transaksi penjualan berhasil tidak dapat dihapus. Gunakan void transaksi bila perlu.';
  END IF;

  RETURN OLD;
END;
$$;

DROP TRIGGER IF EXISTS trg_lindungi_transaksi_berhasil ON public.transaksi_keluar;
CREATE TRIGGER trg_lindungi_transaksi_berhasil
BEFORE DELETE ON public.transaksi_keluar
FOR EACH ROW
EXECUTE FUNCTION public.cegah_hapus_transaksi_berhasil();

CREATE OR REPLACE VIEW public.v_transaksi_tidak_lengkap AS
SELECT
  t.id AS id_transaksi,
  t.no_transaksi,
  t.tgl_transaksi,
  t.status,
  COALESCE(t.subtotal, 0) AS subtotal,
  COALESCE(d.total_detail, 0) AS total_detail,
  COALESCE(t.subtotal, 0) - COALESCE(d.total_detail, 0) AS selisih,
  COALESCE(d.jumlah_baris, 0) AS jumlah_baris_detail,
  CASE
    WHEN COALESCE(d.jumlah_baris, 0) = 0 THEN 'TANPA_DETAIL'
    ELSE 'DETAIL_TIDAK_LENGKAP'
  END AS jenis_masalah,
  CASE
    WHEN COALESCE(d.jumlah_baris, 0) = 0
      THEN 'Transaksi tidak memiliki rincian barang; kemungkinan semua produk dalam transaksi pernah dihapus paksa.'
    ELSE 'Sebagian rincian barang hilang; jumlah detail lebih kecil dari subtotal transaksi.'
  END AS keterangan
FROM public.transaksi_keluar t
LEFT JOIN (
  SELECT
    id_transaksi,
    COUNT(*) AS jumlah_baris,
    SUM(COALESCE(jumlah, 0)) AS total_detail
  FROM public.detail_transaksi_keluar
  GROUP BY id_transaksi
) d ON d.id_transaksi = t.id
WHERE d.id_transaksi IS NULL
   OR ABS(COALESCE(t.subtotal, 0) - COALESCE(d.total_detail, 0)) > 1;

COMMENT ON VIEW public.v_transaksi_tidak_lengkap IS
  'Audit transaksi berhasil yang detail barangnya hilang atau tidak lengkap. Data lama yang rusak tidak diubah otomatis.';
