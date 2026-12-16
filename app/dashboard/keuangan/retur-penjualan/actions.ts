"use server";

import { createClient } from "@/lib/supabase/server";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { fetchAllRows } from "@/lib/supabase/fetch-all";
import { logActivity } from "@/lib/activity-log";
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

export type ReturPenjualanDetail = {
  id: string;
  id_produk: number;
  nama_produk: string;
  qty_retur: number;
  nilai_retur: number;
  harga_pokok_satuan: number;
  total_hpp: number;
};

export type ReturPenjualanRow = {
  id: string;
  no_retur: string;
  tgl_retur: string;
  id_transaksi: number;
  no_transaksi: string;
  metode_refund: "Tunai" | "Transfer" | "QRIS";
  total_nilai: number;
  total_hpp: number;
  keterangan: string | null;
  status: "AKTIF" | "DIBATALKAN";
  voided_at: string | null;
  alasan_void: string | null;
  details: ReturPenjualanDetail[];
};

export type TransaksiReturItem = {
  id_detail: number;
  id_produk: number;
  nama_produk: string;
  satuan_nama: string;
  qty_terjual: number;
  qty_sudah_retur: number;
  sisa_qty: number;
  nilai_satuan: number;
};

export type TransaksiReturOption = {
  id: number;
  no_transaksi: string;
  tgl_transaksi: string;
  total: number;
  metode_bayar_nama: string;
  items: TransaksiReturItem[];
};

const createSchema = z.object({
  id_transaksi: z.number().int().positive("Transaksi tidak valid"),
  items: z
    .array(
      z.object({
        id_detail: z.number().int().positive(),
        qty_retur: z.number().positive("Qty retur harus lebih dari 0"),
      })
    )
    .min(1, "Pilih minimal satu barang yang diretur"),
  metode_refund: z.enum(["Tunai", "Transfer", "QRIS"]),
  keterangan: z.string().optional(),
});

type ApiRel<T> = T | T[] | null;

function firstRel<T>(rel: ApiRel<T>): T | null {
  if (Array.isArray(rel)) return rel[0] ?? null;
  return rel ?? null;
}

export async function getReturPenjualanList() {
  const { supabase, pengguna } = await getAuthUser();
  if (!supabase) return { error: "Sesi Anda telah berakhir. Silakan masuk kembali." };
  const err = requireAdmin(pengguna);
  if (err) return { error: err };

  const rows = await fetchAllRows<{
    id: string;
    no_retur: string;
    tgl_retur: string;
    id_transaksi: number;
    metode_refund: "Tunai" | "Transfer" | "QRIS";
    total_nilai: number;
    total_hpp: number;
    keterangan: string | null;
    status: "AKTIF" | "DIBATALKAN";
    voided_at: string | null;
    alasan_void: string | null;
    transaksi_keluar: ApiRel<{ no_transaksi: string | number }>;
    detail_retur_penjualan: ApiRel<{
      id: string;
      id_produk: number;
      qty_retur: number;
      nilai_retur: number;
      harga_pokok_satuan: number;
      total_hpp: number;
      produk: ApiRel<{ nama_produk: string }>;
    }>;
  }>(supabase, (db, from, to) =>
    db
      .from("retur_penjualan")
      .select(
        "id, no_retur, tgl_retur, id_transaksi, metode_refund, total_nilai, total_hpp, keterangan, status, voided_at, alasan_void, transaksi_keluar!retur_penjualan_id_transaksi_fkey(no_transaksi), detail_retur_penjualan(id, id_produk, qty_retur, nilai_retur, harga_pokok_satuan, total_hpp, produk(nama_produk))"
      )
      .order("tgl_retur", { ascending: false })
      .order("created_at", { ascending: false })
      .range(from, to)
  ).catch((error) => {
    console.error("Get retur penjualan list error:", error);
    return null;
  });

  if (rows == null) return { error: "Gagal memuat data retur penjualan" };

  const data: ReturPenjualanRow[] = rows.map((r) => {
    const tx = firstRel(r.transaksi_keluar);
    const detailsRaw = Array.isArray(r.detail_retur_penjualan)
      ? r.detail_retur_penjualan
      : r.detail_retur_penjualan
        ? [r.detail_retur_penjualan]
        : [];
    return {
      id: r.id,
      no_retur: r.no_retur,
      tgl_retur: r.tgl_retur,
      id_transaksi: Number(r.id_transaksi),
      no_transaksi: String(tx?.no_transaksi ?? "-"),
      metode_refund: r.metode_refund,
      total_nilai: Number(r.total_nilai || 0),
      total_hpp: Number(r.total_hpp || 0),
      keterangan: r.keterangan,
      status: r.status,
      voided_at: r.voided_at,
      alasan_void: r.alasan_void,
      details: detailsRaw.map((d) => ({
        id: d.id,
        id_produk: Number(d.id_produk),
        nama_produk: firstRel(d.produk)?.nama_produk ?? "-",
        qty_retur: Number(d.qty_retur || 0),
        nilai_retur: Number(d.nilai_retur || 0),
        harga_pokok_satuan: Number(d.harga_pokok_satuan || 0),
        total_hpp: Number(d.total_hpp || 0),
      })),
    };
  });

  return { data };
}

export async function getTransaksiReturOptions() {
  const { supabase, pengguna } = await getAuthUser();
  if (!supabase) return { error: "Sesi Anda telah berakhir. Silakan masuk kembali." };
  const err = requireAdmin(pengguna);
  if (err) return { error: err };

  const { data: transaksi, error } = await supabase
    .from("transaksi_keluar")
    .select(
      "id, no_transaksi, tgl_transaksi, total, metode_bayar(nama), detail_transaksi_keluar(id, id_produk, qty, jumlah, produk(nama_produk, satuan:id_satuan(nama)))"
    )
    .eq("status", "berhasil")
    .order("tgl_transaksi", { ascending: false })
    .limit(50);

  if (error) {
    console.error("Get transaksi retur options error:", error);
    return { error: "Gagal memuat transaksi penjualan" };
  }

  let sudahRetur: Array<{ id_detail_transaksi: number; qty_retur: number }> = [];
  try {
    sudahRetur = await fetchAllRows(supabase, (db, from, to) =>
      db
        .from("detail_retur_penjualan")
        .select("id_detail_transaksi, qty_retur, retur_penjualan!inner(status)")
        .eq("retur_penjualan.status", "AKTIF")
        .range(from, to)
    );
  } catch (e) {
    console.error("Get returned qty error:", e);
    sudahRetur = [];
  }

  const returMap = new Map<number, number>();
  for (const r of sudahRetur || []) {
    const key = Number(r.id_detail_transaksi);
    returMap.set(key, (returMap.get(key) ?? 0) + Number(r.qty_retur || 0));
  }

  const options: TransaksiReturOption[] = [];
  for (const tx of transaksi ?? []) {
    const detailsRaw = Array.isArray(tx.detail_transaksi_keluar)
      ? tx.detail_transaksi_keluar
      : tx.detail_transaksi_keluar
        ? [tx.detail_transaksi_keluar]
        : [];
    const items: TransaksiReturItem[] = [];
    for (const d of detailsRaw as Array<{
      id: number;
      id_produk: number;
      qty: number;
      jumlah: number;
      produk: ApiRel<{ nama_produk: string; satuan?: ApiRel<{ nama?: string }> }>;
    }>) {
      const qty = Number(d.qty || 0);
      if (qty <= 0) continue;
      const sudah = returMap.get(Number(d.id)) ?? 0;
      const sisa = Math.max(qty - sudah, 0);
      if (sisa <= 0.0005) continue;
      const produk = firstRel(d.produk);
      const satuan = firstRel(produk?.satuan);
      items.push({
        id_detail: Number(d.id),
        id_produk: Number(d.id_produk),
        nama_produk: produk?.nama_produk ?? "-",
        satuan_nama: satuan?.nama ?? "",
        qty_terjual: qty,
        qty_sudah_retur: sudah,
        sisa_qty: sisa,
        nilai_satuan: Math.round((Number(d.jumlah || 0) / qty) * 100) / 100,
      });
    }
    if (items.length === 0) continue;
    const metode = firstRel(tx.metode_bayar as ApiRel<{ nama: string }>);
    options.push({
      id: Number(tx.id),
      no_transaksi: String(tx.no_transaksi),
      tgl_transaksi: tx.tgl_transaksi,
      total: Number(tx.total || 0),
      metode_bayar_nama: metode?.nama ?? "Tunai",
      items,
    });
  }

  return { data: options };
}

export async function createReturPenjualan(input: z.infer<typeof createSchema>) {
  const { supabase, pengguna } = await getAuthUser();
  if (!supabase) return { error: "Sesi Anda telah berakhir. Silakan masuk kembali." };
  const err = requireAdmin(pengguna);
  if (err) return { error: err };

  const parsed = createSchema.safeParse(input);
  if (!parsed.success) {
    return { error: parsed.error.issues.map((i) => i.message).join(". ") };
  }

  const { data, error } = await supabase.rpc("process_retur_penjualan", {
    p_id_transaksi: parsed.data.id_transaksi,
    p_items: parsed.data.items,
    p_id_pengguna: pengguna!.id,
    p_metode_refund: parsed.data.metode_refund,
    p_keterangan: parsed.data.keterangan?.trim() || null,
  });

  if (error) {
    console.error("Create retur penjualan error:", error);
    return { error: "Gagal memproses retur penjualan. Silakan coba lagi." };
  }
  const result = data as {
    error?: string;
    success?: boolean;
    id?: string;
    no_retur?: string;
    total_nilai?: number;
  } | null;
  if (result?.error) return { error: result.error };

  await logActivity(supabase, {
    aksi: "CREATE",
    entitas: "retur_penjualan",
    deskripsi: `Retur penjualan ${result?.no_retur ?? ""} untuk transaksi #${parsed.data.id_transaksi}: total Rp ${new Intl.NumberFormat("id-ID").format(Number(result?.total_nilai || 0))}, refund ${parsed.data.metode_refund}`,
    data_baru: {
      no_retur: result?.no_retur,
      id_transaksi: parsed.data.id_transaksi,
      total_nilai: result?.total_nilai,
      metode_refund: parsed.data.metode_refund,
      items: parsed.data.items,
    } as unknown as Record<string, unknown>,
  });

  revalidatePath("/dashboard/keuangan/retur-penjualan");
  revalidatePath("/dashboard/keuangan/kas-admin");
  revalidatePath("/dashboard/keuangan/arus-kas");
  revalidatePath("/dashboard/laporan/laba-rugi");
  revalidatePath("/dashboard/laporan/neraca");
  revalidatePath("/dashboard/laporan/kas");
  revalidatePath("/dashboard");
  return { success: true, data: result };
}

export async function voidReturPenjualan(id: string, alasan: string) {
  const { supabase, pengguna } = await getAuthUser();
  if (!supabase) return { error: "Sesi Anda telah berakhir. Silakan masuk kembali." };
  const err = requireAdmin(pengguna);
  if (err) return { error: err };
  if (!id) return { error: "ID retur tidak valid" };
  if (!alasan.trim()) return { error: "Alasan pembatalan wajib diisi" };

  const { data, error } = await supabase.rpc("void_retur_penjualan", {
    p_id_retur: id,
    p_id_pengguna: pengguna!.id,
    p_alasan: alasan.trim(),
  });

  if (error) {
    console.error("Void retur penjualan error:", error);
    return { error: "Gagal membatalkan retur penjualan. Silakan coba lagi." };
  }
  const result = data as { error?: string; success?: boolean } | null;
  if (result?.error) return { error: result.error };

  await logActivity(supabase, {
    aksi: "DELETE",
    entitas: "retur_penjualan",
    deskripsi: `Membatalkan retur penjualan ID ${id}: ${alasan.trim()}`,
    data_lama: { id, alasan_void: alasan.trim() } as unknown as Record<string, unknown>,
  });

  revalidatePath("/dashboard/keuangan/retur-penjualan");
  revalidatePath("/dashboard/keuangan/kas-admin");
  revalidatePath("/dashboard/keuangan/arus-kas");
  revalidatePath("/dashboard/laporan/laba-rugi");
  revalidatePath("/dashboard/laporan/neraca");
  revalidatePath("/dashboard/laporan/kas");
  revalidatePath("/dashboard");
  return { success: true };
}

