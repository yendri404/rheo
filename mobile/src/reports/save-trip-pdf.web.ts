import type { SavePdfResult } from './save-trip-pdf';

/** Web version: triggers a standard browser download for the PDF blob. */
export async function saveTripPdf(pdf: Blob, fileName: string): Promise<SavePdfResult> {
  if (typeof window === 'undefined') return 'cancelled';
  const url = URL.createObjectURL(pdf);
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1_000);
  return 'saved';
}
