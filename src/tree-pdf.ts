import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import PDFDocument from 'pdfkit';
import { PAGE_MARGIN, TOP_TRIM, type PdfBox, type TreePdfLayout } from './tree-pdf-layout';

/**
 * Draws a TreePdfLayout as a one-page PDF with pdfkit. Only fonts that are embedded here are
 * used, so nothing depends on the fonts of the server. Numbers are CSS pixels: the page is
 * scaled by 0.75 to PDF points.
 */

const PIXELS_TO_POINTS = 0.75;
const A4_LANDSCAPE_POINTS: [number, number] = [841.89, 595.28];

const COLORS = {
  ink: '#26332b',
  line: '#637b6b',
  darkBox: '#637b6b',
  lightBox: '#dce5dd',
  lightBorder: '#c8d1c9',
  male: '#4a7fa5',
  female: '#c0728a',
  white: '#ffffff',
  tagline: '#5f7466',
  caption: '#5f7466',
  rule: '#8b8f8c',
  legend: '#5b665f',
  footer: '#8a938d',
};

// The crescent of a deceased member: a solid moon icon on a 16x16 box (Bootstrap Icons "moon-fill").
const MOON_PATH =
  'M6 .278a.77.77 0 0 1 .08.858 7.2 7.2 0 0 0-.878 3.46c0 4.021 3.278 7.277 7.318 7.277' +
  'q.792-.001 1.533-.16a.79.79 0 0 1 .81.316.73.73 0 0 1-.031.893A8.35 8.35 0 0 1 8.344 16' +
  'C3.734 16 0 12.286 0 7.71 0 4.266 2.114 1.312 5.124.06A.75.75 0 0 1 6 .278';

const FOOTER_TEXT = 'Data pribadi keluarga, jangan disebarkan';

interface Assets {
  title: Buffer;
  regular: Buffer;
  name: Buffer;
  bold: Buffer;
  leaf: Buffer;
}

let cachedAssets: Assets | undefined;

/** Read once per server instance. The files are copied next to the build by nest-cli.json. */
function loadAssets(): Assets {
  if (!cachedAssets) {
    const read = (file: string) => readFileSync(join(__dirname, 'assets', file));
    cachedAssets = {
      title: read('fonts/libre-baskerville-latin-400-normal.woff'),
      regular: read('fonts/figtree-latin-400-normal.woff'),
      name: read('fonts/figtree-latin-600-normal.woff'),
      bold: read('fonts/figtree-latin-700-normal.woff'),
      leaf: read('tree-pdf-leaf.png'),
    };
  }

  return cachedAssets;
}

interface FontMetrics {
  ascender: number;
  descender: number;
  lineGap: number;
}

interface Word {
  text: string;
  width: number;
  hasMoon: boolean;
}

export function renderTreePdf(layout: TreePdfLayout): Promise<Buffer> {
  const assets = loadAssets();
  const pageSize: [number, number] = layout.isA4
    ? A4_LANDSCAPE_POINTS
    : [layout.pageWidth * PIXELS_TO_POINTS, layout.pageHeight * PIXELS_TO_POINTS];

  // An empty `font` keeps pdfkit from loading its own Helvetica files from disk.
  const document = new PDFDocument({
    size: pageSize,
    margin: 0,
    font: '',
    info: { Title: `Silsilah Keluarga ${layout.headName}` },
  });

  const chunks: Buffer[] = [];
  const finished = new Promise<Buffer>((resolve, reject) => {
    document.on('data', (chunk: Buffer) => chunks.push(chunk));
    document.on('end', () => resolve(Buffer.concat(chunks)));
    document.on('error', reject);
  });

  document.scale(PIXELS_TO_POINTS); // from here on, every number is in CSS pixels
  document.registerFont('title', assets.title);
  document.registerFont('regular', assets.regular);
  document.registerFont('name', assets.name);
  document.registerFont('bold', assets.bold);

  /** The current font's vertical metrics in 1/1000 em (pdfkit keeps them on a private field). */
  const currentMetrics = () => (document as unknown as { _font: FontMetrics })._font;

  /** Baseline of a line, with the text centred in a line box the way CSS does it. */
  const baselineIn = (lineTop: number, lineHeight: number, fontSize: number) => {
    const { ascender, descender } = currentMetrics();
    const contentHeight = ((ascender - descender) * fontSize) / 1000;

    return lineTop + (lineHeight - contentHeight) / 2 + (ascender * fontSize) / 1000;
  };

  /** The line height CSS uses for "line-height: normal". */
  const normalLineHeight = (fontSize: number) => {
    const { ascender, descender, lineGap } = currentMetrics();

    return ((ascender - descender + lineGap) * fontSize) / 1000;
  };

  const drawText = (text: string, x: number, baseline: number, fontSize: number, color: string, letterSpacing = 0) => {
    const { ascender } = currentMetrics();
    document
      .fillColor(color)
      .fontSize(fontSize)
      .text(text, x, baseline - (ascender * fontSize) / 1000, { lineBreak: false, characterSpacing: letterSpacing });
  };

  /** The crescent: .82em high, 0.06em below the baseline, like an inline icon next to the text. */
  const drawMoon = (x: number, baseline: number, fontSize: number, color: string) => {
    const iconSize = 0.82 * fontSize;
    const top = baseline + 0.06 * fontSize - iconSize;

    document.save().translate(x, top).scale(iconSize / 16).path(MOON_PATH).fill(color).restore();
  };

  /** ♂ or ♀ drawn as lines, because the fonts that may run on a server have no such glyphs. */
  const drawGenderSymbol = (gender: 'male' | 'female', centreX: number, centreY: number, scale: number) => {
    document.save().strokeColor(COLORS.white).lineWidth(1.25 * scale).lineCap('round').lineJoin('round');

    if (gender === 'male') {
      const ringX = centreX - 1.1 * scale;
      const ringY = centreY + 1.1 * scale;
      const tipX = centreX + 3.6 * scale;
      const tipY = centreY - 3.6 * scale;
      document.circle(ringX, ringY, 2.7 * scale).stroke();
      document.moveTo(ringX + 1.9 * scale, ringY - 1.9 * scale).lineTo(tipX, tipY).stroke();
      document.moveTo(tipX - 2.6 * scale, tipY).lineTo(tipX, tipY).lineTo(tipX, tipY + 2.6 * scale).stroke();
    } else {
      const ringY = centreY - 1.4 * scale;
      document.circle(centreX, ringY, 2.7 * scale).stroke();
      document.moveTo(centreX, ringY + 2.7 * scale).lineTo(centreX, centreY + 4.6 * scale).stroke();
      document
        .moveTo(centreX - 1.7 * scale, centreY + 3.2 * scale)
        .lineTo(centreX + 1.7 * scale, centreY + 3.2 * scale)
        .stroke();
    }

    document.restore();
  };

  /** The round badge on the top-right corner of a box: white ring, coloured disc, symbol. */
  const drawBadge = (box: PdfBox) => {
    const { gender } = box.person;

    if (!gender) {
      return;
    }

    const centreX = box.x + box.width - 2.5;
    const centreY = box.y + 2.5;
    document.circle(centreX, centreY, 9.5).fill(COLORS.white);
    document.circle(centreX, centreY, 7.5).fill(gender === 'male' ? COLORS.male : COLORS.female);
    drawGenderSymbol(gender, centreX, centreY, 1);
  };

  /** Splits a name into words; the crescent belongs to the last word so it never sits alone on a line. */
  const wordsOf = (box: PdfBox, fontSize: number): Word[] => {
    const parts = box.person.name.split(' ');
    const spaceWidth = document.widthOfString(' ');

    return parts.map((text, index) => {
      const hasMoon = box.person.deceased && index === parts.length - 1;
      const moonWidth = hasMoon ? spaceWidth + 0.82 * fontSize : 0;

      return { text, width: document.widthOfString(text) + moonWidth, hasMoon };
    });
  };

  const wrapWords = (words: Word[], maxWidth: number, spaceWidth: number): Word[][] => {
    const wrapped: Word[][] = [];
    let current: Word[] = [];
    let currentWidth = 0;

    for (const word of words) {
      const widthWithWord = current.length === 0 ? word.width : currentWidth + spaceWidth + word.width;

      if (current.length > 0 && widthWithWord > maxWidth) {
        wrapped.push(current);
        current = [word];
        currentWidth = word.width;
      } else {
        current.push(word);
        currentWidth = widthWithWord;
      }
    }

    wrapped.push(current);

    return wrapped;
  };

  const drawBox = (box: PdfBox) => {
    const isChild = box.person.kind === 'child';

    if (isChild) {
      document.roundedRect(box.x, box.y, box.width, layout.boxHeight, 11).fill(COLORS.darkBox);
    } else {
      document.roundedRect(box.x, box.y, box.width, layout.boxHeight, 11).fill(COLORS.lightBorder);
      document.roundedRect(box.x + 1, box.y + 1, box.width - 2, layout.boxHeight - 2, 10).fill(COLORS.lightBox);
    }

    drawBadge(box);

    const textColor = isChild ? COLORS.white : COLORS.ink;
    const maxWidth = box.width - 12 - (isChild ? 0 : 2); // padding 6 on each side, plus the border of a light box

    // The font shrinks when the longest word would not fit on one line, or when the name needs
    // more lines than the box is high.
    const maxTextHeight = layout.boxHeight - 6;
    let fontSize = layout.nameFontSize;
    document.font('name').fontSize(fontSize);

    const fits = () => {
      const words = wordsOf(box, fontSize);
      const lineCount = wrapWords(words, maxWidth, document.widthOfString(' ')).length;
      const longestWord = Math.max(...words.map(word => word.width));

      return longestWord <= maxWidth && lineCount * fontSize * layout.nameLineHeight <= maxTextHeight;
    };

    while (fontSize > 9 && !fits()) {
      fontSize -= 0.25;
      document.fontSize(fontSize);
    }

    const spaceWidth = document.widthOfString(' ');
    const wrapped = wrapWords(wordsOf(box, fontSize), maxWidth, spaceWidth);
    const lineHeight = fontSize * layout.nameLineHeight;
    const blockTop = box.y + (layout.boxHeight - wrapped.length * lineHeight) / 2;

    wrapped.forEach((lineWords, lineIndex) => {
      const lineWidth = lineWords.reduce((sum, word) => sum + word.width, 0) + (lineWords.length - 1) * spaceWidth;
      const baseline = baselineIn(blockTop + lineIndex * lineHeight, lineHeight, fontSize);
      let x = box.x + box.width / 2 - lineWidth / 2;

      for (const word of lineWords) {
        drawText(word.text, x, baseline, fontSize, textColor);

        if (word.hasMoon) {
          drawMoon(x + document.widthOfString(word.text) + spaceWidth, baseline, fontSize, textColor);
        }

        x += word.width + spaceWidth;
      }
    });
  };

  const pageCentre = layout.pageWidth / 2;

  // The header: leaf, title, tagline, caption and the rule.
  document.image(assets.leaf, pageCentre - 31, 68 - TOP_TRIM, { width: 62 });

  const title = 'Our Family Tree';
  document.font('title').fontSize(48);
  const titleWidth = document.widthOfString(title, { characterSpacing: 1 });
  drawText(title, pageCentre - titleWidth / 2, baselineIn(122 - TOP_TRIM, 48 * 1.1, 48), 48, COLORS.ink, 1);

  const tagline = 'A little map of the people who make us';
  document.font('regular').fontSize(12.5);
  const taglineWidth = document.widthOfString(tagline);
  drawText(
    tagline,
    pageCentre - taglineWidth / 2,
    baselineIn(186 - TOP_TRIM, normalLineHeight(12.5), 12.5),
    12.5,
    COLORS.tagline,
  );

  // The caption: "KELUARGA RIF'AN ☾  ·  4 ANAK · 4 MENANTU ..."
  const captionSize = 10.5;
  const captionSpacing = 1.8;
  const captionCounts = Object.entries(layout.counts)
    .filter(([, total]) => total > 0)
    .map(([label, total]) => `${total} ${label}`.toUpperCase())
    .join(' · ');
  const captionBranch = `KELUARGA ${layout.headName.toUpperCase()}`;
  const captionTail = `  ·  ${captionCounts}`;
  document.font('bold').fontSize(captionSize);
  const gapBeforeMoon = 0.32 * captionSize + captionSpacing;
  const moonWidth = layout.headDeceased ? gapBeforeMoon + 0.82 * captionSize + captionSpacing : 0;
  const branchWidth = document.widthOfString(captionBranch, { characterSpacing: captionSpacing });
  const tailWidth = document.widthOfString(captionTail, { characterSpacing: captionSpacing });
  const captionBaseline = baselineIn(212 - TOP_TRIM, normalLineHeight(captionSize), captionSize);
  let captionX = pageCentre - (branchWidth + moonWidth + tailWidth) / 2;

  drawText(captionBranch, captionX, captionBaseline, captionSize, COLORS.ink, captionSpacing);
  captionX += branchWidth;

  if (layout.headDeceased) {
    drawMoon(captionX + gapBeforeMoon, captionBaseline, captionSize, COLORS.ink);
    captionX += moonWidth;
  }

  drawText(captionTail, captionX, captionBaseline, captionSize, COLORS.ink, captionSpacing);

  document
    .moveTo(PAGE_MARGIN, 240 - TOP_TRIM + 0.75)
    .lineTo(layout.pageWidth - PAGE_MARGIN, 240 - TOP_TRIM + 0.75)
    .lineWidth(1.5)
    .strokeColor(COLORS.rule)
    .stroke();

  // The lines and the boxes.
  document.lineWidth(2).strokeColor(COLORS.line).lineCap('butt');

  for (const line of layout.lines) {
    document.moveTo(line.x1, line.y1).lineTo(line.x2, line.y2).stroke();
  }

  for (const box of layout.boxes) {
    drawBox(box);
  }

  // "Anak dari ..." above the children of a member with more than one spouse.
  const groupLabelSize = 10;
  document.font('name').fontSize(groupLabelSize);
  const groupLabelLineHeight = normalLineHeight(groupLabelSize);

  for (const label of layout.labels) {
    const baseline = baselineIn(label.y - groupLabelLineHeight / 2, groupLabelLineHeight, groupLabelSize);
    drawText(label.text, label.x, baseline, groupLabelSize, COLORS.caption);
  }

  // The legend.
  const legendSize = 10;
  const legendCentreY = layout.pageHeight - 10 - 7.5;
  const textGap = 4;
  document.font('regular').fontSize(legendSize);
  const legendLineHeight = normalLineHeight(legendSize);
  const legendBaseline = baselineIn(legendCentreY - legendLineHeight / 2, legendLineHeight, legendSize);
  let legendX = PAGE_MARGIN;

  const legendBadge = (gender: 'male' | 'female') => {
    document.circle(legendX + 7.5, legendCentreY, 7.5).fill(gender === 'male' ? COLORS.male : COLORS.female);
    drawGenderSymbol(gender, legendX + 7.5, legendCentreY, 0.85);
    legendX += 15 + textGap;
  };

  const legendSwatch = (fill: string, border?: string) => {
    const top = legendCentreY - 5;
    document.roundedRect(legendX, top, 14, 10, 3).fill(border ?? fill);

    if (border) {
      document.roundedRect(legendX + 1, top + 1, 12, 8, 2).fill(fill);
    }

    legendX += 14 + textGap;
  };

  const legendText = (text: string) => {
    drawText(text, legendX, legendBaseline, legendSize, COLORS.legend);
    legendX += document.widthOfString(text) + 20;
  };

  legendBadge('male');
  legendText('laki-laki');
  legendBadge('female');
  legendText('perempuan');
  legendSwatch(COLORS.darkBox);
  legendText(`anak / keturunan ${layout.headName}`);
  legendSwatch(COLORS.lightBox, COLORS.lightBorder);
  legendText('menantu / pasangan');
  drawMoon(legendX, legendBaseline, legendSize, COLORS.legend);
  legendX += 0.82 * legendSize + textGap;
  legendText('sudah meninggal');

  const footerWidth = document.widthOfString(FOOTER_TEXT);
  drawText(FOOTER_TEXT, layout.pageWidth - PAGE_MARGIN - footerWidth, legendBaseline, legendSize, COLORS.footer);

  document.end();

  return finished;
}
