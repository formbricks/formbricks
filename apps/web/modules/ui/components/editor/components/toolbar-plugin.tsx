"use client";

import { $isLinkNode } from "@lexical/link";
import {
  $isListNode,
  INSERT_ORDERED_LIST_COMMAND,
  INSERT_UNORDERED_LIST_COMMAND,
  ListNode,
  REMOVE_LIST_COMMAND,
} from "@lexical/list";
import { useLexicalComposerContext } from "@lexical/react/LexicalComposerContext";
import { $createHeadingNode, $isHeadingNode } from "@lexical/rich-text";
import { $isAtNodeEnd, $setBlocksType } from "@lexical/selection";
import { $getNearestNodeOfType, mergeRegister } from "@lexical/utils";
import type { LexicalNode, RangeSelection } from "lexical";
import {
  $addUpdateTag,
  $createParagraphNode,
  $getRoot,
  $getSelection,
  $isRangeSelection,
  FORMAT_TEXT_COMMAND,
  SELECTION_CHANGE_COMMAND,
} from "lexical";
import {
  AtSign,
  Bold,
  ChevronDownIcon,
  Italic,
  Link,
  List,
  ListOrdered,
  PencilIcon,
  Underline,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/modules/ui/components/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/modules/ui/components/dropdown-menu";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/modules/ui/components/tooltip";
import { cn } from "@/modules/ui/lib/utils";
import { useOptionalFeatureAccess } from "@/modules/upsell/components/feature-upsell-context";
import { CONTENT_IMPORT_TAG, registerContentWriteBack } from "../lib/content-write-back";
import { $insertTextAtCursor } from "../lib/insert-text";
import { $generateRootNodesFromHtml } from "../lib/root-nodes";
import type { TEditorToolbarActions, TextEditorProps } from "./editor";

const LowPriority = 1;

/** The block type the toolbar shows for a selection: the list's tag, the heading's tag, or the node type. */
const getSelectionBlockType = (anchorNode: LexicalNode, element: LexicalNode): string => {
  if ($isListNode(element)) {
    const parentList = $getNearestNodeOfType(anchorNode, ListNode);
    return parentList ? parentList.getTag() : element.getTag();
  }
  return $isHeadingNode(element) ? element.getTag() : element.getType();
};

const supportedBlockTypes = new Set(["paragraph", "h1", "h2", "ul", "ol"]);

interface BlockType {
  [key: string]: string;
}

const blockTypeToBlockName: BlockType = {
  paragraph: "Normal",
  ol: "Numbered List",
  ul: "Bulleted List",
  h1: "Large Heading",
  h2: "Small Heading",
};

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
    return $isAtNodeEnd(focus) ? anchorNode : focusNode;
  } else {
    return $isAtNodeEnd(anchor) ? focusNode : anchorNode;
  }
};

const getButtonClassName = (active: boolean): string =>
  active
    ? "bg-slate-100 text-slate-900 hover:bg-slate-200"
    : "text-slate-600 hover:bg-slate-100 hover:text-slate-900";

interface ToolbarButtonProps {
  readonly icon: React.ComponentType<{ className?: string }>;
  readonly active: boolean;
  readonly onClick: () => void;
  readonly tooltipText: string;
  readonly disabled: boolean;
}

const ToolbarButton = ({ icon: Icon, active, onClick, tooltipText, disabled }: ToolbarButtonProps) => (
  <TooltipProvider delayDuration={0}>
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          variant="ghost"
          size="icon"
          type="button"
          aria-label={tooltipText}
          tabIndex={-1}
          onClick={onClick}
          disabled={disabled}
          className={getButtonClassName(active)}>
          <Icon />
        </Button>
      </TooltipTrigger>
      <TooltipContent>
        <p>{tooltipText}</p>
      </TooltipContent>
    </Tooltip>
  </TooltipProvider>
);

export const ToolbarPlugin = (
  props: TextEditorProps & {
    readonly setShowRecallItemSelect: (show: boolean) => void;
    readonly recallItemsCount?: number;
    readonly setShowFallbackInput: (show: boolean) => void;
    readonly setShowLinkEditor: (show: boolean) => void;
  }
) => {
  const [editor] = useLexicalComposerContext();

  const { t } = useTranslation();
  const toolbarRef = useRef(null);
  const [blockType, setBlockType] = useState("paragraph");
  const [isLink, setIsLink] = useState(false);
  const [isBold, setIsBold] = useState(false);
  const [isItalic, setIsItalic] = useState(false);
  const [isUnderline, setIsUnderline] = useState(false);
  const [hasTextSelection, setHasTextSelection] = useState(false);

  // save ref to setText to use it in event listeners safely
  const setText = useRef(props.setText);

  useEffect(() => {
    setText.current = props.setText;
  }, [props]);

  const formatParagraph = () => {
    if (blockType !== "paragraph") {
      editor.update(() => {
        const selection = $getSelection();

        if ($isRangeSelection(selection)) {
          $setBlocksType(selection, () => $createParagraphNode());
        }
      });
    }
  };

  const formatLargeHeading = () => {
    if (blockType !== "h1") {
      editor.update(() => {
        const selection = $getSelection();

        if ($isRangeSelection(selection)) {
          $setBlocksType(selection, () => $createHeadingNode("h1"));
        }
      });
    }
  };

  const formatSmallHeading = () => {
    if (blockType !== "h2") {
      editor.update(() => {
        const selection = $getSelection();

        if ($isRangeSelection(selection)) {
          $setBlocksType(selection, () => $createHeadingNode("h2"));
        }
      });
    }
  };

  const formatBulletList = () => {
    if (blockType !== "ul") {
      editor.dispatchCommand(INSERT_UNORDERED_LIST_COMMAND, undefined);
    } else {
      editor.dispatchCommand(REMOVE_LIST_COMMAND, undefined);
    }
  };

  const formatNumberedList = () => {
    if (blockType !== "ol") {
      editor.dispatchCommand(INSERT_ORDERED_LIST_COMMAND, undefined);
    } else {
      editor.dispatchCommand(REMOVE_LIST_COMMAND, undefined);
    }
  };

  const format = (newBlockType: string) => {
    switch (newBlockType) {
      case "paragraph":
        formatParagraph();
        break;
      case "ul":
        formatBulletList();
        break;
      case "ol":
        formatNumberedList();
        break;
      case "h1":
        formatLargeHeading();
        break;
      case "h2":
        formatSmallHeading();
        break;
    }
  };

  const updateToolbar = useCallback(() => {
    const selection = $getSelection();
    if ($isRangeSelection(selection)) {
      setHasTextSelection(!selection.isCollapsed());
      const anchorNode = selection.anchor.getNode();
      const element = anchorNode.getKey() === "root" ? anchorNode : anchorNode.getTopLevelElementOrThrow();
      const elementKey = element.getKey();
      const elementDOM = editor.getElementByKey(elementKey);
      if (elementDOM !== null) {
        setBlockType(getSelectionBlockType(anchorNode, element));
      }
      setIsBold(selection.hasFormat("bold"));
      setIsItalic(selection.hasFormat("italic"));
      setIsUnderline(selection.hasFormat("underline"));
      const node = getSelectedNode(selection);
      const parent = node.getParent();
      if ($isLinkNode(parent) || $isLinkNode(node)) {
        setIsLink(true);
      } else {
        setIsLink(false);
      }
    }
  }, [editor]);

  useEffect(() => {
    if (!props.firstRender) {
      editor.update(() => {
        const root = $getRoot();
        if (root) {
          editor.update(() => {
            $addUpdateTag(CONTENT_IMPORT_TAG);
            const nodes = $generateRootNodesFromHtml(editor, props.getText());
            root.clear();
            root.append(...nodes);
          });
        }
      });
    }
    // `props.firstRender` is deliberately NOT a dependency (ENG-3277). The effect below flips it from
    // true to false during mount, which used to re-run this one the moment its guard started passing —
    // so every mount seeded the editor twice, and the second seed's `root.clear()` discarded anything
    // typed in between. The re-seed reads `props.getText()`, and the survey-state write-back is
    // debounced by 100ms (element-form-input), so the value it restores is the pre-edit one.
    //
    // Nothing else needs the dependency: the only true-to-false transition in the codebase is that
    // mount-time flip. The two callers that force a re-seed (rich-text-translation-input, follow-up
    // modal) set `firstRender` back to *true* and remount the editor via its `key`, which re-runs the
    // mount effect rather than this one.
    // eslint-disable-next-line react-hooks/exhaustive-deps -- intentionally reloads editor content only when updateTemplate toggles; depending on editor/props would re-run on every unrelated prop change
  }, [props.updateTemplate]);

  useEffect(() => {
    if (props.setFirstRender && props.firstRender) {
      props.setFirstRender(false);
      editor.update(() => {
        $addUpdateTag(CONTENT_IMPORT_TAG);
        const nodes = $generateRootNodesFromHtml(editor, props.getText());
        const root = $getRoot();
        root.clear();
        root.append(...nodes);
      });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- one-time firstRender initialization; adding editor/props would re-seed the editor on unrelated changes
  }, []);

  // Writes edits back to the owner. Loading the stored value (tagged above) and selection changes don't.
  useEffect(() => {
    return registerContentWriteBack(editor, (html) => setText.current(html), {
      keepEscapedText: props.keepEscapedText,
    });
  }, [editor, props.keepEscapedText]);

  useEffect(() => {
    return mergeRegister(
      editor.registerUpdateListener(({ editorState }) => {
        editorState.read(() => {
          updateToolbar();
        });
      }),
      editor.registerCommand(
        SELECTION_CHANGE_COMMAND,
        (_payload) => {
          updateToolbar();
          return false;
        },
        LowPriority
      )
    );
  }, [editor, updateToolbar]);

  const insertLink = useCallback(() => {
    if (!isLink) {
      // Check if there's text selected before opening link editor
      editor.read(() => {
        const selection = $getSelection();
        if (!$isRangeSelection(selection) || selection.isCollapsed()) {
          return; // Don't open link editor if no text is selected
        }
        props.setShowLinkEditor(true);
      });
    } else {
      // If we're already in a link, open the editor to edit it
      props.setShowLinkEditor(true);
    }
  }, [editor, isLink, props]);

  const customLinksAccess = useOptionalFeatureAccess("custom-links-in-surveys");

  const extraActions: TEditorToolbarActions = useMemo(
    () => ({ insertText: (text) => editor.update(() => $insertTextAtCursor(text)) }),
    [editor]
  );

  // Removed custom PASTE_COMMAND handler to allow Lexical's default paste handler
  // to properly preserve rich text formatting (bold, italic, links, etc.)

  const getLinkItemTooltipText = () => {
    // The paywall line only while links are for sale: a contract never reads an upsell.
    if (!props.isExternalUrlsAllowed && customLinksAccess === "upsell") {
      return t("workspace.surveys.edit.external_urls_paywall_tooltip");
    }

    return isLink ? t("workspace.surveys.edit.edit_link") : t("workspace.surveys.edit.insert_link");
  };

  const items = [
    {
      key: "bold",
      icon: Bold,
      onClick: () => editor.dispatchCommand(FORMAT_TEXT_COMMAND, "bold"),
      active: isBold,
      tooltipText: t("workspace.surveys.edit.bold"),
      disabled: !props.editable,
    },
    {
      key: "italic",
      icon: Italic,
      onClick: () => editor.dispatchCommand(FORMAT_TEXT_COMMAND, "italic"),
      active: isItalic,
      tooltipText: t("workspace.surveys.edit.italic"),
      disabled: !props.editable,
    },
    {
      key: "underline",
      icon: Underline,
      onClick: () => editor.dispatchCommand(FORMAT_TEXT_COMMAND, "underline"),
      active: isUnderline,
      tooltipText: t("workspace.surveys.edit.underline"),
      disabled: !props.editable,
    },
    {
      key: "bulletList",
      icon: List,
      onClick: formatBulletList,
      active: blockType === "ul",
      tooltipText: t("workspace.surveys.edit.bulleted_list"),
      disabled: !props.editable,
    },
    {
      key: "orderedList",
      icon: ListOrdered,
      onClick: formatNumberedList,
      active: blockType === "ol",
      tooltipText: t("workspace.surveys.edit.numbered_list"),
      disabled: !props.editable,
    },
    {
      key: "link",
      icon: Link,
      onClick: insertLink,
      active: isLink,
      tooltipText: getLinkItemTooltipText(),
      disabled: !props.editable || !props.isExternalUrlsAllowed || (!isLink && !hasTextSelection),
    },
    {
      key: "recall",
      icon: AtSign,
      onClick: () => props.setShowRecallItemSelect(true),
      active: false,
      tooltipText: t("workspace.surveys.edit.recall_data"),
      disabled: !props.editable,
    },
    {
      key: "editRecall",
      icon: PencilIcon,
      onClick: () => props.setShowFallbackInput(true),
      active: false,
      tooltipText: t("workspace.surveys.edit.edit_recall"),
      disabled: !props.editable || !props.recallItemsCount || props.recallItemsCount === 0,
    },
  ];

  return (
    <div className="toolbar flex" ref={toolbarRef}>
      {!props.excludedToolbarItems?.includes("blockType") && supportedBlockTypes.has(blockType) && (
        <DropdownMenu>
          <DropdownMenuTrigger className="text-subtle" tabIndex={-1} disabled={!props.editable}>
            <>
              <span className={cn("icon", blockType)} />
              <span className="text text-default hidden sm:flex">
                {blockTypeToBlockName[blockType as keyof BlockType]}
              </span>
              <ChevronDownIcon className="text-default ml-2 size-4" />
            </>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start">
            {Object.keys(blockTypeToBlockName).map((key) => {
              return (
                <DropdownMenuItem key={key} asChild>
                  <Button
                    type="button"
                    onClick={() => format(key)}
                    className={cn(
                      "w-full rounded-none focus:ring-0",
                      blockType === key ? "bg-subtle w-full" : ""
                    )}>
                    <>
                      <span className={cn("icon block-type", key)} />
                      <span>{blockTypeToBlockName[key]}</span>
                    </>
                  </Button>
                </DropdownMenuItem>
              );
            })}
          </DropdownMenuContent>
        </DropdownMenu>
      )}

      {/* Extra controls may not fit next to the icons in a narrow panel: they wrap to a second row. */}
      <div className={cn("flex items-center gap-1", props.renderToolbarExtras && "flex-wrap")}>
        {items.map(({ key, icon, onClick, active, tooltipText, disabled }) =>
          !props.excludedToolbarItems?.includes(key) ? (
            <ToolbarButton
              key={key}
              icon={icon}
              active={active}
              disabled={disabled}
              onClick={onClick}
              tooltipText={tooltipText}
            />
          ) : null
        )}
        {props.renderToolbarExtras?.(extraActions)}
      </div>
    </div>
  );
};
