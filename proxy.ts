import { createServerClient } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";
import { isAdminKeuangan, isAdminOperasional, isAttendanceOnlyRole } from "@/lib/roles";

const KASIR_ALLOWED = ["/pos", "/dashboard/transactions", "/dashboard/tutup-kasir", "/dashboard/buka-kasir", "/dashboard/attendance/scan", "/dashboard/attendance/history", "/dashboard/jadwal-saya"];
const ATTENDANCE_ONLY_ALLOWED = ["/dashboard", "/dashboard/attendance/scan", "/dashboard/attendance/history", "/dashboard/jadwal-saya"];

// Admin Operasional: operasional gudang + riwayat transaksi. Tanpa harga modal,
// omset, laba rugi, dan menu manajemen lain.
const ADMIN_OPERASIONAL_ALLOWED = [
  "/dashboard",
  "/dashboard/transactions",
  "/dashboard/inventory",
  "/dashboard/inventory/stock-in",
  "/dashboard/inventory/stock-in/history",
  "/dashboard/inventory/stock-in/retur",
  "/dashboard/inventory/stock-in/retur/history",
  "/dashboard/inventory/pindah-barang",
  "/dashboard/reports",
  "/dashboard/settings",
  "/dashboard/support",
  "/dashboard/attendance/scan",
  "/dashboard/attendance/history",
  "/dashboard/jadwal-saya",
];

// Admin Keuangan: semua laporan keuangan, tetap tanpa manajemen master data.
const ADMIN_KEUANGAN_ALLOWED = [
  ...ADMIN_OPERASIONAL_ALLOWED,
  "/dashboard/inventory/stock-in/retur",
  "/dashboard/inventory/stock-in/retur/history",
  "/dashboard/inventory/stock-in/tentukan-harga",
  "/dashboard/laporan/laba-rugi",
  "/dashboard/laporan/neraca",
  "/dashboard/laporan/pergerakan-harga",
  "/dashboard/laporan/kas",
  "/dashboard/laporan/analisis-produk",
  "/dashboard/keuangan/arus-kas",
  "/dashboard/keuangan/kas-admin",
  "/dashboard/keuangan/pengeluaran",
  "/dashboard/keuangan/retur-penjualan",
  "/dashboard/keuangan/pendapatan-lain",
  "/dashboard/laporan-kasir",
  "/dashboard/settings/keuangan",
  "/dashboard/label-generator",
  "/dashboard/product-label",
];

// Halaman cetak dokumen barang masuk (punya segmen dinamis) memuat harga beli,
// jadi hanya untuk role yang boleh melihat modal.
const ADMIN_PRINT_PREFIXES = ["/dashboard/inventory/stock-in/print/"];

export async function proxy(request: NextRequest) {
  let response = NextResponse.next({
    request: {
      headers: request.headers,
    },
  });

  const supabase = createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    {
      cookies: {
        getAll() {
          return request.cookies.getAll();
        },
        setAll(cookiesToSet) {
          cookiesToSet.forEach(({ name, value }) => request.cookies.set(name, value));
          response = NextResponse.next({
            request: {
              headers: request.headers,
            },
          });
          cookiesToSet.forEach(({ name, value, options }) =>
            response.cookies.set(name, value, options)
          );
        },
      },
    }
  );

  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) {
    return response;
  }

  const role = user.user_metadata?.role;
  const { pathname } = request.nextUrl;

  if (!pathname.startsWith("/dashboard")) {
    return response;
  }

  if (role === "KASIR") {
    if (!KASIR_ALLOWED.includes(pathname)) {
      return NextResponse.redirect(new URL("/pos", request.url));
    }
  }

  if (isAdminOperasional(role)) {
    if (!ADMIN_OPERASIONAL_ALLOWED.includes(pathname)) {
      return NextResponse.redirect(new URL("/dashboard", request.url));
    }
  }

  if (isAdminKeuangan(role)) {
    const allowed =
      ADMIN_KEUANGAN_ALLOWED.includes(pathname) ||
      ADMIN_PRINT_PREFIXES.some((prefix) => pathname.startsWith(prefix));
    if (!allowed) {
      return NextResponse.redirect(new URL("/dashboard", request.url));
    }
  }

  if (isAttendanceOnlyRole(role)) {
    if (!ATTENDANCE_ONLY_ALLOWED.includes(pathname)) {
      return NextResponse.redirect(new URL("/dashboard", request.url));
    }
  }

  return response;
}

export const config = {
  matcher: "/dashboard/:path*",
};
