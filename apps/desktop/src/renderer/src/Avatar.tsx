import { brandOf, logo as logoOf, type Logo } from './logos';

const COLORS = [
  '#d9622b',
  '#3b82c4',
  '#2f7d4f',
  '#8a5cc2',
  '#b3476b',
  '#9a7b4f',
  '#35858b',
  '#5b6ab8',
];

/** A logo, or a letter on a tile that keeps the same colour for the same name. */
export function Avatar({ name, logo }: { name: string; logo?: Logo | undefined }) {
  if (logo) {
    return (
      <span className="avatar logo" aria-hidden style={{ background: logo.tile }}>
        <img src={logo.src} alt="" draggable={false} />
      </span>
    );
  }
  const hash = [...name].reduce((sum, c) => (sum * 31 + c.charCodeAt(0)) >>> 0, 7);
  return (
    <span className="avatar" aria-hidden style={{ background: COLORS[hash % COLORS.length] }}>
      {name.trim().charAt(0).toUpperCase()}
    </span>
  );
}

/** Avatar of a model, provider or server, with the logo its name points to. */
export function BrandAvatar({ name }: { name: string }) {
  const id = brandOf(name);
  return <Avatar name={name} logo={id && logoOf(id)} />;
}
