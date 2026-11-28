import type { ReactNode } from 'react';
import { RESOURCES, type ResourceBag } from '@hexsettle/engine';
import { ResourceIcon } from './icons';
import { RESOURCE_COLORS } from './theme';

export function Modal({
  title,
  children,
  onClose,
  wide,
}: {
  title: string;
  children: ReactNode;
  onClose?: () => void;
  /** Room for a table. */
  wide?: boolean;
}) {
  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className={wide ? 'modal modal-wide card' : 'modal card'} role="dialog" aria-label={title} onClick={(e) => e.stopPropagation()}>
        <h2>{title}</h2>
        {children}
        {onClose && (
          <button className="btn modal-close" onClick={onClose}>
            Cancel
          </button>
        )}
      </div>
    </div>
  );
}

/** A set of resources as small colored counters. */
export function BagView({ bag }: { bag: ResourceBag }) {
  return (
    <span className="bag">
      {RESOURCES.filter((r) => bag[r] > 0).map((r) => (
        <span key={r} className="bag-item" style={{ background: RESOURCE_COLORS[r] }} title={r}>
          <ResourceIcon resource={r} size={16} />
          {bag[r]}
        </span>
      ))}
    </span>
  );
}
