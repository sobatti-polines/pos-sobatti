"use server";

import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { revalidatePath, revalidateTag } from "next/cache";
import { logActivity, buildDeskripsi } from "@/lib/activity-log";
import { isOwnerLike } from "@/lib/roles";
import { fetchAllRows } from "@/lib/supabase/fetch-all";

/* ------------------------------------------------------------------ */
/*  Auth helpers                                                        */
/* ------------------------------------------------------------------ */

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
  if (!pengguna) return "Unauthorized";
  if (!isOwnerLike(pengguna.level)) {
    return "Akses ditolak — hanya OWNER";
  }
  return null;
}

/* ------------------------------------------------------------------ */
/*  Format no_sesi: OP-YYYYMMDD-NN                                     */
/* ------------------------------------------------------------------ */

function todayStr(): string {
  return new Date().toLocaleDateString("sv-SE", { timeZone: "Asia/Jakarta" });
}

async function generateNoSesi(
  supabase: Awaited<ReturnType<typeof createClient>>,
  tgl: string
): Promise<string> {
  const prefix = `OP-${tgl.replace(/-/g, "")}-`;

  const { data } = await supabase
    .from("sesi_stok_opname")
    .select("no_sesi")
    .like("no_sesi", `${prefix}%`)
    .order("no_sesi", { ascending: false })
    .limit(1);

  let next = 1;
  if (data && data.length > 0) {
    const last = data[0].no_sesi;
    const parts = last.split("-");
    const lastNum = parseInt(parts[parts.length - 1], 10);
    if (!isNaN(lastNum)) next = lastNum + 1;
  }

  return `${prefix}${String(next).padStart(2, "0")}`;
}

/* ------------------------------------------------------------------ */
/*  1. createSesiOpname                                                 */
/* ------------------------------------------------------------------ */

export async function createSesiOpname(input: {
  tgl_sesi?: string;
  keterangan?: string;
}) {
  const { supabase, pengguna } = await getAuthUser();
  if (!supabase) return { error: "Unauthorized" };

  const err = requireAdmin(pengguna);
  if (err) return { error: err };

  const tgl = input.tgl_sesi || todayStr();
  const no_sesi = await generateNoSesi(supabase, tgl);

  const { data, error } = await supabase
    .from("sesi_stok_opname")
    .insert({
      no_sesi,
      tgl_sesi: tgl,
      status: "DRAFT",
      id_pengguna: pengguna!.id,
      keterangan: input.keterangan || null,
    })
    .select("id, no_sesi")
    .single();

  if (error) {
    console.error("Create sesi opname error:", error);
    return { error: "Gagal membuat sesi opname: " + error.message };
  }

  await logActivity(supabase, {
    aksi: "CREATE",
    entitas: "sesi_stok_opname",
    deskripsi: buildDeskripsi({
      aksi: "CREATE",
      entitas: "sesi_stok_opname",
      data_baru: { no_sesi, tgl_sesi: tgl } as unknown as Record<string, unknown>,
    }),
    data_baru: { no_sesi, tgl_sesi: tgl } as unknown as Record<string, unknown>,
  });

  return { success: true, id: data.id, no_sesi: data.no_sesi };
}

/* ------------------------------------------------------------------ */
/*  2. saveOpnameDraft                                                  */
/* ------------------------------------------------------------------ */

export type OpnameDraftItem = {
  id: number;
  id_produk: number;
  stok_sistem: number;
  stok_sistem_gudang: number;
  stok_fisik: number;
  stok_fisik_gudang: number;
  klasifikasi: string;
  keterangan: string;
};

async function fetchOpnameItems(
  supabase: Awaited<ReturnType<typeof createClient>>,
  id_sesi: string
): Promise<OpnameDraftItem[]> {
  const rows = await fetchAllRows<{
    id: number;
    id_produk: number;
    stok_sistem: number | null;
    stok_sistem_gudang: number | null;
    stok_fisik: number | null;
    stok_fisik_gudang: number | null;
    klasifikasi: string | null;
    keterangan: string | null;
  }>(supabase, (db, from, to) =>
    db
      .from("stok_opname")
      .select("id, id_produk, stok_sistem, stok_sistem_gudang, stok_fisik, stok_fisik_gudang, klasifikasi, keterangan")
      .eq("id_sesi", id_sesi)
      .order("id")
      .range(from, to)
  );

  return (rows ?? []).map((r) => ({
    id: r.id,
    id_produk: r.id_produk,
    stok_sistem: r.stok_sistem ?? 0,
    stok_sistem_gudang: r.stok_sistem_gudang ?? 0,
    stok_fisik: r.stok_fisik ?? 0,
    stok_fisik_gudang: r.stok_fisik_gudang ?? 0,
    klasifikasi: r.klasifikasi || "",
    keterangan: r.keterangan || "",
  }));
}

export async function saveOpnameDraft(input: {
  id_sesi: string;
  items: Array<{
    id_produk: number;
    stok_fisik: number;
    stok_fisik_gudang: number;
    klasifikasi?: string | null;
    keterangan?: string;
  }>;
}) {
  const { supabase, pengguna } = await getAuthUser();
  if (!supabase) return { error: "Unauthorized" };

  const err = requireAdmin(pengguna);
  if (err) return { error: err };

  // Verify sesi is DRAFT
  const { data: sesi } = await supabase
    .from("sesi_stok_opname")
    .select("id, status")
    .eq("id", input.id_sesi)
    .single();

  if (!sesi) return { error: "Sesi opname tidak ditemukan" };
  if (sesi.status !== "DRAFT") return { error: "Sesi sudah diproses — tidak bisa diedit" };

  const validItems = input.items.filter((item) => item.id_produk > 0);
  if (validItems.length === 0) {
    return { error: "Tidak ada data valid untuk disimpan" };
  }

  // Validasi server-side: produk ganda dan angka fisik.
  const seen = new Set<number>();
  for (const item of validItems) {
    if (seen.has(item.id_produk)) {
      return { error: "Ada produk yang sama lebih dari satu baris" };
    }
    seen.add(item.id_produk);
    if (typeof item.stok_fisik !== "number" || !Number.isFinite(item.stok_fisik) || item.stok_fisik < 0) {
      return { error: "Fisik Display harus angka 0 atau lebih" };
    }
    if (typeof item.stok_fisik_gudang !== "number" || !Number.isFinite(item.stok_fisik_gudang) || item.stok_fisik_gudang < 0) {
      return { error: "Fisik Gudang harus angka 0 atau lebih" };
    }
  }

  // Produk yang sudah dihapus dari inventory jangan menggagalkan simpan
  // seluruh draft. Baris tersebut dilewati dan id-nya dikembalikan ke client
  // agar datanya tetap bisa diekspor/dihapus tanpa kehilangan baris lain.
  const admin = await createAdminClient();
  const existingIds = new Set<number>();
  for (let i = 0; i < validItems.length; i += 200) {
    const chunk = validItems.slice(i, i + 200).map((item) => item.id_produk);
    const { data } = await admin.from("produk").select("id").in("id", chunk);
    for (const row of data ?? []) existingIds.add(row.id);
  }
  const validProductItems = validItems.filter((item) => existingIds.has(item.id_produk));
  const missingIds = validItems
    .filter((item) => !existingIds.has(item.id_produk))
    .map((item) => item.id_produk);

  if (validProductItems.length === 0) {
    const items = await fetchOpnameItems(supabase, input.id_sesi);
    return { success: true, total_item: items.length, items, missing_ids: missingIds };
  }

  // Simpan atomik lewat RPC (satu transaksi). Jika migration RPC belum
  // diterapkan, pakai jalur lama agar fitur tetap jalan.
  const { data: rpcData, error: rpcError } = await admin.rpc(
    "save_stok_opname_draft",
    {
      p_id_sesi: input.id_sesi,
      p_items: validProductItems.map((item) => ({
        id_produk: item.id_produk,
        stok_fisik: item.stok_fisik,
        stok_fisik_gudang: item.stok_fisik_gudang,
        klasifikasi: item.klasifikasi || null,
        keterangan: item.keterangan || null,
      })),
    }
  );

  if (!rpcError) {
    if (rpcData?.error) return { error: rpcData.error };
    // RPC baru juga bisa menemukan produk yang terhapus tepat setelah
    // pengecekan di atas.
    const rpcMissing: number[] = Array.isArray(rpcData?.missing_ids)
      ? rpcData.missing_ids.map((v: unknown) => Number(v)).filter((v: number) => Number.isFinite(v))
      : [];
    const allMissing = [...new Set([...missingIds, ...rpcMissing])];
    // Jangan revalidate halaman draft yang sedang dibuka: auto-save berjalan
    // tiap detik dan revalidasi memicu render ulang seluruh katalog produk.
    revalidatePath("/dashboard/inventory/stock-opname/history");
    const items = await fetchOpnameItems(supabase, input.id_sesi);
    return {
      success: true,
      total_item: rpcData?.total_item ?? validProductItems.length,
      items,
      missing_ids: allMissing,
    };
  }

  const rpcMissing =
    rpcError.code === "PGRST202" || rpcError.code === "42883";
  if (!rpcMissing) {
    console.error("Save draft opname RPC error:", rpcError);
    return { error: "Gagal menyimpan draft: " + rpcError.message };
  }

  // Fallback bila RPC belum tersedia: upsert per produk, jangan hapus
  // baris produk milik akun lain di sesi yang sama.
  // Fetch current stok & harga_pokok_avco for snapshot
  const productIds = validProductItems.map((i) => i.id_produk);
  // .in() bisa mengembalikan >1000 baris; ambil bertahap per 200 id.
  const produkRows: Array<{ id: number; stok: number | null; stok_gudang: number | null; harga_pokok_avco: number | null }> = [];
  for (let i = 0; i < productIds.length; i += 200) {
    const chunk = productIds.slice(i, i + 200);
    const { data } = await supabase
      .from("produk")
      .select("id, stok, stok_gudang, harga_pokok_avco")
      .in("id", chunk);
    produkRows.push(...(data ?? []));
  }

  const produkMap = new Map(
    produkRows.map((p) => [p.id, p])
  );

  // Peta baris yang sudah ada agar produk yang sama di-update, bukan diduplikasi.
  const existingRows = await fetchAllRows<{ id: number; id_produk: number }>(supabase, (db, from, to) =>
    db
      .from("stok_opname")
      .select("id, id_produk")
      .eq("id_sesi", input.id_sesi)
      .order("id")
      .range(from, to)
  );
  const existingByProduk = new Map<number, number>();
  for (const r of existingRows ?? []) existingByProduk.set(r.id_produk, r.id);

  for (const item of validProductItems) {
    const produk = produkMap.get(item.id_produk);
    const stokSistem = produk?.stok ?? 0;
    const stokSistemGudang = produk?.stok_gudang ?? 0;
    const hargaSnap = produk?.harga_pokok_avco ?? 0;
    const selisih = item.stok_fisik - stokSistem;
    const selisihGudang = item.stok_fisik_gudang - stokSistemGudang;

    const fields = {
      tgl_opname: todayStr(),
      stok_sistem: stokSistem,
      stok_fisik: item.stok_fisik,
      selisih,
      stok_sistem_gudang: stokSistemGudang,
      stok_fisik_gudang: item.stok_fisik_gudang,
      selisih_gudang: selisihGudang,
      klasifikasi: item.klasifikasi || null,
      harga_pokok_snap: hargaSnap,
      keterangan: item.keterangan || null,
      id_pengguna: pengguna!.id,
    };

    const existingId = existingByProduk.get(item.id_produk);
    const { error: saveError } = existingId
      ? await supabase.from("stok_opname").update(fields).eq("id", existingId)
      : await supabase.from("stok_opname").insert({
          id_sesi: input.id_sesi,
          id_produk: item.id_produk,
          ...fields,
        });

    if (saveError) {
      console.error("Save draft opname error:", saveError);
      return { error: "Gagal menyimpan draft: " + saveError.message };
    }
  }

  // Update sesi totals dari seluruh baris sesi (gabungan display + gudang)
  const allRows = await fetchAllRows<{
    selisih: number | null;
    selisih_gudang: number | null;
    harga_pokok_snap: number | null;
  }>(supabase, (db, from, to) =>
    db
      .from("stok_opname")
      .select("selisih, selisih_gudang, harga_pokok_snap")
      .eq("id_sesi", input.id_sesi)
      .order("id")
      .range(from, to)
  );
  const totalItem = allRows?.length ?? 0;
  const totalSelisih = (allRows ?? []).reduce(
    (sum, r) => sum + (r.selisih ?? 0) + (r.selisih_gudang ?? 0),
    0
  );
  const totalNilai = (allRows ?? []).reduce(
    (sum, r) =>
      sum + ((r.selisih ?? 0) + (r.selisih_gudang ?? 0)) * (r.harga_pokok_snap ?? 0),
    0
  );

  await supabase
    .from("sesi_stok_opname")
    .update({ total_item: totalItem, total_selisih: totalSelisih, total_nilai: totalNilai })
    .eq("id", input.id_sesi);

  revalidatePath("/dashboard/inventory/stock-opname/history");
  const items = await fetchOpnameItems(supabase, input.id_sesi);
  return { success: true, total_item: totalItem, items, missing_ids: missingIds };
}

/* ------------------------------------------------------------------ */
/*  3. refreshSnapshot — update stok_sistem ke stok terkini             */
/* ------------------------------------------------------------------ */

export async function refreshSnapshot(id_sesi: string) {
  const { supabase, pengguna } = await getAuthUser();
  if (!supabase) return { error: "Unauthorized" };

  const err = requireAdmin(pengguna);
  if (err) return { error: err };

  // Get all items in sesi (bisa >1000 baris)
  const items = await fetchAllRows<{ id: number; id_produk: number }>(supabase, (db, from, to) =>
    db
      .from("stok_opname")
      .select("id, id_produk")
      .eq("id_sesi", id_sesi)
      .order("id")
      .range(from, to)
  );

  if (!items || items.length === 0) return { error: "Tidak ada item dalam sesi" };

  // Fetch current stok (bertahap per 200 id agar tidak terpotong 1000 baris)
  const productIds = items.map((i) => i.id_produk);
  const produkRows: Array<{ id: number; stok: number | null; stok_gudang: number | null; harga_pokok_avco: number | null }> = [];
  for (let i = 0; i < productIds.length; i += 200) {
    const chunk = productIds.slice(i, i + 200);
    const { data } = await supabase
      .from("produk")
      .select("id, stok, stok_gudang, harga_pokok_avco")
      .in("id", chunk);
    produkRows.push(...(data ?? []));
  }

  const produkMap = new Map((produkRows ?? []).map((p) => [p.id, { stok: p.stok ?? 0, stok_gudang: p.stok_gudang ?? 0 }]));
  const snapshots: Record<string, { stok: number; stok_gudang: number }> = {};
  for (const p of produkRows ?? []) {
    snapshots[String(p.id)] = { stok: p.stok ?? 0, stok_gudang: p.stok_gudang ?? 0 };
  }

  // Update each row (stok sistem, selisih, dan harga pokok snap)
  const hargaMap = new Map((produkRows ?? []).map((p) => [p.id, p.harga_pokok_avco ?? 0]));
  const fullItems = await fetchAllRows<{ id: number; id_produk: number; stok_fisik: number | null; stok_fisik_gudang: number | null }>(supabase, (db, from, to) =>
    db
      .from("stok_opname")
      .select("id, id_produk, stok_fisik, stok_fisik_gudang")
      .eq("id_sesi", id_sesi)
      .order("id")
      .range(from, to)
  );

  for (const item of fullItems ?? []) {
    const prod = produkMap.get(item.id_produk) ?? { stok: 0, stok_gudang: 0 };
    const selisih = (item.stok_fisik ?? 0) - prod.stok;
    const selisihGudang = (item.stok_fisik_gudang ?? 0) - prod.stok_gudang;
    await supabase
      .from("stok_opname")
      .update({
        stok_sistem: prod.stok,
        stok_sistem_gudang: prod.stok_gudang,
        selisih,
        selisih_gudang: selisihGudang,
        harga_pokok_snap: hargaMap.get(item.id_produk) ?? 0,
      })
      .eq("id", item.id);
  }

  // Recalculate selisih
  const updatedItems = await fetchAllRows<{ id: number; stok_sistem: number | null; stok_fisik: number | null; stok_sistem_gudang: number | null; stok_fisik_gudang: number | null; harga_pokok_snap: number | null }>(supabase, (db, from, to) =>
    db
      .from("stok_opname")
      .select("id, stok_sistem, stok_fisik, stok_sistem_gudang, stok_fisik_gudang, harga_pokok_snap")
      .eq("id_sesi", id_sesi)
      .order("id")
      .range(from, to)
  );

  if (updatedItems) {
    for (const item of updatedItems) {
      const selisih = (item.stok_fisik ?? 0) - (item.stok_sistem ?? 0);
      const selisihGudang = (item.stok_fisik_gudang ?? 0) - (item.stok_sistem_gudang ?? 0);
      await supabase
        .from("stok_opname")
        .update({ selisih, selisih_gudang: selisihGudang })
        .eq("id", item.id);
    }

    const totalSelisih = updatedItems.reduce(
      (sum, i) => sum + ((i.stok_fisik ?? 0) - (i.stok_sistem ?? 0)) + ((i.stok_fisik_gudang ?? 0) - (i.stok_sistem_gudang ?? 0)),
      0
    );
    const totalNilai = updatedItems.reduce(
      (sum, i) =>
        sum + (((i.stok_fisik ?? 0) - (i.stok_sistem ?? 0)) + ((i.stok_fisik_gudang ?? 0) - (i.stok_sistem_gudang ?? 0))) * (i.harga_pokok_snap ?? 0),
      0
    );

    await supabase
      .from("sesi_stok_opname")
      .update({ total_selisih: totalSelisih, total_nilai: totalNilai })
      .eq("id", id_sesi);
  }

  revalidatePath("/dashboard/inventory/stock-opname");
  return { success: true, snapshots };
}

/* ------------------------------------------------------------------ */
/*  4. applyOpname — final apply via RPC                                */
/* ------------------------------------------------------------------ */

export async function applyOpname(id_sesi: string) {
  const { supabase, pengguna } = await getAuthUser();
  if (!supabase) return { error: "Unauthorized" };

  const err = requireAdmin(pengguna);
  if (err) return { error: err };

  const admin = await createAdminClient();
  const { data, error: rpcError } = await admin.rpc(
    "process_stok_opname_apply",
    { p_id_sesi: id_sesi }
  );

  if (rpcError) {
    console.error("Apply opname RPC error:", rpcError);
    return { error: "Gagal menerapkan opname: " + rpcError.message };
  }

  if (data?.error) {
    return { error: data.error };
  }

  await logActivity(supabase, {
    aksi: "UPDATE",
    entitas: "sesi_stok_opname",
    deskripsi: buildDeskripsi({
      aksi: "UPDATE",
      entitas: "sesi_stok_opname",
      id_entitas: 0,
      data_baru: { id_sesi, result: data } as unknown as Record<string, unknown>,
    }),
    data_baru: { id_sesi, result: data } as unknown as Record<string, unknown>,
  });

  revalidatePath("/dashboard/inventory/stock-opname");
  revalidatePath("/dashboard/inventory/stock-opname/history");
  // Non-blocking: pengguna tidak menunggu refetch seluruh katalog produk.
  revalidateTag("inventory-products", "max");
  return { success: true, ...data };
}

/* ------------------------------------------------------------------ */
/*  5. batalkanOpname — cancel DRAFT sesi                               */
/* ------------------------------------------------------------------ */

export async function batalkanOpname(id_sesi: string) {
  const { supabase, pengguna } = await getAuthUser();
  if (!supabase) return { error: "Unauthorized" };

  const err = requireAdmin(pengguna);
  if (err) return { error: err };

  const admin = await createAdminClient();
  const { data, error: rpcError } = await admin.rpc(
    "batalkan_sesi_stok_opname",
    { p_id_sesi: id_sesi }
  );

  if (rpcError) {
    console.error("Batalkan opname RPC error:", rpcError);
    return { error: "Gagal membatalkan sesi: " + rpcError.message };
  }

  if (data?.error) {
    return { error: data.error };
  }

  await logActivity(supabase, {
    aksi: "DELETE",
    entitas: "sesi_stok_opname",
    deskripsi: buildDeskripsi({
      aksi: "DELETE",
      entitas: "sesi_stok_opname",
      id_entitas: 0,
      data_lama: { id_sesi } as unknown as Record<string, unknown>,
    }),
    data_lama: { id_sesi } as unknown as Record<string, unknown>,
  });

  revalidatePath("/dashboard/inventory/stock-opname");
  return { success: true };
}

/* ------------------------------------------------------------------ */
/*  6. hapusBarisOpname — delete single row from DRAFT sesi             */
/* ------------------------------------------------------------------ */

export async function hapusBarisOpname(id_baris: number) {
  const { supabase, pengguna } = await getAuthUser();
  if (!supabase) return { error: "Unauthorized" };

  const err = requireAdmin(pengguna);
  if (err) return { error: err };

  // Check sesi status
  const { data: baris } = await supabase
    .from("stok_opname")
    .select("id_sesi, sesi_stok_opname(status)")
    .eq("id", id_baris)
    .single();

  if (!baris) return { success: true };

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const sesiStatus = (baris as any).sesi_stok_opname?.status;
  if (sesiStatus && sesiStatus !== "DRAFT") {
    return { error: "Hanya baris dari sesi DRAFT yang bisa dihapus" };
  }

  await supabase.from("stok_opname").delete().eq("id", id_baris);

  revalidatePath("/dashboard/inventory/stock-opname");
  return { success: true };
}

/* ------------------------------------------------------------------ */
/*  7. hapusSemuaBarisOpname — kosongkan semua baris DRAFT sesi         */
/* ------------------------------------------------------------------ */

export async function hapusSemuaBarisOpname(id_sesi: string) {
  const { supabase, pengguna } = await getAuthUser();
  if (!supabase) return { error: "Unauthorized" };

  const err = requireAdmin(pengguna);
  if (err) return { error: err };

  const { data: sesi } = await supabase
    .from("sesi_stok_opname")
    .select("id, status")
    .eq("id", id_sesi)
    .single();

  if (!sesi) return { error: "Sesi opname tidak ditemukan" };
  if (sesi.status !== "DRAFT") return { error: "Sesi sudah diproses — tidak bisa diedit" };

  const { error: deleteError } = await supabase
    .from("stok_opname")
    .delete()
    .eq("id_sesi", id_sesi);

  if (deleteError) {
    console.error("Hapus semua baris opname error:", deleteError);
    return { error: "Gagal menghapus baris opname: " + deleteError.message };
  }

  await supabase
    .from("sesi_stok_opname")
    .update({ total_item: 0, total_selisih: 0, total_nilai: 0 })
    .eq("id", id_sesi);

  revalidatePath("/dashboard/inventory/stock-opname");
  return { success: true };
}
