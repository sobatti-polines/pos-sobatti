"use server";

import { createClient } from "@/lib/supabase/server";
import { revalidatePath } from "next/cache";
import { logActivity, buildDeskripsi } from "@/lib/activity-log";
import { canViewFinancials } from "@/lib/roles";

export async function saveFinanceSettings(params: {
  modal_awal: number;
  tanggal_mulai: string;
  tanggal_modal_awal?: string | null;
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

  const tanggalModalAwal =
    params.tanggal_modal_awal && /^\d{4}-\d{2}-\d{2}$/.test(params.tanggal_modal_awal)
      ? params.tanggal_modal_awal
      : null;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(params.tanggal_mulai)) {
    return { error: "Tanggal mulai tidak valid" };
  }
  if (!Number.isFinite(params.modal_awal) || params.modal_awal < 0) {
    return { error: "Modal awal harus berupa angka 0 atau lebih" };
  }

  const { data: existing } = await supabase.from("pengaturan_keuangan").select("id").maybeSingle();

  if (existing) {
    const { error } = await supabase
      .from("pengaturan_keuangan")
      .update({
        modal_awal: params.modal_awal,
        tanggal_mulai: params.tanggal_mulai,
        tanggal_modal_awal: tanggalModalAwal,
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
        tanggal_modal_awal: tanggalModalAwal,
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

/* ------------------------------------------------------------------ */
/*  Kategori Beban                                                     */
/* ------------------------------------------------------------------ */

async function getSettingsUser() {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return { supabase: null, pengguna: null };

  const { data: pengguna } = await supabase
    .from("pengguna")
    .select("level")
    .eq("username", user.email?.split("@")[0])
    .single();

  return { supabase, pengguna };
}

export interface KategoriBebanItem {
  id: number;
  nama: string;
  kelompok: string | null;
  aktif: boolean;
}

export async function getKategoriBebanList() {
  const { supabase, pengguna } = await getSettingsUser();
  if (!supabase) {
    return { error: "Sesi Anda telah berakhir. Silakan masuk kembali." };
  }
  if (!pengguna || !canViewFinancials(pengguna.level)) {
    return { error: "Akses ditolak — hanya Admin Keuangan/OWNER" };
  }

  const { data, error } = await supabase
    .from("kategori_beban")
    .select("id, nama, kelompok, aktif")
    .order("kelompok", { ascending: true })
    .order("nama", { ascending: true });

  if (error) {
    console.error("Get kategori beban list error:", error);
    return { error: "Gagal memuat kategori beban." };
  }

  const rows: KategoriBebanItem[] = (data ?? []).map((r) => ({
    id: Number(r.id),
    nama: r.nama,
    kelompok: r.kelompok ?? null,
    aktif: r.aktif !== false,
  }));

  return { data: rows };
}

function validateKategoriInput(nama: string, kelompok?: string | null) {
  const namaBersih = nama.trim();
  const kelompokBersih = (kelompok ?? "").trim() || namaBersih;
  if (!namaBersih) return { error: "Nama kategori wajib diisi." as const };
  if (namaBersih.length > 80) {
    return { error: "Nama kategori maksimal 80 karakter." as const };
  }
  if (kelompokBersih.length > 80) {
    return { error: "Kelompok kategori maksimal 80 karakter." as const };
  }
  return { nama: namaBersih, kelompok: kelompokBersih };
}

export async function createKategoriBeban(params: {
  nama: string;
  kelompok?: string;
}) {
  const { supabase, pengguna } = await getSettingsUser();
  if (!supabase) {
    return { error: "Sesi Anda telah berakhir. Silakan masuk kembali." };
  }
  if (!pengguna || !canViewFinancials(pengguna.level)) {
    return { error: "Akses ditolak — hanya Admin Keuangan/OWNER" };
  }

  const valid = validateKategoriInput(params.nama, params.kelompok);
  if ("error" in valid) return { error: valid.error };

  const { data: duplicate } = await supabase
    .from("kategori_beban")
    .select("id")
    .ilike("nama", valid.nama)
    .maybeSingle();
  if (duplicate) {
    return { error: "Kategori beban dengan nama tersebut sudah ada." };
  }

  const { data, error } = await supabase
    .from("kategori_beban")
    .insert({
      nama: valid.nama,
      kelompok: valid.kelompok,
      aktif: true,
    })
    .select("id")
    .single();

  if (error) {
    console.error("Create kategori beban error:", error);
    if (error.code === "23505") {
      return { error: "Kategori beban dengan nama tersebut sudah ada." };
    }
    return { error: "Gagal menambah kategori beban: " + error.message };
  }

  await logActivity(supabase, {
    aksi: "CREATE",
    entitas: "kategori_beban",
    deskripsi: `Menambah Kategori Beban '${valid.nama}' (${valid.kelompok})`,
    data_baru: {
      nama: valid.nama,
      kelompok: valid.kelompok,
      aktif: true,
    },
  });

  revalidatePath("/dashboard/settings/keuangan");
  revalidatePath("/dashboard/keuangan/pengeluaran");
  revalidatePath("/dashboard/laporan/laba-rugi");
  revalidatePath("/dashboard");

  return { success: true, id: data.id };
}

export async function updateKategoriBeban(params: {
  id: number;
  nama: string;
  kelompok?: string;
  aktif?: boolean;
}) {
  const { supabase, pengguna } = await getSettingsUser();
  if (!supabase) {
    return { error: "Sesi Anda telah berakhir. Silakan masuk kembali." };
  }
  if (!pengguna || !canViewFinancials(pengguna.level)) {
    return { error: "Akses ditolak — hanya Admin Keuangan/OWNER" };
  }

  if (!Number.isInteger(params.id) || params.id <= 0) {
    return { error: "Kategori beban tidak valid." };
  }

  const valid = validateKategoriInput(params.nama, params.kelompok);
  if ("error" in valid) return { error: valid.error };

  const { data: existing } = await supabase
    .from("kategori_beban")
    .select("id, nama, kelompok, aktif")
    .eq("id", params.id)
    .maybeSingle();
  if (!existing) {
    return { error: "Kategori beban tidak ditemukan." };
  }

  const { data: duplicate } = await supabase
    .from("kategori_beban")
    .select("id")
    .ilike("nama", valid.nama)
    .neq("id", params.id)
    .maybeSingle();
  if (duplicate) {
    return { error: "Kategori beban dengan nama tersebut sudah ada." };
  }

  const updateData: Record<string, unknown> = {
    nama: valid.nama,
    kelompok: valid.kelompok,
  };
  if (typeof params.aktif === "boolean") {
    updateData.aktif = params.aktif;
  }

  const { error } = await supabase
    .from("kategori_beban")
    .update(updateData)
    .eq("id", params.id);

  if (error) {
    console.error("Update kategori beban error:", error);
    if (error.code === "23505") {
      return { error: "Kategori beban dengan nama tersebut sudah ada." };
    }
    return { error: "Gagal memperbarui kategori beban: " + error.message };
  }

  const aksi = typeof params.aktif === "boolean" && params.aktif !== existing.aktif
    ? (params.aktif ? "Aktifkan" : "Nonaktifkan")
    : "Ubah";
  await logActivity(supabase, {
    aksi: "UPDATE",
    entitas: "kategori_beban",
    deskripsi: `${aksi} Kategori Beban '${valid.nama}'`,
    data_lama: {
      nama: existing.nama,
      kelompok: existing.kelompok,
      aktif: existing.aktif,
    },
    data_baru: {
      nama: valid.nama,
      kelompok: valid.kelompok,
      aktif: typeof params.aktif === "boolean" ? params.aktif : existing.aktif,
    },
  });

  revalidatePath("/dashboard/settings/keuangan");
  revalidatePath("/dashboard/keuangan/pengeluaran");
  revalidatePath("/dashboard/laporan/laba-rugi");
  revalidatePath("/dashboard");

  return { success: true };
}
