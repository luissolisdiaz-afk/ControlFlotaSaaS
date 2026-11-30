/**
 * Conjuntos de datos de la API de reportes (Power BI / Excel / OData v4).
 *
 * Cada conjunto es una tabla plana pensada para BI: una fila por registro, columnas con
 * nombres en español sin tildes (Power BI los muestra tal cual), ids para relacionar tablas
 * y, junto a cada código (enum), su texto legible. Nunca se exponen hashes, secretos,
 * respuestas completas de checklists ni claves de archivos.
 *
 * Todas las expresiones SQL de este archivo son estáticas (no dependen de la petición):
 * el filtro OData solo puede referirse a columnas declaradas aquí y sus valores van siempre
 * como parámetros.
 */

export type EdmType = 'Edm.Guid' | 'Edm.String' | 'Edm.Int32' | 'Edm.Decimal' | 'Edm.Double' | 'Edm.Boolean' | 'Edm.DateTimeOffset' | 'Edm.Date';

export interface ColumnDef {
  name: string;
  type: EdmType;
  /** Expresión SQL sobre el FROM del conjunto. */
  sql: string;
  nullable: boolean;
  description: string;
}

export interface DatasetDef {
  /** Nombre del EntitySet (tabla en Power BI) y del permiso de la clave. */
  name: string;
  /** Nombre del EntityType en $metadata. */
  entityType: string;
  title: string;
  description: string;
  /** FROM + JOINs. El alias principal debe llamarse `t`. */
  from: string;
  /** Filtro fijo adicional (además de `t.tenant_id = :tenant`). */
  where?: string;
  /**
   * Cómo se acota el conjunto para la clave de un supervisor (solo ve su alcance):
   * - VEHICLE: la fila es un vehículo (t.id). VEHICLE_ID: la fila tiene t.vehicle_id.
   * - GROUP: grupos que maneja o donde están sus vehículos. PERSON: sus conductores y él mismo.
   * - EXPENSE: facturas de sus vehículos, de sus grupos o subidas por él.
   * Un conjunto sin regla NO se entrega a claves de supervisor (por seguridad).
   */
  scope?: 'VEHICLE' | 'VEHICLE_ID' | 'GROUP' | 'PERSON' | 'EXPENSE';
  /** Columna de fecha recomendada para la actualización incremental de Power BI. */
  incrementalColumn: string;
  columns: ColumnDef[];
}

const c = (name: string, type: EdmType, sql: string, description: string, nullable = true): ColumnDef => ({ name, type, sql, description, nullable });
const req = (name: string, type: EdmType, sql: string, description: string): ColumnDef => c(name, type, sql, description, false);

/** Columna de texto legible para un enum: CASE con las etiquetas en español. */
function label(name: string, sql: string, labels: Record<string, string>, description: string, nullable = false): ColumnDef {
  const whens = Object.entries(labels)
    .map(([k, v]) => `WHEN '${k}' THEN '${v.replace(/'/g, "''")}'`)
    .join(' ');
  return c(name, 'Edm.String', `(CASE ${sql}::text ${whens} ELSE ${sql}::text END)`, description, nullable);
}
const code = (name: string, sql: string, description: string, nullable = false) => c(name, 'Edm.String', `${sql}::text`, description, nullable);

const fullName = (alias: string) => `NULLIF(concat_ws(' ', ${alias}.first_name, ${alias}.last_name), '')`;

const VEHICLE_TYPE = {
  LIGHT_VEHICLE: 'Vehículo liviano', PICKUP: 'Camioneta', VAN: 'Furgón', BUS: 'Bus', CARGO_TRUCK: 'Camión de carga',
  TRACTOR_TRAILER: 'Tracto camión', HEAVY_MACHINERY: 'Maquinaria pesada', MOTORCYCLE: 'Motocicleta', OTHER: 'Otro',
};
const VEHICLE_STATUS = {
  OPERATIONAL: 'Operativo', IN_ROUTE: 'En ruta', MAINTENANCE_REQUIRED: 'Requiere mantención', IN_MAINTENANCE: 'En taller', OUT_OF_SERVICE: 'Fuera de servicio',
};
const ROLE = { ADMIN: 'Administrador', SUBADMIN: 'Supervisor', WORKER: 'Conductor' };
const DOC_TYPE = {
  REGISTRATION: 'Permiso de circulación', INSURANCE: 'Seguro (SOAP)', TECHNICAL_INSPECTION: 'Revisión técnica',
  EMISSIONS: 'Emisiones', OPERATING_PERMIT: 'Permiso de transporte', OTHER: 'Otro',
};
const CHECKLIST_KIND = { PRE_TRIP: 'Pre-operacional', POST_TRIP: 'Fin de ruta' };
const CHECKLIST_STATUS = { APPROVED: 'Aprobado', APPROVED_WITH_OBSERVATIONS: 'Aprobado con observaciones', REJECTED_CRITICAL: 'Rechazado por falla crítica' };
const TRIP_STATUS = { IN_PROGRESS: 'En curso', COMPLETED: 'Finalizada', CANCELLED: 'Cancelada' };
const ALERT_SOURCE = {
  CRITICAL_CHECKLIST_FAILURE: 'Falla crítica en checklist', CHECKLIST_OBSERVATION: 'Observación de checklist', ROUTE_INCIDENT: 'Incidencia en ruta',
  DOCUMENT_EXPIRY: 'Vencimiento de documento', TELEMETRY: 'GPS / telemetría', MANUAL: 'Manual',
};
const ALERT_SEVERITY = { LOW: 'Baja', MEDIUM: 'Media', HIGH: 'Alta', CRITICAL: 'Crítica' };
const ALERT_STATUS = { OPEN: 'Abierta', ACKNOWLEDGED: 'Vista', IN_PROGRESS: 'En curso', RESOLVED: 'Resuelta', DISMISSED: 'Descartada' };
const EXPENSE_CATEGORY = {
  MAINTENANCE: 'Mantención', REPAIR: 'Reparación', TIRES: 'Neumáticos', PARTS: 'Repuestos', FUEL: 'Combustible', WASHING: 'Lavado', TOLLS: 'Peajes y TAG', OTHER: 'Otro',
};
const EXPENSE_DOC = { FACTURA: 'Factura', FACTURA_EXENTA: 'Factura exenta', BOLETA: 'Boleta', NOTA_CREDITO: 'Nota de crédito', OTHER: 'Otro documento' };
const EXPENSE_REVIEW = { PENDING_REVIEW: 'Por revisar', CONFIRMED: 'Confirmada' };
const GROUP_KIND = { CLIENT: 'Cliente final', ZONE: 'Zona', OTHER: 'Otro' };

export const DATASETS: readonly DatasetDef[] = [
  {
    name: 'Vehiculos',
    scope: 'VEHICLE',
    entityType: 'Vehiculo',
    title: 'Vehículos',
    description: 'Flota con patente, tipo, estado, grupo (cliente final), kilometraje y última posición GPS.',
    from: 'vehicles t LEFT JOIN vehicle_groups g ON g.id = t.group_id',
    incrementalColumn: 'Actualizado',
    columns: [
      req('Id', 'Edm.Guid', 't.id', 'Id del vehículo (relaciona con las demás tablas).'),
      req('Patente', 'Edm.String', 't.identifier', 'Patente / placa.'),
      c('GrupoId', 'Edm.Guid', 't.group_id', 'Grupo / cliente final (relaciona con Grupos).'),
      c('Grupo', 'Edm.String', 'g.name', 'Nombre del grupo / cliente final.'),
      c('Movil', 'Edm.String', 't.unit_label', 'Nombre del móvil dentro del grupo (lo define el cliente).'),
      c('Vin', 'Edm.String', 't.vin', 'Número de chasis (VIN).'),
      req('Marca', 'Edm.String', 't.brand', 'Marca.'),
      req('Modelo', 'Edm.String', 't.model', 'Modelo.'),
      req('Anio', 'Edm.Int32', 't.year', 'Año del vehículo.'),
      code('TipoCodigo', 't.type', 'Código del tipo de vehículo.'),
      label('Tipo', 't.type', VEHICLE_TYPE, 'Tipo de vehículo.'),
      code('EstadoCodigo', 't.status', 'Código del estado.'),
      label('Estado', 't.status', VEHICLE_STATUS, 'Estado operativo.'),
      c('Color', 'Edm.String', 't.color', 'Color.'),
      req('KilometrajeKm', 'Edm.Int32', 't.current_odometer_km', 'Último kilometraje registrado (km).'),
      c('KilometrajeActualizado', 'Edm.DateTimeOffset', 't.odometer_updated_at', 'Cuándo se registró el kilometraje.'),
      c('CapacidadEstanqueLitros', 'Edm.Decimal', 't.fuel_capacity_liters', 'Capacidad del estanque (litros).'),
      c('ProveedorGps', 'Edm.String', 't.external_gps_provider', 'Plataforma GPS vinculada.'),
      c('UltimaLatitud', 'Edm.Double', 't.last_known_latitude', 'Última latitud GPS.'),
      c('UltimaLongitud', 'Edm.Double', 't.last_known_longitude', 'Última longitud GPS.'),
      c('UltimaPosicion', 'Edm.DateTimeOffset', 't.last_known_at', 'Hora de la última posición GPS.'),
      req('Archivado', 'Edm.Boolean', '(t.archived_at IS NOT NULL)', 'Dado de baja (conserva historial).'),
      c('ArchivadoEl', 'Edm.DateTimeOffset', 't.archived_at', 'Fecha de baja.'),
      req('Creado', 'Edm.DateTimeOffset', 't.created_at', 'Fecha de alta.'),
      req('Actualizado', 'Edm.DateTimeOffset', 't.updated_at', 'Última modificación.'),
    ],
  },
  {
    name: 'Grupos',
    scope: 'GROUP',
    entityType: 'Grupo',
    title: 'Grupos / clientes finales',
    description: 'Clientes finales (B2B) o zonas a los que la flota asigna vehículos. Sirve para ver el gasto por cliente.',
    from: 'vehicle_groups t',
    incrementalColumn: 'Actualizado',
    columns: [
      req('Id', 'Edm.Guid', 't.id', 'Id del grupo.'),
      req('Nombre', 'Edm.String', 't.name', 'Nombre del cliente final o zona.'),
      code('TipoCodigo', 't.kind', 'Código del tipo de grupo.'),
      label('Tipo', 't.kind', GROUP_KIND, 'Cliente final, zona u otro.'),
      c('RutCliente', 'Edm.String', 't.client_tax_id', 'RUT del cliente final.'),
      req('Archivado', 'Edm.Boolean', '(t.archived_at IS NOT NULL)', 'Grupo dado de baja.'),
      req('Creado', 'Edm.DateTimeOffset', 't.created_at', 'Fecha de alta.'),
      req('Actualizado', 'Edm.DateTimeOffset', 't.updated_at', 'Última modificación.'),
    ],
  },
  {
    name: 'Personas',
    scope: 'PERSON',
    entityType: 'Persona',
    title: 'Conductores y usuarios',
    description: 'Conductores, supervisores y administradores. El RUT permite cruzar con remuneraciones.',
    from: 'users t',
    incrementalColumn: 'Actualizado',
    columns: [
      req('Id', 'Edm.Guid', 't.id', 'Id de la persona.'),
      code('RolCodigo', 't.role', 'Código del rol.'),
      label('Rol', 't.role', ROLE, 'Rol en la plataforma.'),
      req('Nombre', 'Edm.String', 't.first_name', 'Nombre.'),
      req('Apellido', 'Edm.String', 't.last_name', 'Apellido.'),
      c('NombreCompleto', 'Edm.String', fullName('t'), 'Nombre y apellido.'),
      req('Correo', 'Edm.String', 't.email', 'Correo electrónico.'),
      c('Rut', 'Edm.String', 't.national_id', 'RUT / documento de identidad (clave para cruzar con sueldos).'),
      c('Telefono', 'Edm.String', 't.phone', 'Teléfono.'),
      c('LicenciaClase', 'Edm.String', 't.driver_license_class', 'Clase de licencia de conducir.'),
      c('LicenciaVence', 'Edm.Date', 't.driver_license_expires_at', 'Vencimiento de la licencia.'),
      req('Activo', 'Edm.Boolean', 't.is_active', 'Usuario activo.'),
      c('UltimoIngreso', 'Edm.DateTimeOffset', 't.last_login_at', 'Último inicio de sesión.'),
      req('Creado', 'Edm.DateTimeOffset', 't.created_at', 'Fecha de alta.'),
      req('Actualizado', 'Edm.DateTimeOffset', 't.updated_at', 'Última modificación.'),
    ],
  },
  {
    name: 'Asignaciones',
    scope: 'VEHICLE_ID',
    entityType: 'Asignacion',
    title: 'Asignaciones vehículo-conductor',
    description: 'Qué conductor tuvo cada vehículo y desde/hasta cuándo.',
    from: 'vehicle_assignments t JOIN vehicles v ON v.id = t.vehicle_id JOIN users d ON d.id = t.driver_id',
    incrementalColumn: 'AsignadoEl',
    columns: [
      req('Id', 'Edm.Guid', 't.id', 'Id de la asignación.'),
      req('VehiculoId', 'Edm.Guid', 't.vehicle_id', 'Vehículo.'),
      req('Patente', 'Edm.String', 'v.identifier', 'Patente del vehículo.'),
      req('ConductorId', 'Edm.Guid', 't.driver_id', 'Conductor.'),
      c('Conductor', 'Edm.String', fullName('d'), 'Nombre del conductor.'),
      c('Turno', 'Edm.String', 't.shift_label', 'Turno.'),
      req('AsignadoEl', 'Edm.DateTimeOffset', 't.assigned_at', 'Inicio de la asignación.'),
      c('DesasignadoEl', 'Edm.DateTimeOffset', 't.unassigned_at', 'Fin de la asignación (vacío = vigente).'),
      req('Vigente', 'Edm.Boolean', '(t.unassigned_at IS NULL)', 'La asignación sigue vigente.'),
    ],
  },
  {
    name: 'Checklists',
    scope: 'VEHICLE_ID',
    entityType: 'Checklist',
    title: 'Checklists',
    description: 'Un registro por checklist enviado: resultado, kilometraje, combustible y ubicación.',
    from: 'checklist_submissions t JOIN vehicles v ON v.id = t.vehicle_id JOIN users d ON d.id = t.driver_id JOIN checklist_templates tp ON tp.id = t.template_id',
    incrementalColumn: 'Completado',
    columns: [
      req('Id', 'Edm.Guid', 't.id', 'Id del checklist.'),
      req('VehiculoId', 'Edm.Guid', 't.vehicle_id', 'Vehículo.'),
      req('Patente', 'Edm.String', 'v.identifier', 'Patente.'),
      req('ConductorId', 'Edm.Guid', 't.driver_id', 'Conductor.'),
      c('Conductor', 'Edm.String', fullName('d'), 'Nombre del conductor.'),
      req('PlantillaId', 'Edm.Guid', 't.template_id', 'Plantilla usada.'),
      req('Plantilla', 'Edm.String', 'tp.name', 'Nombre de la plantilla.'),
      req('PlantillaVersion', 'Edm.Int32', 't.template_version', 'Versión de la plantilla.'),
      code('MomentoCodigo', 't.kind', 'Código: PRE_TRIP / POST_TRIP.'),
      label('Momento', 't.kind', CHECKLIST_KIND, 'Pre-operacional o fin de ruta.'),
      code('ResultadoCodigo', 't.status', 'Código del resultado.'),
      label('Resultado', 't.status', CHECKLIST_STATUS, 'Resultado del checklist.'),
      req('ItemsNoCumple', 'Edm.Int32', 't.non_compliant_count', 'Cantidad de ítems "No cumple".'),
      req('ItemsCriticosNoCumple', 'Edm.Int32', 't.critical_fail_count', 'Ítems críticos "No cumple".'),
      c('KilometrajeKm', 'Edm.Int32', 't.odometer_km', 'Kilometraje informado.'),
      c('CombustiblePct', 'Edm.Int32', 't.fuel_level_percent', 'Nivel de combustible (%).'),
      req('Iniciado', 'Edm.DateTimeOffset', 't.started_at', 'Inicio del checklist.'),
      req('Completado', 'Edm.DateTimeOffset', 't.completed_at', 'Envío del checklist.'),
      req('DuracionMinutos', 'Edm.Decimal', 'round((extract(epoch FROM (t.completed_at - t.started_at)) / 60)::numeric, 1)', 'Minutos entre inicio y envío.'),
      req('LatitudInicio', 'Edm.Double', 't.start_latitude', 'Latitud al iniciar.'),
      req('LongitudInicio', 'Edm.Double', 't.start_longitude', 'Longitud al iniciar.'),
      c('DireccionInicio', 'Edm.String', 't.start_address', 'Dirección al iniciar.'),
      req('LatitudFin', 'Edm.Double', 't.end_latitude', 'Latitud al enviar.'),
      req('LongitudFin', 'Edm.Double', 't.end_longitude', 'Longitud al enviar.'),
      c('DistanciaTelefonoGpsM', 'Edm.Double', 't.phone_to_vehicle_distance_m', 'Distancia entre el teléfono y el GPS del vehículo (m).'),
      req('CapturadoSinConexion', 'Edm.Boolean', 't.captured_offline', 'Se llenó sin conexión.'),
      req('Sincronizado', 'Edm.DateTimeOffset', 't.synced_at', 'Llegada al servidor.'),
      c('RevisadoEl', 'Edm.DateTimeOffset', 't.reviewed_at', 'Revisión del supervisor.'),
      c('RevisadoPorId', 'Edm.Guid', 't.reviewed_by_id', 'Quién lo revisó.'),
    ],
  },
  {
    name: 'Rutas',
    scope: 'VEHICLE_ID',
    entityType: 'Ruta',
    title: 'Rutas',
    description: 'Viajes entre el checklist de inicio y el de término: duración y kilómetros recorridos.',
    from: 'trips t JOIN vehicles v ON v.id = t.vehicle_id JOIN users d ON d.id = t.driver_id',
    incrementalColumn: 'Inicio',
    columns: [
      req('Id', 'Edm.Guid', 't.id', 'Id de la ruta.'),
      req('VehiculoId', 'Edm.Guid', 't.vehicle_id', 'Vehículo.'),
      req('Patente', 'Edm.String', 'v.identifier', 'Patente.'),
      req('ConductorId', 'Edm.Guid', 't.driver_id', 'Conductor.'),
      c('Conductor', 'Edm.String', fullName('d'), 'Nombre del conductor.'),
      code('EstadoCodigo', 't.status', 'Código del estado.'),
      label('Estado', 't.status', TRIP_STATUS, 'Estado de la ruta.'),
      req('Inicio', 'Edm.DateTimeOffset', 't.started_at', 'Inicio de la ruta.'),
      c('Termino', 'Edm.DateTimeOffset', 't.ended_at', 'Término de la ruta.'),
      c('DuracionMinutos', 'Edm.Decimal', 'round((extract(epoch FROM (t.ended_at - t.started_at)) / 60)::numeric, 1)', 'Duración en minutos.'),
      req('KmInicio', 'Edm.Int32', 't.start_odometer_km', 'Kilometraje al iniciar.'),
      c('KmTermino', 'Edm.Int32', 't.end_odometer_km', 'Kilometraje al terminar.'),
      c('KmRecorridos', 'Edm.Int32', '(t.end_odometer_km - t.start_odometer_km)', 'Kilómetros recorridos.'),
      c('DireccionInicio', 'Edm.String', 't.start_address', 'Dirección de inicio.'),
      c('DireccionTermino', 'Edm.String', 't.end_address', 'Dirección de término.'),
      req('ChecklistInicioId', 'Edm.Guid', 't.pre_trip_submission_id', 'Checklist que abrió la ruta.'),
      c('ChecklistTerminoId', 'Edm.Guid', 't.post_trip_submission_id', 'Checklist que cerró la ruta.'),
      req('Actualizado', 'Edm.DateTimeOffset', 't.updated_at', 'Última modificación.'),
    ],
  },
  {
    name: 'Alertas',
    scope: 'VEHICLE_ID',
    entityType: 'Alerta',
    title: 'Alertas y mantenciones',
    description: 'Fallas de checklist, incidencias, vencimientos y alertas GPS, con tiempos de resolución.',
    from: 'maintenance_alerts t JOIN vehicles v ON v.id = t.vehicle_id',
    incrementalColumn: 'Actualizado',
    columns: [
      req('Id', 'Edm.Guid', 't.id', 'Id de la alerta.'),
      req('VehiculoId', 'Edm.Guid', 't.vehicle_id', 'Vehículo.'),
      req('Patente', 'Edm.String', 'v.identifier', 'Patente.'),
      c('ChecklistId', 'Edm.Guid', 't.submission_id', 'Checklist que la originó.'),
      c('RutaId', 'Edm.Guid', 't.trip_id', 'Ruta relacionada.'),
      code('OrigenCodigo', 't.source', 'Código del origen.'),
      label('Origen', 't.source', ALERT_SOURCE, 'Origen de la alerta.'),
      code('SeveridadCodigo', 't.severity', 'Código de severidad.'),
      label('Severidad', 't.severity', ALERT_SEVERITY, 'Severidad.'),
      code('EstadoCodigo', 't.status', 'Código del estado.'),
      label('Estado', 't.status', ALERT_STATUS, 'Estado.'),
      req('Titulo', 'Edm.String', 't.title', 'Título.'),
      c('Descripcion', 'Edm.String', 't.description', 'Descripción.'),
      req('BloqueaVehiculo', 'Edm.Boolean', 't.blocks_vehicle', 'Deja el vehículo no apto hasta resolverse.'),
      req('Creada', 'Edm.DateTimeOffset', 't.created_at', 'Fecha de la alerta.'),
      c('VistaEl', 'Edm.DateTimeOffset', 't.acknowledged_at', 'Cuándo se marcó como vista.'),
      c('ResueltaEl', 'Edm.DateTimeOffset', 't.resolved_at', 'Cuándo se resolvió.'),
      c('HorasResolucion', 'Edm.Decimal', 'round((extract(epoch FROM (t.resolved_at - t.created_at)) / 3600)::numeric, 2)', 'Horas hasta resolverse.'),
      c('NotasResolucion', 'Edm.String', 't.resolution_notes', 'Notas de cierre.'),
      req('Actualizado', 'Edm.DateTimeOffset', 't.updated_at', 'Última modificación.'),
    ],
  },
  {
    name: 'Gastos',
    scope: 'EXPENSE',
    entityType: 'Gasto',
    title: 'Gastos (facturas)',
    description: 'Facturas de gastos con neto, exento, IVA y total. Las notas de crédito restan en las columnas "ConSigno".',
    from: 'expense_invoices t LEFT JOIN vehicles v ON v.id = t.vehicle_id JOIN users u ON u.id = t.uploaded_by_id LEFT JOIN vehicle_groups g ON g.id = t.group_id',
    incrementalColumn: 'Actualizado',
    columns: [
      req('Id', 'Edm.Guid', 't.id', 'Id del gasto.'),
      c('VehiculoId', 'Edm.Guid', 't.vehicle_id', 'Vehículo (vacío = gasto general de la flota).'),
      c('Patente', 'Edm.String', 'v.identifier', 'Patente.'),
      c('GrupoId', 'Edm.Guid', 't.group_id', 'Grupo / cliente final al que se imputa el gasto (relaciona con Grupos).'),
      c('Grupo', 'Edm.String', 'g.name', 'Nombre del grupo / cliente final.'),
      req('SubidoPorId', 'Edm.Guid', 't.uploaded_by_id', 'Quién subió la factura.'),
      c('SubidoPor', 'Edm.String', fullName('u'), 'Nombre de quien la subió.'),
      code('CategoriaCodigo', 't.category', 'Código de la categoría.'),
      label('Categoria', 't.category', EXPENSE_CATEGORY, 'Categoría del gasto.'),
      code('TipoDocumentoCodigo', 't.document_type', 'Código del tipo de documento.'),
      label('TipoDocumento', 't.document_type', EXPENSE_DOC, 'Factura, boleta, nota de crédito…'),
      c('Folio', 'Edm.String', 't.document_number', 'Folio.'),
      c('Proveedor', 'Edm.String', 't.supplier_name', 'Razón social del proveedor.'),
      c('RutProveedor', 'Edm.String', 't.supplier_tax_id', 'RUT del proveedor.'),
      c('FechaEmision', 'Edm.Date', 't.issue_date', 'Fecha de emisión (define el mes del gasto).'),
      c('Mes', 'Edm.String', "to_char(t.issue_date, 'YYYY-MM')", 'Mes del gasto (AAAA-MM).'),
      req('Moneda', 'Edm.String', 't.currency', 'Moneda (ISO 4217).'),
      req('TasaIva', 'Edm.Decimal', 't.tax_rate', 'Tasa de IVA (0,19 = 19 %).'),
      c('Neto', 'Edm.Decimal', 't.net_amount', 'Monto neto.'),
      c('Exento', 'Edm.Decimal', 't.exempt_amount', 'Monto exento.'),
      c('Iva', 'Edm.Decimal', 't.tax_amount', 'IVA.'),
      c('OtrosImpuestos', 'Edm.Decimal', 't.other_taxes_amount', 'Impuesto específico, ILA u otros.'),
      c('Total', 'Edm.Decimal', 't.total_amount', 'Total del documento.'),
      req('Signo', 'Edm.Int32', "(CASE WHEN t.document_type = 'NOTA_CREDITO' THEN -1 ELSE 1 END)", '1, o -1 para notas de crédito.'),
      c('NetoConSigno', 'Edm.Decimal', "(CASE WHEN t.document_type = 'NOTA_CREDITO' THEN -t.net_amount ELSE t.net_amount END)", 'Neto (negativo en notas de crédito).'),
      c('IvaConSigno', 'Edm.Decimal', "(CASE WHEN t.document_type = 'NOTA_CREDITO' THEN -t.tax_amount ELSE t.tax_amount END)", 'IVA (negativo en notas de crédito).'),
      c('TotalConSigno', 'Edm.Decimal', "(CASE WHEN t.document_type = 'NOTA_CREDITO' THEN -t.total_amount ELSE t.total_amount END)", 'Total (negativo en notas de crédito).'),
      code('RevisionCodigo', 't.review_status', 'Código de revisión.'),
      label('Revision', 't.review_status', EXPENSE_REVIEW, 'Por revisar o confirmada.'),
      c('RevisadaEl', 'Edm.DateTimeOffset', 't.reviewed_at', 'Confirmación.'),
      c('Notas', 'Edm.String', 't.notes', 'Notas.'),
      req('Creado', 'Edm.DateTimeOffset', 't.created_at', 'Fecha de carga.'),
      req('Actualizado', 'Edm.DateTimeOffset', 't.updated_at', 'Última modificación.'),
    ],
  },
  {
    name: 'DocumentosVehiculo',
    scope: 'VEHICLE_ID',
    entityType: 'DocumentoVehiculo',
    title: 'Documentos de vehículos',
    description: 'Permiso de circulación, SOAP, revisión técnica y otros con su vencimiento.',
    from: 'vehicle_documents t JOIN vehicles v ON v.id = t.vehicle_id',
    incrementalColumn: 'Actualizado',
    columns: [
      req('Id', 'Edm.Guid', 't.id', 'Id del documento.'),
      req('VehiculoId', 'Edm.Guid', 't.vehicle_id', 'Vehículo.'),
      req('Patente', 'Edm.String', 'v.identifier', 'Patente.'),
      code('TipoCodigo', 't.type', 'Código del tipo.'),
      label('Tipo', 't.type', DOC_TYPE, 'Tipo de documento.'),
      c('Nombre', 'Edm.String', 't.name', 'Nombre libre (tipo Otro).'),
      c('Numero', 'Edm.String', 't.number', 'Número.'),
      c('Emitido', 'Edm.Date', 't.issued_at', 'Fecha de emisión.'),
      req('Vence', 'Edm.Date', 't.expires_at', 'Fecha de vencimiento.'),
      req('Actualizado', 'Edm.DateTimeOffset', 't.updated_at', 'Última modificación.'),
    ],
  },
  {
    name: 'LecturasGps',
    scope: 'VEHICLE_ID',
    entityType: 'LecturaGps',
    title: 'Lecturas GPS',
    description: 'Posiciones recibidas de las plataformas GPS. Tabla grande: filtra por fecha.',
    from: 'telemetry_readings t',
    incrementalColumn: 'Registrado',
    columns: [
      req('Id', 'Edm.Guid', 't.id', 'Id de la lectura.'),
      req('VehiculoId', 'Edm.Guid', 't.vehicle_id', 'Vehículo.'),
      req('Proveedor', 'Edm.String', 't.provider', 'Plataforma GPS.'),
      req('Latitud', 'Edm.Double', 't.latitude', 'Latitud.'),
      req('Longitud', 'Edm.Double', 't.longitude', 'Longitud.'),
      c('VelocidadKmh', 'Edm.Double', 't.speed_kph', 'Velocidad (km/h).'),
      c('RumboGrados', 'Edm.Double', 't.heading_deg', 'Rumbo (grados).'),
      c('OdometroKm', 'Edm.Double', 't.odometer_km', 'Odómetro del equipo (km).'),
      c('Encendido', 'Edm.Boolean', 't.ignition_on', 'Motor encendido.'),
      req('Registrado', 'Edm.DateTimeOffset', 't.recorded_at', 'Hora del equipo GPS.'),
      req('Recibido', 'Edm.DateTimeOffset', 't.received_at', 'Llegada al servidor.'),
    ],
  },
];

/** Usuarios: el SUPERADMIN no tiene tenant, así que el filtro por empresa ya lo excluye. */
export const DATASET_NAMES = DATASETS.map((d) => d.name);

export function findDataset(name: string): DatasetDef | undefined {
  return DATASETS.find((d) => d.name === name);
}
