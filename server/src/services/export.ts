import ExcelJS from 'exceljs';
import PDFDocument from 'pdfkit';
import type { Response } from 'express';
import { downloadHeaders } from '../lib/http';
import { formatBsDate } from '../lib/dates';

export interface ExportColumn {
  key: string;
  header: string;
  width?: number;
  align?: 'left' | 'right' | 'center';
}

export interface WorkbookOptions {
  sheetName: string;
  title?: string;
  subtitle?: string;
  meta?: string[];
  columns: ExportColumn[];
  rows: Array<Record<string, any>>;
  totals?: Record<string, any>;
  signatures?: string[];
}

export async function workbookBuffer(opts: WorkbookOptions): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  wb.creator = 'Attendance Management System';
  wb.created = new Date();
  const ws = wb.addWorksheet(opts.sheetName.slice(0, 31) || 'Sheet1', {
    views: [{ state: 'frozen', ySplit: (opts.title ? 4 : 1) + (opts.meta?.length ?? 0) }],
  });

  let headerRowIndex = 1;
  if (opts.title) {
    ws.mergeCells(1, 1, 1, Math.max(1, opts.columns.length));
    const cell = ws.getCell(1, 1);
    cell.value = opts.title;
    cell.font = { bold: true, size: 14 };
    cell.alignment = { horizontal: 'center' };
    headerRowIndex = 2;
    if (opts.subtitle) {
      ws.mergeCells(2, 1, 2, Math.max(1, opts.columns.length));
      ws.getCell(2, 1).value = opts.subtitle;
      ws.getCell(2, 1).alignment = { horizontal: 'center' };
      headerRowIndex = 3;
    }
  }
  for (const line of opts.meta ?? []) {
    ws.mergeCells(headerRowIndex, 1, headerRowIndex, Math.max(1, opts.columns.length));
    ws.getCell(headerRowIndex, 1).value = line;
    ws.getCell(headerRowIndex, 1).font = { size: 9, color: { argb: 'FF475569' } };
    headerRowIndex++;
  }

  const header = ws.getRow(headerRowIndex);
  opts.columns.forEach((c, i) => {
    const cell = header.getCell(i + 1);
    cell.value = c.header;
    cell.font = { bold: true, color: { argb: 'FFFFFFFF' }, size: 9 };
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1E3A5F' } };
    cell.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
    cell.border = { bottom: { style: 'thin', color: { argb: 'FF94A3B8' } } };
  });
  header.height = 24;
  ws.columns = opts.columns.map((c) => ({ width: c.width ?? Math.max(10, Math.min(28, c.header.length + 4)) }));

  for (const row of opts.rows) {
    const values = opts.columns.map((c) => row[c.key] ?? '');
    const r = ws.addRow(values);
    r.font = { size: 9 };
    opts.columns.forEach((c, i) => {
      const cell = r.getCell(i + 1);
      if (c.align) cell.alignment = { horizontal: c.align };
      if (typeof row[c.key] === 'number') cell.alignment = { horizontal: 'right' };
    });
  }
  if (opts.totals) {
    const r = ws.addRow(opts.columns.map((c) => opts.totals?.[c.key] ?? ''));
    r.font = { bold: true, size: 9 };
    r.eachCell((cell) => {
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFE2E8F0' } };
    });
  }
  if (opts.signatures?.length) {
    ws.addRow([]);
    ws.addRow(opts.signatures);
  }
  ws.autoFilter = undefined;
  return Buffer.from(await wb.xlsx.writeBuffer());
}

export interface PdfOptions {
  title: string;
  subtitle?: string;
  meta?: string[];
  columns: ExportColumn[];
  rows: Array<Record<string, any>>;
  orientation?: 'portrait' | 'landscape';
  signatures?: string[];
  company?: string;
}

export function pdfBuffer(opts: PdfOptions): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    try {
      const landscape = opts.orientation !== 'portrait' && opts.columns.length > 6;
      const doc = new PDFDocument({ size: 'A4', layout: landscape ? 'landscape' : 'portrait', margin: 28, bufferPages: true });
      const chunks: Buffer[] = [];
      doc.on('data', (c: Buffer) => chunks.push(c));
      doc.on('end', () => resolve(Buffer.concat(chunks)));
      doc.on('error', reject);

      const pageWidth = doc.page.width - doc.page.margins.left - doc.page.margins.right;
      const cols = opts.columns;
      const weights = cols.map((c) => c.width ?? Math.max(6, Math.min(26, c.header.length + 2)));
      const totalWeight = weights.reduce((a, b) => a + b, 0) || 1;
      const widths = weights.map((w) => (w / totalWeight) * pageWidth);

      const drawHeader = () => {
        let y = doc.y;
        doc.font('Helvetica-Bold').fontSize(13).text(opts.company || 'Attendance Management System', { align: 'center' });
        doc.moveDown(0.2);
        doc.fontSize(11).text(opts.title, { align: 'center' });
        if (opts.subtitle) {
          doc.font('Helvetica').fontSize(8).fillColor('#475569').text(opts.subtitle, { align: 'center' });
        }
        for (const line of opts.meta ?? []) {
          doc.font('Helvetica').fontSize(7.5).fillColor('#475569').text(line, { align: 'center' });
        }
        doc.fillColor('#000000');
        y = doc.y + 6;
        doc.rect(doc.page.margins.left, y, pageWidth, 16).fill('#1e3a5f');
        doc.fillColor('#ffffff').font('Helvetica-Bold').fontSize(7);
        let x = doc.page.margins.left + 2;
        cols.forEach((c, i) => {
          doc.text(c.header, x, y + 4.5, { width: widths[i] - 4, align: c.align ?? 'left', lineBreak: false });
          x += widths[i];
        });
        doc.fillColor('#000000');
        doc.y = y + 18;
      };

      const drawRow = (row: Record<string, any>, index: number) => {
        const values = cols.map((c) => {
          const v = row[c.key];
          return v === null || v === undefined ? '' : String(v);
        });
        doc.font('Helvetica').fontSize(6.8);
        const heights = values.map((v, i) => doc.heightOfString(v, { width: widths[i] - 4 }));
        const rowHeight = Math.max(12, Math.min(30, Math.max(...heights) + 4));
        if (doc.y + rowHeight > doc.page.height - doc.page.margins.bottom - 24) {
          doc.addPage();
          drawHeader();
        }
        const y = doc.y;
        if (index % 2 === 1) doc.rect(doc.page.margins.left, y, pageWidth, rowHeight).fill('#f1f5f9');
        doc.fillColor('#0f172a');
        let x = doc.page.margins.left + 2;
        values.forEach((v, i) => {
          doc.text(v, x, y + 2.5, { width: widths[i] - 4, align: cols[i].align ?? 'left' });
          x += widths[i];
        });
        doc.y = y + rowHeight;
      };

      drawHeader();
      opts.rows.forEach((r, i) => drawRow(r, i));
      if (opts.signatures?.length) {
        if (doc.y > doc.page.height - 110) doc.addPage();
        doc.moveDown(2);
        doc.font('Helvetica').fontSize(8);
        doc.text(opts.signatures.join('        '));
      }

      const range = doc.bufferedPageRange();
      for (let i = 0; i < range.count; i++) {
        doc.switchToPage(range.start + i);
        doc.font('Helvetica').fontSize(6.5).fillColor('#64748b');
        doc.text(
          `Generated ${new Date().toLocaleString()}  |  Page ${i + 1} of ${range.count}  |  ${formatBsDate(new Date().toISOString().slice(0, 10))}`,
          doc.page.margins.left,
          doc.page.height - doc.page.margins.bottom + 6,
          { width: pageWidth, align: 'center', lineBreak: false },
        );
      }
      doc.end();
    } catch (err) {
      reject(err);
    }
  });
}

export async function sendWorkbook(res: Response, fileName: string, opts: WorkbookOptions) {
  const buf = await workbookBuffer(opts);
  downloadHeaders(res, fileName, 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.end(buf);
}

export async function sendPdf(res: Response, fileName: string, opts: PdfOptions) {
  const buf = await pdfBuffer(opts);
  downloadHeaders(res, fileName, 'application/pdf');
  res.end(buf);
}
