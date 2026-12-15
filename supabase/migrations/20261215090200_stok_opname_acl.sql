-- ============================================================
-- Kunci akses RPC & RLS stok opname (poin 2 rencana stok opname)
--
-- 1. RPC stok opname hanya boleh dipanggil service_role (server action
--    memverifikasi role OWNER/DEV lebih dulu, lalu memanggil via admin client).
-- 2. RLS stok_opname & sesi_stok_opname hanya untuk OWNER/DEV aktif.
--
-- CATATAN: tidak mengubah data stok atau isi tabel.
-- ============================================================

CREATE SCHEMA IF NOT EXISTS private;
REVOKE ALL ON SCHEMA private FROM PUBLIC;
GRANT USAGE ON SCHEMA private TO authenticated;

CREATE OR REPLACE FUNCTION private.current_is_owner()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.pengguna p
    WHERE p.username = split_part(COALESCE((SELECT auth.jwt() ->> 'email'), ''), '@', 1)
      AND p.aktif = true
      AND p.level IN ('OWNER', 'DEV')
  );
$$;

REVOKE ALL ON FUNCTION private.current_is_owner() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION private.current_is_owner() TO authenticated;

-- ---- Grants RPC ----
REVOKE ALL ON FUNCTION public.process_stok_opname_apply(uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.batalkan_sesi_stok_opname(uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.save_stok_opname_draft(uuid, jsonb) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.process_stok_opname_apply(uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.batalkan_sesi_stok_opname(uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.save_stok_opname_draft(uuid, jsonb) TO service_role;

-- ---- RLS stok_opname ----
DROP POLICY IF EXISTS "auth_all" ON public.stok_opname;
DROP POLICY IF EXISTS "authenticated users can select stok_opname" ON public.stok_opname;
DROP POLICY IF EXISTS "authenticated users can insert stok_opname" ON public.stok_opname;
DROP POLICY IF EXISTS "authenticated users can update stok_opname" ON public.stok_opname;
DROP POLICY IF EXISTS "authenticated users can delete stok_opname" ON public.stok_opname;
DROP POLICY IF EXISTS "owner_all_stok_opname" ON public.stok_opname;

CREATE POLICY "owner_all_stok_opname" ON public.stok_opname
  FOR ALL TO authenticated
  USING ((SELECT private.current_is_owner()))
  WITH CHECK ((SELECT private.current_is_owner()));

-- ---- RLS sesi_stok_opname ----
DROP POLICY IF EXISTS "auth_all" ON public.sesi_stok_opname;
DROP POLICY IF EXISTS "authenticated users can select sesi_stok_opname" ON public.sesi_stok_opname;
DROP POLICY IF EXISTS "authenticated users can insert sesi_stok_opname" ON public.sesi_stok_opname;
DROP POLICY IF EXISTS "authenticated users can update sesi_stok_opname" ON public.sesi_stok_opname;
DROP POLICY IF EXISTS "authenticated users can delete sesi_stok_opname" ON public.sesi_stok_opname;
DROP POLICY IF EXISTS "owner_all_sesi_stok_opname" ON public.sesi_stok_opname;

CREATE POLICY "owner_all_sesi_stok_opname" ON public.sesi_stok_opname
  FOR ALL TO authenticated
  USING ((SELECT private.current_is_owner()))
  WITH CHECK ((SELECT private.current_is_owner()));
