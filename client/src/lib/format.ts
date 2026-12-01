/** Formatting helpers — time, dates, bytes, initials. */

export const initials = (name: string): string =>
  name
    .replace(/[^\p{L}\p{N} ]/gu, '')
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0]!.toUpperCase())
    .join('') || '?';

export const timeOf = (iso: string): string =>
  new Date(iso).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });

const startOfDay = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();

export function dayLabel(iso: string): string {
  const d = new Date(iso);
  const today = startOfDay(new Date());
  const day = startOfDay(d);
  const diff = (today - day) / 86_400_000;
  if (diff === 0) return 'Today';
  if (diff === 1) return 'Yesterday';
  if (diff < 7) return d.toLocaleDateString([], { weekday: 'long' });
  return d.toLocaleDateString([], { month: 'short', day: 'numeric', year: d.getFullYear() === new Date().getFullYear() ? undefined : 'numeric' });
}

export function listTime(iso: string | null): string {
  if (!iso) return '';
  const d = new Date(iso);
  const now = new Date();
  if (startOfDay(d) === startOfDay(now)) return timeOf(iso);
  if (startOfDay(now) - startOfDay(d) === 86_400_000) return 'Yesterday';
  if (now.getTime() - d.getTime() < 7 * 86_400_000) return d.toLocaleDateString([], { weekday: 'short' });
  return d.toLocaleDateString([], { month: 'short', day: 'numeric' });
}

export function relativeTime(iso: string | null): string {
  if (!iso) return 'a while ago';
  const diff = Date.now() - new Date(iso).getTime();
  const min = Math.floor(diff / 60_000);
  if (min < 1) return 'just now';
  if (min < 60) return `${min}m ago`;
  const h = Math.floor(min / 60);
  if (h < 24) return `${h}h ago`;
  const d = Math.floor(h / 24);
  if (d < 7) return `${d}d ago`;
  return new Date(iso).toLocaleDateString([], { month: 'short', day: 'numeric' });
}

export function bytes(size: number): string {
  if (size < 1024) return `${size} B`;
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(0)} kB`;
  return `${(size / 1024 / 1024).toFixed(1)} MB`;
}

export const isImage = (mime: string) => mime.startsWith('image/');
export const isVideo = (mime: string) => mime.startsWith('video/');
export const isAudio = (mime: string) => mime.startsWith('audio/');

export function fileGlyph(mime: string, name: string): string {
  if (isImage(mime)) return '🖼';
  if (isVideo(mime)) return '🎬';
  if (isAudio(mime)) return '🎵';
  if (mime === 'application/pdf') return '📄';
  if (/zip|compressed/.test(mime)) return '🗜';
  if (/word|document/.test(mime)) return '📝';
  if (/sheet/.test(mime)) return '📊';
  if (/presentation/.test(mime)) return '📽';
  if (name.endsWith('.md')) return '📘';
  return '📎';
}

/** Turn URLs in plain text into safe anchors (no HTML injection). */
export function linkify(text: string): (string | { href: string; label: string })[] {
  const parts: (string | { href: string; label: string })[] = [];
  const re = /(https?:\/\/[^\s<>"']+)/g;
  let last = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) {
    if (m.index > last) parts.push(text.slice(last, m.index));
    parts.push({ href: m[0], label: m[0] });
    last = m.index + m[0].length;
  }
  if (last < text.length) parts.push(text.slice(last));
  return parts;
}

export function mentionParts(text: string): (string | { mention: string })[] {
  const parts: (string | { mention: string })[] = [];
  const re = /(@[a-zA-Z0-9_]+)/g;
  let last = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) {
    if (m.index > last) parts.push(text.slice(last, m.index));
    parts.push({ mention: m[0] });
    last = m.index + m[0].length;
  }
  if (last < text.length) parts.push(text.slice(last));
  return parts;
}
