import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { extractInvoice, normalizeRut, parseAmount } from './invoice-extract';
import { extractInvoiceFromPdf, loadPdfJs } from './pdf-text';
import { pdfToLines } from './pdf-lines';
import { buildDemoInvoicePdf, buildSimplePdf } from './simple-pdf';

const CL = { taxRate: 0.19, decimals: 0, ownTaxId: '76.123.456-0' };

describe('parseAmount', () => {
  it('formatos chilenos y otros', () => {
    assert.equal(parseAmount('$ 1.234.567', 0), 1234567);
    assert.equal(parseAmount('119.000', 0), 119000);
    assert.equal(parseAmount('1.234,50', 2), 1234.5);
    assert.equal(parseAmount('1,234.50', 2), 1234.5);
    assert.equal(parseAmount('84000', 0), 84000);
    assert.equal(parseAmount('12,5', 2), 12.5);
    assert.equal(parseAmount('abc', 0), null);
  });
});

describe('normalizeRut', () => {
  it('valida el dígito verificador', () => {
    assert.equal(normalizeRut('76.543.210-3'), '76543210-3');
    assert.equal(normalizeRut('76543210-4'), null);
    assert.equal(normalizeRut('11.111.111-1'), '11111111-1');
  });
});

describe('extractInvoice', () => {
  it('factura electrónica típica: todo desde el PDF', () => {
    const r = extractInvoice(
      [
        'TALLER MECANICO LOS ANDES SPA\tR.U.T.: 76.543.210-3',
        'Giro: Reparación de vehículos\tFACTURA ELECTRÓNICA',
        'Av. Matta 1234, Santiago\tN° 4521',
        'Fecha Emisión: 12 de Noviembre del 2026',
        'SEÑOR(ES): Transportes Andinos SpA\tR.U.T.: 76.123.456-0',
        'Descripción\tCantidad\tPrecio\tTotal',
        'Cambio de aceite y filtros\t1\t$ 84.000\t$ 84.000',
        'Pastillas de freno\t1\t$ 16.000\t$ 16.000',
        'MONTO NETO\t$ 100.000',
        'I.V.A. 19%\t$ 19.000',
        'TOTAL\t$ 119.000',
      ],
      CL,
    );
    assert.equal(r.status, 'EXTRACTED');
    assert.equal(r.documentType, 'FACTURA');
    assert.equal(r.documentNumber, '4521');
    assert.equal(r.supplierTaxId, '76543210-3');
    assert.equal(r.supplierName, 'TALLER MECANICO LOS ANDES SPA');
    assert.equal(r.issueDate, '2026-11-12');
    assert.deepEqual([r.netAmount, r.exemptAmount, r.taxAmount, r.otherTaxesAmount, r.totalAmount], [100000, 0, 19000, 0, 119000]);
    assert.deepEqual(r.warnings, []);
  });

  it('totales en una sola línea y monto exento', () => {
    const r = extractInvoice(['FACTURA ELECTRONICA Nº 77', 'NETO 50.000 EXENTO 5.000 IVA 9.500 TOTAL 64.500'], CL);
    assert.equal(r.status, 'EXTRACTED');
    assert.deepEqual([r.netAmount, r.exemptAmount, r.taxAmount, r.totalAmount], [50000, 5000, 9500, 64500]);
  });

  it('impuesto específico del combustible', () => {
    const r = extractInvoice(
      ['FACTURA ELECTRONICA', 'MONTO NETO $ 400.000', 'IMPUESTO ESPECIFICO $ 120.000', 'IVA (19%) $ 76.000', 'TOTAL $ 596.000'],
      CL,
    );
    assert.equal(r.status, 'EXTRACTED');
    assert.equal(r.otherTaxesAmount, 120000);
  });

  it('solo el total: calcula neto e IVA y avisa', () => {
    const r = extractInvoice(['BOLETA ELECTRONICA', 'Lavado completo', 'TOTAL A PAGAR $ 11.900'], CL);
    assert.equal(r.status, 'PARTIAL');
    assert.equal(r.documentType, 'BOLETA');
    assert.deepEqual([r.netAmount, r.taxAmount, r.totalAmount], [10000, 1900, 11900]);
    assert.equal(r.sources.netAmount, 'CALCULATED');
    assert.ok(r.warnings.includes('amounts_estimated_from_total'));
  });

  it('neto e IVA sin total: calcula el total', () => {
    const r = extractInvoice(['FACTURA', 'Monto Neto: 20.000', 'IVA: 3.800'], CL);
    assert.equal(r.totalAmount, 23800);
    assert.equal(r.sources.totalAmount, 'CALCULATED');
    assert.equal(r.status, 'PARTIAL');
  });

  it('no confunde el encabezado de la tabla ni el TOTAL de un ítem', () => {
    const r = extractInvoice(['FACTURA', 'Item\tCant\tTotal', 'Neumático\t4\t$ 60.000\tTotal $ 240.000', 'MONTO NETO $ 240.000', 'IVA 19% $ 45.600', 'TOTAL $ 285.600'], CL);
    assert.equal(r.totalAmount, 285600);
    assert.equal(r.status, 'EXTRACTED');
  });

  it('IVA que no corresponde al 19 %', () => {
    const r = extractInvoice(['FACTURA', 'MONTO NETO 100.000', 'IVA 10.000', 'TOTAL 110.000'], CL);
    assert.equal(r.status, 'PARTIAL');
    assert.ok(r.warnings.includes('tax_rate_mismatch'));
  });

  it('factura exenta', () => {
    const r = extractInvoice(['FACTURA NO AFECTA O EXENTA ELECTRONICA', 'MONTO EXENTO $ 35.000', 'TOTAL $ 35.000'], CL);
    assert.equal(r.documentType, 'FACTURA_EXENTA');
    assert.deepEqual([r.netAmount, r.exemptAmount, r.taxAmount, r.totalAmount], [0, 35000, 0, 35000]);
    assert.equal(r.status, 'EXTRACTED');
  });

  it('sin texto (escaneado) → FAILED', () => {
    const r = extractInvoice([], CL);
    assert.equal(r.status, 'FAILED');
    assert.deepEqual(r.warnings, ['no_text']);
  });

  it('salta el RUT del receptor', () => {
    const r = extractInvoice(['SEÑOR(ES): Transportes Andinos R.U.T.: 76.123.456-0', 'Repuestos del Sur Ltda', 'RUT 76.543.210-3', 'TOTAL 1.190'], CL);
    assert.equal(r.supplierTaxId, '76543210-3');
  });
});

describe('PDF real de punta a punta (pdf.js)', () => {
  it('lee la factura demo', async () => {
    const pdf = buildDemoInvoicePdf({
      supplierName: 'Lubricentro El Rápido SpA',
      supplierGiro: 'Venta de lubricantes',
      supplierAddress: 'Av. Vicuña Mackenna 3000, Macul',
      supplierTaxId: '76.543.210-3',
      documentNumber: '10293',
      issueDate: '2026-11-03',
      customerName: 'Transportes Andinos SpA',
      customerTaxId: '76.123.456-0',
      items: [
        { description: 'Aceite 15W40 (8 L)', quantity: 1, unitPrice: 56_000 },
        { description: 'Filtro de aceite', quantity: 2, unitPrice: 9_500 },
      ],
    });
    const lines = await pdfToLines(await loadPdfJs(), pdf);
    const r = extractInvoice(lines, CL);
    assert.equal(r.status, 'EXTRACTED', JSON.stringify({ lines, r }, null, 1));
    // Lo mismo que hace la API al subir: lectura en un hilo aparte con tiempo máximo.
    const viaWorker = await extractInvoiceFromPdf(Buffer.from(pdf), CL);
    assert.deepEqual(viaWorker, r);
    assert.equal(r.supplierName, 'LUBRICENTRO EL RAPIDO SPA');
    assert.equal(r.supplierTaxId, '76543210-3');
    assert.equal(r.documentNumber, '10293');
    assert.equal(r.issueDate, '2026-11-03');
    assert.deepEqual([r.netAmount, r.taxAmount, r.totalAmount], [75000, 14250, 89250]);
  });

  it('un PDF dañado termina sin montos (no_text) y no cuelga', async () => {
    const r = await extractInvoiceFromPdf(Buffer.from('%PDF-1.7 basura'), CL);
    assert.ok(r.warnings.includes('no_text'));
  });

  it('un PDF sin texto devuelve []', async () => {
    const lines = await pdfToLines(await loadPdfJs(), buildSimplePdf([], [{ x: 10, y: 10, w: 100, h: 100 }]));
    assert.deepEqual(lines, []);
  });
});
