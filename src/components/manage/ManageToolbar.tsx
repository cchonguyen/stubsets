import type { ReactNode } from 'react';
import { ChevronDown, Search, type LucideIcon } from 'lucide-react';
import { Button } from '../ui/Button';
import { MenuButton, type MenuOption } from '../ui/MenuButton';
import { Popover } from '../ui/Popover';
import { type SortKey } from '../../services/manageList';

// The one toolbar for every Manage list: search, extra filters, sort, the main action and a More menu.
// It wraps on a phone. Touch targets are 44 px there and 36 px from 640 px up.

export interface ToolbarAction {
  label: string;
  onClick: () => void;
  icon?: LucideIcon;
  disabled?: boolean;
}

export const SORT_OPTIONS: Record<SortKey, MenuOption<SortKey>> = {
  az: { value: 'az', label: 'A to Z' },
  za: { value: 'za', label: 'Z to A' },
  count: { value: 'count', label: 'Most events' },
  secondaryCount: { value: 'secondaryCount', label: 'Most editions' },
  recent: { value: 'recent', label: 'Newest change' },
};

const control =
  'min-h-11 sm:min-h-9 w-full rounded-control border border-line-strong bg-surface-1 px-2.5 py-1.5 text-sm text-text placeholder:text-text-faint focus:border-accent focus:outline-none';

const touch = 'min-h-11 sm:min-h-9';

interface Props {
  query: string;
  onQuery: (q: string) => void;
  placeholder: string;
  sort?: SortKey;
  sortOptions?: MenuOption<SortKey>[];
  onSort?: (s: SortKey) => void;
  primary?: ToolbarAction;
  more?: ToolbarAction[];
  children?: ReactNode; // Extra filters, e.g. a status MenuButton.
}

function ActionLabel({ action }: { action: ToolbarAction }) {
  const Icon = action.icon;
  return (
    <>
      {Icon && <Icon className="h-4 w-4" aria-hidden="true" />}
      {action.label}
    </>
  );
}

export function ManageToolbar({ query, onQuery, placeholder, sort, sortOptions, onSort, primary, more, children }: Props) {
  const hasMore = !!more && more.length > 0;
  return (
    <div className="flex flex-wrap items-center gap-2">
      <div className="relative min-w-[12rem] flex-1">
        <Search className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-text-faint" aria-hidden="true" />
        <input
          type="search"
          aria-label="Find"
          value={query}
          placeholder={placeholder}
          onChange={(e) => onQuery(e.target.value)}
          className={`${control} pl-8`}
        />
      </div>
      {children}
      {sortOptions && sortOptions.length > 0 && onSort && (
        <MenuButton
          label="Sort"
          value={sort ?? sortOptions[0].value}
          options={sortOptions}
          onChange={onSort}
          className={touch}
        />
      )}
      {primary && (
        <Button variant="primary" className={touch} onClick={primary.onClick} disabled={primary.disabled}>
          <ActionLabel action={primary} />
        </Button>
      )}
      {hasMore && (
        <Popover label="More actions" align="end" closeOnPick content={
          <div className="flex flex-col gap-1">
            {more.map((action) => (
              <Button
                key={action.label}
                variant="ghost"
                className={`${touch} w-full justify-start`}
                onClick={action.onClick}
                disabled={action.disabled}
              >
                <ActionLabel action={action} />
              </Button>
            ))}
          </div>
        }>
          <Button variant="secondary" className={touch}>
            More
            <ChevronDown className="h-4 w-4" aria-hidden="true" />
          </Button>
        </Popover>
      )}
    </div>
  );
}
