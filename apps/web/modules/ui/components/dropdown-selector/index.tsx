import { ChevronDownIcon } from "lucide-react";
import type { ReactNode } from "react";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuPortal,
  DropdownMenuTrigger,
} from "@/modules/ui/components/dropdown-menu";
import { Label } from "@/modules/ui/components/label";

interface DropdownSelectorItem {
  id: string;
  name?: string | null;
}

interface DropdownSelectorProps<TItem extends DropdownSelectorItem> {
  label?: string;
  items: TItem[];
  selectedItem: TItem | null | undefined;
  setSelectedItem: (item: TItem) => void;
  disabled: boolean;
  placeholder?: string;
  refetch?: () => void;
  /** Items this returns true for are shown disabled, with `disabledItemHint` beside them. */
  isItemDisabled?: (item: TItem) => boolean;
  disabledItemHint?: ReactNode;
}

export const DropdownSelector = <TItem extends DropdownSelectorItem>({
  label,
  items,
  selectedItem,
  setSelectedItem,
  disabled,
  placeholder,
  isItemDisabled,
  disabledItemHint,
}: Readonly<DropdownSelectorProps<TItem>>) => {
  return (
    <div className="col-span-1">
      {label && <Label htmlFor={label}>{label}</Label>}
      <div className="mt-1 flex items-center gap-3">
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <button
              disabled={disabled ? disabled : false}
              type="button"
              className="flex h-10 w-full rounded-md border border-slate-300 bg-transparent px-3 py-2 text-sm text-slate-800 placeholder:text-slate-400 focus:outline-hidden disabled:cursor-not-allowed disabled:opacity-50 dark:border-slate-500 dark:text-slate-300">
              <span className="flex w-4/5 flex-1">
                <span className="w-full truncate text-left">
                  {/* eslint-disable-next-line typescript/prefer-nullish-coalescing -- an empty name or placeholder falls back to the next one */}
                  {selectedItem ? selectedItem.name || placeholder || label : `${placeholder || label}`}
                </span>
              </span>
              <span className="flex h-full items-center border-l pl-3">
                <ChevronDownIcon className="size-4 text-slate-500" />
              </span>
            </button>
          </DropdownMenuTrigger>

          {!disabled && (
            <DropdownMenuPortal>
              <DropdownMenuContent
                className="z-50 max-h-64 max-w-96 min-w-[220px] overflow-auto rounded-md bg-white text-sm text-slate-800 shadow-md"
                align="start">
                {items
                  .sort((a, b) => a.name?.localeCompare(String(b.name)) ?? 0)
                  .map((item) => {
                    const isDisabled = isItemDisabled?.(item) ?? false;
                    return (
                      <DropdownMenuItem
                        key={item.id}
                        disabled={isDisabled}
                        className="flex cursor-pointer items-center p-3 hover:bg-slate-100 hover:outline-hidden data-disabled:cursor-default data-disabled:opacity-50"
                        onSelect={() => setSelectedItem(item)}>
                        {item.name}
                        {isDisabled && disabledItemHint}
                      </DropdownMenuItem>
                    );
                  })}
              </DropdownMenuContent>
            </DropdownMenuPortal>
          )}
        </DropdownMenu>
      </div>
    </div>
  );
};
