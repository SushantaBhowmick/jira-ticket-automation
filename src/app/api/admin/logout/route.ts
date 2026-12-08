import { connection } from "next/server";
import { errorResponse } from "@/lib/errors";
import { assertSameOrigin, destroyAdminCookie } from "@/lib/session";

export async function POST(request: Request) {
  await connection();
  try {
    assertSameOrigin(request);
    await destroyAdminCookie();
    return Response.json({ locked: true });
  } catch (error) {
    return errorResponse(error);
  }
}
