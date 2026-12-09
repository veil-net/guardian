"use client"

import * as React from "react"

import { Button } from "@/components/ui/button"
import {
  Combobox,
  ComboboxChip,
  ComboboxChips,
  ComboboxChipsInput,
  ComboboxContent,
  ComboboxEmpty,
  ComboboxItem,
  ComboboxList,
  ComboboxValue,
  useComboboxAnchor,
} from "@/components/ui/combobox"

export interface SubRealmOption {
  id: string
  name: string
  cidr: string
  archived?: boolean
}

/**
 * Searchable multi-select sub-realm combobox built on shadcn's Base UI
 * `Combobox` (`multiple` mode with inline search and removable chips).
 */
export function SubRealmMultiSelect({
  id,
  options,
  selectedIds,
  onChange,
  disabled = false,
  placeholder = "Search sub-realms by name or CIDR…",
}: {
  id?: string
  options: readonly SubRealmOption[]
  selectedIds: readonly string[]
  onChange: (nextIds: string[]) => void
  disabled?: boolean
  placeholder?: string
}) {
  const anchor = useComboboxAnchor()
  const byId = React.useMemo(() => new Map(options.map((r) => [r.id, r])), [options])
  const selectedItems = React.useMemo(
    () => selectedIds.map((rid) => byId.get(rid)).filter((r): r is SubRealmOption => r !== undefined),
    [selectedIds, byId]
  )

  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex items-center justify-between gap-2">
        <span className="text-sm font-medium">Allowed sub-realms</span>
        {!disabled && selectedIds.length > 0 && (
          <Button type="button" variant="ghost" size="sm" onClick={() => onChange([])}>
            Clear ({selectedIds.length})
          </Button>
        )}
      </div>
      {options.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          No active sub-realms exist yet. Choose &ldquo;Own created sub-realms&rdquo; or mint a sub-realm first.
        </p>
      ) : (
        <Combobox<SubRealmOption, true>
          multiple
          items={options as SubRealmOption[]}
          value={selectedItems}
          disabled={disabled}
          isItemEqualToValue={(a, b) => a.id === b.id}
          itemToStringLabel={(item) => `${item.name} ${item.cidr}`}
          itemToStringValue={(item) => item.id}
          onValueChange={(next) => onChange(next.map((r) => r.id))}
        >
          <ComboboxChips ref={anchor} className="w-full">
            <ComboboxValue>
              {(values: SubRealmOption[]) => (
                <>
                  {values.map((r) => (
                    <ComboboxChip key={r.id} showRemove={!disabled}>
                      <span className="font-mono">{r.name}</span>
                      {r.archived && <span className="text-muted-foreground">(archived)</span>}
                    </ComboboxChip>
                  ))}
                  {!disabled && (
                    <ComboboxChipsInput
                      id={id}
                      aria-label="Search sub-realms"
                      placeholder={values.length === 0 ? placeholder : "Add sub-realm…"}
                    />
                  )}
                </>
              )}
            </ComboboxValue>
          </ComboboxChips>
          <ComboboxContent anchor={anchor}>
            <ComboboxEmpty>No sub-realms match.</ComboboxEmpty>
            <ComboboxList>
              {(item: SubRealmOption) => (
                <ComboboxItem key={item.id} value={item}>
                  <span className="min-w-0 flex-1 truncate font-medium">
                    {item.name}
                    {item.archived && <span className="ml-1 font-normal text-muted-foreground">(archived)</span>}
                  </span>
                  <span className="shrink-0 font-mono text-xs text-muted-foreground">{item.cidr}</span>
                </ComboboxItem>
              )}
            </ComboboxList>
          </ComboboxContent>
        </Combobox>
      )}
    </div>
  )
}
