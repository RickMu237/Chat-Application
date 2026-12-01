import { initials } from '../lib/format';

const shade = (hex: string, amount: number): string => {
  const n = parseInt(hex.replace('#', ''), 16);
  const clamp = (v: number) => Math.max(0, Math.min(255, v));
  const r = clamp((n >> 16) + amount);
  const g = clamp(((n >> 8) & 0xff) + amount);
  const b = clamp((n & 0xff) + amount);
  return `rgb(${r}, ${g}, ${b})`;
};

export function Avatar({
  name,
  color,
  size = 'md',
  online,
  title,
}: {
  name: string;
  color: string;
  size?: 'xs' | 'sm' | 'md' | 'lg' | 'xl';
  online?: boolean;
  title?: string;
}) {
  const cls = size === 'md' ? 'avatar' : `avatar ${size}`;
  return (
    <span
      className={cls}
      title={title ?? name}
      style={{
        background: `linear-gradient(145deg, ${shade(color, 18)}, ${shade(color, -34)})`,
        boxShadow: `inset 0 1px 0 rgba(255,255,255,0.18), 0 2px 8px ${color}33`,
      }}
    >
      {initials(name)}
      {online !== undefined && <span className={`presence-dot ${online ? 'online' : ''}`} />}
    </span>
  );
}

/** Groups get a rounded-square avatar with a hash glyph for visual distinction. */
export function GroupAvatar({ name, color, size = 'md' }: { name: string; color: string; size?: 'sm' | 'md' | 'lg' | 'xl' }) {
  const px = { sm: 28, md: 38, lg: 52, xl: 84 }[size];
  const radius = size === 'xl' ? 26 : size === 'lg' ? 16 : size === 'sm' ? 9 : 12;
  return (
    <span
      className="avatar"
      title={name}
      style={{
        width: px,
        height: px,
        borderRadius: radius,
        fontSize: px * 0.36,
        background: `linear-gradient(145deg, ${shade(color, 22)}, ${shade(color, -40)})`,
        boxShadow: `inset 0 1px 0 rgba(255,255,255,0.2), 0 2px 10px ${color}44`,
      }}
    >
      <svg width={px * 0.46} height={px * 0.46} viewBox="0 0 24 24" fill="none" stroke="white" strokeWidth="2.4" strokeLinecap="round">
        <path d="M4 9h16M4 15h16M10 3 8 21M16 3l-2 18" />
      </svg>
    </span>
  );
}

export function BotAvatar({ size = 'md' }: { size?: 'sm' | 'md' | 'lg' }) {
  const px = { sm: 28, md: 38, lg: 52 }[size];
  return (
    <span
      className="avatar"
      title="Aria · AI Assistant"
      style={{
        width: px,
        height: px,
        fontSize: px * 0.42,
        background: 'linear-gradient(145deg, #22d3ee, #6366f1 55%, #a855f7)',
        boxShadow: 'inset 0 1px 0 rgba(255,255,255,0.3), 0 2px 12px rgba(99,102,241,0.5)',
      }}
    >
      <svg width={px * 0.55} height={px * 0.55} viewBox="0 0 24 24" fill="white">
        <path d="m12 2 2.1 6.4A2 2 0 0 0 15.6 10L22 12l-6.4 2.1a2 2 0 0 0-1.5 1.5L12 22l-2.1-6.4a2 2 0 0 0-1.5-1.5L2 12l6.4-2.1a2 2 0 0 0 1.5-1.5L12 2Z" />
      </svg>
    </span>
  );
}
