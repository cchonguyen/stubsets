import { useEffect, useRef, useState } from 'react';
import { Download, FileUp, History, Lightbulb, Menu, Sheet, UserCog, Users } from 'lucide-react';
import { Theme, ThemeControls } from './ThemePicker';
import { LogOutLink } from './LogOutLink';
import { useTips } from './ui/TipsContext';

interface Props {
  theme: Theme;
  canMembers: boolean; // owner of a multi-user install
  pendingRequests?: number; // requests waiting for the owner's answer, shown on Members
  canAccount: boolean; // any multi-user install
  canSheets: boolean; // Google Sheets stays the owner's
  onMembers: () => void;
  onAccount: () => void;
  onImport: () => void;
  onExport: () => void; // every event, as CSV
  onSheets: () => void;
  onLog: () => void;
}

// App header menu for everything about you and the app. A dropdown on desktop and a
// bottom sheet on phone. Import, Export and Google Sheets sit in one row
// of icons, and the theme modes in another. Both rows show each icon with its name below.
export function AppHeaderMenu({ theme, canMembers, canAccount, canSheets, pendingRequests = 0, onMembers, onAccount, onImport, onExport, onSheets, onLog }: Props) {
  const [open, setOpen] = useState(false);
  const tips = useTips();
  const box = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent | KeyboardEvent) => {
      if (e instanceof KeyboardEvent ? e.key === 'Escape' : !box.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', close);
    document.addEventListener('keydown', close);
    return () => {
      document.removeEventListener('mousedown', close);
      document.removeEventListener('keydown', close);
    };
  }, [open]);

  const choose = (action: () => void) => {
    setOpen(false);
    action();
  };

  const item = 'flex w-full items-center gap-2 min-h-11 rounded-control px-2.5 py-2 text-left text-sm text-text-muted hover:bg-surface-2 hover:text-text sm:min-h-9';
  const actions = [
    { icon: FileUp, name: 'Import', label: 'Import a list (CSV)', run: onImport },
    { icon: Download, name: 'Export', label: 'Export all as CSV', run: onExport },
    ...(canSheets ? [{ icon: Sheet, name: 'Sheets', label: 'Google Sheets', run: onSheets }] : []),
  ];

  return (
    <div ref={box} className="relative">
      <button
        onClick={() => setOpen((o) => !o)}
        aria-label="Menu"
        aria-expanded={open}
        className={`flex h-11 w-11 items-center justify-center rounded-control border border-line bg-surface-1 transition-colors sm:h-9 sm:w-9 ${
          open ? 'text-text' : 'text-text-muted hover:text-text'
        }`}
      >
        <Menu className="h-4 w-4" />
      </button>
      {open && (
        <div className="pop-in fixed inset-x-0 bottom-0 z-40 max-h-[80vh] space-y-4 overflow-y-auto rounded-t-card border-t border-line bg-surface-1 p-4 shadow-xl shadow-black/30 sm:absolute sm:inset-x-auto sm:bottom-auto sm:right-0 sm:top-11 sm:max-h-none sm:w-64 sm:overflow-visible sm:rounded-card sm:border sm:p-3">
          {(canMembers || canAccount) && (
            <div className="space-y-1">
              {canAccount && (
                <button onClick={() => choose(onAccount)} className={item}>
                  <UserCog className="h-3.5 w-3.5" />
                  Your account
                </button>
              )}
              {canMembers && (
                <button onClick={() => choose(onMembers)} className={item}>
                  <Users className="h-3.5 w-3.5" />
                  Members
                  {pendingRequests > 0 && <span className="ml-auto rounded-full bg-accent-fill px-1.5 text-[10px] text-on-accent">{pendingRequests}</span>}
                </button>
              )}
            </div>
          )}
          <div className="space-y-2 border-t border-line pt-3">
            <p className="px-1 text-xs font-medium uppercase tracking-wide text-text-muted">Your data</p>
            <div className="grid grid-cols-3 gap-1">
              {actions.map(({ icon: Icon, name, label, run }) => (
                <button
                  key={name}
                  type="button"
                  onClick={() => choose(run)}
                  aria-label={label}
                  className="flex w-full flex-col items-center gap-1 rounded-control px-1 py-2 text-xs text-text-muted hover:bg-surface-2 hover:text-text"
                >
                  <Icon className="h-4 w-4" aria-hidden="true" />
                  {name}
                </button>
              ))}
            </div>
            <button type="button" onClick={() => choose(onLog)} className={item}>
              <History className="h-3.5 w-3.5" aria-hidden="true" />
              Activity &amp; Trash
            </button>
          </div>
          <div className="space-y-2 border-t border-line pt-3">
            <p className="px-1 text-xs font-medium uppercase tracking-wide text-text-muted">Theme</p>
            <ThemeControls theme={theme} />
          </div>
          <div className="border-t border-line pt-3">
            <button type="button" role="switch" aria-checked={tips.showAll} onClick={() => tips.setAll(!tips.showAll)} className={item}>
              <Lightbulb className="h-3.5 w-3.5" />
              Show all tips
              <span className="ml-auto inline-flex items-center gap-2 text-xs">
                {tips.showAll ? 'On' : 'Off'}
                <span className={`relative inline-flex h-5 w-9 shrink-0 rounded-full transition-colors motion-reduce:transition-none ${tips.showAll ? 'bg-accent-fill' : 'bg-line-strong'}`} aria-hidden="true">
                  <span className={`absolute top-0.5 h-4 w-4 rounded-full transition-transform motion-reduce:transition-none ${tips.showAll ? 'left-[18px] bg-on-accent' : 'left-0.5 bg-text-muted'}`} />
                </span>
              </span>
            </button>
            <LogOutLink className={item} />
          </div>
        </div>
      )}
    </div>
  );
}
