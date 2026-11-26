# Revisión técnica y revisión de gases (Chile)

Resumen de las reglas que usa `apps/api/src/documents/prt-rules.ts` para sugerir vencimientos.
La fecha sugerida es solo una ayuda: el vencimiento que queda en el vehículo es el que aprueba
el supervisor después de ver el certificado.

## Base normativa

- **DS 156/1990 MTT, art. 7**: periodicidad de la revisión técnica y de gases.
- Calendario anual por último dígito de la patente: 9 enero, 0 febrero, 1 abril, 2 mayo,
  3 junio, 4 julio, 5 agosto, 6 septiembre, 7 octubre, 8 noviembre (marzo y diciembre sin dígito).
  Se puede adelantar un mes sin perder el mes del calendario.
- **Semestral**: camiones y vehículos de carga de más de 1.750 kg, buses de más de 9 asientos,
  taxis, transporte escolar y vehículos a GLP/GNC. En la Región Metropolitana las camionetas y
  furgones de empresa hacen la revisión de gases cada 6 meses.
- **Cada 4 meses**: transporte escolar con 15 años o más y buses urbanos con 20 años o más.
- **DS 104/2026**: los vehículos nuevos hacen su primera revisión entre los 36 y 48 meses.

## Cómo se calcula la sugerencia

Con dígito de patente: se toma el mes del calendario y el período (12, 6 o 4 meses). El próximo
vencimiento es el primer mes del ciclo que cae más de un mes después del mes de la revisión;
vence el último día de ese mes. Sin dígito: mes de la revisión más el período, fin de mes.

## Configuración por empresa

En Configuración → Revisiones se elige la periodicidad por tipo de vehículo (técnica y gases por
separado, con los presets "Regiones" y "RM empresa") y desde cuántos días antes del vencimiento
el conductor puede subir la renovación (45 por defecto). Cada vehículo puede sobrescribirla.

Si el vencimiento declarado difiere más de 31 días de la sugerencia, se marca para revisión.
