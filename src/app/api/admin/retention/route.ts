import { connection } from "next/server";
import { errorResponse } from "@/lib/errors";
import { assertSameOrigin, requirePlatformAdmin } from "@/lib/session";
import { pruneExpiredRecords } from "@/services/activity.service";

export async function POST(request: Request) {
  await connection();
  try {
    assertSameOrigin(request);
    await requirePlatformAdmin();
    const pruned = await pruneExpiredRecords(30);
    return Response.json({
      success: true,
      retentionDays: 30,
      ...pruned,
    });
  } catch (error) {
    return errorResponse(error);
  }
}
