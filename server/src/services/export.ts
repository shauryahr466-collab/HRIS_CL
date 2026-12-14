import ExcelJS from 'exceljs';
import PDFDocument from 'pdfkit';
import type { Response } from 'express';
import { downloadHeaders } from '../lib/http';
import { formatBsDate, formatDualDate, formatNepalDateTime, todayNepalISO } from '../lib/dates';
import { displayCode } from '../lib/attendanceCodes';
import { MONEY_EXCEL_FORMAT, money } from '../lib/money';

export interface ExportColumn {
  key: string;
  header: string;
  width?: number;
  align?: 'left' | 'right' | 'center';
  /** A money column: always two decimals, e.g. 1,273,646.92. */
  money?: boolean;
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
  orientation?: 'portrait' | 'landscape';
  company?: string;
}

const THEME = {
  navy: 'FF1E3A5F',
  navySoft: 'FFE8F0F9',
  white: 'FFFFFFFF',
  border: 'FFCBD5E1',
  zebra: 'FFF5F8FC',
  totals: 'FFDBEAFE',
  ink: 'FF0F172A',
  muted: 'FF475569',
};

/** Colouring used for attendance status codes in Excel and PDF cells. */
const STATUS_FILL: Record<string, { fill: string; text: string }> = {
  P: { fill: 'FFDCFCE7', text: 'FF166534' },
  'P+OT': { fill: 'FFCCFBF1', text: 'FF115E59' },
  PWO: { fill: 'FFEDE9FE', text: 'FF5B21B6' },
  PPH: { fill: 'FFEDE9FE', text: 'FF5B21B6' },
  OT: { fill: 'FFCCFBF1', text: 'FF115E59' },
  A: { fill: 'FFFEE2E2', text: 'FF991B1B' },
  WO: { fill: 'FFE2E8F0', text: 'FF334155' },
  PH: { fill: 'FFEDE9FE', text: 'FF5B21B6' },
  PL: { fill: 'FFDBEAFE', text: 'FF1E40AF' },
  L: { fill: 'FFDBEAFE', text: 'FF1E40AF' },
  UL: { fill: 'FFFEF3C7', text: 'FF92400E' },
  MP: { fill: 'FFFFEDD5', text: 'FF9A3412' },
  MI: { fill: 'FFFFEDD5', text: 'FF9A3412' },
  MD: { fill: 'FFFFEDD5', text: 'FF9A3412' },
  SPF: { fill: 'FFFFEDD5', text: 'FF9A3412' },
  HD: { fill: 'FFFEF9C3', text: 'FF854D0E' },
  FA: { fill: 'FFFAE8FF', text: 'FF86198F' },
  OD: { fill: 'FFCFFAFE', text: 'FF155E75' },
  FD: { fill: 'FFD1FAE5', text: 'FF065F46' },
};

const isStatusColumn = (key: string) => key === 'status_code' || /^d\d+$/.test(key);

const statusOf = (value: unknown) => displayCode(String(value ?? '').replace('*', '').trim());

/** Show the official code in exported cells, but keep the late star. */
const statusText = (value: unknown) => {
  const raw = String(value ?? '');
  return `${statusOf(raw)}${raw.includes('*') ? '*' : ''}`;
};

function border(style: 'thin' | 'medium' | 'double' = 'thin', color = THEME.border) {
  const side = { style, color: { argb: color } };
  return { top: side, left: side, bottom: side, right: side };
}

function buildSheet(wb: ExcelJS.Workbook, opts: WorkbookOptions) {
  const columns: ExportColumn[] = opts.columns.length ? opts.columns : [{ key: 'value', header: 'Value' }];
  const lastCol = columns.length;
  const company = opts.company || 'Attendance Management System';
  const landscape = opts.orientation ? opts.orientation === 'landscape' : lastCol > 7;
  const sheetName = (opts.sheetName || 'Sheet1').replace(/[*?:/\\[\]]/g, ' ').slice(0, 31) || 'Sheet1';

  const ws = wb.addWorksheet(sheetName, {
    properties: { tabColor: { argb: THEME.navy }, defaultRowHeight: 16 },
    pageSetup: {
      paperSize: 9,
      orientation: landscape ? 'landscape' : 'portrait',
      fitToPage: true,
      fitToWidth: 1,
      fitToHeight: 0,
      horizontalCentered: true,
      margins: { left: 0.35, right: 0.35, top: 0.65, bottom: 0.65, header: 0.3, footer: 0.3 },
    },
    headerFooter: {
      oddHeader: `&L&"Calibri,Bold"&9${company}&R&9${opts.title ?? sheetName}`,
      oddFooter: `&L&8Generated ${formatNepalDateTime(new Date().toISOString())}  |  BS ${formatBsDate(todayNepalISO())}&C&8Page &P of &N&R&8${company}`,
    },
  });

  ws.columns = columns.map((c) => ({
    width: Math.max(7, Math.min(42, c.width ?? Math.max(10, Math.min(26, c.header.length + 4)))),
  }));

  let rowIndex = 1;
  if (opts.title) {
    for (let c = 1; c <= lastCol; c++) {
      const cell = ws.getCell(rowIndex, c);
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: THEME.navy } };
      cell.border = border('thin', THEME.navy);
    }
    ws.mergeCells(rowIndex, 1, rowIndex, lastCol);
    const cell = ws.getCell(rowIndex, 1);
    cell.value = opts.title;
    cell.font = { bold: true, size: 14, color: { argb: THEME.white }, name: 'Calibri' };
    cell.alignment = { horizontal: 'center', vertical: 'middle' };
    ws.getRow(rowIndex).height = 30;
    rowIndex++;
  }
  if (opts.subtitle) {
    for (let c = 1; c <= lastCol; c++) {
      const cell = ws.getCell(rowIndex, c);
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: THEME.navySoft } };
      cell.border = border('thin', THEME.border);
    }
    ws.mergeCells(rowIndex, 1, rowIndex, lastCol);
    const cell = ws.getCell(rowIndex, 1);
    cell.value = opts.subtitle;
    cell.font = { bold: true, size: 10.5, color: { argb: 'FF1E3A5F' }, name: 'Calibri' };
    cell.alignment = { horizontal: 'center', vertical: 'middle' };
    ws.getRow(rowIndex).height = 20;
    rowIndex++;
  }
  for (const line of opts.meta ?? []) {
    ws.mergeCells(rowIndex, 1, rowIndex, lastCol);
    const cell = ws.getCell(rowIndex, 1);
    cell.value = line;
    cell.font = { size: 9, color: { argb: THEME.muted }, italic: true, name: 'Calibri' };
    cell.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
    ws.getRow(rowIndex).height = 16;
    rowIndex++;
  }

  const headerRowIndex = rowIndex;
  const header = ws.getRow(headerRowIndex);
  columns.forEach((c, i) => {
    const cell = header.getCell(i + 1);
    cell.value = c.header;
    cell.font = { bold: true, color: { argb: THEME.white }, size: 9.5, name: 'Calibri' };
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: THEME.navy } };
    cell.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
    cell.border = border('thin', THEME.navy);
  });
  header.height = 28;
  rowIndex++;

  for (const row of opts.rows) {
    const r = ws.getRow(rowIndex);
    columns.forEach((c, i) => {
      const rawValue = row[c.key] ?? '';
      const value = isStatusColumn(c.key) ? statusText(rawValue) : rawValue;
      const cell = r.getCell(i + 1);
      cell.value = value as any;
      cell.font = { size: 9.5, name: 'Calibri', color: { argb: THEME.ink } };
      const numeric = typeof value === 'number';
      cell.alignment = {
        horizontal: c.align ?? (numeric ? 'right' : 'left'),
        vertical: 'middle',
        wrapText: String(value ?? '').length > 32,
      };
      if (numeric) cell.numFmt = c.money ? MONEY_EXCEL_FORMAT : '#,##0.##';
      cell.border = border('thin');
      if (rowIndex % 2 === 0) {
        cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: THEME.zebra } };
      }
      if (isStatusColumn(c.key)) {
        const tone = STATUS_FILL[statusOf(value)];
        if (tone) {
          cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: tone.fill } };
          cell.font = { size: 9.5, name: 'Calibri', bold: true, color: { argb: tone.text } };
        }
      }
    });
    r.height = 17;
    rowIndex++;
  }

  if (opts.totals) {
    const r = ws.getRow(rowIndex);
    columns.forEach((c, i) => {
      const value = opts.totals?.[c.key] ?? '';
      const cell = r.getCell(i + 1);
      cell.value = value as any;
      cell.font = { bold: true, size: 9.5, name: 'Calibri', color: { argb: THEME.ink } };
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: THEME.totals } };
      cell.alignment = { horizontal: c.align ?? (typeof value === 'number' ? 'right' : 'left'), vertical: 'middle' };
      if (typeof value === 'number') cell.numFmt = c.money ? MONEY_EXCEL_FORMAT : '#,##0.##';
      const b = border('thin');
      b.top = { style: 'double', color: { argb: THEME.navy } };
      cell.border = b;
    });
    r.height = 19;
    rowIndex++;
  }

  if (opts.signatures?.length) {
    rowIndex++;
    for (const line of opts.signatures) {
      ws.mergeCells(rowIndex, 1, rowIndex, lastCol);
      const cell = ws.getCell(rowIndex, 1);
      cell.value = line;
      cell.font = { size: 9.5, bold: true, name: 'Calibri', color: { argb: THEME.ink } };
      cell.alignment = { horizontal: 'left', vertical: 'middle' };
      cell.border = { bottom: { style: 'dotted', color: { argb: THEME.border } } };
      ws.getRow(rowIndex).height = 24;
      rowIndex++;
    }
    ws.mergeCells(rowIndex, 1, rowIndex, lastCol);
    const note = ws.getCell(rowIndex, 1);
    note.value = `BS date: ${formatBsDate(todayNepalISO())}  |  ${formatDualDate(todayNepalISO())}`;
    note.font = { size: 8, italic: true, color: { argb: THEME.muted } };
    note.alignment = { horizontal: 'right' };
  }

  ws.views = [{ state: 'frozen', xSplit: 0, ySplit: headerRowIndex }];
  if (opts.rows.length) {
    ws.autoFilter = {
      from: { row: headerRowIndex, column: 1 },
      to: { row: headerRowIndex, column: lastCol },
    };
  }
  ws.pageSetup.printTitlesRow = `${headerRowIndex}:${headerRowIndex}`;
  return ws;
}

function newWorkbook() {
  const wb = new ExcelJS.Workbook();
  wb.creator = 'Attendance Management System';
  wb.created = new Date();
  wb.modified = new Date();
  return wb;
}

/** One styled sheet. Kept for existing single-report exports. */
export async function workbookBuffer(opts: WorkbookOptions): Promise<Buffer> {
  return multiSheetWorkbook([opts]);
}

/** Many styled sheets in one workbook - the basis of the central HR report pack. */
export async function multiSheetWorkbook(sheets: WorkbookOptions[]): Promise<Buffer> {
  if (!sheets.length) throw new Error('Workbook needs at least one sheet');
  const wb = newWorkbook();
  const used = new Set<string>();
  for (const sheet of sheets) {
    const ws = buildSheet(wb, sheet);
    let name = ws.name;
    let n = 2;
    while (used.has(name.toLowerCase())) {
      const suffix = ` (${n++})`;
      name = `${ws.name.slice(0, 31 - suffix.length)}${suffix}`;
    }
    used.add(name.toLowerCase());
    ws.name = name;
  }
  return Buffer.from(await wb.xlsx.writeBuffer());
}

export interface PdfOptions {
  title: string;
  subtitle?: string;
  meta?: string[];
  columns: ExportColumn[];
  rows: Array<Record<string, any>>;
  totals?: Record<string, any>;
  orientation?: 'portrait' | 'landscape';
  signatures?: string[];
  company?: string;
}

export function pdfBuffer(opts: PdfOptions): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    try {
      const columns = opts.columns.length ? opts.columns : [{ key: 'value', header: 'Value' }];
      const landscape = opts.orientation ? opts.orientation === 'landscape' : columns.length > 6;
      const doc = new PDFDocument({ size: 'A4', layout: landscape ? 'landscape' : 'portrait', margin: 30, bufferPages: true });
      const chunks: Buffer[] = [];
      doc.on('data', (c: Buffer) => chunks.push(c));
      doc.on('end', () => resolve(Buffer.concat(chunks)));
      doc.on('error', reject);

      const company = opts.company || 'Attendance Management System';
      const left = doc.page.margins.left;
      const right = doc.page.width - doc.page.margins.right;
      const pageWidth = right - left;
      const bottomLimit = doc.page.height - doc.page.margins.bottom - 34;

      const weights = columns.map((c) => c.width ?? Math.max(7, Math.min(26, c.header.length + 2)));
      const totalWeight = weights.reduce((a, b) => a + b, 0) || 1;
      const widths = weights.map((w) => (w / totalWeight) * pageWidth);

      const drawPageChrome = () => {
        doc.save();
        doc.rect(18, 18, doc.page.width - 36, doc.page.height - 36).lineWidth(0.7).strokeColor('#1e3a5f').stroke();
        doc.restore();
      };

      const drawHeader = () => {
        drawPageChrome();
        const bandHeight = 48;
        doc.save();
        doc.rect(left, doc.page.margins.top, pageWidth, bandHeight).fill('#1e3a5f');
        doc.restore();
        doc.fillColor('#ffffff').font('Helvetica-Bold').fontSize(12).text(company, left + 8, doc.page.margins.top + 8, {
          width: pageWidth - 16,
          align: 'left',
          lineBreak: false,
        });
        doc.font('Helvetica').fontSize(7.5).fillColor('#c7d8e8').text(
          `Bikram Sambat ${formatBsDate(todayNepalISO())}   |   ${opts.title}`,
          left + 8,
          doc.page.margins.top + 26,
          { width: pageWidth - 16, align: 'left', lineBreak: false },
        );
        let y = doc.page.margins.top + bandHeight + 10;
        doc.fillColor('#0f172a').font('Helvetica-Bold').fontSize(12).text(opts.title, left, y, { width: pageWidth, align: 'center' });
        y = doc.y + 2;
        if (opts.subtitle) {
          doc.font('Helvetica').fontSize(8.5).fillColor('#334155').text(opts.subtitle, left, y, { width: pageWidth, align: 'center' });
          y = doc.y + 1;
        }
        for (const line of opts.meta ?? []) {
          doc.font('Helvetica').fontSize(7.3).fillColor('#475569').text(line, left, y, { width: pageWidth, align: 'center' });
          y = doc.y;
        }
        y += 7;

        doc.save();
        doc.rect(left, y, pageWidth, 20).fill('#1e3a5f');
        doc.restore();
        doc.fillColor('#ffffff').font('Helvetica-Bold').fontSize(7.2);
        let x = left;
        columns.forEach((c, i) => {
          doc.text(c.header, x + 3, y + 6, { width: widths[i] - 6, align: c.align ?? 'left', lineBreak: false });
          x += widths[i];
        });
        doc.y = y + 20;
      };

      const drawRow = (row: Record<string, any>, index: number, bold = false) => {
        const values = columns.map((c) => {
          const v = row[c.key];
          if (v === null || v === undefined) return '';
          if (v instanceof Date) return v.toISOString().slice(0, 16).replace('T', ' ');
          if (isStatusColumn(c.key)) return statusText(v);
          if (c.money) return money(v);
          return String(v);
        });
        doc.font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(6.7);
        const heights = values.map((v, i) => doc.heightOfString(v || ' ', { width: widths[i] - 6, align: columns[i].align ?? 'left' }));
        const rowHeight = Math.max(12, Math.min(36, Math.max(...heights) + 4));
        if (doc.y + rowHeight > bottomLimit) {
          doc.addPage();
          drawHeader();
        }
        const y = doc.y;
        doc.save();
        doc.rect(left, y, pageWidth, rowHeight).fill(bold ? '#dbeafe' : index % 2 === 1 ? '#f5f8fc' : '#ffffff');
        doc.restore();
        let x = left;
        values.forEach((v, i) => {
          doc.save();
          doc.rect(x, y, widths[i], rowHeight).lineWidth(0.35).strokeColor('#cbd5e1').stroke();
          doc.restore();
          const tone = isStatusColumn(columns[i].key) ? STATUS_FILL[statusOf(v)] : undefined;
          if (tone) {
            doc.save();
            doc.rect(x + 0.5, y + 0.5, widths[i] - 1, rowHeight - 1).fill(tone.fill);
            doc.restore();
          }
          doc.fillColor(tone ? tone.text : '#0f172a')
            .font(bold || tone ? 'Helvetica-Bold' : 'Helvetica')
            .fontSize(6.7)
            .text(v, x + 3, y + 2, { width: widths[i] - 6, height: rowHeight - 4, align: columns[i].align ?? 'left', ellipsis: true });
          x += widths[i];
        });
        doc.y = y + rowHeight;
      };

      drawHeader();
      opts.rows.forEach((r, i) => drawRow(r, i));
      if (opts.totals) drawRow(opts.totals, 0, true);

      if (opts.signatures?.length) {
        const boxHeight = 42;
        if (doc.y + boxHeight + 30 > bottomLimit) {
          doc.addPage();
          drawHeader();
        }
        const y = doc.y + 18;
        const gap = 10;
        const boxWidth = (pageWidth - gap * (opts.signatures.length - 1)) / Math.max(1, opts.signatures.length);
        opts.signatures.forEach((line, i) => {
          const x = left + i * (boxWidth + gap);
          doc.save();
          doc.rect(x, y, boxWidth, boxHeight).lineWidth(0.6).strokeColor('#94a3b8').stroke();
          doc.restore();
          doc.fillColor('#0f172a').font('Helvetica-Bold').fontSize(7).text(line, x + 4, y + 5, { width: boxWidth - 8, height: 10, ellipsis: true });
          doc.font('Helvetica').fontSize(6.5).fillColor('#475569');
          doc.text('Signature: ______________________', x + 4, y + 19, { width: boxWidth - 8, lineBreak: false });
          doc.text(`Date (BS): _____________________`, x + 4, y + 30, { width: boxWidth - 8, lineBreak: false });
        });
        doc.y = y + boxHeight;
      }

      const range = doc.bufferedPageRange();
      for (let i = 0; i < range.count; i++) {
        doc.switchToPage(range.start + i);
        drawPageChrome();
        const footerY = doc.page.height - doc.page.margins.bottom + 8;
        doc.save();
        doc.moveTo(left, footerY - 4).lineTo(right, footerY - 4).lineWidth(0.5).strokeColor('#cbd5e1').stroke();
        doc.restore();
        doc.fillColor('#64748b').font('Helvetica').fontSize(6.3);
        // The footer sits below the bottom margin. Without this, pdfkit treats the
        // footer text as overflow and adds a new page for it, which printed as
        // blank pages 2 and 3 on a one-page bill.
        const savedBottom = doc.page.margins.bottom;
        doc.page.margins.bottom = 0;
        doc.text(
          `${company}  |  Generated ${formatNepalDateTime(new Date().toISOString())}  |  BS ${formatBsDate(todayNepalISO())}`,
          left,
          footerY,
          { width: pageWidth * 0.62, align: 'left', lineBreak: false },
        );
        doc.text(`Page ${i + 1} of ${range.count}`, left + pageWidth * 0.62, footerY, {
          width: pageWidth * 0.38,
          align: 'right',
          lineBreak: false,
        });
        doc.page.margins.bottom = savedBottom;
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

export async function sendMultiSheetWorkbook(res: Response, fileName: string, sheets: WorkbookOptions[]) {
  const buf = await multiSheetWorkbook(sheets);
  downloadHeaders(res, fileName, 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.end(buf);
}

export async function sendPdf(res: Response, fileName: string, opts: PdfOptions) {
  const buf = await pdfBuffer(opts);
  downloadHeaders(res, fileName, 'application/pdf');
  res.end(buf);
}
