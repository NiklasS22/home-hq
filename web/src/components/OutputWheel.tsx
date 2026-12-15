import { useLayoutEffect, useRef, type KeyboardEvent } from 'react';
import { Link2, Pencil, PlusCircle, Unlink, X } from 'lucide-react';
import './OutputWheel.css';

const choices = [
  ['edit', 'Edit', Pencil],
  ['connect', 'Connect', Link2],
  ['insert', 'Add step', PlusCircle],
  ['disconnect', 'Disconnect', Unlink],
] as const;

type WheelProps = {
  x: number;
  y: number;
  title: string;
  canDisconnect: boolean;
  onAction: (action: typeof choices[number][0]) => void;
  onClose: () => void;
};

export function OutputWheel({ x, y, title, canDisconnect, onAction, onClose }: WheelProps) {
  const wheel = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    function dismissOutside(event: PointerEvent) {
      if (event.target instanceof Node && !wheel.current?.parentElement?.contains(event.target)) onClose();
    }
    document.addEventListener('pointerdown', dismissOutside, true);
    return () => document.removeEventListener('pointerdown', dismissOutside, true);
  }, [onClose]);

  useLayoutEffect(() => {
    const menu = wheel.current!;
    const previous = document.activeElement;
    menu.querySelector('button')?.focus({ preventScroll: true });
    return () => {
      if (previous instanceof HTMLElement && menu.contains(document.activeElement)) {
        previous.focus({ preventScroll: true });
      }
    };
  }, []);

  function navigate(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key === 'Delete') return;
    event.stopPropagation();
    if (event.key === 'Escape') {
      event.preventDefault();
      onClose();
      return;
    }
    const buttons = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('button:enabled'));
    const current = buttons.indexOf(document.activeElement as HTMLButtonElement);
    let next: number;
    switch (event.key) {
      case 'ArrowUp':
      case 'ArrowLeft': next = current - 1; break;
      case 'ArrowRight':
      case 'ArrowDown': next = current + 1; break;
      case 'Home': next = 0; break;
      case 'End': next = buttons.length - 2; break;
      case 'Tab': next = current + (event.shiftKey ? -1 : 1); break;
      default: return;
    }
    event.preventDefault();
    // Arrows move clockwise or counterclockwise. Tab also reaches the centre close button.
    const count = buttons.length - (event.key === 'Tab' ? 0 : 1);
    buttons[(next + count) % count].focus({ preventScroll: true });
  }

  return (
    <div className="ow-overlay"
      onPointerDown={event => event.stopPropagation()}
      onClick={event => {
        event.stopPropagation();
        if (event.target === event.currentTarget) onClose();
      }}
      onContextMenu={event => { event.preventDefault(); event.stopPropagation(); onClose(); }}>
      <div className="ow-wheel" ref={wheel} role="dialog" aria-modal="true" aria-label={title}
        onKeyDown={navigate}
        style={{
          left: `clamp(var(--ow-edge), ${x}px, 100% - var(--ow-edge))`,
          top: `clamp(var(--ow-edge), ${y}px, 100% - var(--ow-edge))`,
        }}>
        <div className="ow-actions" role="menu" aria-label={title}>
          {choices.map(([action, label, Icon]) => (
            <button type="button" key={action} role="menuitem" className={`ow-${action}`}
              disabled={action === 'disconnect' && !canDisconnect}
              onClick={() => onAction(action)}>
              <Icon size={20} aria-hidden="true" />
              {label}
            </button>
          ))}
        </div>
        <button type="button" className="ow-close" aria-label="Close output menu" onClick={onClose}>
          <X size={18} aria-hidden="true" />
        </button>
      </div>
    </div>
  );
}
