/**
 * A holiday cost line can keep one photo or PDF with it: a booking
 * confirmation, a receipt or a parking ticket. The file lives in the budget
 * document so it syncs and travels in backups, which means the limits here are
 * deliberately tight: photos are resized before saving and a PDF is capped at
 * 1 MB. `isHolidayAttachment` is the guard used by the backup decoder and the
 * view, so a damaged or hostile value never reaches an image or download.
 */

export const MAX_HOLIDAY_IMAGE_INPUT_BYTES = 20 * 1024 * 1024;
export const MAX_HOLIDAY_PDF_BYTES = 1024 * 1024;
/** Data-URL characters, not bytes: 600,000 is about 440 KB of JPEG. */
export const MAX_HOLIDAY_IMAGE_DATA_CHARS = 600_000;
/** 1 MB of PDF becomes about 1.4 million base64 characters. */
export const MAX_HOLIDAY_PDF_DATA_CHARS = 1_500_000;
export const MAX_HOLIDAY_ATTACHMENT_NAME = 120;

export type HolidayAttachmentMime = 'image/jpeg' | 'image/png' | 'image/webp' | 'application/pdf';

export interface HolidayAttachment {
  name: string;
  mime: HolidayAttachmentMime;
  /** Size of the stored file in bytes (after any photo resizing). */
  size: number;
  /** A base64 data URL whose MIME matches `mime`. */
  data: string;
}

const MIME_TYPES: HolidayAttachmentMime[] = ['image/jpeg', 'image/png', 'image/webp', 'application/pdf'];
const DATA_URL = /^data:(image\/(?:jpeg|png|webp)|application\/pdf);base64,([A-Za-z0-9+/=]+)$/;

/** Keep the base name only, strip control characters and cap the length. */
export function cleanHolidayAttachmentName(raw: unknown, fallback = 'attachment'): string {
  const base = String(raw ?? '').split(/[\\/]/).pop() ?? '';
  const cleaned = base
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .trim()
    .slice(0, MAX_HOLIDAY_ATTACHMENT_NAME)
    .trim();
  return cleaned || fallback;
}

/**
 * The stored file name after adding the stored format's extension. The final
 * name is capped here, including the extension, so it always passes
 * `isHolidayAttachment` and a long original name cannot hide the attachment.
 */
export function holidayAttachmentName(rawName: unknown, extension: '.jpg' | '.pdf'): string {
  const ext = extension.toLowerCase();
  const clean = cleanHolidayAttachmentName(rawName, `attachment${ext}`);
  const stem = clean.toLowerCase().endsWith(ext)
    ? clean.slice(0, -ext.length)
    : clean.replace(/\.[^./\\]+$/, '');
  const maxStem = MAX_HOLIDAY_ATTACHMENT_NAME - ext.length;
  const trimmed = stem.trim().slice(0, maxStem).trim() || 'attachment';
  return `${trimmed}${ext}`;
}

export function isHolidayPdfFile(file: { name?: string; type?: string } | null | undefined): boolean {
  if (!file) return false;
  const type = String(file.type ?? '').trim().toLowerCase();
  const name = String(file.name ?? '');
  return type === 'application/pdf' || /\.pdf$/i.test(name);
}

export function isHolidayImageFile(file: { name?: string; type?: string } | null | undefined): boolean {
  if (!file) return false;
  const type = String(file.type ?? '').trim().toLowerCase();
  const name = String(file.name ?? '');
  if (/^image\/(?:jpeg|png|webp|heic|heif)$/.test(type)) return true;
  return (!type || type === 'application/octet-stream') && /\.(?:jpe?g|png|webp|heic|heif)$/i.test(name);
}

/** The reason a chosen file cannot be attached, or null when it can be tried. */
export function holidayAttachmentProblem(file: { name?: string; type?: string; size?: number } | null | undefined): string | null {
  if (!file) return 'Choose a photo or PDF.';
  if (typeof file.size !== 'number' || !Number.isFinite(file.size) || file.size <= 0) return 'That file is empty.';
  if (isHolidayPdfFile(file)) {
    const limit = Math.round(MAX_HOLIDAY_PDF_BYTES / (1024 * 1024));
    return file.size > MAX_HOLIDAY_PDF_BYTES ? `Keep the PDF under ${limit} MB.` : null;
  }
  if (isHolidayImageFile(file)) {
    const limit = Math.round(MAX_HOLIDAY_IMAGE_INPUT_BYTES / (1024 * 1024));
    return file.size > MAX_HOLIDAY_IMAGE_INPUT_BYTES ? `That photo is larger than ${limit} MB. Choose a smaller one.` : null;
  }
  return 'Choose a JPEG, PNG or WebP photo, or a PDF.';
}

/** True only for a well-formed stored attachment within the size limits. */
export function isHolidayAttachment(value: unknown): value is HolidayAttachment {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const record = value as Record<string, unknown>;
  if (typeof record.name !== 'string' || !record.name.trim() || record.name.length > MAX_HOLIDAY_ATTACHMENT_NAME) return false;
  if (typeof record.mime !== 'string' || !MIME_TYPES.includes(record.mime as HolidayAttachmentMime)) return false;
  if (typeof record.size !== 'number' || !Number.isFinite(record.size) || record.size <= 0) return false;
  if (typeof record.data !== 'string') return false;
  const match = DATA_URL.exec(record.data);
  if (!match || match[1] !== record.mime) return false;
  if (match[2].length === 0 || match[2].length % 4 !== 0) return false;
  const limit = record.mime === 'application/pdf' ? MAX_HOLIDAY_PDF_DATA_CHARS : MAX_HOLIDAY_IMAGE_DATA_CHARS;
  return record.data.length <= limit;
}
