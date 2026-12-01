/** Tipos de aprobación, en el orden en que se muestran. */
export const APPROVAL_KINDS = ['leaves', 'expenses', 'renewals', 'maintenance'] as const;
export type ApprovalKind = (typeof APPROVAL_KINDS)[number];

export interface PendingApprovals {
  total: number;
  /** Solo los tipos que esta persona puede aprobar (los demás no aparecen). */
  items: { kind: ApprovalKind; count: number }[];
}

/** Arma la respuesta: descarta lo que no aplica y suma el total. */
export function summarizeApprovals(counts: Partial<Record<ApprovalKind, number | null>>): PendingApprovals {
  const items = APPROVAL_KINDS.flatMap((kind) => {
    const count = counts[kind];
    return typeof count === 'number' && count > 0 ? [{ kind, count }] : [];
  });
  return { total: items.reduce((s, i) => s + i.count, 0), items };
}
