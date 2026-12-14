-- 20261212160000_perpindahan_barang.sql
-- Fitur DO (surat perintah pindah barang) antara gudang dan display.
--
-- Alur: pegawai menulis DO di kertas, admin mencatatnya di sistem.
-- Saat dicatat, stok langsung berpindah secara atomik lewat RPC.
-- Tidak ada status "menunggu" karena admin yang mencatat sekaligus menyetujui.
--
-- Catatan: perpindahan internal TIDAK mengubah AVCO, harga_pokok_avco,
-- maupun nilai_persediaan. Hanya kolom stok dan stok_gudang pada produk.

-- ============================================================================
-- 1. Tabel kepala dokumen
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.perpindahan_barang (
  id                bigserial PRIMARY KEY,
  nomor_do          text NOT NULL UNIQUE,
  tgl_perpindahan   date NOT NULL DEFAULT CURRENT_DATE,
  arah              text NOT NULL
                      CHECK (arah IN ('GUDANG_KE_DISPLAY', 'DISPLAY_KE_GUDANG')),
  id_pelaksana      integer NOT NULL REFERENCES public.pengguna(id),
  id_admin          integer NOT NULL REFERENCES public.pengguna(id),
  keterangan        text,
  status            text NOT NULL DEFAULT 'AKTIF'
                      CHECK (status IN ('AKTIF', 'DIVOID')),
  voided_at         timestamptz,
  voided_by         integer REFERENCES public.pengguna(id),
  alasan_void       text,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE  public.perpindahan_barang IS 'Kepala dokumen perpindahan barang gudang <-> display (DO)';
COMMENT ON COLUMN public.perpindahan_barang.nomor_do IS 'Nomor dokumen, contoh DO-20261212-001. Dibuat otomatis oleh process_perpindahan_barang';
COMMENT ON COLUMN public.perpindahan_barang.tgl_perpindahan IS 'Tanggal yang tertulis di kertas DO. Boleh tanggal lampau';
COMMENT ON COLUMN public.perpindahan_barang.arah IS 'GUDANG_KE_DISPLAY atau DISPLAY_KE_GUDANG';
COMMENT ON COLUMN public.perpindahan_barang.id_pelaksana IS 'Pegawai yang menulis DO dan membawa barang';
COMMENT ON COLUMN public.perpindahan_barang.id_admin IS 'Admin yang mencatat dokumen ke sistem (diambil dari sesi login)';
COMMENT ON COLUMN public.perpindahan_barang.status IS 'AKTIF atau DIVOID (logical delete, stok dikembalikan)';

-- ============================================================================
-- 2. Tabel detail dokumen
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.detail_perpindahan_barang (
  id                      bigserial PRIMARY KEY,
  id_perpindahan          bigint NOT NULL
                            REFERENCES public.perpindahan_barang(id) ON DELETE CASCADE,
  id_produk               integer NOT NULL REFERENCES public.produk(id),
  qty_input               numeric(15,3) NOT NULL CHECK (qty_input > 0),
  satuan_input            varchar(50) NOT NULL,
  conversion_ratio        numeric(15,3) NOT NULL DEFAULT 1 CHECK (conversion_ratio > 0),
  qty_base                numeric(15,3) NOT NULL CHECK (qty_base > 0),
  stok_gudang_sebelum     numeric(15,3),
  stok_display_sebelum    numeric(15,3),
  keterangan              text
);

COMMENT ON TABLE  public.detail_perpindahan_barang IS 'Baris barang di dalam satu DO perpindahan';
COMMENT ON COLUMN public.detail_perpindahan_barang.qty_input IS 'Jumlah seperti tertulis di kertas, dalam satuan_input';
COMMENT ON COLUMN public.detail_perpindahan_barang.conversion_ratio IS 'Isi 1 satuan_input dalam satuan kecil, disimpan apa adanya saat transaksi';
COMMENT ON COLUMN public.detail_perpindahan_barang.qty_base IS 'qty_input x conversion_ratio. Inilah jumlah yang mengubah stok';
COMMENT ON COLUMN public.detail_perpindahan_barang.stok_gudang_sebelum IS 'Sisa stok gudang sebelum perpindahan (untuk audit)';
COMMENT ON COLUMN public.detail_perpindahan_barang.stok_display_sebelum IS 'Sisa stok display sebelum perpindahan (untuk audit)';

-- ============================================================================
-- 3. Index
-- ============================================================================

CREATE INDEX IF NOT EXISTS idx_perpindahan_barang_tgl
  ON public.perpindahan_barang (tgl_perpindahan DESC);
CREATE INDEX IF NOT EXISTS idx_perpindahan_barang_status
  ON public.perpindahan_barang (status);
CREATE INDEX IF NOT EXISTS idx_perpindahan_barang_pelaksana
  ON public.perpindahan_barang (id_pelaksana);
CREATE INDEX IF NOT EXISTS idx_perpindahan_barang_admin
  ON public.perpindahan_barang (id_admin);
CREATE INDEX IF NOT EXISTS idx_detail_perpindahan_barang_induk
  ON public.detail_perpindahan_barang (id_perpindahan);
CREATE INDEX IF NOT EXISTS idx_detail_perpindahan_barang_produk
  ON public.detail_perpindahan_barang (id_produk);

-- ============================================================================
-- 4. RLS + grant (mengikuti pola tabel lain: policy longgar + RPC sebagai gerbang)
-- ============================================================================

ALTER TABLE public.perpindahan_barang        ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.detail_perpindahan_barang ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS auth_all ON public.perpindahan_barang;
CREATE POLICY auth_all ON public.perpindahan_barang
  FOR ALL TO anon, authenticated
  USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS auth_all ON public.detail_perpindahan_barang;
CREATE POLICY auth_all ON public.detail_perpindahan_barang
  FOR ALL TO anon, authenticated
  USING (true) WITH CHECK (true);

GRANT ALL ON TABLE public.perpindahan_barang        TO anon, authenticated, service_role;
GRANT ALL ON TABLE public.detail_perpindahan_barang TO anon, authenticated, service_role;
GRANT USAGE, SELECT ON SEQUENCE public.perpindahan_barang_id_seq        TO anon, authenticated, service_role;
GRANT USAGE, SELECT ON SEQUENCE public.detail_perpindahan_barang_id_seq TO anon, authenticated, service_role;

-- ============================================================================
-- 5. RPC: catat perpindahan (stok langsung berpindah)
-- ============================================================================

CREATE OR REPLACE FUNCTION process_perpindahan_barang(
  p_tgl           date,
  p_arah          text,
  p_id_pelaksana  integer,
  p_id_admin      integer,
  p_keterangan    text,
  p_items         jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
DECLARE
  v_id            bigint;
  v_nomor         text;
  v_seq           integer;
  v_prefix        text;
  v_item          jsonb;
  v_produk        RECORD;
  v_qty_input     numeric;
  v_ratio         numeric;
  v_qty_base      numeric;
  v_stok_gudang   numeric;
  v_stok_display  numeric;
  v_tgl           date;
BEGIN
  -- Lock yang sama untuk semua mutasi stok agar tidak balapan.
  PERFORM pg_advisory_xact_lock(987654326);

  IF p_arah NOT IN ('GUDANG_KE_DISPLAY', 'DISPLAY_KE_GUDANG') THEN
    RETURN jsonb_build_object('error', 'Arah perpindahan tidak valid');
  END IF;

  IF p_items IS NULL OR jsonb_typeof(p_items) <> 'array' OR jsonb_array_length(p_items) = 0 THEN
    RETURN jsonb_build_object('error', 'Minimal 1 barang harus diisi');
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pengguna WHERE id = p_id_pelaksana) THEN
    RETURN jsonb_build_object('error', 'Pegawai pelaksana tidak ditemukan');
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pengguna WHERE id = p_id_admin) THEN
    RETURN jsonb_build_object('error', 'Admin pencatat tidak ditemukan');
  END IF;

  IF EXISTS (
    SELECT 1 FROM jsonb_array_elements(p_items) e
    GROUP BY (e->>'id_produk')
    HAVING COUNT(*) > 1
  ) THEN
    RETURN jsonb_build_object('error', 'Ada barang yang sama lebih dari satu baris. Gabungkan jumlahnya.');
  END IF;

  v_tgl := COALESCE(p_tgl, CURRENT_DATE);

  -- Nomor DO: DO-YYYYMMDD-NNN, urut per tanggal dokumen.
  v_prefix := 'DO-' || to_char(v_tgl, 'YYYYMMDD') || '-';
  SELECT COALESCE(
           MAX((regexp_match(nomor_do, '^DO-[0-9]{8}-([0-9]+)$'))[1]::int),
           0
         ) + 1
    INTO v_seq
    FROM perpindahan_barang
   WHERE nomor_do LIKE v_prefix || '%';

  v_nomor := v_prefix || lpad(v_seq::text, 3, '0');

  INSERT INTO perpindahan_barang (
    nomor_do, tgl_perpindahan, arah, id_pelaksana, id_admin, keterangan
  ) VALUES (
    v_nomor, v_tgl, p_arah, p_id_pelaksana, p_id_admin, NULLIF(btrim(p_keterangan), '')
  )
  RETURNING id INTO v_id;

  FOR v_item IN SELECT * FROM jsonb_array_elements(p_items)
  LOOP
    SELECT * INTO v_produk
      FROM produk
     WHERE id = (v_item->>'id_produk')::int
     FOR UPDATE;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'Produk tidak ditemukan';
    END IF;

    IF v_produk.hitung_stok IS FALSE THEN
      RAISE EXCEPTION 'Produk % tidak memakai stok, tidak bisa dipindah', v_produk.nama_produk;
    END IF;

    v_qty_input := COALESCE((v_item->>'qty_input')::numeric, 0);
    v_ratio     := COALESCE((v_item->>'conversion_ratio')::numeric, 1);

    IF v_qty_input <= 0 THEN
      RAISE EXCEPTION 'Jumlah untuk % harus lebih dari 0', v_produk.nama_produk;
    END IF;

    IF v_ratio <= 0 THEN
      v_ratio := 1;
    END IF;

    v_qty_base     := v_qty_input * v_ratio;
    v_stok_gudang  := COALESCE(v_produk.stok_gudang, 0);
    v_stok_display := COALESCE(v_produk.stok, 0);

    IF p_arah = 'GUDANG_KE_DISPLAY' THEN
      IF v_stok_gudang < v_qty_base THEN
        RAISE EXCEPTION 'Stok gudang % tidak cukup. Tersedia %, diminta %',
          v_produk.nama_produk, v_stok_gudang, v_qty_base;
      END IF;

      UPDATE produk
         SET stok        = v_stok_display + v_qty_base,
             stok_gudang = v_stok_gudang - v_qty_base,
             updated_at  = now()
       WHERE id = v_produk.id;
    ELSE
      IF v_stok_display < v_qty_base THEN
        RAISE EXCEPTION 'Stok display % tidak cukup. Tersedia %, diminta %',
          v_produk.nama_produk, v_stok_display, v_qty_base;
      END IF;

      UPDATE produk
         SET stok        = v_stok_display - v_qty_base,
             stok_gudang = v_stok_gudang + v_qty_base,
             updated_at  = now()
       WHERE id = v_produk.id;
    END IF;

    INSERT INTO detail_perpindahan_barang (
      id_perpindahan, id_produk, qty_input, satuan_input,
      conversion_ratio, qty_base,
      stok_gudang_sebelum, stok_display_sebelum, keterangan
    ) VALUES (
      v_id,
      v_produk.id,
      v_qty_input,
      COALESCE(NULLIF(btrim(v_item->>'satuan_input'), ''), 'Pcs'),
      v_ratio,
      v_qty_base,
      v_stok_gudang,
      v_stok_display,
      NULLIF(btrim(v_item->>'keterangan'), '')
    );
  END LOOP;

  RETURN jsonb_build_object(
    'success',  true,
    'id',       v_id,
    'nomor_do', v_nomor
  );
EXCEPTION WHEN OTHERS THEN
  -- Semua perubahan di transaksi ini dibatalkan, termasuk header.
  RETURN jsonb_build_object('error', SQLERRM);
END;
$$;

GRANT EXECUTE ON FUNCTION process_perpindahan_barang(date, text, integer, integer, text, jsonb)
  TO authenticated, service_role;

-- ============================================================================
-- 6. RPC: batalkan perpindahan (stok dikembalikan)
-- ============================================================================

CREATE OR REPLACE FUNCTION void_perpindahan_barang(
  p_id_perpindahan bigint,
  p_id_admin       integer,
  p_alasan         text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
DECLARE
  v_head    RECORD;
  v_detail  RECORD;
  v_produk  RECORD;
  v_stok_gudang  numeric;
  v_stok_display numeric;
BEGIN
  PERFORM pg_advisory_xact_lock(987654326);

  IF p_alasan IS NULL OR btrim(p_alasan) = '' THEN
    RETURN jsonb_build_object('error', 'Alasan pembatalan wajib diisi');
  END IF;

  SELECT * INTO v_head
    FROM perpindahan_barang
   WHERE id = p_id_perpindahan
   FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('error', 'Dokumen perpindahan tidak ditemukan');
  END IF;

  IF v_head.status = 'DIVOID' THEN
    RETURN jsonb_build_object('error', 'Dokumen ini sudah dibatalkan');
  END IF;

  FOR v_detail IN
    SELECT * FROM detail_perpindahan_barang WHERE id_perpindahan = v_head.id
  LOOP
    SELECT * INTO v_produk FROM produk WHERE id = v_detail.id_produk FOR UPDATE;

    IF NOT FOUND THEN
      RETURN jsonb_build_object('error', 'Produk pada dokumen ini sudah dihapus');
    END IF;

    v_stok_gudang  := COALESCE(v_produk.stok_gudang, 0);
    v_stok_display := COALESCE(v_produk.stok, 0);

    IF v_head.arah = 'GUDANG_KE_DISPLAY' THEN
      IF v_stok_display < v_detail.qty_base THEN
        RETURN jsonb_build_object(
          'error',
          format('Tidak bisa dibatalkan: stok display %s tinggal %s, butuh %s',
                 v_produk.nama_produk, v_stok_display, v_detail.qty_base)
        );
      END IF;

      UPDATE produk
         SET stok        = v_stok_display - v_detail.qty_base,
             stok_gudang = v_stok_gudang + v_detail.qty_base,
             updated_at  = now()
       WHERE id = v_produk.id;
    ELSE
      IF v_stok_gudang < v_detail.qty_base THEN
        RETURN jsonb_build_object(
          'error',
          format('Tidak bisa dibatalkan: stok gudang %s tinggal %s, butuh %s',
                 v_produk.nama_produk, v_stok_gudang, v_detail.qty_base)
        );
      END IF;

      UPDATE produk
         SET stok        = v_stok_display + v_detail.qty_base,
             stok_gudang = v_stok_gudang - v_detail.qty_base,
             updated_at  = now()
       WHERE id = v_produk.id;
    END IF;
  END LOOP;

  UPDATE perpindahan_barang
     SET status      = 'DIVOID',
         voided_at   = now(),
         voided_by   = p_id_admin,
         alasan_void = btrim(p_alasan),
         updated_at  = now()
   WHERE id = v_head.id;

  RETURN jsonb_build_object('success', true, 'id', v_head.id);
EXCEPTION WHEN OTHERS THEN
  RETURN jsonb_build_object('error', SQLERRM);
END;
$$;

GRANT EXECUTE ON FUNCTION void_perpindahan_barang(bigint, integer, text)
  TO authenticated, service_role;
