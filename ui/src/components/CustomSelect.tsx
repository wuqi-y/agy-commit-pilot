import { Check, ChevronDown } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';

export interface SelectOption {
  value: string;
  label: string;
  description?: string;
}

interface Props {
  value: string;
  options: SelectOption[];
  onChange: (value: string) => void;
  disabled?: boolean;
  title?: string;
  placeholder?: string;
  className?: string;
  menuMinWidth?: number;
  fullWidth?: boolean;
}

interface MenuPosition {
  left: number;
  width: number;
  top?: number;
  bottom?: number;
  placement: 'top' | 'bottom';
}

export function CustomSelect({
  value,
  options,
  onChange,
  disabled = false,
  title,
  placeholder = '请选择...',
  className = '',
  menuMinWidth,
  fullWidth = false
}: Props) {
  const [open, setOpen] = useState(false);
  const [menuPos, setMenuPos] = useState<MenuPosition>({
    left: 0,
    width: 180,
    top: 0,
    placement: 'bottom'
  });
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);

  const selected = useMemo(
    () => options.find((opt) => opt.value === value) || null,
    [options, value]
  );

  useEffect(() => {
    if (!open) return;
    const onMouseDown = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    const onResize = () => setOpen(false);
    document.addEventListener('mousedown', onMouseDown);
    document.addEventListener('keydown', onKeyDown);
    window.addEventListener('resize', onResize);
    return () => {
      document.removeEventListener('mousedown', onMouseDown);
      document.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('resize', onResize);
    };
  }, [open]);

  const handleToggle = () => {
    if (disabled) return;
    if (!open && triggerRef.current) {
      const rect = triggerRef.current.getBoundingClientRect();
      const spaceBelow = window.innerHeight - rect.bottom;
      const estimatedMenuHeight = Math.min(options.length * 38 + 16, 260);
      const openTop = spaceBelow < estimatedMenuHeight && rect.top > spaceBelow;
      const targetWidth = Math.max(rect.width, menuMinWidth || 0);
      const maxLeft = Math.max(8, window.innerWidth - targetWidth - 8);
      const clampedLeft = Math.max(8, Math.min(rect.left, maxLeft));

      setMenuPos(
        openTop
          ? {
              left: clampedLeft,
              width: targetWidth,
              bottom: window.innerHeight - rect.top + 5,
              placement: 'top'
            }
          : {
              left: clampedLeft,
              width: targetWidth,
              top: rect.bottom + 5,
              placement: 'bottom'
            }
      );
    }
    setOpen((v) => !v);
  };

  return (
    <div
      ref={rootRef}
      className={`cp-cselect ${fullWidth ? 'cp-cselect-full' : ''} ${className}`.trim()}
    >
      <button
        ref={triggerRef}
        type="button"
        className="cp-cselect-trigger"
        data-open={open ? 'true' : 'false'}
        disabled={disabled}
        title={title}
        onClick={handleToggle}
      >
        <span className="cp-cselect-label">{selected?.label || placeholder}</span>
        <ChevronDown
          size={13}
          className="cp-cselect-chevron"
          data-open={open ? 'true' : 'false'}
        />
      </button>

      {open && (
        <div
          className="cp-cselect-menu"
          data-placement={menuPos.placement}
          style={{
            left: menuPos.left,
            minWidth: menuPos.width,
            ...(menuPos.placement === 'top' ? { bottom: menuPos.bottom } : { top: menuPos.top })
          }}
        >
          {options.map((opt) => {
            const active = opt.value === value;
            return (
              <button
                key={opt.value}
                type="button"
                className="cp-cselect-option"
                data-active={active ? 'true' : 'false'}
                onClick={() => {
                  setOpen(false);
                  if (opt.value !== value) onChange(opt.value);
                }}
              >
                <div className="cp-cselect-option-body">
                  <span className="cp-cselect-option-label">{opt.label}</span>
                  {opt.description && (
                    <span className="cp-cselect-option-desc">{opt.description}</span>
                  )}
                </div>
                {active && <Check size={13} color="var(--cp-accent)" style={{ flexShrink: 0 }} />}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
