import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import PDFDocument from 'pdfkit';
import { CATEGORY_LABELS, PAYMENT_METHOD_LABELS, SERVICE_LINE } from '../../config/constants.js';
import { dec } from '../../utils/money.js';
import { dateOnly, formatDdMmYyyy, todayIso } from '../../utils/dates.js';
import { extractCustomerServices } from '../customers/serializers.js';

type AnyRecord = Record<string, any>;

const NAVY = '#1e3a5f';
const GOLD = '#eab308';
const DARK = '#0f172a';
const MUTED = '#64748b';
const BORDER = '#cbd5e1';
const LIGHT = '#f8fafc';

const MODULE_DIR = path.dirname(fileURLToPath(import.meta.url));
const LOGO_CANDIDATES = [
  path.resolve(MODULE_DIR, '../../../assets/logo-white.png'),
  path.resolve(MODULE_DIR, '../../../../frontend/dist/logo-white.png'),
  path.resolve(MODULE_DIR, '../../../../frontend/public/logo-white.png'),
];

function findLogoPath(): string | null {
  for (const candidate of LOGO_CANDIDATES) {
    if (fs.existsSync(candidate)) return candidate;
  }
  return null;
}

const PAGE_WIDTH = 595.28;
const PAGE_HEIGHT = 841.89;
const MARGIN = 36;
const CONTENT_WIDTH = PAGE_WIDTH - MARGIN * 2;
const BOTTOM_LIMIT = PAGE_HEIGHT - 46;

const FONT_CANDIDATES = [
  {
    regular: '/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf',
    bold: '/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf',
  },
  {
    regular: '/usr/share/fonts/truetype/liberation/LiberationSans-Regular.ttf',
    bold: '/usr/share/fonts/truetype/liberation/LiberationSans-Bold.ttf',
  },
  {
    regular: 'C:\\Windows\\Fonts\\arial.ttf',
    bold: 'C:\\Windows\\Fonts\\arialbd.ttf',
  },
];

interface FontSet {
  regular: string;
  bold: string;
  supportsRupee: boolean;
}

function detectFonts(): FontSet {
  for (const candidate of FONT_CANDIDATES) {
    if (fs.existsSync(candidate.regular)) {
      return {
        regular: candidate.regular,
        bold: fs.existsSync(candidate.bold) ? candidate.bold : candidate.regular,
        supportsRupee: true,
      };
    }
  }
  return { regular: 'Helvetica', bold: 'Helvetica-Bold', supportsRupee: false };
}

function registerFonts(doc: PDFKit.PDFDocument, fonts: FontSet): FontSet {
  if (fonts.regular === 'Helvetica') return fonts;
  try {
    doc.registerFont('AppRegular', fonts.regular);
    doc.registerFont('AppBold', fonts.bold);
    return { regular: 'AppRegular', bold: 'AppBold', supportsRupee: fonts.supportsRupee };
  } catch {
    return { regular: 'Helvetica', bold: 'Helvetica-Bold', supportsRupee: false };
  }
}

/** Indian digit grouping, e.g. 1234567.8 -> ₹12,34,567.80 */
function inr(value: unknown, fonts: FontSet): string {
  const amount = dec(value as any).toFixed(2);
  const [rupeesRaw, paise] = amount.split('.');
  const negative = rupeesRaw.startsWith('-');
  const rupees = negative ? rupeesRaw.slice(1) : rupeesRaw;

  let grouped = rupees;
  if (rupees.length > 3) {
    const last3 = rupees.slice(-3);
    let body = rupees.slice(0, -3);
    const groups: string[] = [];
    while (body.length) {
      groups.unshift(body.slice(-2));
      body = body.slice(0, -2);
    }
    grouped = `${groups.join(',')},${last3}`;
  }

  const prefix = fonts.supportsRupee ? '₹' : 'Rs. ';
  return `${negative ? '-' : ''}${prefix}${grouped}.${paise}`;
}

function methodLabel(method: string | null | undefined): string {
  if (!method) return '—';
  return PAYMENT_METHOD_LABELS[method as keyof typeof PAYMENT_METHOD_LABELS] || method;
}

function categoryLabel(category: string | null | undefined): string {
  if (!category) return '—';
  return CATEGORY_LABELS[category as keyof typeof CATEGORY_LABELS] || category;
}

function drawPageFrame(doc: PDFKit.PDFDocument): void {
  doc.save();
  doc.strokeColor(NAVY).lineWidth(1.8);
  doc.roundedRect(20, 20, PAGE_WIDTH - 40, PAGE_HEIGHT - 40, 8).stroke();
  doc.strokeColor(GOLD).lineWidth(0.9);
  doc.roundedRect(24, 24, PAGE_WIDTH - 48, PAGE_HEIGHT - 48, 5).stroke();
  doc.restore();
}

function ensureSpace(doc: PDFKit.PDFDocument, needed: number): void {
  if (doc.y + needed > BOTTOM_LIMIT) {
    doc.addPage();
    doc.y = 58;
  }
}

function sectionHeading(doc: PDFKit.PDFDocument, fonts: FontSet, text: string): void {
  ensureSpace(doc, 28);
  const y = doc.y;
  doc.save();
  doc.fillColor(GOLD).rect(MARGIN, y + 1, 3, 12).fill();
  doc.restore();
  doc.fillColor(NAVY).font(fonts.bold).fontSize(10).text(text, MARGIN + 9, y + 1);
  const lineY = y + 17;
  doc.save();
  doc.strokeColor('#e2e8f0').lineWidth(0.7).moveTo(MARGIN, lineY).lineTo(MARGIN + CONTENT_WIDTH, lineY).stroke();
  doc.restore();
  doc.y = lineY + 8;
}

function drawHeader(
  doc: PDFKit.PDFDocument,
  fonts: FontSet,
  meta: { receiptNo: string; issuedOn: string; preparedBy: string },
): void {
  const top = 40;
  const height = 92;

  doc.save();
  doc.fillColor(NAVY).rect(MARGIN, top, CONTENT_WIDTH, height).fill();
  doc.fillColor(GOLD).rect(MARGIN, top + height, CONTENT_WIDTH, 3).fill();
  doc.restore();

  // Brand logo card
  const logoBoxX = MARGIN + 14;
  const logoBoxY = top + 12;
  const logoBoxSize = 68;
  doc.save();
  doc.roundedRect(logoBoxX, logoBoxY, logoBoxSize, logoBoxSize, 8).fillAndStroke('#ffffff', GOLD);
  doc.restore();

  const logoPath = findLogoPath();
  if (logoPath) {
    doc.image(logoPath, logoBoxX + 3, logoBoxY + 3, {
      fit: [logoBoxSize - 6, logoBoxSize - 6],
      align: 'center',
      valign: 'center',
    });
  }

  const brandX = MARGIN + 94;
  doc.fillColor('#ffffff').font(fonts.bold).fontSize(19).text('Bhavesh Solanki', brandX, top + 16);
  doc
    .fillColor('#cbd5e1')
    .font(fonts.regular)
    .fontSize(9.5)
    .text('RTO & Insurance Advisor', brandX, top + 40);
  doc
    .fillColor(GOLD)
    .font(fonts.bold)
    .fontSize(10)
    .text('Mob: +91 8866787500', brandX, top + 56);

  const rightWidth = 185;
  const rightX = MARGIN + CONTENT_WIDTH - rightWidth - 14;
  doc
    .fillColor(GOLD)
    .font(fonts.bold)
    .fontSize(13.5)
    .text('PAYMENT RECEIPT', rightX, top + 15, { width: rightWidth, align: 'right' });
  doc
    .fillColor('#e2e8f0')
    .font(fonts.regular)
    .fontSize(8.6)
    .text(
      `Receipt No: ${meta.receiptNo}\nIssued On: ${meta.issuedOn}\nPrepared by: ${meta.preparedBy}`,
      rightX,
      top + 38,
      { width: rightWidth, align: 'right', lineGap: 2.5 },
    );

  doc.y = top + height + 18;
}

interface InfoRow {
  label: string;
  value: string;
  label2: string;
  value2: string;
}

function drawInfoBox(doc: PDFKit.PDFDocument, fonts: FontSet, rows: InfoRow[]): void {
  const widths = [104, 154, 100, CONTENT_WIDTH - 104 - 154 - 100];
  const rowHeight = 27;
  const height = rows.length * rowHeight;
  ensureSpace(doc, height + 14);
  const top = doc.y;

  doc.save();
  doc.fillColor(LIGHT).rect(MARGIN, top, CONTENT_WIDTH, height).fill();
  doc.strokeColor(BORDER).lineWidth(0.8).rect(MARGIN, top, CONTENT_WIDTH, height).stroke();

  let x = MARGIN;
  for (let i = 0; i < widths.length - 1; i += 1) {
    x += widths[i];
    doc.moveTo(x, top).lineTo(x, top + height).stroke();
  }
  for (let i = 1; i < rows.length; i += 1) {
    doc.moveTo(MARGIN, top + i * rowHeight).lineTo(MARGIN + CONTENT_WIDTH, top + i * rowHeight).stroke();
  }
  doc.restore();

  rows.forEach((row, index) => {
    const y = top + index * rowHeight + 8.5;
    const values = [row.label, row.value, row.label2, row.value2];
    let cellX = MARGIN + 9;
    values.forEach((value, column) => {
      const isLabel = column % 2 === 0;
      doc
        .fillColor(isLabel ? NAVY : DARK)
        .font(isLabel ? fonts.bold : fonts.regular)
        .fontSize(isLabel ? 8.8 : 9.2)
        .text(String(value ?? '—'), cellX, y, {
          width: widths[column] - 14,
          height: rowHeight - 10,
          ellipsis: true,
        });
      cellX += widths[column];
    });
  });

  doc.y = top + height + 16;
}

function drawTable(
  doc: PDFKit.PDFDocument,
  fonts: FontSet,
  headers: string[],
  rows: string[][],
  widths: number[],
  align: Array<'left' | 'center' | 'right'>,
  options: { boldLastCol?: boolean; wrap?: boolean } = {},
): void {
  const { boldLastCol = true, wrap = false } = options;
  const headerHeight = 24;
  const minRowHeight = 22;
  const totalWidth = widths.reduce((sum, width) => sum + width, 0);

  const measureRowHeight = (row: string[]): number => {
    if (!wrap) return minRowHeight;
    let maxTextHeight = 0;
    row.forEach((cell, column) => {
      const text = String(cell ?? '—');
      const isAmountCol = boldLastCol && column === row.length - 1;
      const height = doc
        .font(isAmountCol ? fonts.bold : fonts.regular)
        .fontSize(8.6)
        .heightOfString(text, { width: widths[column] - 12 });
      if (height > maxTextHeight) maxTextHeight = height;
    });
    return Math.max(minRowHeight, Math.ceil(maxTextHeight) + 12);
  };

  const drawTableHeader = (topY: number): number => {
    doc.save();
    doc.fillColor(NAVY).rect(MARGIN, topY, totalWidth, headerHeight).fill();
    doc.restore();

    let headerX = MARGIN;
    headers.forEach((header, index) => {
      doc
        .fillColor('#ffffff')
        .font(fonts.bold)
        .fontSize(8.6)
        .text(header, headerX + 5, topY + 8, {
          width: widths[index] - 10,
          align: align[index],
        });
      headerX += widths[index];
    });
    return topY + headerHeight;
  };

  const strokeSegmentGrid = (topY: number, rowHeights: number[]): void => {
    const bodyHeight = rowHeights.reduce((sum, h) => sum + h, 0);
    const segmentHeight = headerHeight + bodyHeight;
    doc.save();
    doc.strokeColor(BORDER).lineWidth(0.6).rect(MARGIN, topY, totalWidth, segmentHeight).stroke();

    let lineX = MARGIN;
    for (let i = 0; i < widths.length - 1; i += 1) {
      lineX += widths[i];
      doc.moveTo(lineX, topY).lineTo(lineX, topY + segmentHeight).stroke();
    }
    let lineY = topY + headerHeight;
    for (const rowH of rowHeights) {
      doc.moveTo(MARGIN, lineY).lineTo(MARGIN + totalWidth, lineY).stroke();
      lineY += rowH;
    }
    doc.restore();
  };

  const firstRowHeight = rows.length ? measureRowHeight(rows[0]) : 0;
  // Reserve at least the header and first row on the current page.
  ensureSpace(doc, headerHeight + firstRowHeight + 8);
  let segmentTop = doc.y;
  let rowY = drawTableHeader(segmentTop);
  let segmentHeights: number[] = [];

  rows.forEach((row, rowIndex) => {
    const currentRowHeight = measureRowHeight(row);
    if (rowY + currentRowHeight > BOTTOM_LIMIT) {
      strokeSegmentGrid(segmentTop, segmentHeights);
      doc.addPage();
      doc.y = 58;
      segmentTop = doc.y;
      rowY = drawTableHeader(segmentTop);
      segmentHeights = [];
    }

    if (rowIndex % 2 === 0) {
      doc.save();
      doc.fillColor(LIGHT).rect(MARGIN, rowY, totalWidth, currentRowHeight).fill();
      doc.restore();
    }

    let cellX = MARGIN;
    row.forEach((cell, column) => {
      const isAmountCol = boldLastCol && column === row.length - 1;
      doc
        .fillColor(DARK)
        .font(isAmountCol ? fonts.bold : fonts.regular)
        .fontSize(8.6)
        .text(String(cell ?? '—'), cellX + 6, rowY + 6.5, {
          width: widths[column] - 12,
          align: align[column],
          ...(wrap ? {} : { height: currentRowHeight - 8, ellipsis: true }),
        });
      cellX += widths[column];
    });

    rowY += currentRowHeight;
    segmentHeights.push(currentRowHeight);
  });

  strokeSegmentGrid(segmentTop, segmentHeights);
  doc.y = rowY + 14;
}

function drawSummary(
  doc: PDFKit.PDFDocument,
  fonts: FontSet,
  items: Array<{ label: string; value: string; bg: string; color: string; accent: string }>,
  pendingAmount: unknown,
): void {
  const height = 56;
  ensureSpace(doc, height + 40);
  const top = doc.y;
  const gap = 10;
  const width = (CONTENT_WIDTH - gap * 2) / 3;

  items.forEach((item, index) => {
    const x = MARGIN + index * (width + gap);
    doc.save();
    doc.roundedRect(x, top, width, height, 5).clip();
    doc.fillColor(item.bg).rect(x, top, width, height).fill();
    doc.fillColor(item.accent).rect(x, top, width, 3.5).fill();
    doc.restore();

    doc.save();
    doc.strokeColor(BORDER).lineWidth(0.7).roundedRect(x, top, width, height, 5).stroke();
    doc.restore();

    doc
      .fillColor(item.color)
      .font(fonts.bold)
      .fontSize(8.2)
      .text(item.label.toUpperCase(), x + 6, top + 11, { width: width - 12, align: 'center' });
    doc
      .fillColor(item.color)
      .font(fonts.bold)
      .fontSize(13.5)
      .text(item.value, x + 6, top + 28, { width: width - 12, align: 'center' });
  });

  const isPaid = dec(pendingAmount as any).lessThanOrEqualTo(0);
  const statusText = isPaid
    ? 'STATUS: PAID IN FULL'
    : `STATUS: BALANCE DUE (${inr(pendingAmount, fonts)})`;
  const statusBg = isPaid ? '#d1fae5' : '#fef3c7';
  const statusColor = isPaid ? '#065f46' : '#92400e';
  const pillY = top + height + 10;
  const pillWidth = isPaid ? 148 : 220;
  const pillX = MARGIN + CONTENT_WIDTH - pillWidth;

  doc.save();
  doc.fillColor(statusBg).roundedRect(pillX, pillY, pillWidth, 20, 4).fill();
  doc.strokeColor(statusColor).lineWidth(0.6).roundedRect(pillX, pillY, pillWidth, 20, 4).stroke();
  doc.restore();
  doc
    .fillColor(statusColor)
    .font(fonts.bold)
    .fontSize(8.3)
    .text(statusText, pillX + 6, pillY + 6, { width: pillWidth - 12, align: 'center' });

  doc.y = pillY + 34;
}

function drawSignatureAndFooter(doc: PDFKit.PDFDocument, fonts: FontSet): void {
  ensureSpace(doc, 92);
  const signTop = doc.y + 8;
  const signWidth = 175;
  const signX = MARGIN + CONTENT_WIDTH - signWidth;

  doc.save();
  doc.strokeColor(NAVY).lineWidth(1);
  doc.moveTo(signX, signTop + 14).lineTo(signX + signWidth, signTop + 14).stroke();
  doc.restore();
  doc
    .fillColor(NAVY)
    .font(fonts.bold)
    .fontSize(9)
    .text('For, Bhavesh Solanki', signX, signTop + 20, {
      width: signWidth,
      align: 'right',
    });
  doc
    .fillColor(MUTED)
    .font(fonts.regular)
    .fontSize(8.4)
    .text('Authorized Signatory', signX, signTop + 33, {
      width: signWidth,
      align: 'right',
    });

  const dividerY = signTop + 54;
  doc.save();
  doc.strokeColor('#e2e8f0').lineWidth(0.7).moveTo(MARGIN, dividerY).lineTo(MARGIN + CONTENT_WIDTH, dividerY).stroke();
  doc.restore();

  doc
    .fillColor(MUTED)
    .font(fonts.regular)
    .fontSize(8.4)
    .text(SERVICE_LINE, MARGIN, dividerY + 8, { width: CONTENT_WIDTH, align: 'center' });
  doc
    .fillColor(NAVY)
    .font(fonts.bold)
    .fontSize(9.8)
    .text('We value your trust — and look forward to serving you again.', MARGIN, dividerY + 22, {
      width: CONTENT_WIDTH,
      align: 'center',
    });
}

function renderDocument(
  meta: { title: string; author: string },
  build: (doc: PDFKit.PDFDocument, fonts: FontSet) => void,
): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({
      size: 'A4',
      margins: { top: 42, bottom: 34, left: MARGIN, right: MARGIN },
      bufferPages: true,
      info: { Title: meta.title, Author: meta.author },
    });

    const chunks: Buffer[] = [];
    doc.on('data', (chunk: Buffer) => chunks.push(chunk));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);

    const fonts = registerFonts(doc, detectFonts());
    doc.on('pageAdded', () => drawPageFrame(doc));
    drawPageFrame(doc);

    try {
      build(doc, fonts);
      doc.end();
    } catch (error) {
      reject(error);
    }
  });
}

export async function generatePdfReceipt(
  customer: AnyRecord,
  payments: AnyRecord[],
  totalPaid: number,
  totalPending: number,
  adminName = 'Bhavesh Solanki',
): Promise<Buffer> {
  return renderDocument(
    { title: `Receipt — ${customer.name}`, author: adminName },
    (doc, fonts) => {
      drawHeader(doc, fonts, {
        receiptNo: payments[0]?.receiptNumber || '—',
        issuedOn: formatDdMmYyyy(todayIso()),
        preparedBy: adminName,
      });

      const services = extractCustomerServices(customer);
      const isBroker = Boolean(customer.isBroker);
      const primaryServiceCount = services.length || 1;
      const brokerDetails =
        customer.serviceDetails &&
        typeof customer.serviceDetails === 'object' &&
        customer.serviceDetails.broker &&
        typeof customer.serviceDetails.broker === 'object'
          ? customer.serviceDetails.broker
          : {};
      const brokerRto = String(brokerDetails.rto_name ?? customer.rtoName ?? '').trim() || '—';
      const brokerAgent = String(brokerDetails.rto_agent_name ?? customer.rtoAgentName ?? '').trim() || '—';
      const brokerAppNo = String(brokerDetails.application_number ?? customer.applicationNumber ?? '').trim() || '—';
      const brokerCity = String(brokerDetails.city ?? customer.city ?? '').trim() || '—';
      const brokerWorkDate = formatDdMmYyyy(brokerDetails.date_of_work ?? customer.dateOfWork ?? customer.startDate);

      sectionHeading(doc, fonts, 'BILLED TO / CUSTOMER DETAILS');
      drawInfoBox(
        doc,
        fonts,
        isBroker
          ? [
              {
                label: 'Customer Name',
                value: customer.name || '—',
                label2: 'Contact',
                value2: customer.contactNumber || '—',
              },
              {
                label: 'Broker',
                value: customer.brokerName || '—',
                label2: 'Vehicle No.',
                value2: customer.vehicleNumber || '—',
              },
              {
                label: 'RTO Office',
                value: brokerRto,
                label2: 'RTO Agent',
                value2: brokerAgent,
              },
              {
                label: 'App No.',
                value: brokerAppNo,
                label2: 'City',
                value2: brokerCity,
              },
              {
                label: 'Work Date',
                value: brokerWorkDate,
                label2: 'Services',
                value2: `${primaryServiceCount} ${primaryServiceCount === 1 ? 'Service' : 'Services'}`,
              },
            ]
          : [
              {
                label: 'Customer Name',
                value: customer.name || '—',
                label2: 'Contact',
                value2: customer.contactNumber || '—',
              },
              {
                label: 'Services Used',
                value: `${primaryServiceCount} ${primaryServiceCount === 1 ? 'Service' : 'Services'} (${categoryLabel(customer.category)})`,
                label2: 'Vehicle No.',
                value2: customer.vehicleNumber || '—',
              },
              {
                label: 'Start Date',
                value: formatDdMmYyyy(customer.startDate),
                label2: 'Expiry Date',
                value2: formatDdMmYyyy(customer.endDate),
              },
            ],
      );

      sectionHeading(doc, fonts, 'SERVICES USED');
      if (isBroker) {
        const serviceRows = services.length
          ? services.map((entry, index) => [
              String(index + 1),
              entry.label,
              formatDdMmYyyy(entry.start_date),
            ])
          : [['1', 'Broker', brokerWorkDate]];
        drawTable(
          doc,
          fonts,
          ['#', 'Service', 'Work Date'],
          serviceRows,
          [40, CONTENT_WIDTH - 40 - 120, 120],
          ['center', 'left', 'center'],
          { boldLastCol: false, wrap: true },
        );
      } else {
        const serviceRows = services.length
          ? services.map((entry, index) => [
              String(index + 1),
              entry.label,
              formatDdMmYyyy(entry.start_date),
              formatDdMmYyyy(entry.end_date),
              entry.details || '—',
            ])
          : [
              [
                '1',
                categoryLabel(customer.category),
                formatDdMmYyyy(customer.startDate),
                formatDdMmYyyy(customer.endDate),
                '—',
              ],
            ];
        drawTable(
          doc,
          fonts,
          ['#', 'Service', 'Start Date', 'Expiry Date', 'Details'],
          serviceRows,
          [32, 108, 86, 86, CONTENT_WIDTH - 32 - 108 - 86 - 86],
          ['center', 'left', 'center', 'center', 'left'],
          { boldLastCol: false, wrap: true },
        );
      }

      sectionHeading(doc, fonts, 'PAYMENT HISTORY');
      const paymentRows = payments.map((payment, index) => [
        String(index + 1),
        formatDdMmYyyy(payment.paymentDate),
        payment.receiptNumber || '—',
        methodLabel(payment.method),
        inr(payment.amount, fonts),
      ]);
      if (!paymentRows.length) {
        paymentRows.push(['—', 'No payments recorded yet', '', '', '—']);
      }
      drawTable(
        doc,
        fonts,
        ['#', 'Date', 'Receipt No.', 'Method', 'Amount'],
        paymentRows,
        [36, 104, 149, 104, CONTENT_WIDTH - 36 - 104 - 149 - 104],
        ['center', 'center', 'left', 'center', 'right'],
      );

      sectionHeading(doc, fonts, 'PAYMENT SUMMARY');
      drawSummary(
        doc,
        fonts,
        [
          { label: 'Total Amount', value: inr(customer.amountTotal, fonts), bg: '#eff6ff', color: NAVY, accent: NAVY },
          { label: 'Amount Collected', value: inr(totalPaid, fonts), bg: '#ecfdf5', color: '#065f46', accent: '#059669' },
          { label: 'Amount Pending', value: inr(totalPending, fonts), bg: '#fffbeb', color: '#92400e', accent: '#d97706' },
        ],
        totalPending,
      );

      drawSignatureAndFooter(doc, fonts);
    },
  );
}

export async function generateManualPdfReceipt(
  formData: AnyRecord,
  adminName = 'Bhavesh Solanki',
): Promise<Buffer> {
  const rawDate = formData.date || '';
  const payDate = /^\d{4}-\d{2}-\d{2}$/.test(rawDate) ? rawDate : todayIso();
  const payDateStr = formatDdMmYyyy(payDate);
  const receiptNo =
    formData.receipt_number || `MNL-${new Date().toISOString().replace(/\D/g, '').slice(0, 14)}`;

  const amountTotal = dec(formData.amount_total as any);
  const amountPaid = dec(formData.amount_paid as any);
  const amountPending = dec(formData.amount_pending as any);

  return renderDocument(
    { title: `Manual Receipt — ${formData.name || '—'}`, author: adminName },
    (doc, fonts) => {
      drawHeader(doc, fonts, {
        receiptNo,
        issuedOn: formatDdMmYyyy(todayIso()),
        preparedBy: adminName,
      });

      sectionHeading(doc, fonts, 'BILLED TO / CUSTOMER DETAILS');
      drawInfoBox(doc, fonts, [
        {
          label: 'Customer Name',
          value: formData.name || '—',
          label2: 'Contact',
          value2: formData.contact_number || '—',
        },
        {
          label: 'Service',
          value: formData.service || '—',
          label2: 'Vehicle No.',
          value2: formData.vehicle_number || '—',
        },
        {
          label: 'Date',
          value: payDateStr,
          label2: 'Payment Method',
          value2: formData.method || '—',
        },
      ]);

      sectionHeading(doc, fonts, 'PAYMENT DETAILS');
      const paymentRows =
        amountPaid.greaterThan(0)
          ? [['1', payDateStr, receiptNo, formData.method || '—', inr(amountPaid, fonts)]]
          : [['—', 'No payment recorded', '', '', '—']];
      drawTable(
        doc,
        fonts,
        ['#', 'Date', 'Receipt No.', 'Method', 'Amount'],
        paymentRows,
        [36, 104, 149, 104, CONTENT_WIDTH - 36 - 104 - 149 - 104],
        ['center', 'center', 'left', 'center', 'right'],
      );

      sectionHeading(doc, fonts, 'PAYMENT SUMMARY');
      drawSummary(
        doc,
        fonts,
        [
          { label: 'Total Amount', value: inr(amountTotal, fonts), bg: '#eff6ff', color: NAVY, accent: NAVY },
          { label: 'Amount Collected', value: inr(amountPaid, fonts), bg: '#ecfdf5', color: '#065f46', accent: '#059669' },
          { label: 'Amount Pending', value: inr(amountPending, fonts), bg: '#fffbeb', color: '#92400e', accent: '#d97706' },
        ],
        amountPending,
      );

      drawSignatureAndFooter(doc, fonts);
    },
  );
}
