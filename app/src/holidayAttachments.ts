/**
 * Reads and opens the photo or PDF chosen for a holiday cost line. Photos are
 * resized to JPEG so a phone photo does not swell the synced budget document;
 * PDFs are kept under 1 MB and stored as a data URL.
 */
import {
  holidayAttachmentName,
  holidayAttachmentProblem,
  isHolidayImageFile,
  isHolidayPdfFile,
  MAX_HOLIDAY_IMAGE_DATA_CHARS,
  MAX_HOLIDAY_PDF_DATA_CHARS,
  type HolidayAttachment,
} from '../../core/holidayAttachments.ts';
import { isNativeShell, previewNativeAttachment } from './nativeShell.ts';

const PHOTO_ATTEMPTS = [
  { maxEdge: 1400, quality: 0.78 },
  { maxEdge: 1200, quality: 0.7 },
  { maxEdge: 960, quality: 0.62 },
  { maxEdge: 760, quality: 0.55 },
];

export function attachmentSizeLabel(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

function dataUrlToBlob(dataUrl: string): Blob | null {
  try {
    const comma = dataUrl.indexOf(',');
    if (comma < 0) return null;
    const header = dataUrl.slice(0, comma);
    const mime = /^data:([^;]+);base64$/.exec(header)?.[1] ?? '';
    const binary = atob(dataUrl.slice(comma + 1));
    const bytes = new Uint8Array(binary.length);
    for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
    return new Blob([bytes], { type: mime });
  } catch {
    return null;
  }
}

/**
 * Opens a stored attachment: Quick Look in the iPhone app, or a browser tab
 * (with a download fallback when the popup is blocked) everywhere else.
 */
export async function openHolidayAttachment(attachment: HolidayAttachment): Promise<boolean> {
  if (isNativeShell()) return previewNativeAttachment(attachment.name, attachment.data);
  if (typeof window === 'undefined' || typeof URL === 'undefined') return false;
  const blob = dataUrlToBlob(attachment.data);
  if (!blob) return false;
  const url = URL.createObjectURL(blob);
  const opened = window.open();
  if (opened) {
    opened.opener = null;
    opened.location.href = url;
  } else {
    const link = document.createElement('a');
    link.href = url;
    link.download = attachment.name;
    link.rel = 'noopener';
    link.click();
  }
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
  return true;
}

function readAsDataUrl(file: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result ?? ''));
    reader.onerror = () => reject(new Error('That file could not be read.'));
    reader.readAsDataURL(file);
  });
}

function loadImage(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error('That photo could not be read. Use a JPEG, PNG or WebP photo.'));
    image.src = url;
  });
}

function storedBytes(dataUrl: string): number {
  const comma = dataUrl.indexOf(',');
  if (comma < 0) return 0;
  const base64 = dataUrl.slice(comma + 1);
  const padding = base64.endsWith('==') ? 2 : base64.endsWith('=') ? 1 : 0;
  return Math.max(0, Math.floor((base64.length * 3) / 4) - padding);
}

export async function readHolidayAttachment(file: File): Promise<HolidayAttachment> {
  const problem = holidayAttachmentProblem(file);
  if (problem) throw new Error(problem);

  if (isHolidayPdfFile(file)) {
    const raw = await readAsDataUrl(file);
    const comma = raw.indexOf(',');
    const base64 = comma >= 0 ? raw.slice(comma + 1) : '';
    if (!base64 || !/^[A-Za-z0-9+/=]+$/.test(base64)) throw new Error('That PDF could not be read.');
    const data = `data:application/pdf;base64,${base64}`;
    if (data.length > MAX_HOLIDAY_PDF_DATA_CHARS) throw new Error('Keep the PDF under 1 MB.');
    return {
      name: holidayAttachmentName(file.name, '.pdf'),
      mime: 'application/pdf',
      size: file.size,
      data,
    };
  }

  if (!isHolidayImageFile(file)) throw new Error('Choose a JPEG, PNG or WebP photo, or a PDF.');
  const url = URL.createObjectURL(file);
  try {
    const image = await loadImage(url);
    const width = image.naturalWidth || image.width;
    const height = image.naturalHeight || image.height;
    if (!width || !height) throw new Error('That photo could not be read.');
    let data = '';
    for (const attempt of PHOTO_ATTEMPTS) {
      const scale = Math.min(1, attempt.maxEdge / Math.max(width, height));
      const targetWidth = Math.max(1, Math.round(width * scale));
      const targetHeight = Math.max(1, Math.round(height * scale));
      const canvas = document.createElement('canvas');
      canvas.width = targetWidth;
      canvas.height = targetHeight;
      const context = canvas.getContext('2d');
      if (!context) throw new Error('This browser cannot resize the photo.');
      // JPEG has no transparency, so flatten transparent screenshots onto white.
      context.fillStyle = '#ffffff';
      context.fillRect(0, 0, targetWidth, targetHeight);
      context.drawImage(image, 0, 0, targetWidth, targetHeight);
      const candidate = canvas.toDataURL('image/jpeg', attempt.quality);
      if (candidate.startsWith('data:image/jpeg;base64,') && candidate.length <= MAX_HOLIDAY_IMAGE_DATA_CHARS) {
        data = candidate;
        break;
      }
    }
    if (!data) throw new Error('That photo is still too large after resizing. Crop it and try again.');
    return {
      name: holidayAttachmentName(file.name, '.jpg'),
      mime: 'image/jpeg',
      size: storedBytes(data),
      data,
    };
  } finally {
    URL.revokeObjectURL(url);
  }
}
