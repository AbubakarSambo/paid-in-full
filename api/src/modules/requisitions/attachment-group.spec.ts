import { ensureRequisitionAttachmentGroup } from './attachment-group';

function db(reqs: { id: string; bundleId: string | null; attachmentGroupId: string | null }[]) {
  const reqUpdates: unknown[] = [];
  const queueUpdates: unknown[] = [];
  const client = {
    requisition: {
      findFirst: jest.fn(async ({ where }) => reqs.find((r) => r.id === where.id) ?? null),
      findMany: jest.fn(async ({ where }) => reqs.filter((r) => r.bundleId === where.bundleId)),
      updateMany: jest.fn(async (args) => reqUpdates.push(args)),
    },
    queueItem: { updateMany: jest.fn(async (args) => queueUpdates.push(args)) },
  };
  return { client: client as never, reqUpdates, queueUpdates };
}

describe('ensureRequisitionAttachmentGroup', () => {
  it('reuses a bundle sibling’s group and fills it in on every item and queue line', async () => {
    const { client, reqUpdates, queueUpdates } = db([
      { id: 'a', bundleId: 'b', attachmentGroupId: null },
      { id: 'c', bundleId: 'b', attachmentGroupId: 'g1' },
    ]);
    expect(await ensureRequisitionAttachmentGroup(client, 'w', 'a')).toBe('g1');
    expect(reqUpdates).toEqual([{ where: { workspaceId: 'w', id: { in: ['a', 'c'] }, attachmentGroupId: null }, data: { attachmentGroupId: 'g1' } }]);
    expect(queueUpdates).toEqual([{ where: { workspaceId: 'w', requisitionId: { in: ['a', 'c'] }, attachmentGroupId: null }, data: { attachmentGroupId: 'g1' } }]);
  });

  it('creates one group for a bundle that has none', async () => {
    const { client, reqUpdates } = db([
      { id: 'a', bundleId: 'b', attachmentGroupId: null },
      { id: 'c', bundleId: 'b', attachmentGroupId: null },
    ]);
    const g = await ensureRequisitionAttachmentGroup(client, 'w', 'c');
    expect(g).toMatch(/^[0-9a-f-]{36}$/);
    expect(reqUpdates).toEqual([expect.objectContaining({ where: expect.objectContaining({ id: { in: ['a', 'c'] } }), data: { attachmentGroupId: g } })]);
  });

  it('keeps a single requisition on its own group', async () => {
    const { client } = db([{ id: 'a', bundleId: null, attachmentGroupId: 'own' }]);
    expect(await ensureRequisitionAttachmentGroup(client, 'w', 'a')).toBe('own');
  });
});
