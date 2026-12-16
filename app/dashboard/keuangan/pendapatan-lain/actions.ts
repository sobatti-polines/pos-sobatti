"use server";

import { createClient } from "@/lib/supabase/server";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { fetchAllRows } from "@/lib/supabase/fetch-all";
import { logActivity, buildDeskripsi } from "@/lib/activity-log";
import { canViewFinancials } from "@/lib/roles";

async function getAuthUser() {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return { supabase: null, pengguna: null };

  const username = user.email?.split("@")[0];
  const { data: pengguna } = await supabase
    .from("pengguna")
    .select("id, level, username")
    .eq("username", username)
    .single();

  return { supabase, pengguna };
}

function requireAdmin(pengguna: { level: string } | null): string | null {
  if (!pengguna) return "Sesi Anda telah berakhir. Silakan masuk kembali.";
  if (!canViewFinancials(pengguna.level)) {
    return "Akses ditolak — hanya Pemilik/Admin Keuangan";
  }
  return null;
}

const tanggalField = z
  .string()
  .min(1, "Tanggal wajib diisi")
  .refine((v) => !isNaN(new Date(v).getTime()), "Tanggal tidak valid");

const baseSchema = z.object({
  tanggal: tanggalField,
  nama_pendapatan: z.string().trim().min(1, "Nama pendapatan wajib diisi"),
  jumlah: z.number().positive("Jumlah harus lebih dari 0"),
  metode_bayar: z.enum(["Tunai", "Transfer", "QRIS"]),
  keterangan: z.string().optional(),
});

const updateSchema = baseSchema.extend({
  id: z.string().min(1, "ID pendapatan tidak valid"),
});

export type PendapatanLainRow = {
  id: string;
  tanggal: string;
  nama_pendapatan: string;
  jumlah: number;
  metode_bayar: "Tunai" | "Transfer" | "QRIS";
  keterangan: string | null;
  status: "AKTIF" | "DIBATALKAN";
  voided_at: string | null;
  alasan_void: string | null;
};

function revalidatePendapatan() {
  revalidatePath("/dashboard/keuangan/pendapatan-lain");
  revalidatePath("/dashboard/keuangan/kas-admin");
  revalidatePath("/dashboard/keuangan/arus-kas");
  revalidatePath("/dashboard/laporan/laba-rugi");
  revalidatePath("/dashboard/laporan/neraca");
  revalidatePath("/dashboard/laporan/kas");
  revalidatePath("/dashboard");
}

export async function getPendapatanLainList() {
  const { supabase, pengguna } = await getAuthUser();
  if (!supabase) return { error: "Sesi Anda telah berakhir. Silakan masuk kembali." };
  const err = requireAdmin(pengguna);
  if (err) return { error: err };

  const rows = await fetchAllRows<PendapatanLainRow>(supabase, (db, from, to) =>
    db
      .from("pendapatan_lain")
      .select(
        "id, tanggal, nama_pendapatan, jumlah, metode_bayar, keterangan, status, voided_at, alasan_void"
      )
      .order("tanggal", { ascending: false })
      .order("created_at", { ascending: false })
      .range(from, to)
  ).catch((error) => {
    console.error("Get pendapatan lain error:", error);
    return null;
  });

  if (rows == null) return { error: "Gagal memuat data pendapatan lain" };

  const data: PendapatanLainRow[] = rows.map((r) => ({
    id: r.id,
    tanggal: r.tanggal,
    nama_pendapatan: r.nama_pendapatan,
    jumlah: Number(r.jumlah || 0),
    metode_bayar: r.metode_bayar,
    keterangan: r.keterangan,
    status: r.status,
    voided_at: r.voided_at,
    alasan_void: r.alasan_void,
  }));

  return { data };
}

export async function createPendapatanLain(input: z.infer<typeof baseSchema>) {
  const { supabase, pengguna } = await getAuthUser();
  if (!supabase) return { error: "Sesi Anda telah berakhir. Silakan masuk kembali." };
  const err = requireAdmin(pengguna);
  if (err) return { error: err };

  const parsed = baseSchema.safeParse(input);
  if (!parsed.success) {
    return { error: parsed.error.issues.map((i) => i.message).join(". ") };
  }

  const newData = {
    tanggal: parsed.data.tanggal,
    nama_pendapatan: parsed.data.nama_pendapatan.trim(),
    jumlah: parsed.data.jumlah,
    metode_bayar: parsed.data.metode_bayar,
    keterangan: parsed.data.keterangan?.trim() || null,
    id_pengguna: pengguna!.id,
    status: "AKTIF",
  };

  const { data, error } = await supabase
    .from("pendapatan_lain")
    .insert(newData)
    .select("id")
    .single();

  if (error) {
    console.error("Create pendapatan lain error:", error);
    return { error: "Gagal menambah pendapatan lain: " + error.message };
  }

  await logActivity(supabase, {
    aksi: "CREATE",
    entitas: "pendapatan_lain",
    deskripsi: buildDeskripsi({
      aksi: "CREATE",
      entitas: "pendapatan_lain",
      data_baru: {
        nama_pendapatan: newData.nama_pendapatan,
        jumlah: newData.jumlah,
        metode_bayar: newData.metode_bayar,
        tanggal: newData.tanggal,
      },
    }),
    data_baru: newData as unknown as Record<string, unknown>,
  });

  revalidatePendapatan();
  return { success: true, id: data.id };
}

export async function updatePendapatanLain(input: z.infer<typeof updateSchema>) {
  const { supabase, pengguna } = await getAuthUser();
  if (!supabase) return { error: "Sesi Anda telah berakhir. Silakan masuk kembali." };
  const err = requireAdmin(pengguna);
  if (err) return { error: err };

  const parsed = updateSchema.safeParse(input);
  if (!parsed.success) {
    return { error: parsed.error.issues.map((i) => i.message).join(". ") };
  }

  const { data: existing, error: fetchError } = await supabase
    .from("pendapatan_lain")
    .select("id, tanggal, nama_pendapatan, jumlah, metode_bayar, keterangan, status")
    .eq("id", parsed.data.id)
    .single();

  if (fetchError || !existing) return { error: "Pendapatan tidak ditemukan" };
  if (existing.status === "DIBATALKAN") {
    return { error: "Pendapatan sudah dibatalkan — tidak bisa diedit" };
  }

  const newData = {
    tanggal: parsed.data.tanggal,
    nama_pendapatan: parsed.data.nama_pendapatan.trim(),
    jumlah: parsed.data.jumlah,
    metode_bayar: parsed.data.metode_bayar,
    keterangan: parsed.data.keterangan?.trim() || null,
  };

  const { error } = await supabase
    .from("pendapatan_lain")
    .update(newData)
    .eq("id", parsed.data.id);

  if (error) {
    console.error("Update pendapatan lain error:", error);
    return { error: "Gagal mengubah pendapatan lain: " + error.message };
  }

  await logActivity(supabase, {
    aksi: "UPDATE",
    entitas: "pendapatan_lain",
    deskripsi: buildDeskripsi({
      aksi: "UPDATE",
      entitas: "pendapatan_lain",
      data_lama: existing as unknown as Record<string, unknown>,
      data_baru: newData as unknown as Record<string, unknown>,
    }),
    data_lama: existing as unknown as Record<string, unknown>,
    data_baru: newData as unknown as Record<string, unknown>,
  });

  revalidatePendapatan();
  return { success: true };
}

export async function voidPendapatanLain(id: string, alasan: string) {
  const { supabase, pengguna } = await getAuthUser();
  if (!supabase) return { error: "Sesi Anda telah berakhir. Silakan masuk kembali." };
  const err = requireAdmin(pengguna);
  if (err) return { error: err };
  if (!id) return { error: "ID pendapatan tidak valid" };
  if (!alasan.trim()) return { error: "Alasan pembatalan wajib diisi" };

  const { data: existing, error: fetchError } = await supabase
    .from("pendapatan_lain")
    .select("id, status, nama_pendapatan, jumlah, tanggal")
    .eq("id", id)
    .single();

  if (fetchError || !existing) return { error: "Pendapatan tidak ditemukan" };
  if (existing.status === "DIBATALKAN") {
    return { error: "Pendapatan sudah dibatalkan sebelumnya" };
  }

  const { error } = await supabase
    .from("pendapatan_lain")
    .update({
      status: "DIBATALKAN",
      voided_at: new Date().toISOString(),
      voided_by: pengguna!.id,
      alasan_void: alasan.trim(),
    })
    .eq("id", id);

  if (error) {
    console.error("Void pendapatan lain error:", error);
    return { error: "Gagal membatalkan pendapatan: " + error.message };
  }

  await logActivity(supabase, {
    aksi: "DELETE",
    entitas: "pendapatan_lain",
    deskripsi: `Membatalkan Pendapatan Lain '${existing.nama_pendapatan}' (${new Intl.NumberFormat("id-ID").format(Number(existing.jumlah))}): ${alasan.trim()}`,
    data_lama: {
      id: existing.id,
      nama_pendapatan: existing.nama_pendapatan,
      jumlah: existing.jumlah,
      tanggal: existing.tanggal,
      alasan_void: alasan.trim(),
    } as unknown as Record<string, unknown>,
  });

  revalidatePendapatan();
  return { success: true };
}
