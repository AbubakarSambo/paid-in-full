import { GroupableLine, planBundle } from './bundle-grouping';

const line = (id: string, patch: Partial<GroupableLine> = {}): GroupableLine => ({
  id,
  department: 'Kitchen',
  vendorName: 'Promise Onah',
  date: '2026-11-30',
  bundleId: null,
  bundleLabel: null,
  ...patch,
});
const many = (n: number, prefix = 'n', patch: Partial<GroupableLine> = {}) => Array.from({ length: n }, (_, i) => line(`${prefix}${i}`, patch));
const ids = () => {
  let i = 0;
  return () => `new-${++i}`;
};
const queuedLines = (n: number, label: string | null) => Array.from({ length: n }, (_, i) => ({ id: `q${i}`, bundleLabel: label }));

describe('planBundle (department, vendor and date; 80 lines)', () => {
  it('never hands the same requisition bundle id to two groups of one push (e.g. split by WHT rate)', () => {
    const taken = new Set<string>();
    const a = planBundle([line('a1', { bundleId: 'req-b' }), line('a2', { bundleId: 'req-b' })], [], ids(), taken);
    const b = planBundle([line('b1', { bundleId: 'req-b' }), line('b2', { bundleId: 'req-b' })], [], ids(), taken);
    expect(a[0].bundleId).toBe('req-b');
    expect(b[0].bundleId).toBe('new-1');
  });

  it('puts separate lines in one auto-named bundle', () => {
    const out = planBundle(many(3), [], ids());
    expect(new Set(out.map((o) => o.bundleId))).toEqual(new Set(['new-1']));
    expect(out[0].bundleLabel).toBe('Kitchen – Promise Onah – 30/11/2026');
  });

  it('leaves a lone line unbundled', () => {
    expect(planBundle([line('a')], [], ids())).toEqual([{ id: 'a', bundleId: null, bundleLabel: null }]);
  });

  it('keeps a typed name and id shared by every line', () => {
    const out = planBundle(many(2, 'n', { bundleId: 'req-1', bundleLabel: 'Provision Supplies' }), [], ids());
    expect(out.every((o) => o.bundleId === 'req-1' && o.bundleLabel === 'Provision Supplies')).toBe(true);
  });

  it('merges differently named lines under the automatic name', () => {
    const out = planBundle(
      [line('a', { bundleId: 'r1', bundleLabel: 'Provisions' }), line('b', { bundleId: 'r2', bundleLabel: 'Spices' })],
      [],
      ids(),
    );
    expect(new Set(out.map((o) => o.bundleId)).size).toBe(1);
    expect(out[0].bundleLabel).toBe('Kitchen – Promise Onah – 30/11/2026');
  });

  it('holds exactly 80 in one bundle and numbers the overflow', () => {
    expect(new Set(planBundle(many(80), [], ids()).map((o) => o.bundleId)).size).toBe(1);
    const out = planBundle(many(81), [], ids());
    expect(out.filter((o) => o.bundleId === 'new-1')).toHaveLength(80);
    expect(out[0].bundleLabel).toBe('Kitchen – Promise Onah – 30/11/2026 (1 of 2)');
    expect(out[80]).toEqual({ id: 'n80', bundleId: 'new-2', bundleLabel: 'Kitchen – Promise Onah – 30/11/2026 (2 of 2)' });
  });

  it('fills a queued bundle first, then starts another and renumbers both', () => {
    const out = planBundle(many(3), [{ bundleId: 'old', lines: queuedLines(78, 'Provisions') }], ids());
    expect(out.filter((o) => o.bundleId === 'old')).toHaveLength(80);
    expect(out.find((o) => o.id === 'q0')?.bundleLabel).toBe('Kitchen – Promise Onah – 30/11/2026 (1 of 2)');
    expect(out.find((o) => o.id === 'n2')?.bundleId).toBe('new-1');
  });

  it('renumbers rather than stacking suffixes', () => {
    const out = planBundle(
      many(1, 'n', { bundleLabel: 'Provisions' }),
      [
        { bundleId: 'one', lines: queuedLines(80, 'Provisions (1 of 2)') },
        { bundleId: 'two', lines: [{ id: 'x', bundleLabel: 'Provisions (2 of 2)' }] },
      ],
      ids(),
    );
    expect(out.find((o) => o.id === 'n0')).toEqual({ id: 'n0', bundleId: 'two', bundleLabel: 'Provisions (2 of 2)' });
  });

  it('gathers a matching line queued on its own', () => {
    const out = planBundle([line('a')], [{ bundleId: null, lines: [{ id: 'q', bundleLabel: null }] }], ids());
    expect(out.map((o) => [o.id, o.bundleId])).toEqual([['q', 'new-1'], ['a', 'new-1']]);
  });

  it('does not reuse a source bundle id that is already queued', () => {
    const out = planBundle(many(2, 'n', { bundleId: 'old', bundleLabel: 'P' }), [{ bundleId: 'old', lines: queuedLines(80, 'P') }], ids());
    expect(out.find((o) => o.id === 'n0')?.bundleId).toBe('new-1');
  });
});
