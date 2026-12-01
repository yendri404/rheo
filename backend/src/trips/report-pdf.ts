import PDFDocument from 'pdfkit';
import type { TripReport } from './trip.ts';

const PAGE = { width: 595.28, height: 841.89, margin: 42 };
const GREEN = '#2D8665';
const DARK = '#1f2b25';
const MUTED = '#64736a';
const TABLE_WIDTH = PAGE.width - PAGE.margin * 2;
const COLUMNS = [32, 145, 205, 129] as const;

function date(iso: string): string {
  return new Date(iso).toLocaleDateString('es-VE', { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' });
}

function time(iso: string | null): string {
  return iso ? new Date(iso).toLocaleTimeString('es-VE', { hour: '2-digit', minute: '2-digit', hour12: true }) : 'Pendiente';
}

function drawPageHeader(doc: PDFKit.PDFDocument, report: TripReport, pageNumber: number): number {
  const { width, margin } = PAGE;
  const kind = report.route.kind === 'pickup' ? 'Recogida' : 'Destino';
  doc.rect(0, 0, width, 145).fill(GREEN);
  doc.fillColor('#ffffff').font('Helvetica-Bold').fontSize(10).text(`RHEO  |  ${report.companyName.toUpperCase()}`, margin, 32);
  doc.fontSize(25).text(`Ruta ${report.route.name}`, margin, 55, { width: width - margin * 2 });
  doc.font('Helvetica').fontSize(10).text(`${kind}  ·  ${date(report.startedAt)}`, margin, 91);
  doc.fillColor('#dbf2e7').fontSize(9).text(`Lista de pasajeros  ·  Página ${pageNumber}`, margin, 116);
  doc.fillColor(MUTED).font('Helvetica-Bold').fontSize(8).text('CHOFER', margin, 169);
  doc.fillColor(DARK).fontSize(12).text(report.driverName ?? '—', margin, 184, { width: 220 });
  doc.fillColor(MUTED).fontSize(8).text(report.route.kind === 'pickup' ? 'INICIO' : 'PARADA', 320, 169);
  doc.fillColor(DARK).fontSize(12).text(time(report.startedAt), 320, 184);
  doc.fillColor(MUTED).fontSize(8).text('PASAJEROS', 440, 169);
  doc.fillColor(DARK).fontSize(12).text(String(report.passengers.length), 440, 184);
  return 224;
}

function drawTableHeader(doc: PDFKit.PDFDocument, y: number, report: TripReport): number {
  doc.rect(PAGE.margin, y, TABLE_WIDTH, 23).fill('#edf4f0');
  const labels = ['#', 'PASAJERO', 'DIRECCIÓN', report.route.kind === 'pickup' ? 'RECOGIDA' : 'PARADA'];
  let x = PAGE.margin;
  doc.font('Helvetica-Bold').fontSize(7.5).fillColor('#456055');
  labels.forEach((label, index) => {
    doc.text(label, x + 8, y + 8, { width: COLUMNS[index]! - 12, lineBreak: false });
    x += COLUMNS[index]!;
  });
  return y + 23;
}

function rowHeight(doc: PDFKit.PDFDocument, passenger: TripReport['passengers'][number]): number {
  const nameHeight = doc.font('Helvetica-Bold').fontSize(9.5).heightOfString(passenger.name, { width: COLUMNS[1] - 16 });
  const addressHeight = doc.font('Helvetica').fontSize(8.5).heightOfString(passenger.address || 'Sin dirección', { width: COLUMNS[2] - 16 });
  return Math.max(31, nameHeight + 14, addressHeight + 14);
}

/** Generates a branded, portable PDF with a real table of every passenger in the recorded order. */
export function renderTripReportPdf(report: TripReport): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: 'A4', margins: { top: 0, bottom: 0, left: 0, right: 0 }, info: { Title: `Rheo - Ruta ${report.route.name}` } });
    const chunks: Buffer[] = [];
    doc.on('data', (chunk: Buffer) => chunks.push(chunk));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
    let pageNumber = 1;
    let y = drawTableHeader(doc, drawPageHeader(doc, report, pageNumber), report);
    const nextPage = () => {
      doc.addPage();
      pageNumber += 1;
      y = drawTableHeader(doc, drawPageHeader(doc, report, pageNumber), report);
    };
    if (report.passengers.length === 0) {
      doc.font('Helvetica').fontSize(10).fillColor(MUTED).text('No hubo pasajeros anotados en esta ruta.', PAGE.margin + 8, y + 18);
    }
    for (const passenger of report.passengers) {
      const height = rowHeight(doc, passenger);
      if (y + height > PAGE.height - 48) nextPage();
      doc.lineWidth(0.5).strokeColor('#cfdbd4').moveTo(PAGE.margin, y + height).lineTo(PAGE.margin + TABLE_WIDTH, y + height).stroke();
      doc.roundedRect(PAGE.margin + 8, y + 8, 17, 17, 8.5).fill(GREEN);
      doc.fillColor('#ffffff').font('Helvetica-Bold').fontSize(7.5).text(String(passenger.order), PAGE.margin + 8, y + 13, { width: 17, align: 'center' });
      doc.fillColor(DARK).font('Helvetica-Bold').fontSize(9.5).text(passenger.name, PAGE.margin + COLUMNS[0] + 8, y + 9, { width: COLUMNS[1] - 16 });
      doc.font('Helvetica').fontSize(8.5).text(passenger.address || 'Sin dirección', PAGE.margin + COLUMNS[0] + COLUMNS[1] + 8, y + 9, { width: COLUMNS[2] - 16 });
      doc.fillColor(passenger.confirmedAt ? DARK : MUTED).fontSize(8.5).text(time(passenger.confirmedAt), PAGE.margin + COLUMNS[0] + COLUMNS[1] + COLUMNS[2] + 8, y + 9, { width: COLUMNS[3] - 16 });
      y += height;
    }
    doc.fillColor(MUTED).font('Helvetica').fontSize(8).text('Rheo · Transporte inteligente', PAGE.margin, PAGE.height - 28);
    doc.end();
  });
}
