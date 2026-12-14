"use client";

import { $isLinkNode, TOGGLE_LINK_COMMAND } from "@lexical/link";
import { useLexicalComposerContext } from "@lexical/react/LexicalComposerContext";
import type { LexicalEditor, RangeSelection } from "lexical";
import { $getSelection, $isRangeSelection } from "lexical";
import { GlobeIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/modules/ui/components/button";
import { Input } from "@/modules/ui/components/input";
import { Label } from "@/modules/ui/components/label";
import { Popover, PopoverContent, PopoverTrigger } from "@/modules/ui/components/popover";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectSeparator,
  SelectTrigger,
  SelectValue,
} from "@/modules/ui/components/select";
import { Switch } from "@/modules/ui/components/switch";
import { focusOnOpen } from "@/modules/ui/lib/focus-on-open";
import { $isSelectionInButtonLink, $setSelectedLinksShownAsButton } from "../lib/button-link";
import { $insertLinkAtCursor } from "../lib/insert-link";
import {
  type TEditorLinkTargetOption,
  type TEditorLinkTargets,
  getLinkTargetSelectedLabel,
  groupLinkTargetOptions,
  isRecallLinkTarget,
} from "../lib/link-targets";
import { $canEditSelectedLinkText, $getSelectedLinkText, $setSelectedLinkText } from "../lib/link-text";
import { isMailtoUrl, isValidEditorLinkUrl } from "../lib/link-url";

// The "Links to" choice for a typed web address; a target's own choice is its url.
const WEB_ADDRESS = "web-address";

const getSelectedNode = (selection: RangeSelection) => {
  const anchor = selection.anchor;
  const focus = selection.focus;
  const anchorNode = selection.anchor.getNode();
  const focusNode = selection.focus.getNode();
  if (anchorNode === focusNode) {
    return anchorNode;
  }
  const isBackward = selection.isBackward();
  if (isBackward) {
    return focus.offset === focusNode.getTextContentSize() ? anchorNode : focusNode;
  } else {
    return anchor.offset === anchorNode.getTextContentSize() ? focusNode : anchorNode;
  }
};

interface LinkEditorProps {
  readonly editor: LexicalEditor;
  readonly open: boolean;
  readonly setOpen: (open: boolean) => void;
  /** Whether a typed web address may be the target. */
  readonly isWebAddressAllowed: boolean;
  readonly linkTargets?: TEditorLinkTargets;
  /** Offer "Show as button": the link is sent as a button (`<a data-button>`). */
  readonly allowLinkButtons?: boolean;
}

/**
 * The URL of the link the selection is in, or null when it is in none, whether it is a button, and the text
 * the "Text" field opens on: that link's label, or the selected text a new link is made of; null when that
 * text holds an @ recall chip, which the field cannot show or keep.
 */
const readSelectedLink = (
  editor: LexicalEditor
): { url: string | null; hasSelectedText: boolean; isButton: boolean; text: string | null } =>
  editor.getEditorState().read(() => {
    const selection = $getSelection();
    if (!$isRangeSelection(selection))
      return { url: null, hasSelectedText: false, isButton: false, text: "" };
    const node = getSelectedNode(selection);
    const parent = node.getParent();
    let url: string | null = null;
    if ($isLinkNode(parent)) url = parent.getURL();
    else if ($isLinkNode(node)) url = node.getURL();
    return {
      url,
      hasSelectedText: !selection.isCollapsed(),
      isButton: $isSelectionInButtonLink(),
      text: $canEditSelectedLinkText() ? $getSelectedLinkText() : null,
    };
  });

/**
 * Links the selection to `url`, or, when nothing was selected (`text` given), inserts a new link with
 * that text at the cursor. `editedText` gives the selected link a new label. `asButton` (where the editor
 * offers buttons) shows the link as a button or as a plain link; without it a link keeps the kind it has.
 */
const applyLink = (
  editor: LexicalEditor,
  url: string,
  attributes: { target: string | null; rel: string | null; title: string | null },
  { text, editedText }: { text: string | null; editedText: string | null },
  asButton?: boolean
): void => {
  if (text === null) {
    editor.dispatchCommand(TOGGLE_LINK_COMMAND, { url, ...attributes });
    if (editedText === null && asButton === undefined) return;
    editor.update(() => {
      if (editedText !== null) $setSelectedLinkText(editedText);
      if (asButton !== undefined) $setSelectedLinksShownAsButton(asButton);
    });
  } else {
    editor.update(() => $insertLinkAtCursor(text, url, attributes, { asButton }));
  }
};

/** The "Links to" choice a popover opens on: the selected link's target, else a web address, else the first. */
const getInitialTarget = (
  selectedUrl: string | null,
  options: readonly { url: string }[],
  isWebAddressAllowed: boolean
): string => {
  const selected = options.find((option) => option.url === selectedUrl);
  if (selected) return selected.url;
  if (isWebAddressAllowed) return WEB_ADDRESS;
  return options[0]?.url ?? "";
};

interface LinkTargetFieldsProps {
  readonly targetOptions: readonly TEditorLinkTargetOption[];
  readonly emptyHint?: string;
  readonly isWebAddressAllowed: boolean;
  readonly target: string;
  readonly onTargetChange: (target: string) => void;
}

/** A "Links to" option's row: its icon, as the list it comes from shows it, then its name. */
const LinkTargetLabel = ({
  icon: Icon,
  children,
}: {
  readonly icon?: NonNullable<TEditorLinkTargetOption["icon"]>;
  readonly children: string;
}) => (
  <span className="flex min-w-0 items-center gap-2">
    {Icon ? <Icon className="size-4 shrink-0 text-slate-500" aria-hidden="true" /> : null}
    <span className="min-w-0 truncate">{children}</span>
  </span>
);

/**
 * The "Links to" select: a web address when one is allowed, then the targets, each group under its
 * heading. The closed field names a target with its group (`selectedLabel`), where no heading explains it.
 */
const LinkTargetFields = ({
  targetOptions,
  emptyHint,
  isWebAddressAllowed,
  target,
  onTargetChange,
}: LinkTargetFieldsProps) => {
  const { t } = useTranslation();
  if (targetOptions.length === 0 && !isWebAddressAllowed) {
    return <p className="text-sm text-slate-600">{emptyHint}</p>;
  }
  const webAddressLabel = t("workspace.surveys.edit.link_web_address");
  const selectedOption = targetOptions.find((option) => option.url === target);
  const sections = groupLinkTargetOptions(targetOptions);
  return (
    <div className="flex flex-col gap-1">
      <Label htmlFor="editor-link-target">{t("workspace.surveys.edit.link_target")}</Label>
      <Select value={target} onValueChange={onTargetChange}>
        <SelectTrigger id="editor-link-target" className="h-9 bg-white">
          <SelectValue>
            {selectedOption ? (
              <LinkTargetLabel icon={selectedOption.icon}>
                {getLinkTargetSelectedLabel(selectedOption)}
              </LinkTargetLabel>
            ) : (
              <LinkTargetLabel icon={GlobeIcon}>{webAddressLabel}</LinkTargetLabel>
            )}
          </SelectValue>
        </SelectTrigger>
        {/* As wide as the field: a long step name wraps instead of running past the popover. */}
        <SelectContent className="max-w-(--radix-select-trigger-width)">
          {isWebAddressAllowed ? (
            <SelectItem value={WEB_ADDRESS}>
              <LinkTargetLabel icon={GlobeIcon}>{webAddressLabel}</LinkTargetLabel>
            </SelectItem>
          ) : null}
          {sections.map((section, index) => (
            <SelectGroup key={section.group ?? section.options[0].url}>
              {isWebAddressAllowed || index > 0 ? <SelectSeparator /> : null}
              {section.group ? (
                <SelectLabel className="py-1 pl-2 text-xs font-medium text-slate-500">
                  {section.group}
                </SelectLabel>
              ) : null}
              {section.options.map((option) => (
                <SelectItem key={option.url} value={option.url}>
                  <LinkTargetLabel icon={option.icon}>{option.label}</LinkTargetLabel>
                </SelectItem>
              ))}
            </SelectGroup>
          ))}
        </SelectContent>
      </Select>
      {targetOptions.length === 0 && emptyHint ? <p className="text-xs text-slate-500">{emptyHint}</p> : null}
    </div>
  );
};

/** The "Show as button" switch, where the editor offers buttons. */
const ShowAsButtonField = ({
  isOffered,
  checked,
  onCheckedChange,
}: {
  readonly isOffered: boolean;
  readonly checked: boolean;
  readonly onCheckedChange: (checked: boolean) => void;
}) => {
  const { t } = useTranslation();
  if (!isOffered) return null;
  return (
    <div className="flex items-center gap-2">
      <Switch id="editor-link-as-button" checked={checked} onCheckedChange={onCheckedChange} />
      <Label htmlFor="editor-link-as-button">{t("workspace.surveys.edit.link_show_as_button")}</Label>
    </div>
  );
};

const LinkEditorContent = ({
  editor,
  open,
  setOpen,
  isWebAddressAllowed,
  linkTargets,
  allowLinkButtons = false,
}: LinkEditorProps) => {
  const inputRef = useRef<HTMLInputElement | null>(null);
  const textInputRef = useRef<HTMLInputElement | null>(null);
  const [linkUrl, setLinkUrl] = useState("");
  const [error, setError] = useState("");
  // With link targets: which one ("Links to").
  const [target, setTarget] = useState(WEB_ADDRESS);
  // The link's text: the selected link's label or the selected text, edited; a new link's when nothing was
  // selected (`needsText`). `initialText` tells whether it was edited. A text holding an @ recall chip, or a
  // selection that becomes several links, is not offered (`canEditText`, `$canEditSelectedLinkText`).
  const [linkText, setLinkText] = useState("");
  const [initialText, setInitialText] = useState("");
  const [canEditText, setCanEditText] = useState(true);
  const [needsText, setNeedsText] = useState(false);
  const [isButton, setIsButton] = useState(false);
  const { t } = useTranslation();
  const targetOptions = linkTargets?.options ?? [];
  useEffect(() => {
    if (open) {
      setError("");
      const selected = readSelectedLink(editor);
      const initialTarget = getInitialTarget(selected.url, targetOptions, isWebAddressAllowed);
      setTarget(initialTarget);
      // A Variable target that is none of the options is never shown as an address to edit.
      const address = selected.url !== null && !isRecallLinkTarget(selected.url) ? selected.url : null;
      setLinkUrl(initialTarget === WEB_ADDRESS && address ? address : "https://");
      setNeedsText(selected.url === null && !selected.hasSelectedText);
      setCanEditText(selected.text !== null);
      setLinkText(selected.text ?? "");
      setInitialText(selected.text?.trim() ?? "");
      setIsButton(selected.isButton);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- read once per opening; the targets are fixed while it is open
  }, [open, editor]);

  const isWebAddress = target === WEB_ADDRESS;

  const trimmedText = linkText.trim();
  // A new link's text when nothing was selected; else the selected link's new label, when it was edited.
  const linkTextChange = {
    text: needsText ? trimmedText : null,
    editedText: canEditText && !needsText && trimmedText !== initialText ? trimmedText : null,
  };
  // Only an editor that offers buttons changes a link's kind.
  const asButton = allowLinkButtons ? isButton : undefined;

  /** A link to one of the targets: its url as given, named in its title. */
  const handleTargetSubmit = () => {
    const option = targetOptions.find((candidate) => candidate.url === target);
    if (!option) return;
    applyLink(
      editor,
      option.url,
      { target: "_blank", rel: "noopener noreferrer", title: getLinkTargetSelectedLabel(option) },
      linkTextChange,
      asButton
    );
    setOpen(false);
  };

  const handleSubmit = () => {
    // A link needs text to click: an empty one is refused at the field, as an empty web address is.
    if (canEditText && trimmedText === "") {
      textInputRef.current?.setCustomValidity(t("common.required"));
      textInputRef.current?.reportValidity();
      return;
    }
    if (!isWebAddress) {
      handleTargetSubmit();
      return;
    }
    if (!isValidEditorLinkUrl(linkUrl)) {
      setError(t("workspace.surveys.edit.please_enter_a_valid_url"));
      return;
    }
    if (linkUrl) {
      // mailto: links keep the current tab, like auto-linked emails: handing off to the mail client
      // does not navigate the respondent away from their response. `null` clears the attributes when an
      // existing web link is edited into a mailto: link.
      // `title: null` drops the name a link to one of the targets had.
      const linkAttributes = isMailtoUrl(linkUrl)
        ? { target: null, rel: null, title: null }
        : { target: "_blank", rel: "noopener noreferrer", title: null };
      applyLink(editor, linkUrl, linkAttributes, linkTextChange, asButton);
      setOpen(false);
    }
  };

  const submitIfValid = () => {
    if (!isWebAddress || inputRef.current?.checkValidity()) {
      handleSubmit();
    } else {
      inputRef.current?.reportValidity();
    }
  };

  const urlInput = (
    <Input
      type="url"
      required
      className="h-9 min-w-80 bg-white focus:border-brand-dark"
      ref={inputRef}
      value={linkUrl}
      placeholder="https://example.com"
      aria-label={linkTargets ? t("workspace.surveys.edit.link_web_address") : undefined}
      onInput={(event) => {
        const value = event.currentTarget.value;
        setLinkUrl(value);
        if (error && isValidEditorLinkUrl(value)) {
          setError("");
        }
      }}
      onKeyDown={(event) => {
        if (event.key === "Enter") {
          event.preventDefault();
          // Trigger native validation
          submitIfValid();
        } else if (event.key === "Escape") {
          event.preventDefault();
          setOpen(false);
        }
      }}
    />
  );

  const hasNoTarget = targetOptions.length === 0 && !isWebAddressAllowed;

  // The link's text, above where it goes. It takes focus on opening only for a new link to a target. Hidden
  // for a text holding an @ recall chip, which is edited in the body (a disabled field couldn't show the chip).
  const textField = canEditText && (
    <div className="flex flex-col gap-1">
      <Label htmlFor="editor-link-text">{t("common.text")}</Label>
      <Input
        id="editor-link-text"
        ref={(element) => {
          textInputRef.current = element;
          if (needsText && !isWebAddress) inputRef.current = element;
        }}
        className="h-9 bg-white"
        required
        value={linkText}
        onChange={(event) => {
          event.target.setCustomValidity("");
          setLinkText(event.target.value);
        }}
      />
    </div>
  );

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <div className="z-10 h-0 w-full cursor-pointer" />
      </PopoverTrigger>
      <PopoverContent
        className="w-auto border border-slate-300 bg-slate-50 p-3 text-xs shadow-lg"
        align="start"
        side="bottom"
        sideOffset={4}
        onOpenAutoFocus={(event) => focusOnOpen(event, inputRef.current)}>
        {linkTargets ? (
          // Targets besides a web address: the link's text, then where it goes.
          <form
            className="flex w-80 flex-col gap-3"
            onSubmit={(e) => {
              e.preventDefault();
              submitIfValid();
            }}>
            {textField}
            <LinkTargetFields
              targetOptions={targetOptions}
              emptyHint={linkTargets.emptyHint}
              isWebAddressAllowed={isWebAddressAllowed}
              target={target}
              onTargetChange={setTarget}
            />
            {isWebAddress && isWebAddressAllowed ? urlInput : null}
            <ShowAsButtonField
              isOffered={allowLinkButtons}
              checked={isButton}
              onCheckedChange={setIsButton}
            />
            <div className="flex justify-end gap-2">
              <Button type="button" variant="secondary" size="sm" onClick={() => setOpen(false)}>
                {t("common.cancel")}
              </Button>
              <Button type="submit" size="sm" disabled={hasNoTarget}>
                {t("common.save")}
              </Button>
            </div>
          </form>
        ) : (
          <form
            className="flex flex-col gap-3"
            onSubmit={(e) => {
              e.preventDefault();
              submitIfValid();
            }}>
            {textField}
            <div className="flex gap-2">
              {urlInput}
              <Button type="submit" className="h-9">
                {t("common.save")}
              </Button>
            </div>
            <ShowAsButtonField
              isOffered={allowLinkButtons}
              checked={isButton}
              onCheckedChange={setIsButton}
            />
          </form>
        )}
        {error && <p className="mt-1 text-sm text-red-500">{error}</p>}
      </PopoverContent>
    </Popover>
  );
};

export const LinkEditor = (props: Omit<LinkEditorProps, "editor">) => {
  const [editor] = useLexicalComposerContext();
  return <LinkEditorContent editor={editor} {...props} />;
};
