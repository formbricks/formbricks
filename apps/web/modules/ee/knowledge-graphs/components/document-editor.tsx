"use client";

import { ChevronRightIcon, PlusIcon, Trash2Icon } from "lucide-react";
import { Fragment, useEffect, useId, useRef, useState } from "react";
import type { FieldErrors } from "react-hook-form";
import { useTranslation } from "react-i18next";
import { cn } from "@/lib/cn";
import { Button } from "@/modules/ui/components/button";
import { FieldError, getFieldErrorAria } from "@/modules/ui/components/field-error";
import { Input } from "@/modules/ui/components/input";
import { Textarea } from "@/modules/ui/components/textarea";
import { TooltipRenderer } from "@/modules/ui/components/tooltip";
import { KNOWLEDGE_GRAPH_LIMITS, type TKnowledgeGraphDocument } from "../lib/document";
import type { TKnowledgeGraphFormData } from "../lib/graph-form";

type TDocumentErrors = FieldErrors<TKnowledgeGraphFormData>["document"];
type TSectionErrors = NonNullable<NonNullable<TDocumentErrors>["sections"]>[number];

type TSection = TKnowledgeGraphDocument["sections"][number];
const ITEMS_PER_PAGE = 20;

/** One collapsible section, read like a row of the topic tree: name and item count, items inside. */
const SectionRow = ({
  section,
  number,
  totalItems,
  open,
  focusName,
  errors,
  onToggle,
  onChange,
  onRemove,
}: Readonly<{
  section: TSection;
  number: number;
  totalItems: number;
  open: boolean;
  /** A section just added: its name field takes focus. */
  focusName: boolean;
  /** This section's field errors, from the dialog's form. */
  errors?: TSectionErrors;
  onToggle: () => void;
  onChange: (section: TSection) => void;
  onRemove: () => void;
}>) => {
  const { t } = useTranslation();
  const errorId = useId();
  const nameRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (focusName) nameRef.current?.focus();
  }, [focusName]);
  const [page, setPage] = useState(0);
  const currentPage = Math.min(page, Math.max(0, Math.ceil(section.items.length / ITEMS_PER_PAGE) - 1));
  const start = currentPage * ITEMS_PER_PAGE;
  const updateItem = (index: number, patch: Partial<TSection["items"][number]>) =>
    onChange({
      ...section,
      items: section.items.map((item, i) => (i === index ? { ...item, ...patch } : item)),
    });
  const removeItem = (index: number) =>
    onChange({ ...section, items: section.items.filter((_, i) => i !== index) });
  const addItem = () => {
    setPage(Math.floor(section.items.length / ITEMS_PER_PAGE));
    onChange({
      ...section,
      items: [...section.items, { id: crypto.randomUUID(), name: "", description: "" }],
    });
  };
  return (
    <div className="py-1.5">
      <div className="flex items-center gap-1 pr-1">
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          aria-expanded={open}
          aria-label={t(open ? "workspace.unify.taxonomy_collapse" : "workspace.unify.taxonomy_expand")}
          onClick={onToggle}>
          <ChevronRightIcon className={cn("transition-transform", open && "rotate-90")} />
        </Button>
        <Input
          value={section.name}
          ref={nameRef}
          maxLength={KNOWLEDGE_GRAPH_LIMITS.nameCharacters}
          placeholder={t("knowledge_graphs.section_name_placeholder")}
          aria-label={t("knowledge_graphs.section_name", { number })}
          {...getFieldErrorAria(`${errorId}-name`, errors?.name?.message)}
          className="h-8 flex-1 border-transparent px-2 font-medium shadow-none hover:border-slate-200 focus:border-slate-300"
          onChange={(event) => onChange({ ...section, name: event.target.value })}
        />
        <span className="shrink-0 px-1 text-xs text-slate-500">
          {t("knowledge_graphs.item_count", { count: section.items.length })}
        </span>
        <TooltipRenderer tooltipContent={t("knowledge_graphs.remove_section")}>
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label={t("knowledge_graphs.remove_section")}
            onClick={onRemove}>
            <Trash2Icon />
          </Button>
        </TooltipRenderer>
      </div>
      <FieldError id={`${errorId}-name`} message={errors?.name?.message} className="pl-10" />
      {open && (
        <div className="space-y-2 pt-1 pr-1 pb-2 pl-9">
          <Textarea
            value={section.description}
            rows={2}
            maxLength={KNOWLEDGE_GRAPH_LIMITS.descriptionCharacters}
            placeholder={t("knowledge_graphs.section_description_placeholder")}
            aria-label={t("knowledge_graphs.section_description", { number })}
            {...getFieldErrorAria(`${errorId}-description`, errors?.description?.message)}
            className="min-h-0 text-sm"
            onChange={(event) => onChange({ ...section, description: event.target.value })}
          />
          <FieldError id={`${errorId}-description`} message={errors?.description?.message} />
          {section.items.slice(start, start + ITEMS_PER_PAGE).map((item, offset) => {
            const index = start + offset;
            const itemErrors = errors?.items?.[index];
            const itemMessage = itemErrors?.name?.message ?? itemErrors?.description?.message;
            const itemErrorId = `${errorId}-item-${index}`;
            return (
              <Fragment key={item.id}>
                <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,2fr)_auto] items-center gap-2">
                  <Input
                    value={item.name}
                    maxLength={KNOWLEDGE_GRAPH_LIMITS.nameCharacters}
                    placeholder={t("common.name")}
                    aria-label={t("knowledge_graphs.item_name", { number: index + 1 })}
                    {...getFieldErrorAria(itemErrorId, itemErrors?.name?.message)}
                    className="h-8 text-sm"
                    onChange={(event) => updateItem(index, { name: event.target.value })}
                  />
                  <Input
                    value={item.description}
                    maxLength={KNOWLEDGE_GRAPH_LIMITS.descriptionCharacters}
                    placeholder={t("common.description")}
                    aria-label={t("knowledge_graphs.item_description", { number: index + 1 })}
                    {...getFieldErrorAria(itemErrorId, itemErrors?.description?.message)}
                    className="h-8 text-sm"
                    onChange={(event) => updateItem(index, { description: event.target.value })}
                  />
                  <TooltipRenderer tooltipContent={t("knowledge_graphs.remove_item")}>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-sm"
                      aria-label={t("knowledge_graphs.remove_item")}
                      onClick={() => removeItem(index)}>
                      <Trash2Icon />
                    </Button>
                  </TooltipRenderer>
                </div>
                <FieldError id={itemErrorId} message={itemMessage} />
              </Fragment>
            );
          })}
          <div className="flex items-center gap-2">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={
                section.items.length >= KNOWLEDGE_GRAPH_LIMITS.itemsPerSection ||
                totalItems >= KNOWLEDGE_GRAPH_LIMITS.totalItems
              }
              onClick={addItem}>
              <PlusIcon />
              {t("knowledge_graphs.add_item")}
            </Button>
            {section.items.length > ITEMS_PER_PAGE && (
              <div className="ml-auto flex items-center gap-2 text-xs text-slate-500">
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  disabled={currentPage === 0}
                  onClick={() => setPage(currentPage - 1)}>
                  {t("common.back")}
                </Button>
                <span>
                  {t("knowledge_graphs.item_page", {
                    start: start + 1,
                    end: Math.min(start + ITEMS_PER_PAGE, section.items.length),
                    total: section.items.length,
                  })}
                </span>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  disabled={start + ITEMS_PER_PAGE >= section.items.length}
                  onClick={() => setPage(currentPage + 1)}>
                  {t("common.next")}
                </Button>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
};

/** The graph's sections as collapsible rows, compact like the topic tree. */
export const KnowledgeGraphDocumentEditor = ({
  document,
  onChange,
  errors,
  disabled,
}: Readonly<{
  document: TKnowledgeGraphDocument;
  onChange: (document: TKnowledgeGraphDocument) => void;
  /** The dialog form's errors for the content; a section with one stays open until it is fixed. */
  errors?: TDocumentErrors;
  disabled: boolean;
}>) => {
  const { t } = useTranslation();
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set());
  const [focusId, setFocusId] = useState<string | null>(null);
  const totalItems = document.sections.reduce((count, entry) => count + entry.items.length, 0);
  const toggle = (id: string) =>
    setExpanded((previous) => {
      const next = new Set(previous);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  const addSection = () => {
    const id = crypto.randomUUID();
    setExpanded((previous) => new Set(previous).add(id));
    setFocusId(id);
    onChange({ ...document, sections: [...document.sections, { id, name: "", description: "", items: [] }] });
  };
  return (
    <fieldset disabled={disabled} className="space-y-2">
      <div className="divide-y divide-slate-100 rounded-lg border border-slate-200 px-1">
        {document.sections.map((section, index) => (
          <SectionRow
            key={section.id}
            section={section}
            number={index + 1}
            totalItems={totalItems}
            open={expanded.has(section.id) || Boolean(errors?.sections?.[index])}
            focusName={focusId === section.id}
            errors={errors?.sections?.[index]}
            onToggle={() => toggle(section.id)}
            onChange={(updated) =>
              onChange({
                ...document,
                sections: document.sections.map((entry, i) => (i === index ? updated : entry)),
              })
            }
            onRemove={() =>
              onChange({ ...document, sections: document.sections.filter((_, i) => i !== index) })
            }
          />
        ))}
        <div className="py-1.5">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={document.sections.length >= KNOWLEDGE_GRAPH_LIMITS.sections}
            onClick={addSection}>
            <PlusIcon />
            {t("knowledge_graphs.add_section")}
          </Button>
        </div>
      </div>
    </fieldset>
  );
};
