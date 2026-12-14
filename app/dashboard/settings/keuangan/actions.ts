"use server";

import { createClient } from "@/lib/supabase/server";
import { revalidatePath } from "next/cache";
import { logActivity, buildDeskripsi } from "@/lib/activity-log";
import { canViewFinancials } from "@/lib/roles";

export async function saveFinanceSettings(params: {
  modal_awal: number;
  tanggal_mulai: string;
  nama_pemilik?: string;
  npwp?: string;
}) {
  const supabase = await createClient();

  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return { error: "Unauthorized" };

  const { data: pengguna } = await supabase
    .from("pengguna")
    .select("level")
    .eq("username", user.email?.split("@")[0])
    .single();
  if (!pengguna || !canViewFinancials(pengguna.level))
    return { error: "Akses ditolak — hanya Admin Keuangan/OWNER" };

  const { data: existing } = await supabase.from("pengaturan_keuangan").select("id").maybeSingle();

  if (existing) {
    const { error } = await supabase
      .from("pengaturan_keuangan")
      .update({
        modal_awal: params.modal_awal,
        tanggal_mulai: params.tanggal_mulai,
        nama_pemilik: params.nama_pemilik,
        npwp: params.npwp,
        updated_at: new Date().toISOString(),
      })
      .eq("id", existing.id);
    
    if (error) {
      console.error("Failed to save finance settings:", error);
      return { error: "Gagal menyimpan pengaturan keuangan" };
    }
  } else {
    const { error } = await supabase
      .from("pengaturan_keuangan")
      .insert({
        modal_awal: params.modal_awal,
        tanggal_mulai: params.tanggal_mulai,
        nama_pemilik: params.nama_pemilik,
        npwp: params.npwp,
      });
    
    if (error) {
      console.error("Failed to save finance settings:", error);
      return { error: "Gagal menyimpan pengaturan keuangan" };
    }
  }

  await logActivity(supabase, {
    aksi: existing ? "UPDATE" : "CREATE",
    entitas: "pengaturan_keuangan",
    deskripsi: buildDeskripsi({ aksi: existing ? "UPDATE" : "CREATE", entitas: "pengaturan_keuangan", data_baru: params as unknown as Record<string, unknown> }),
    data_baru: params as unknown as Record<string, unknown>,
  });

  revalidatePath("/dashboard/settings/keuangan");
  return { success: true };
}
