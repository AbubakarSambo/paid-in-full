/**
 * Bundling of requisition lines on their way into the queue: one bundle per department, vendor and
 * transaction date, at most MAX_BUNDLE_LINES lines, numbered when more than one is needed.
 */
export const MAX_BUNDLE_LINES = 80;
const MAX_LABEL = 120;

export interface GroupableLine {
  id: string;
  department: string | null;
  vendorName: string;
  /** YYYY-MM-DD */
  date: string;
  bundleId: string | null;
  bundleLabel: string | null;
}

/** A bundle already waiting in the queue for the same department, vendor and date. */
export interface QueuedBundle {
  /** null: a matching line queued on its own, which joins when more arrive. */
  bundleId: string | null;
  lines: Array<{ id: string; bundleLabel: string | null }>;
}

export interface BundleAssignment {
  id: string;
  bundleId: string | null;
  bundleLabel: string | null;
}

export const departmentKey = (department: string | null | undefined) => (department ?? '').trim().toLowerCase();

const unnumbered = (label: string | null) => (label ?? '').replace(/\s*\(\d+ of \d+\)$/, '').trim();

/** The typed name if every line carries the same one, otherwise "Department – Vendor – DD/MM/YYYY". */
function baseName(labels: Array<string | null>, line: GroupableLine) {
  const names = new Set(labels.map(unnumbered));
  const [only] = [...names];
  if (names.size === 1 && only) return only;
  const [y, m, d] = line.date.split('-');
  return [line.department?.trim(), line.vendorName.trim(), `${d}/${m}/${y}`].filter(Boolean).join(' – ');
}

/**
 * Plans one department/vendor/date group. `incoming` keeps its order; queued bundles with room are
 * filled first (in the order given). Returns the lines, new and queued, with the bundle each ends up in.
 */
export function planBundle(
  incoming: GroupableLine[],
  queued: QueuedBundle[],
  newId: () => string,
  /** Bundle ids already handed out by other groups in the same push; updated as ids are used. */
  taken: Set<string> = new Set(),
): BundleAssignment[] {
  if (!incoming.length) return [];
  const loose = queued.filter((q) => !q.bundleId).flatMap((q) => q.lines);
  const bundles = queued
    .filter((q): q is QueuedBundle & { bundleId: string } => !!q.bundleId)
    .map((q) => ({ bundleId: q.bundleId as string | null, lines: [...q.lines], source: null as string | null }));

  const waiting = [
    ...loose.map((l) => ({ ...l, sourceBundleId: null as string | null })),
    ...incoming.map((l) => ({ id: l.id, bundleLabel: l.bundleLabel, sourceBundleId: l.bundleId })),
  ];
  for (const bundle of bundles) {
    bundle.lines.push(...waiting.splice(0, Math.max(0, MAX_BUNDLE_LINES - bundle.lines.length)));
  }
  while (waiting.length) {
    const chunk = waiting.splice(0, MAX_BUNDLE_LINES);
    const sources = new Set(chunk.map((l) => l.sourceBundleId));
    bundles.push({ bundleId: null, lines: chunk, source: sources.size === 1 ? chunk[0].sourceBundleId : null });
  }

  const used = taken;
  for (const b of bundles) if (b.bundleId) used.add(b.bundleId);
  return bundles.flatMap((bundle, i): BundleAssignment[] => {
    // A single line that was never part of a bundle stays on its own.
    if (bundles.length === 1 && !bundle.bundleId && bundle.lines.length === 1 && !bundle.source) {
      return [{ id: bundle.lines[0].id, bundleId: null, bundleLabel: null }];
    }
    let bundleId = bundle.bundleId;
    if (!bundleId) {
      // Keep the requisition's own bundle id when it is still free.
      bundleId = bundle.source && !used.has(bundle.source) ? bundle.source : newId();
      used.add(bundleId);
    }
    const suffix = bundles.length > 1 ? ` (${i + 1} of ${bundles.length})` : '';
    const base = baseName(bundle.lines.map((l) => l.bundleLabel), incoming[0]);
    const bundleLabel = `${base.slice(0, MAX_LABEL - suffix.length)}${suffix}`;
    return bundle.lines.map((l) => ({ id: l.id, bundleId, bundleLabel }));
  });
}
