export function downloadBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 30_000);
}

// PDF 排版引擎、渲染器与中文字体仅在导出时按需加载。
export async function downloadReport(report: HTMLElement, signal: AbortSignal, filename = '调查材料.pdf') {
  if (signal.aborted) return;
  const { renderReport } = await import('./report-pdf');
  if (signal.aborted) return;
  const pdf = await renderReport(report);
  if (signal.aborted) return;
  downloadBlob(pdf, filename);
}
