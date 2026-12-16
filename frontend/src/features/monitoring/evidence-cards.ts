
export const CARD_HREF_PREFIX = '#evidence-card-';
export const STATION_MAP_CARD = 'station-map';

const CITATION_PATTERN = /\]\(#evidence-([A-Za-z0-9]+)\)/g;
const ECHOED_EVIDENCE_MARKER = /<lma_evidence\b[^>]*\/?>/g;

// 同段出现两处 3~6 mm 一类的范围时，GFM 会把两个半角波浪号之间的内容渲染成删除线。
export function observationMarkdown(markdown: string) {
  return markdown
    .replace(ECHOED_EVIDENCE_MARKER, '')
    .replace(/(\d)~(?=[+−-]?\d)/g, '$1～')
    .replace(/\[(E[a-f0-9]{6})\](?!\()/g, '[$1](#evidence-$1)');
}
const FENCE_PATTERN = /^\s*(```|~~~)/;

const BESIDE_TABLE_SUFFIX = '?beside-table';
const TABLE_LINE_PATTERN = /^\s*\|/;

const cardMarker = (cardId: string, besideTable: boolean) =>
  `[依据卡片](${CARD_HREF_PREFIX}${cardId}${besideTable ? BESIDE_TABLE_SUFFIX : ''})`;

export interface CardReference {
  cardId: string;
  besideTable: boolean;
}

export const cardReferenceFromHref = (href: string | undefined): CardReference | null => {
  if (!href?.startsWith(CARD_HREF_PREFIX)) {
    return null;
  }
  const marker = href.slice(CARD_HREF_PREFIX.length);
  const besideTable = marker.endsWith(BESIDE_TABLE_SUFFIX);
  return { cardId: besideTable ? marker.slice(0, -BESIDE_TABLE_SUFFIX.length) : marker, besideTable };
};

export function citedEvidenceIds(markdown: string): string[] {
  const ids: string[] = [];
  for (const match of observationMarkdown(markdown).matchAll(CITATION_PATTERN)) {
    if (!ids.includes(match[1]!)) {
      ids.push(match[1]!);
    }
  }
  return ids;
}

export const evidenceNumbers = (markdown: string) =>
  new Map(citedEvidenceIds(markdown).map((id, index) => [id, index + 1]));

interface Block {
  lines: string[];
  isTable: boolean;
  isContinuation: boolean;
}

function splitBlocks(markdown: string): Block[] {
  const blocks: Block[] = [];
  let current: string[] = [];
  let inFence = false;
  const flush = () => {
    if (current.length === 0) {
      return;
    }
    const first = current[0]!;
    blocks.push({
      lines: current,
      isTable: TABLE_LINE_PATTERN.test(first),
      isContinuation: /^[ \t]/.test(first),
    });
    current = [];
  };
  for (const line of markdown.split('\n')) {
    if (FENCE_PATTERN.test(line)) {
      inFence = !inFence;
    }
    if (!inFence && line.trim() === '') {
      flush();
      continue;
    }
    current.push(line);
  }
  flush();
  return blocks;
}

interface InsertOptions {
  isRunning?: boolean;
  cardEvidenceIds: ReadonlySet<string>;
  alreadyShown: ReadonlySet<string>;
  includeStationMap: boolean;
}

export function insertEvidenceCards(markdown: string, options: InsertOptions): string {
  const shown = new Set(options.alreadyShown);
  let pendingCards: string[] = [];
  const output: string[] = [];
  const blocks = splitBlocks(observationMarkdown(markdown));

  blocks.forEach((block, index) => {
    output.push(block.lines.join('\n'));
    for (const id of citedEvidenceIds(block.lines.join('\n'))) {
      if (options.cardEvidenceIds.has(id) && !shown.has(id)) {
        shown.add(id);
        pendingCards.push(id);
      }
    }
    const next = blocks[index + 1];
    // 流式末段还可能接着表格或列表续行，等段落边界确定后再挂图。
    if (next?.isTable || next?.isContinuation || (!next && options.isRunning)) {
      return;
    }
    if (pendingCards.length > 0) {
      output.push(...pendingCards.map((cardId) => cardMarker(cardId, block.isTable)));
      pendingCards = [];
    }
  });
  if (options.includeStationMap) {
    output.push(cardMarker(STATION_MAP_CARD, false));
  }
  return output.join('\n\n');
}
