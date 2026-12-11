"use client";

import { useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/modules/ui/components/button";
import { Input } from "@/modules/ui/components/input";
import { Label } from "@/modules/ui/components/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/modules/ui/components/select";
import { Textarea } from "@/modules/ui/components/textarea";
import { KNOWLEDGE_GRAPH_LIMITS, type TKnowledgeGraphDocument } from "../lib/document";

type TSection = TKnowledgeGraphDocument["sections"][number];
const ITEMS_PER_PAGE = 20;

const SectionEditor = ({
  section,
  number,
  totalItems,
  onChange,
  onRemove,
}: Readonly<{
  section: TSection;
  number: number;
  totalItems: number;
  onChange: (section: TSection) => void;
  onRemove: () => void;
}>) => {
  const { t } = useTranslation();
  const prefix = useId();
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
    <section className="space-y-3 rounded-lg border border-slate-200 p-4">
      <div className="flex items-center justify-between gap-2">
        <Label htmlFor={`${prefix}-name`}>{t("knowledge_graphs.section_name", { number })}</Label>
        <Button type="button" variant="ghost" size="sm" onClick={onRemove}>
          {t("knowledge_graphs.remove_section")}
        </Button>
      </div>
      <Input
        id={`${prefix}-name`}
        value={section.name}
        maxLength={KNOWLEDGE_GRAPH_LIMITS.nameCharacters}
        onChange={(event) => onChange({ ...section, name: event.target.value })}
      />
      <Label htmlFor={`${prefix}-description`}>{t("knowledge_graphs.section_description", { number })}</Label>
      <Textarea
        id={`${prefix}-description`}
        value={section.description}
        maxLength={KNOWLEDGE_GRAPH_LIMITS.descriptionCharacters}
        onChange={(event) => onChange({ ...section, description: event.target.value })}
      />
      {section.items.slice(start, start + ITEMS_PER_PAGE).map((item, offset) => (
        <div key={item.id} className="space-y-2 border-l-2 border-slate-200 pl-4">
          <div className="flex items-center justify-between gap-2">
            <Label htmlFor={`${prefix}-item-${offset}`}>
              {t("knowledge_graphs.item_name", { number: start + offset + 1 })}
            </Label>
            <Button type="button" variant="ghost" size="sm" onClick={() => removeItem(start + offset)}>
              {t("knowledge_graphs.remove_item")}
            </Button>
          </div>
          <Input
            id={`${prefix}-item-${offset}`}
            value={item.name}
            maxLength={KNOWLEDGE_GRAPH_LIMITS.nameCharacters}
            onChange={(event) => updateItem(start + offset, { name: event.target.value })}
          />
          <Label htmlFor={`${prefix}-item-description-${offset}`}>
            {t("knowledge_graphs.item_description", { number: start + offset + 1 })}
          </Label>
          <Textarea
            id={`${prefix}-item-description-${offset}`}
            value={item.description}
            maxLength={KNOWLEDGE_GRAPH_LIMITS.descriptionCharacters}
            onChange={(event) => updateItem(start + offset, { description: event.target.value })}
          />
        </div>
      ))}
      {section.items.length > ITEMS_PER_PAGE && (
        <div className="flex items-center gap-3">
          <Button
            type="button"
            variant="secondary"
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
            variant="secondary"
            disabled={start + ITEMS_PER_PAGE >= section.items.length}
            onClick={() => setPage(currentPage + 1)}>
            {t("common.next")}
          </Button>
        </div>
      )}
      <Button
        type="button"
        variant="secondary"
        disabled={
          section.items.length >= KNOWLEDGE_GRAPH_LIMITS.itemsPerSection ||
          totalItems >= KNOWLEDGE_GRAPH_LIMITS.totalItems
        }
        onClick={addItem}>
        {t("knowledge_graphs.add_item")}
      </Button>
    </section>
  );
};

export const KnowledgeGraphDocumentEditor = ({
  document,
  onChange,
  disabled,
}: Readonly<{
  document: TKnowledgeGraphDocument;
  onChange: (document: TKnowledgeGraphDocument) => void;
  disabled: boolean;
}>) => {
  const { t } = useTranslation();
  const selectId = useId();
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const selectedIndex = Math.max(
    0,
    document.sections.findIndex((section) => section.id === selectedId)
  );
  const section = document.sections[selectedIndex];
  const addSection = () => {
    const id = crypto.randomUUID();
    setSelectedId(id);
    onChange({ ...document, sections: [...document.sections, { id, name: "", description: "", items: [] }] });
  };
  return (
    <fieldset disabled={disabled} className="space-y-4">
      {section && (
        <>
          <Label htmlFor={selectId}>{t("knowledge_graphs.select_section")}</Label>
          <Select value={section.id} onValueChange={setSelectedId} disabled={disabled}>
            <SelectTrigger id={selectId}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {document.sections.map((entry, index) => (
                <SelectItem key={entry.id} value={entry.id}>
                  {entry.name || t("knowledge_graphs.unnamed_section", { number: index + 1 })}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <SectionEditor
            key={section.id}
            section={section}
            number={selectedIndex + 1}
            totalItems={document.sections.reduce((count, entry) => count + entry.items.length, 0)}
            onChange={(updated) =>
              onChange({
                ...document,
                sections: document.sections.map((entry, i) => (i === selectedIndex ? updated : entry)),
              })
            }
            onRemove={() =>
              onChange({ ...document, sections: document.sections.filter((_, i) => i !== selectedIndex) })
            }
          />
        </>
      )}
      <Button
        type="button"
        variant="secondary"
        disabled={document.sections.length >= KNOWLEDGE_GRAPH_LIMITS.sections}
        onClick={addSection}>
        {t("knowledge_graphs.add_section")}
      </Button>
    </fieldset>
  );
};
