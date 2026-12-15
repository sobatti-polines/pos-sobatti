-- Fix: kolom waktu "timestamp without time zone" yang menyimpan UTC.
--
-- Akar masalah:
--   Supabase/Postgres menyimpan now() dalam UTC. Kolom bertipe
--   "timestamp without time zone" membuang informasi zona, sehingga jam UTC
--   tampil apa adanya di aplikasi (7 jam lebih awal dari WIB).
--
--   Contoh: barang masuk id 1366 diinput 18:07 WIB, tersimpan
--   '2026-12-13 11:07:10' lalu tampil 11:07. Bukti pembanding log_aktivitas
--   (timestamptz) untuk aksi yang sama: 2026-12-13T11:07:11+00:00.
--
-- Perbaikan:
--   1. Semua kolom "instant" (created_at / updated_at di bawah) diubah menjadi
--      timestamptz. Nilai lama dibaca sebagai UTC (AT TIME ZONE 'UTC'),
--      jadi SELURUH data lama langsung benar tanpa koreksi manual.
--   2. Default tetap now(), sehingga data baru menyimpan instant yang benar.
--   3. View publik yang membaca kolom tersebut (mis. v_katalog_publik) otomatis
--      disimpan definisinya, di-drop, lalu dibuat ulang setelah ALTER. Tanpa itu
--      Postgres menolak: "cannot alter type of a column used by a view or rule".
--
-- Yang TIDAK diubah di sini (bukan UTC, sengaja jam dinding WIB):
--   - transaksi_keluar.tgl_transaksi
--   - absensi.jam_masuk, absensi.jam_pulang
--   Ketiga kolom itu menyimpan jam WIB secara literal (bukti: tgl_transaksi -
--   created_at = tepat 7 jam di semua 2.890 baris; absensi.jam_masuk 07:25
--   dengan created_at 00:49 UTC). Mengubahnya butuh perubahan filter laporan,
--   RPC get_dashboard_summary, dan fungsi absensi. Lihat bagian TAHAP 2 di bawah.
--
-- Aman dijalankan berulang (idempoten). Tidak mengubah stok/kas/AVCO.

BEGIN;

-- ------------------------------------------------------------------
-- 1. CEK SEBELUM: kolom tanpa zona + contoh data
-- ------------------------------------------------------------------
SELECT table_name, column_name, data_type
FROM information_schema.columns
WHERE table_schema = 'public'
  AND data_type = 'timestamp without time zone'
ORDER BY table_name, column_name;

SELECT id, tgl_masuk, created_at
FROM public.barang_masuk
ORDER BY id DESC
LIMIT 3;

-- ------------------------------------------------------------------
-- 2. SIMPAN & DROP VIEW YANG BERGANTUNG PADA KOLOM TARGET
--    (definisi, owner, komentar, opsi, dan grant disimpan untuk dipulihkan)
-- ------------------------------------------------------------------
DROP TABLE IF EXISTS pg_temp.view_backup;
CREATE TEMP TABLE view_backup (
  oid        oid PRIMARY KEY,
  relkind    "char",
  relname    name,
  viewdef    text,
  owner      name,
  comment    text,
  reloptions text[],
  relacl     aclitem[]
) ON COMMIT DROP;

DROP TABLE IF EXISTS pg_temp.dep_oid;
CREATE TEMP TABLE dep_oid (oid oid PRIMARY KEY) ON COMMIT DROP;

-- View/materialized view publik yang langsung membaca kolom target.
INSERT INTO dep_oid (oid)
SELECT DISTINCT rw.ev_class
FROM pg_depend d
JOIN pg_rewrite rw ON rw.oid = d.objid
JOIN pg_class tc ON tc.oid = d.refobjid
JOIN pg_attribute ta ON ta.attrelid = tc.oid AND ta.attnum = d.refobjsubid
JOIN pg_class c ON c.oid = rw.ev_class
JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE d.classid = 'pg_rewrite'::regclass
  AND d.refclassid = 'pg_class'::regclass
  AND n.nspname = 'public'
  AND c.relkind IN ('v', 'm')
  AND tc.relnamespace = 'public'::regnamespace
  AND EXISTS (
    SELECT 1
    FROM (VALUES
      ('absensi',           'created_at'),
      ('barang_masuk',      'created_at'),
      ('pelanggan',         'created_at'),
      ('pengaturan',        'updated_at'),
      ('pengguna',          'created_at'),
      ('produk',            'created_at'),
      ('produk',            'updated_at'),
      ('stok_opname',       'created_at'),
      ('supplier',          'created_at'),
      ('transaksi_keluar',  'created_at')
    ) AS t(tbl, col)
    WHERE t.tbl = tc.relname
      AND t.col = ta.attname
  );

-- View yang membaca view di atas (berlapis) ikut dikumpulkan.
DO $$
DECLARE
  v_added integer;
BEGIN
  LOOP
    INSERT INTO dep_oid (oid)
    SELECT DISTINCT rw.ev_class
    FROM pg_depend d
    JOIN pg_rewrite rw ON rw.oid = d.objid
    JOIN pg_class c ON c.oid = rw.ev_class
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE d.classid = 'pg_rewrite'::regclass
      AND d.refclassid = 'pg_class'::regclass
      AND n.nspname = 'public'
      AND c.relkind IN ('v', 'm')
      AND d.refobjid IN (SELECT oid FROM dep_oid)
    ON CONFLICT DO NOTHING;

    GET DIAGNOSTICS v_added = ROW_COUNT;
    EXIT WHEN v_added = 0;
  END LOOP;
END $$;

INSERT INTO view_backup (oid, relkind, relname, viewdef, owner, comment, reloptions, relacl)
SELECT
  c.oid,
  c.relkind,
  c.relname,
  pg_get_viewdef(c.oid, true),
  pg_get_userbyid(c.relowner),
  obj_description(c.oid, 'pg_class'),
  c.reloptions,
  c.relacl
FROM pg_class c
WHERE c.oid IN (SELECT oid FROM dep_oid);

-- Drop berurutan: view paling luar (yang dipakai view lain) di-drop dulu.
DROP TABLE IF EXISTS pg_temp.pending_drop;
CREATE TEMP TABLE pending_drop (
  oid oid PRIMARY KEY, relkind "char", relname name
) ON COMMIT DROP;

INSERT INTO pending_drop
SELECT oid, relkind, relname FROM view_backup;

DO $$
DECLARE
  r record;
BEGIN
  LOOP
    SELECT p.* INTO r
    FROM pending_drop p
    WHERE NOT EXISTS (
      SELECT 1
      FROM pg_depend d
      JOIN pg_rewrite rw ON rw.oid = d.objid
      WHERE d.classid = 'pg_rewrite'::regclass
        AND d.refclassid = 'pg_class'::regclass
        AND d.refobjid = p.oid
        AND rw.ev_class <> p.oid
        AND rw.ev_class IN (SELECT oid FROM pending_drop)
    )
    LIMIT 1;

    EXIT WHEN NOT FOUND;

    EXECUTE format(
      'DROP %s public.%I',
      CASE r.relkind WHEN 'm' THEN 'MATERIALIZED VIEW' ELSE 'VIEW' END,
      r.relname
    );
    RAISE NOTICE 'Drop sementara: public.%', r.relname;

    DELETE FROM pending_drop WHERE oid = r.oid;
  END LOOP;
END $$;

-- ------------------------------------------------------------------
-- 3. UBAH SEMUA KOLOM INSTANT (UTC -> timestamptz)
-- ------------------------------------------------------------------
DO $$
DECLARE
  r record;
BEGIN
  FOR r IN
    SELECT * FROM (VALUES
      ('absensi',           'created_at'),
      ('barang_masuk',      'created_at'),
      ('pelanggan',         'created_at'),
      ('pengaturan',        'updated_at'),
      ('pengguna',          'created_at'),
      ('produk',            'created_at'),
      ('produk',            'updated_at'),
      ('stok_opname',       'created_at'),
      ('supplier',          'created_at'),
      ('transaksi_keluar',  'created_at')
    ) AS t(tbl, col)
  LOOP
    IF EXISTS (
      SELECT 1
      FROM information_schema.columns
      WHERE table_schema = 'public'
        AND table_name = r.tbl
        AND column_name = r.col
        AND data_type = 'timestamp without time zone'
    ) THEN
      EXECUTE format(
        'ALTER TABLE public.%I ALTER COLUMN %I TYPE timestamptz USING %I AT TIME ZONE ''UTC''',
        r.tbl, r.col, r.col
      );
      EXECUTE format(
        'ALTER TABLE public.%I ALTER COLUMN %I SET DEFAULT now()',
        r.tbl, r.col
      );
    END IF;
  END LOOP;
END $$;

-- ------------------------------------------------------------------
-- 4. BUAT ULANG VIEW YANG TADI DI-DROP
-- ------------------------------------------------------------------
-- Buat ulang berurutan: view dasar dulu, lalu view yang membaca view tersebut.
DROP TABLE IF EXISTS pg_temp.pending_create;
CREATE TEMP TABLE pending_create (oid oid PRIMARY KEY) ON COMMIT DROP;

INSERT INTO pending_create SELECT oid FROM view_backup;

DO $$
DECLARE
  b record;
  g record;
  v_kind text;
BEGIN
  LOOP
    SELECT vb.* INTO b
    FROM view_backup vb
    WHERE vb.oid IN (SELECT oid FROM pending_create)
      AND NOT EXISTS (
        SELECT 1
        FROM pg_depend d
        JOIN pg_rewrite rw ON rw.oid = d.objid
        WHERE d.classid = 'pg_rewrite'::regclass
          AND d.refclassid = 'pg_class'::regclass
          AND rw.ev_class = vb.oid
          AND d.refobjid <> vb.oid
          AND d.refobjid IN (SELECT oid FROM pending_create)
      )
    LIMIT 1;

    EXIT WHEN NOT FOUND;

    v_kind := CASE b.relkind WHEN 'm' THEN 'MATERIALIZED VIEW' ELSE 'VIEW' END;

    EXECUTE format(
      'CREATE %s public.%I AS %s',
      v_kind, b.relname, rtrim(b.viewdef, E' \n\r\t;')
    );

    EXECUTE format('ALTER %s public.%I OWNER TO %I', v_kind, b.relname, b.owner);

    IF b.reloptions IS NOT NULL THEN
      EXECUTE format(
        'ALTER %s public.%I SET (%s)',
        v_kind, b.relname, array_to_string(b.reloptions, ', ')
      );
    END IF;

    IF b.comment IS NOT NULL THEN
      EXECUTE format(
        'COMMENT ON %s public.%I IS %L',
        v_kind, b.relname, b.comment
      );
    END IF;

    -- Supabase punya ALTER DEFAULT PRIVILEGES: view baru otomatis dapat
    -- hak penuh (INSERT/UPDATE/DELETE) untuk anon/authenticated/service_role.
    -- View tidak butuh itu. Cabut semua, lalu beri SELECT saja.
    EXECUTE format('REVOKE ALL ON public.%I FROM PUBLIC', b.relname);
    FOR g IN
      SELECT rolname FROM pg_roles
      WHERE rolname IN ('anon', 'authenticated', 'service_role')
    LOOP
      EXECUTE format('REVOKE ALL ON public.%I FROM %I', b.relname, g.rolname);
    END LOOP;

    FOR g IN
      SELECT
        CASE WHEN x.grantee = 0 THEN 'PUBLIC'
             ELSE quote_ident(pg_get_userbyid(x.grantee)) END AS who,
        x.privilege_type AS priv
      FROM aclexplode(b.relacl) x
      -- View hanya bisa diberi SELECT. Baris hak milik owner dilewati
      -- karena owner otomatis punya semua hak.
      WHERE x.privilege_type = 'SELECT'
    LOOP
      EXECUTE format('GRANT %s ON public.%I TO %s', g.priv, b.relname, g.who);
    END LOOP;

    IF b.relkind = 'm' THEN
      EXECUTE format('REFRESH MATERIALIZED VIEW public.%I', b.relname);
    END IF;

    RAISE NOTICE 'Dibuat ulang: public.%', b.relname;

    DELETE FROM pending_create WHERE oid = b.oid;
  END LOOP;
END $$;

-- Supabase/PostgREST: muat ulang cache skema agar tipe baru terbaca.
NOTIFY pgrst, 'reload schema';

COMMIT;

-- ------------------------------------------------------------------
-- 5. CEK SESUDAH
--    Seharusnya hanya 3 kolom yang tersisa tanpa zona:
--    absensi.jam_masuk, absensi.jam_pulang, transaksi_keluar.tgl_transaksi.
-- ------------------------------------------------------------------
SELECT table_name, column_name, data_type
FROM information_schema.columns
WHERE table_schema = 'public'
  AND data_type = 'timestamp without time zone'
ORDER BY table_name, column_name;

SELECT id, tgl_masuk, created_at,
       created_at AT TIME ZONE 'Asia/Jakarta' AS created_at_wib
FROM public.barang_masuk
ORDER BY id DESC
LIMIT 3;

SELECT now() AT TIME ZONE 'Asia/Jakarta' AS jam_wib_sekarang;

-- View harus hidup lagi dan tetap terbaca publik.
SELECT count(*) AS jumlah_baris_katalog FROM public.v_katalog_publik;

SELECT c.relname AS view_name,
       pg_get_userbyid(c.relowner) AS owner,
       array_to_string(c.relacl, ' | ') AS hak_akses
FROM pg_class c
JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE n.nspname = 'public'
  AND c.relkind IN ('v', 'm')
ORDER BY c.relname;

-- ------------------------------------------------------------------
-- TAHAP 2 (BELUM DIJALANKAN — butuh perubahan kode & RPC dulu)
-- ------------------------------------------------------------------
-- Kalau ketiga kolom jam dinding WIB juga mau dijadikan timestamptz, urutannya:
--   1. Ubah process_checkout & finalize_po_custom_transaction: tgl_transaksi
--      memakai now() (bukan now() AT TIME ZONE 'Asia/Jakarta').
--   2. Ubah get_dashboard_summary: variabel batas hari menjadi timestamptz
--      dengan offset +07:00.
--   3. Ubah lib/dashboard.ts: batas hari +07:00 dan hapus penambahan wibOffset.
--   4. Ubah fungsi absensi (checkin/checkout/save_manual_attendance) agar
--      menulis now() / (tanggal + jam) AT TIME ZONE 'Asia/Jakarta'.
--   5. Baru jalankan ALTER di bawah:
--
-- ALTER TABLE public.transaksi_keluar
--   ALTER COLUMN tgl_transaksi TYPE timestamptz
--   USING tgl_transaksi AT TIME ZONE 'Asia/Jakarta';
--
-- ALTER TABLE public.absensi
--   ALTER COLUMN jam_masuk TYPE timestamptz
--   USING jam_masuk AT TIME ZONE 'Asia/Jakarta',
--   ALTER COLUMN jam_pulang TYPE timestamptz
--   USING jam_pulang AT TIME ZONE 'Asia/Jakarta';
