import { Directory, EncodingType } from 'expo-file-system';

export type SavePdfResult = 'saved' | 'cancelled';

function isPickerCancelled(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const code = (error as { code?: unknown }).code;
  if (code === 'ERR_PICKER_CANCELLED') return true;
  const message = (error as { message?: unknown }).message;
  return typeof message === 'string' && /cancell?ed/i.test(message);
}

function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = reader.result;
      if (typeof result !== 'string') {
        reject(new Error('No se pudo leer el archivo PDF.'));
        return;
      }
      const commaIndex = result.indexOf(',');
      resolve(commaIndex >= 0 ? result.slice(commaIndex + 1) : result);
    };
    reader.onerror = () => reject(reader.error ?? new Error('No se pudo leer el archivo PDF.'));
    reader.readAsDataURL(blob);
  });
}

/** Prompts the user to pick a folder in the device filesystem and writes the PDF there. */
export async function saveTripPdf(pdf: Blob, fileName: string): Promise<SavePdfResult> {
  try {
    let directory: Directory;
    try {
      directory = await Directory.pickDirectoryAsync();
    } catch (caught) {
      if (isPickerCancelled(caught)) return 'cancelled';
      throw caught;
    }
    const base64 = await blobToBase64(pdf);
    const file = directory.createFile(fileName, 'application/pdf');
    await file.write(base64, { encoding: EncodingType.Base64 });
    return 'saved';
  } finally {
    (pdf as Blob & { close?: () => void }).close?.();
  }
}
