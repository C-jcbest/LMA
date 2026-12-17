import type { Content, ContentText, TDocumentDefinitions } from 'pdfmake/interfaces';
import commonCharacters from '@/generated/report-fonts/characters.txt?raw';
import commonRegularUrl from '@/generated/report-fonts/report-400.woff?url';
import commonBoldUrl from '@/generated/report-fonts/report-700.woff?url';
import mathUrl from '@/generated/report-fonts/report-math.woff?url';
import regularUrl from '@fontsource/noto-sans-sc/files/noto-sans-sc-chinese-simplified-400-normal.woff?url';
import boldUrl from '@fontsource/noto-sans-sc/files/noto-sans-sc-chinese-simplified-700-normal.woff?url';

const INK = '#17202b';
const MUTED = '#506072';
const ACCENT = '#105866';
const RULE = '#d4dee3';
const WIDTH = 497;
const commonSet = new Set(commonCharacters);
const mathSymbols = /([\u0370-\u03ff\u2190-\u22ff]+)/u;
const fonts = {
  Report: [commonRegularUrl, commonBoldUrl],
  NotoSansSC: [regularUrl, boldUrl],
};
type ReportFont = keyof typeof fonts;
const renderers = new Map<ReportFont, ReturnType<typeof loadRenderer>>();

function chooseFont(report: HTMLElement): ReportFont {
  for (const character of report.textContent ?? '') {
    if (!commonSet.has(character) && !mathSymbols.test(character) && !/\s/u.test(character)) {
      return 'NotoSansSC';
    }
  }
  return 'Report';
}

async function readFont(url: string) {
  const response = await fetch(url);
  if (!response.ok) throw new Error('无法加载报告字体');
  const bytes = new Uint8Array(await response.arrayBuffer());
  let text = '';
  for (let start = 0; start < bytes.length; start += 32768) {
    text += String.fromCharCode(...bytes.subarray(start, start + 32768));
  }
  return btoa(text);
}

async function loadRenderer(font: ReportFont) {
  const [normalUrl, strongUrl] = fonts[font];
  const [{ default: pdfMake }, regular, bold, math] = await Promise.all([
    import('pdfmake/build/pdfmake'),
    readFont(normalUrl),
    readFont(strongUrl),
    readFont(mathUrl),
  ]);
  const normal = font + '-regular.woff';
  const strong = font + '-bold.woff';
  pdfMake.setUrlAccessPolicy(() => false);
  pdfMake.addVirtualFileSystem({ [normal]: regular, [strong]: bold, 'math.woff': math });
  pdfMake.addFonts({
    MathSymbols: { normal: 'math.woff', bold: 'math.woff', italics: 'math.woff', bolditalics: 'math.woff' },
    [font]: { normal, bold: strong, italics: normal, bolditalics: strong },
  });
  return pdfMake;
}

// 简体中文字库不含方向箭头、希腊字母和部分运算符。
function runs(text: string, bold = false): ContentText[] {
  return text.split(mathSymbols)
    .map((part, index) => ({ text: part, font: index % 2 ? 'MathSymbols' : undefined, bold }));
}

function inline(node: Node, bold = false): ContentText[] {
  if (node.nodeType === Node.TEXT_NODE) {
    return runs(node.textContent ?? '', bold);
  }
  if (!(node instanceof HTMLElement) || node.matches('button, img, script, style, [aria-hidden=true]')) return [];
  if (node.matches('br')) return [{ text: '\n' }];
  if (node.matches('a') && node instanceof HTMLAnchorElement && /^https?:$/.test(node.protocol)) {
    return [{ text: runs(node.textContent ?? '', bold), link: node.href, color: ACCENT }];
  }
  const children = Array.from(node.childNodes).flatMap((child) => inline(child, bold || node.matches('b, strong, th, [data-streamdown="strong"]')));
  if (node.matches('s, del')) return [{ text: children, decoration: 'lineThrough' }];
  return children;
}

function table(element: HTMLTableElement): Content {
  const rows = Array.from(element.rows);
  const headerRows = element.tHead?.rows.length ?? 0;
  const columns = rows[0]?.cells.length ?? 0;
  if (!columns) return '';
  const body = rows.map((row, index) => Array.from({ length: columns }, (_, column) => {
    const cell = row.cells[column];
    return {
      text: cell ? inline(cell) : '',
      fillColor: index < headerRows ? '#eff4f6' : undefined,
    };
  }));
  return {
    table: { headerRows, widths: Array(columns).fill('*'), body },
    layout: {
      hLineWidth: () => 0.5, hLineColor: () => RULE, vLineWidth: () => 0,
      paddingTop: () => 5, paddingBottom: () => 5,
    },
    margin: [0, 4, 0, 9], fontSize: columns > 5 ? 8 : 9.5,
  };
}

function figure(element: Element, font: ReportFont): Content {
  const svg = element.querySelector('svg')?.cloneNode(true) as SVGElement | undefined;
  const image = element.querySelector('img')?.getAttribute('src');
  const caption = element.querySelector('figcaption')?.textContent ?? '';
  let graphic: Content;
  if (svg) {
    // ECharts 使用浏览器字体列表，嵌入 PDF 时需要明确指定已注册的中文字体。
    for (const text of svg.querySelectorAll<SVGElement>('text, tspan')) {
      text.style.fontFamily = font;
      text.setAttribute('font-family', font);
    }
    graphic = { svg: new XMLSerializer().serializeToString(svg), width: WIDTH };
  } else if (image && /^data:image\/(?:png|jpeg);base64,/.test(image)) {
    graphic = { image, fit: [WIDTH, 560], alignment: 'center' };
  } else {
    throw new Error('缺少报告图表');
  }
  return {
    unbreakable: true, margin: [0, 5, 0, 12],
    stack: [graphic, { text: caption, style: 'caption', margin: [0, 4, 0, 0] }],
  };
}

function blocks(parent: Element, font: ReportFont): Content[] {
  return Array.from(parent.children).flatMap((element): Content[] => {
    const text = element.textContent?.trim() ?? '';
    if (element.matches('button, script, style, [aria-hidden=true]')) return [];
    if (element.matches('figure')) return [figure(element, font)];
    if (element instanceof HTMLTableElement) return [table(element)];
    if (element.matches('header h1')) {
      return [
        { text, fontSize: 21, bold: true, margin: [0, 0, 0, 6] },
        { canvas: [{ type: 'line', x1: 0, y1: 0, x2: WIDTH, y2: 0, lineWidth: 1.3, lineColor: ACCENT }], marginBottom: 10 },
      ];
    }
    if (element.matches('h1,h2,h3,h4,h5,h6')) {
      return [{ text: runs(text, true), headlineLevel: 1, style: 'heading' }];
    }
    if (element.matches('dl')) {
      const times = Array.from(element.querySelectorAll('dt')).map((key) =>
        key.textContent + ' ' + key.nextElementSibling?.textContent);
      return [{ text: times.join('　·　'), style: 'caption', marginBottom: 10 }];
    }
    if (element.matches('.print-report-status li')) {
      const station = element.querySelector('b')?.textContent ?? '';
      const window = element.querySelector('.print-muted')?.textContent ?? '';
      const reason = element.querySelector('p')?.textContent ?? '';
      const status = Array.from(element.childNodes).filter((node) => node.nodeType === Node.TEXT_NODE)
        .map((node) => node.textContent).join('').trim();
      return [{
        stack: [
          { text: [{ text: station + '　' + status, bold: true, color: ACCENT }, { text: window, style: 'caption' }] },
          ...(reason ? [{ text: runs(reason), color: MUTED, fontSize: 9.5 }] : []),
        ],
        marginBottom: 9,
      }];
    }
    if (element.matches('.print-report-evidence li')) {
      const parts = text.split(/(https?:\/\/[^\s；]+)/gu).map((part, index) => {
        if (index % 2 && URL.canParse(part)) {
          return { text: new URL(part).hostname, link: part, color: ACCENT };
        }
        return { text: runs(part) };
      });
      return [{ text: parts, style: 'caption', marginBottom: 4 }];
    }
    if (element.matches('.print-batch-row > div')) {
      return [{ text: Array.from(element.children).map((item) => item.textContent).join('　'), bold: true, marginBottom: 3 }];
    }
    if (element.matches('[data-keep-together]') && !element.matches('.print-report-evidence')) {
      return [{ stack: blocks(element, font), unbreakable: true }];
    }
    if (element.matches('ul, ol') && !element.closest('header, .print-report-evidence')) {
      const items = Array.from(element.children).map((item) => {
        const parts = Array.from(item.childNodes).flatMap((child) => {
          if (child instanceof HTMLElement && child.matches('ul,ol')) return [];
          return inline(child);
        });
        return { stack: [{ text: parts }, ...Array.from(item.querySelectorAll(':scope > ul > li,:scope > ol > li'))
          .map((child) => ({ text: '　• ' + child.textContent }))], marginBottom: 4 };
      });
      if (element.matches('ol')) return [{ ol: items, marginBottom: 5 }];
      return [{ ul: items, marginBottom: 5 }];
    }
    if (element.matches('p,pre')) {
      if (element.childElementCount === 1 && element.firstElementChild?.matches('[data-streamdown="strong"]')
        && element.firstElementChild.textContent === text && element.nextElementSibling?.matches('ul, ol, table')) {
        return [{ text: runs(text, true), headlineLevel: 1, color: ACCENT, margin: [0, 5, 0, 6] }];
      }
      const meta = element.matches('.print-muted, .print-question');
      return [{ text: inline(element), style: meta ? 'caption' : 'paragraph', marginBottom: 7 }];
    }
    return blocks(element, font);
  });
}

export async function renderReport(report: HTMLElement) {
  const font = chooseFont(report);
  let renderer = renderers.get(font);
  if (!renderer) {
    renderer = loadRenderer(font).catch((error) => {
      renderers.delete(font);
      throw error;
    });
    renderers.set(font, renderer);
  }
  const pdfMake = await renderer;
  const title = report.querySelector('h1')!.textContent!;
  const document: TDocumentDefinitions = {
    info: { title, creator: 'LMA' },
    pageSize: 'A4', pageMargins: [49, 46, 49, 54],
    defaultStyle: { font, fontSize: 10.5, color: INK, lineHeight: 1.17 },
    styles: {
      heading: { bold: true, fontSize: 13, margin: [0, 9, 0, 6], color: ACCENT },
      caption: { fontSize: 8.5, color: MUTED, lineHeight: 1.18 },
      paragraph: { fontSize: 10.5 },
    },
    footer: (page, count) => ({
      margin: [49, 12, 49, 0], style: 'caption',
      columns: [{ text: 'LMA     /     ' + title }, { text: page + '   /   ' + count, alignment: 'right' }],
    }),
    pageBreakBefore: (node, queries) => node.headlineLevel === 1 && !queries.getFollowingNodesOnPage().length,
    content: blocks(report, font),
  };
  return pdfMake.createPdf(document).getBlob();
}
