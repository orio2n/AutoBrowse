import type { ReactNode } from 'react';

/** A titled group of cards, with an optional button beside its title. */
export function Group({
  title,
  action,
  children,
}: {
  title: string;
  action?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="group">
      <div className="group-head">
        <h3 className="group-title">{title}</h3>
        {action}
      </div>
      {children}
    </section>
  );
}
