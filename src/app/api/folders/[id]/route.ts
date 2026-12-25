import { NextRequest, NextResponse } from "next/server";
import { apiError } from "@/lib/api-error";
import { getOrCreateDefaultUser } from "@/lib/user";
import { deleteFolder, renameFolder } from "@/server/folders";

type Context = { params: Promise<{ id: string }> };

export async function PATCH(req: NextRequest, { params }: Context) {
  try {
    const user = await getOrCreateDefaultUser(req);
    return NextResponse.json({ folder: await renameFolder(user.id, (await params).id, (await req.json()) ?? {}) });
  } catch (error) {
    return apiError(error);
  }
}

export async function DELETE(req: NextRequest, { params }: Context) {
  try {
    const user = await getOrCreateDefaultUser(req);
    await deleteFolder(user.id, (await params).id);
    return NextResponse.json({ success: true });
  } catch (error) {
    return apiError(error);
  }
}
