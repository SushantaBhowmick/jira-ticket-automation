import { connection } from "next/server";
import { AppError, errorResponse, readJsonBody } from "@/lib/errors";
import { assertSameOrigin, createAdminCookie, verifySetupPassword } from "@/lib/session";
import { pruneExpiredRecords } from "@/services/activity.service";

export async function POST(request: Request) {
  await connection();
  try {
    assertSameOrigin(request);
    const body = (await readJsonBody(request)) as { password?: unknown };
    const password = typeof body?.password === "string" ? body.password : "";
    if (!password) {
      throw new AppError(400, "Enter the admin password.");
    }
    if (!verifySetupPassword(password)) {
      throw new AppError(401, "Invalid admin password.");
    }

    await createAdminCookie();
    const pruned = await pruneExpiredRecords(30);

    return Response.json({
      unlocked: true,
      pruned,
    });
  } catch (error) {
    return errorResponse(error);
  }
}
