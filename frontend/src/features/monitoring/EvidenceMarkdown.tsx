import { Children, createContext, isValidElement, useCallback, useContext, useMemo, type ComponentProps, type FC, type ReactNode } from 'react';
import { useAuiState } from '@assistant-ui/react';
import { MarkdownText } from '@/components/markdown-text';
import { cn } from 'cn';
import { cardReferenceFromHref, citedEvidenceIds, evidenceNumbers, insertEvidenceCards, type CardReference } from './evidence-cards';
import { EvidenceCard, hasEvidenceCard } from './EvidenceCards';
import { buildSteps, collectStations, findCitedTool, splitAnswerParts, type InvestigationStep, type StationEvidence } from './investigation';
import { observationKey } from './timeline';
import { useStationInspector } from './StationInspectorContext';

const EvidenceContext = createContext<{
  stations: StationEvidence[];
  steps: InvestigationStep[];
  numbers: Map<string, number>;
}>({ stations: [], steps: [], numbers: new Map() });

const PriorCitation: FC<{ id: string; number: number }> = ({ id, number }) => {
  const { openEvidence, selection } = useStationInspector();
  const messages = useAuiState((state) => state.thread.messages);
  const messageId = useAuiState((state) => state.message.id);
  const source = useMemo(() => {
    // 只在当前可见分支、当前回答之前寻找原始工具。重复编号不得误指向另一份依据。
    let match;
    for (const message of messages) {
      if (message.id === messageId) return match;
      if (message.role !== 'assistant') continue;
      const tool = findCitedTool(message.content, id);
      if (tool) {
        if (match) return undefined;
        match = { ...tool, messageId: message.id };
      }
    }
    return undefined;
  }, [messages, messageId, id]);
  if (!source) return null;
  return (
    <button type="button" aria-label={`查看依据 ${number}：${source.detail ?? '之前的调查'}`}
      aria-pressed={selection?.messageId === source.messageId && selection.toolCallId === source.toolCallId}
      className="evidence-citation" onClick={() => openEvidence(source)}>
      {number}
    </button>
  );
};

const EvidenceLink: FC<ComponentProps<'a'>> = ({ href, children, ...props }) => {
  const messageId = useAuiState((state) => state.message.id);
  const { steps, numbers } = useContext(EvidenceContext);
  const { openEvidence, selection } = useStationInspector();
  if (cardReferenceFromHref(href) !== null) {
    return null;
  }
  if (!href?.startsWith('#evidence-')) {
    return <a {...props} href={href} className="aui-md-a text-primary underline underline-offset-2">{children}</a>;
  }
  const id = href.slice('#evidence-'.length);
  const citationNumber = numbers.get(id);
  const step = steps.find((item) => item.evidenceId === id && item.state === 'complete');
  if (!citationNumber) return null;
  if (!step) return <PriorCitation id={id} number={citationNumber} />;
  if (!step.stationId && !step.inlineEnvelope) return null;
  return (
    <button
      type="button"
      aria-label={`查看依据 ${citationNumber}：${step.detail ?? step.label}`}
      aria-pressed={selection?.messageId === messageId && selection.toolCallId === step.toolCallId}
      className="evidence-citation"
      onClick={() => openEvidence({ messageId, stationId: step.stationId, toolCallId: step.toolCallId })}
    >{citationNumber}</button>
  );
};

const cardReferenceOfParagraph = (children: ReactNode): CardReference | null => {
  const nodes = Children.toArray(children);
  if (nodes.length !== 1 || !isValidElement<{ href?: string }>(nodes[0])) {
    return null;
  }
  return cardReferenceFromHref(nodes[0].props.href);
};

const plainTextOf = (node: ReactNode): string => {
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(plainTextOf).join('');
  if (isValidElement<{ children?: ReactNode }>(node)) return plainTextOf(node.props.children);
  return '';
};

const isStandaloneSubheading = (children: ReactNode): boolean => {
  const significant = Children.toArray(children).filter(
    (node) => !(typeof node === 'string' && !node.trim()),
  );
  if (significant.length === 0) return false;
  const first = significant[0];
  if (!isValidElement<{ children?: ReactNode }>(first)) return false;
  // Streamdown renders **...** via defaultComponents.strong (function component or 'strong' tag)
  const isStrong = first.type === 'strong'
    || (typeof first.type === 'function' && (first.type.name === 'strong' || (first.props as { className?: string }).className?.includes('aui-md-strong')));
  if (!isStrong) return false;
  const restAreCitations = significant.slice(1).every(
    (node) => isValidElement<{ href?: string }>(node) && typeof node.props.href === 'string' && node.props.href.startsWith('#evidence-'),
  );
  if (!restAreCitations) return false;
  const text = plainTextOf(first.props.children).trim();
  return text.length > 0 && text.length <= 42 && !/[。！？!?]$/.test(text);
};

const Paragraph: FC<ComponentProps<'p'>> = ({ className, children, ...props }) => {
  const { stations, steps, numbers } = useContext(EvidenceContext);
  const card = cardReferenceOfParagraph(children);
  if (card !== null) {
    return (
      <EvidenceCard
        cardId={card.cardId}
        besideTable={card.besideTable}
        stations={stations}
        steps={steps}
        numbers={numbers}
      />
    );
  }
  const subheading = isStandaloneSubheading(children);
  return (
    <p
      className={cn(
        subheading
          ? 'aui-md-subheading mt-6 mb-2 text-base leading-snug font-semibold tracking-tight text-foreground first:mt-0 last:mb-0'
          : 'aui-md-p my-3 leading-7 text-foreground/90 first:mt-0 last:mb-0',
        className,
      )}
      {...props}
    >
      {children}
    </p>
  );
};

const components = { a: EvidenceLink, p: Paragraph };

export const EvidenceMarkdown: FC = () => {
  const parts = useAuiState((state) => state.message.parts);
  const isRunning = useAuiState((state) => state.message.status?.type === 'running');
  const currentPart = useAuiState((state) => state.part);
  const text = currentPart.type === 'text' ? currentPart.text : '';
  const partIndex = parts.indexOf(currentPart as typeof parts[number]);

  const { foldedIndexes, firstAnswerTextIndex } = useMemo(
    () => splitAnswerParts(parts, isRunning),
    [parts, isRunning],
  );
  const isFolded = partIndex >= 0 && foldedIndexes.has(partIndex);

  const stations = useMemo(() => collectStations(parts), [parts]);
  const steps = useMemo(() => buildSteps(parts, stations), [parts, stations]);
  const visibleTexts = useMemo(
    () => parts.flatMap((part, index) => (part.type === 'text' && !foldedIndexes.has(index) && part.text.trim() ? [{ index, text: part.text }] : [])),
    [parts, foldedIndexes],
  );
  const context = useMemo(() => ({
    stations,
    steps,
    numbers: evidenceNumbers(visibleTexts.map((item) => item.text).join('\n\n')),
  }), [visibleTexts, stations, steps]);

  const earlierTexts = visibleTexts
    .filter((item) => (partIndex >= 0 ? item.index < partIndex : item.text !== text))
    .map((item) => item.text);
  const cardKey = useMemo(() => {
    const cards = steps.filter((step) => hasEvidenceCard(step) && context.numbers.has(step.evidenceId!))
      .sort((a, b) => context.numbers.get(a.evidenceId!)! - context.numbers.get(b.evidenceId!)!);
    const seen = new Set<string>();
    return cards.filter(({ envelope }) => {
      if (envelope?.kind === 'gnss_series') {
        const key = observationKey(envelope.data);
        if (seen.has(key)) return false;
        seen.add(key);
      }
      return true;
    }).map((step) => step.evidenceId).join();
  }, [steps, context.numbers]);
  const alreadyShownKey = earlierTexts.flatMap(citedEvidenceIds).join();
  const isFirstAnswerPart = partIndex >= 0 ? partIndex === firstAnswerTextIndex : earlierTexts.length === 0;
  const includeStationMap = !isRunning && isFirstAnswerPart && stations.some((item) => Boolean(item.coordinates));

  const preprocess = useCallback(
    (markdown: string) => insertEvidenceCards(markdown, {
      isRunning,
      cardEvidenceIds: new Set(cardKey.split(',').filter(Boolean)),
      alreadyShown: new Set(alreadyShownKey.split(',').filter(Boolean)),
      includeStationMap,
    }),
    [cardKey, alreadyShownKey, includeStationMap, isRunning],
  );

  if (isFolded) {
    return null;
  }

  return (
    <EvidenceContext.Provider value={context}>
      <MarkdownText components={components} preprocess={preprocess} />
    </EvidenceContext.Provider>
  );
};
