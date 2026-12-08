import { connection } from "next/server";
import { errorResponse } from "@/lib/errors";
import { assertSameOrigin, destroyCurrentSession } from "@/lib/session";

export async function POST(request: Request) {
  await connection();
  try {
    assertSameOrigin(request);
    await destroyCurrentSession();
    return Response.json({ success: true });
  } catch (error) {
    return errorResponse(error);
  }
}
