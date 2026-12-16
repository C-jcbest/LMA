import { Maximize2 } from 'lucide-react';
import { Dialog, DialogContent, DialogDescription, DialogTitle, DialogTrigger } from '@/components/ui/dialog';
import type { NavrData } from '@/types/envelope';

type Props = {
  review: NavrData;
  print?: boolean;
  citation?: number;
};

export function ReviewFigures({ review, print, citation }: Props) {
  return review.images.map((src, index) => {
    const name = index ? '候选区间局部图' : '日位移总览';
    const title = review.station_name + ' · ' + name;
    const notes = [
      index ? '第 0 天为 ' + review.origin : '相对 ' + review.origin + ' 的三向位移（mm）',
      '粗线为 17 天滑动中位数',
    ];
    if (review.images.length > 1) notes.push('阴影为候选范围');
    const description = notes.join('，') + '。';
    if (print) {
      return (
        <figure key={name}>
          <img src={src} alt={title} />
          <figcaption>{citation && '依据 [' + citation + ']　'}{title}　{description}</figcaption>
        </figure>
      );
    }
    return (
      <Dialog key={name}>
        <DialogTrigger asChild>
          <button
            type="button"
            aria-label={'放大查看' + title}
            className="group my-3 block w-full cursor-zoom-in rounded-lg border p-2 text-start focus-visible:ring-2 focus-visible:ring-ring"
          >
            <span className="mb-2 flex items-center justify-between gap-2 px-1 text-sm font-medium">
              {name}<Maximize2 aria-hidden className="size-4 text-muted-foreground transition-colors group-hover:text-foreground" />
            </span>
            <img loading="lazy" src={src} alt={title} className="w-full rounded-md" />
          </button>
        </DialogTrigger>
        <DialogContent className="max-h-[92dvh] grid-rows-[auto_minmax(0,1fr)_auto] gap-3 p-4 sm:max-w-[min(95vw,78rem)] sm:p-6">
          <DialogTitle className="pe-8 text-base">{title}</DialogTitle>
          <div className="min-w-0 overflow-auto overscroll-contain rounded-lg" tabIndex={0}>
            <img src={src} alt={title} className="w-full min-w-160" />
          </div>
          <DialogDescription>{description}</DialogDescription>
        </DialogContent>
      </Dialog>
    );
  });
}
