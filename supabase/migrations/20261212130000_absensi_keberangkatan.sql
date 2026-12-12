-- Absensi hanya mencatat keberangkatan (check-in). Check-out dihapus.
--
-- Migration ini menyusulkan perubahan skema yang belum ada di database
-- produksi sehingga fungsi check-in bisa menyimpan baris ke public.absensi:
--   * kolom sumber, dicatat_oleh, catatan_manual, updated_at
--   * unique (id_pengguna, tanggal) yang dipakai ON CONFLICT
--   * qr_session.created_at menjadi timestamptz agar hitungan telat memakai WIB
--   * fungsi process_attendance_checkout dihapus

BEGIN;

ALTER TABLE public.absensi
  ADD COLUMN IF NOT EXISTS sumber varchar(10) NOT NULL DEFAULT 'QR',
  ADD COLUMN IF NOT EXISTS dicatat_oleh integer REFERENCES public.pengguna(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS catatan_manual text,
  ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now();

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'absensi_sumber_check'
  ) THEN
    ALTER TABLE public.absensi
      ADD CONSTRAINT absensi_sumber_check CHECK (sumber IN ('QR', 'MANUAL'));
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conrelid = 'public.absensi'::regclass
      AND contype = 'u'
      AND conname = 'absensi_id_pengguna_tanggal_key'
  ) THEN
    ALTER TABLE public.absensi
      ADD CONSTRAINT absensi_id_pengguna_tanggal_key UNIQUE (id_pengguna, tanggal);
  END IF;
END;
$$;

COMMENT ON COLUMN public.absensi.sumber IS 'Sumber pencatatan absensi: QR atau MANUAL.';
COMMENT ON COLUMN public.absensi.dicatat_oleh IS 'Owner/DEV yang mencatat atau mengubah absensi manual.';
COMMENT ON COLUMN public.absensi.catatan_manual IS 'Catatan opsional dari owner untuk absensi manual.';

-- created_at lama menyimpan waktu UTC tanpa informasi zona waktu.
DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'qr_session'
      AND column_name = 'created_at'
      AND data_type = 'timestamp without time zone'
  ) THEN
    ALTER TABLE public.qr_session
      ALTER COLUMN created_at TYPE timestamptz
      USING created_at AT TIME ZONE 'UTC';
  END IF;
END;
$$;
ALTER TABLE public.qr_session
  ALTER COLUMN created_at SET DEFAULT now();

DROP FUNCTION IF EXISTS public.process_attendance_checkout(text, integer);

-- Absensi manual hanya menyimpan jam masuk. Jam pulang tidak dipakai lagi.
CREATE OR REPLACE FUNCTION public.save_manual_attendance(
  p_actor_id integer,
  p_rows jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_item jsonb;
  v_today date := timezone('Asia/Jakarta', clock_timestamp())::date;
  v_employee_id integer;
  v_status varchar(20);
  v_entry_source varchar(10);
  v_jam_masuk_text text;
  v_jam_masuk time;
  v_telat integer;
  v_catatan text;
  v_existing public.absensi%ROWTYPE;
  v_saved_id bigint;
  v_count integer := 0;
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM public.pengguna
    WHERE id = p_actor_id AND aktif = true AND level IN ('OWNER', 'DEV')
  ) THEN
    RAISE EXCEPTION 'Hanya owner yang dapat mencatat absensi manual';
  END IF;

  IF p_rows IS NULL OR jsonb_typeof(p_rows) <> 'array' OR jsonb_array_length(p_rows) = 0 THEN
    RAISE EXCEPTION 'Tidak ada perubahan absensi untuk disimpan';
  END IF;

  IF jsonb_array_length(p_rows) > 500 THEN
    RAISE EXCEPTION 'Jumlah perubahan absensi terlalu banyak';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM jsonb_array_elements(p_rows) AS row_item
    GROUP BY row_item->>'id_pengguna'
    HAVING count(*) > 1
  ) THEN
    RAISE EXCEPTION 'Pegawai yang sama tidak boleh dikirim lebih dari sekali';
  END IF;

  FOR v_item IN SELECT * FROM jsonb_array_elements(p_rows)
  LOOP
    IF COALESCE(v_item->>'id_pengguna', '') !~ '^[0-9]+$' THEN
      RAISE EXCEPTION 'ID pegawai tidak valid';
    END IF;

    v_employee_id := (v_item->>'id_pengguna')::integer;
    v_status := upper(btrim(COALESCE(v_item->>'status', '')));
    v_entry_source := upper(btrim(COALESCE(v_item->>'sumber', 'MANUAL')));
    v_jam_masuk_text := NULLIF(btrim(COALESCE(v_item->>'jam_masuk', '')), '');
    v_catatan := NULLIF(left(btrim(COALESCE(v_item->>'catatan_manual', '')), 500), '');

    IF v_entry_source <> 'MANUAL' THEN
      RAISE EXCEPTION 'Sumber absensi manual tidak valid';
    END IF;

    IF v_status NOT IN ('HADIR', 'TELAT', 'TIDAK_HADIR') THEN
      RAISE EXCEPTION 'Status absensi manual tidak valid';
    END IF;

    IF NOT EXISTS (
      SELECT 1
      FROM public.jadwal_karyawan jk
      JOIN public.jadwal_mingguan jm ON jm.id = jk.id_jadwal_mingguan
      WHERE jk.id_pengguna = v_employee_id
        AND jk.tanggal = v_today
        AND jk.tipe_jadwal IN ('PAGI', 'SORE', 'FULL')
        AND jm.status = 'TERBIT'
    ) THEN
      RAISE EXCEPTION 'Pegawai tidak memiliki jadwal kerja terbit hari ini';
    END IF;

    IF v_status = 'TIDAK_HADIR' THEN
      v_jam_masuk := NULL;
      v_telat := 0;
    ELSE
      IF v_jam_masuk_text IS NULL OR v_jam_masuk_text !~ '^([01][0-9]|2[0-3]):[0-5][0-9]$' THEN
        RAISE EXCEPTION 'Jam masuk wajib diisi dengan format HH:mm';
      END IF;
      v_jam_masuk := v_jam_masuk_text::time;

      IF v_status = 'TELAT' THEN
        IF COALESCE(v_item->>'telat_menit', '') !~ '^[0-9]+$' THEN
          RAISE EXCEPTION 'Menit terlambat wajib berupa angka';
        END IF;
        v_telat := (v_item->>'telat_menit')::integer;
        IF v_telat < 1 THEN
          RAISE EXCEPTION 'Menit terlambat minimal 1 menit';
        END IF;
      ELSE
        v_telat := 0;
      END IF;
    END IF;

    SELECT * INTO v_existing
    FROM public.absensi
    WHERE id_pengguna = v_employee_id AND tanggal = v_today
    FOR UPDATE;

    IF FOUND AND v_existing.sumber = 'QR' THEN
      RAISE EXCEPTION 'Absensi QR tidak dapat diubah dari halaman absen manual';
    END IF;

    v_saved_id := NULL;
    INSERT INTO public.absensi (
      id_pengguna, tanggal, jam_masuk, jam_pulang, status, telat_menit,
      device_info, sumber, dicatat_oleh, catatan_manual, updated_at
    ) VALUES (
      v_employee_id,
      v_today,
      CASE WHEN v_jam_masuk IS NULL THEN NULL ELSE v_today + v_jam_masuk END,
      NULL,
      v_status,
      v_telat,
      NULL,
      'MANUAL',
      p_actor_id,
      v_catatan,
      now()
    )
    ON CONFLICT (id_pengguna, tanggal) DO UPDATE
    SET jam_masuk = EXCLUDED.jam_masuk,
        jam_pulang = NULL,
        status = EXCLUDED.status,
        telat_menit = EXCLUDED.telat_menit,
        device_info = NULL,
        sumber = 'MANUAL',
        dicatat_oleh = EXCLUDED.dicatat_oleh,
        catatan_manual = EXCLUDED.catatan_manual,
        updated_at = now()
    WHERE public.absensi.sumber = 'MANUAL'
    RETURNING id INTO v_saved_id;

    IF v_saved_id IS NULL THEN
      RAISE EXCEPTION 'Absensi QR tidak dapat diubah dari halaman absen manual';
    END IF;

    v_count := v_count + 1;
  END LOOP;

  RETURN jsonb_build_object('success', true, 'count', v_count, 'tanggal', v_today);
END;
$$;

COMMIT;
