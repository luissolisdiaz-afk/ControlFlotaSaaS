/**
 * Textos del aviso "Por aprobar" (panel y barra lateral). es es la fuente; en y pt deben tener
 * las mismas claves (lo comprueba el tipo).
 */
type Widen<T> = T extends string ? string : { [K in keyof T]: Widen<T[K]> };

export const approvalsEs = {
  approvals: {
    title: 'Por aprobar',
    hint: 'Solicitudes que esperan tu decisión.',
    open: 'Revisar',
    kind: {
      leaves_one: '{{count}} solicitud de vacaciones o licencia',
      leaves_other: '{{count}} solicitudes de vacaciones o licencia',
      expenses_one: '{{count}} rendición de gastos',
      expenses_other: '{{count}} rendiciones de gastos',
      renewals_one: '{{count}} renovación de documento',
      renewals_other: '{{count}} renovaciones de documentos',
      maintenance_one: '{{count}} cambio a una mantención',
      maintenance_other: '{{count}} cambios a mantenciones',
    },
    badge_one: 'Tienes {{count}} solicitud por aprobar',
    badge_other: 'Tienes {{count}} solicitudes por aprobar',
    newLabel: 'Nuevo',
    announce_one: 'Llegó algo nuevo por revisar. Tienes {{count}} solicitud por aprobar.',
    announce_other: 'Llegó algo nuevo por revisar. Tienes {{count}} solicitudes por aprobar.',
    menuHint: 'Menú: tienes solicitudes por aprobar',
  },
};

export type ApprovalsMessages = Widen<typeof approvalsEs>;

export const approvalsEn: ApprovalsMessages = {
  approvals: {
    title: 'To approve',
    hint: 'Requests waiting for your decision.',
    open: 'Review',
    kind: {
      leaves_one: '{{count}} vacation or sick leave request',
      leaves_other: '{{count}} vacation or sick leave requests',
      expenses_one: '{{count}} expense report',
      expenses_other: '{{count}} expense reports',
      renewals_one: '{{count}} document renewal',
      renewals_other: '{{count}} document renewals',
      maintenance_one: '{{count}} maintenance change',
      maintenance_other: '{{count}} maintenance changes',
    },
    badge_one: 'You have {{count}} request to approve',
    badge_other: 'You have {{count}} requests to approve',
    newLabel: 'New',
    announce_one: 'Something new to review. You have {{count}} request to approve.',
    announce_other: 'Something new to review. You have {{count}} requests to approve.',
    menuHint: 'Menu: you have requests to approve',
  },
};

export const approvalsPt: ApprovalsMessages = {
  approvals: {
    title: 'Para aprovar',
    hint: 'Solicitações aguardando sua decisão.',
    open: 'Revisar',
    kind: {
      leaves_one: '{{count}} solicitação de férias ou licença',
      leaves_other: '{{count}} solicitações de férias ou licença',
      expenses_one: '{{count}} prestação de contas',
      expenses_other: '{{count}} prestações de contas',
      renewals_one: '{{count}} renovação de documento',
      renewals_other: '{{count}} renovações de documentos',
      maintenance_one: '{{count}} alteração em manutenção',
      maintenance_other: '{{count}} alterações em manutenções',
    },
    badge_one: 'Você tem {{count}} solicitação para aprovar',
    badge_other: 'Você tem {{count}} solicitações para aprovar',
    newLabel: 'Novo',
    announce_one: 'Chegou algo novo para revisar. Você tem {{count}} solicitação para aprovar.',
    announce_other: 'Chegou algo novo para revisar. Você tem {{count}} solicitações para aprovar.',
    menuHint: 'Menu: você tem solicitações para aprovar',
  },
};
