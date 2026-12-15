import { redirect } from "next/navigation";
import { getSessionUser, getServerSupabase } from "@/lib/auth";
import { isOwnerLike } from "@/lib/roles";

/**
 * Guard server-side halaman stok opname. Hanya OWNER/DEV aktif yang boleh masuk.
 * Mengembalikan klien Supabase per-request dan data pengguna.
 */
export async function requireStockOpnameOwner() {
  const user = await getSessionUser();
  if (!user) redirect("/");

  const supabase = await getServerSupabase();
  const username = user.email?.split("@")[0] ?? "";
  const { data: pengguna } = await supabase
    .from("pengguna")
    .select("id, level, aktif")
    .eq("username", username)
    .single();

  if (!pengguna || pengguna.aktif === false || !isOwnerLike(pengguna.level)) {
    redirect("/dashboard");
  }

  return { supabase, pengguna, user };
}
