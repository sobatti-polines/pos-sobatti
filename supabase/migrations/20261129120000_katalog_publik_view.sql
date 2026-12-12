-- View katalog publik untuk landing page (putra-logam-kencana / plk-landing).
--
-- Kenapa view, bukan policy anon langsung di tabel `produk`?
-- `produk` menyimpan harga_modal, harga_pokok_avco, dan nilai_persediaan.
-- Policy `SELECT` untuk anon akan mengekspos kolom biaya itu ke publik.
-- View ini hanya mengambil kolom yang aman ditampilkan di website
-- (nama, SKU, kategori/merk/satuan, harga jual, stok) lalu di-grant ke anon.
--
-- Catatan keamanan: view sengaja tidak memakai `security_invoker`, sehingga
-- dijalankan dengan hak owner (postgres) dan melewati RLS tabel dasar.
-- Itulah yang membuat anon bisa membaca view ini tanpa membuka tabel `produk`.
-- Jangan tambahkan kolom biaya ke daftar SELECT di bawah.
--
-- Rollback: DROP VIEW IF EXISTS public.v_katalog_publik;

CREATE OR REPLACE VIEW public."v_katalog_publik" AS
SELECT
  p.id,
  p.nama_produk,
  p.sku,
  p.barcode,
  k.nama AS kategori,
  m.nama AS merk,
  s.nama AS satuan,
  p.jual_satuan,
  p.conversion_ratio,
  p.qty_per_unit,
  p.harga_jual_satuan,
  p.harga_jual_grosir,
  p.harga_jual_promo,
  p.harga_jual_besar_satuan,
  p.harga_jual_besar_grosir,
  p.harga_jual_besar_promo,
  p.diskon,
  p.stok,
  p.stok_gudang,
  (p.id_produk_master IS NOT NULL) AS is_paket,
  p.updated_at
FROM public.produk p
LEFT JOIN public.kategori k ON k.id = p.id_kategori
LEFT JOIN public.merk m ON m.id = p.id_merk
LEFT JOIN public.satuan s ON s.id = p.id_satuan;

ALTER VIEW public."v_katalog_publik" OWNER TO "postgres";

COMMENT ON VIEW public."v_katalog_publik" IS
  'Katalog publik read-only untuk landing page. Tidak memuat harga modal/AVCO.';

GRANT SELECT ON public."v_katalog_publik" TO "anon";
GRANT SELECT ON public."v_katalog_publik" TO "authenticated";
