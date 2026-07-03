import { NextResponse } from "next/server";
import myofficeData from "@/lib/myoffice-data";

const { readControlRoomData } = myofficeData;

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  const data = await readControlRoomData();

  return NextResponse.json(data, {
    headers: {
      "Cache-Control": "no-store",
    },
  });
}
