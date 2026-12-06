import { randomUUID } from 'crypto';
import type { Prisma, PrismaClient } from '@prisma/client';

type Db = PrismaClient | Prisma.TransactionClient;

/**
 * The attachment group for a requisition. Every requisition in a bundle shares one group,
 * so an invoice attached to any item shows on all of them (and on their queue lines).
 * Creates the group on first use and fills it in wherever it is still missing.
 */
export async function ensureRequisitionAttachmentGroup(db: Db, workspaceId: string, requisitionId: string): Promise<string> {
  const req = await db.requisition.findFirst({
    where: { id: requisitionId, workspaceId },
    select: { id: true, bundleId: true, attachmentGroupId: true },
  });
  if (!req) throw new Error(`Requisition ${requisitionId} not found`);
  const members = req.bundleId
    ? await db.requisition.findMany({
        where: { workspaceId, bundleId: req.bundleId },
        orderBy: { createdAt: 'asc' },
        select: { id: true, attachmentGroupId: true },
      })
    : [req];
  const groupId = req.attachmentGroupId ?? members.find((m) => m.attachmentGroupId)?.attachmentGroupId ?? randomUUID();
  const ids = members.map((m) => m.id);
  await db.requisition.updateMany({ where: { workspaceId, id: { in: ids }, attachmentGroupId: null }, data: { attachmentGroupId: groupId } });
  await db.queueItem.updateMany({ where: { workspaceId, requisitionId: { in: ids }, attachmentGroupId: null }, data: { attachmentGroupId: groupId } });
  return groupId;
}
