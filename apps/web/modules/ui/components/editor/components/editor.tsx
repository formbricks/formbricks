import { CodeHighlightNode, CodeNode } from "@lexical/code";
import { AutoLinkNode, LinkNode } from "@lexical/link";
import { ListItemNode, ListNode } from "@lexical/list";
import { LINK, TRANSFORMERS } from "@lexical/markdown";
import { AutoFocusPlugin } from "@lexical/react/LexicalAutoFocusPlugin";
import { LexicalComposer } from "@lexical/react/LexicalComposer";
import { useLexicalComposerContext } from "@lexical/react/LexicalComposerContext";
import { ContentEditable } from "@lexical/react/LexicalContentEditable";
import { LexicalErrorBoundary } from "@lexical/react/LexicalErrorBoundary";
import { LinkPlugin } from "@lexical/react/LexicalLinkPlugin";
import { ListPlugin } from "@lexical/react/LexicalListPlugin";
import { MarkdownShortcutPlugin } from "@lexical/react/LexicalMarkdownShortcutPlugin";
import { RichTextPlugin } from "@lexical/react/LexicalRichTextPlugin";
import { HeadingNode, QuoteNode } from "@lexical/rich-text";
import { TableCellNode, TableNode, TableRowNode } from "@lexical/table";
import {
  type ComponentType,
  type Dispatch,
  type SetStateAction,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import { TSurvey, TSurveyRecallItem } from "@formbricks/types/surveys/types";
import { cn } from "@/lib/cn";
import { FallbackInput } from "@/modules/survey/components/element-form-input/components/fallback-input";
import "@/modules/ui/components/editor/styles-editor-frontend.css";
import "@/modules/ui/components/editor/styles-editor.css";
import { exampleTheme } from "../lib/example-theme";
import { $unwrapSingleCellTable } from "../lib/single-cell-table";
import "../styles-editor-frontend.css";
import "../styles-editor.css";
import { PlaygroundAutoLinkPlugin as AutoLinkPlugin } from "./auto-link-plugin";
import { ButtonLinkNode } from "./button-link-node";
import { CharacterLimitFooter } from "./character-limit-footer";
import { ChipClickPlugin } from "./chip-click-plugin";
import { EditorContentChecker } from "./editor-content-checker";
import { LinkClickPlugin } from "./link-click-plugin";
import { LinkEditor } from "./link-editor";
import { ListTabIndentationPlugin } from "./list-tab-indentation-plugin";
import { RecallNode } from "./recall-node";
import { RecallPlugin } from "./recall-plugin";
import { type TEditorRecallSource, createSurveyRecallSource } from "./recall-source";
import { ToolbarPlugin } from "./toolbar-plugin";
import { useFallbackPopover } from "./use-fallback-popover";

/*
 Detault toolbar items:
  - blockType
  - bold
  - italic
  - link
  - underline
*/
export type TextEditorProps = {
  readonly getText: () => string;
  readonly setText: (text: string) => void;
  readonly excludedToolbarItems?: string[];
  readonly variables?: string[];
  readonly height?: string;
  readonly placeholder?: string;
  readonly disableLists?: boolean;
  readonly updateTemplate?: boolean;
  readonly firstRender?: boolean;
  readonly setFirstRender?: Dispatch<SetStateAction<boolean>>;
  readonly editable?: boolean;
  readonly onEmptyChange?: (isEmpty: boolean) => void;
  readonly isInvalid?: boolean;
  /**
   * Id of the element describing an invalid state (an inline error message). Forwarded to the
   * contenteditable alongside `aria-invalid`, so the editor announces its error like a native input
   * does — `isInvalid` alone only paints the border red.
   */
  readonly ariaDescribedBy?: string;
  readonly localSurvey?: TSurvey;
  readonly elementId?: string;
  readonly selectedLanguageCode?: string;
  /**
   * Where `@` recall gets its items, instead of `localSurvey` + `elementId` + `selectedLanguageCode`:
   * a workflow step brings its Variable picker (ENG-7113). Keep its identity stable (memoize it), since
   * the recall plugin re-registers its listeners when it changes.
   */
  readonly recallSource?: TEditorRecallSource;
  /**
   * Targets the toolbar's link button offers besides a web address (offered with
   * `isExternalUrlsAllowed`), such as a workflow email's Create invite links. With it, the button also
   * works without a selection: the author types the link's text in the popover.
   */
  readonly linkTargets?: TEditorLinkTargets;
  /**
   * Offer "Show as button" in the link popover, for an email body the server sends links of as buttons
   * (ENG-7920). A stored button loads as one in every editor; only this switch is opt-in.
   */
  readonly allowLinkButtons?: boolean;
  readonly fallbacks?: { [id: string]: string };
  readonly addFallback?: () => void;
  /** Focus the editor when it mounts (Lexical's AutoFocusPlugin), e.g. the empty headline of a question the user just added. */
  readonly focusOnMount?: boolean;
  readonly id?: string;
  readonly isExternalUrlsAllowed?: boolean;
  /** Unwrap a single spreadsheet cell when loading or editing survey text. */
  readonly unwrapSingleCellTables?: boolean;
  /**
   * Hand `setText` text's `<` and `>` still escaped, for a consumer that parses the markup as HTML again;
   * by default they come decoded (see `toEditorOutputHtml`).
   */
  readonly keepEscapedText?: boolean;
  /**
   * Most characters of visible text (links and formatting don't count; see `getVisibleTextLength`).
   * With it, a bar under the text shows "{count}/{max}", red over the limit. The editor doesn't stop
   * typing past it: the caller decides what an over-limit text blocks, e.g. with `onCharacterCountChange`.
   */
  readonly characterLimit?: number;
  /** Called with the visible-text count whenever it changes; only with `characterLimit`. */
  readonly onCharacterCountChange?: (count: number) => void;
};

/** What the link button may link to besides a web address. */
export interface TEditorLinkTargetOption {
  url: string;
  label: string;
  group?: string;
  selectedLabel?: string;
  /** Shown before the label, as the list it comes from shows it (the @ picker's icon for a Variable). */
  icon?: ComponentType<{ className?: string }>;
}

export interface TEditorLinkTargets {
  /**
   * Each target, stored as the link's `href` exactly as given. `label` is the option's own name in the list;
   * options with the same `group` are listed under it as a heading. `selectedLabel` names the target in the
   * closed field and the link's title, where the heading isn't there to explain it (default: `label`).
   */
  options: readonly TEditorLinkTargetOption[];
  /** Shown in the popover when there is no option and no web address to offer. */
  emptyHint?: string;
}

const editorConfig = {
  theme: exampleTheme,
  onError(error: Error) {
    throw error;
  },
  namespace: "",
  nodes: [
    HeadingNode,
    ListNode,
    ListItemNode,
    QuoteNode,
    CodeNode,
    CodeHighlightNode,
    TableNode,
    TableCellNode,
    TableRowNode,
    AutoLinkNode,
    LinkNode,
    ButtonLinkNode,
    RecallNode,
  ],
};

// LexicalComposer only reads `initialConfig.editable` at mount; without this sync a mounted
// editor keeps its initial mode when the `editable` prop flips (e.g. a workflow being enabled
// while its email body is open in the inspector).
const SyncEditablePlugin = ({ editable }: Readonly<{ editable: boolean }>) => {
  const [editor] = useLexicalComposerContext();

  useEffect(() => {
    if (editor.isEditable() !== editable) {
      editor.setEditable(editable);
    }
  }, [editor, editable]);

  return null;
};

const SingleCellTablePlugin = () => {
  const [editor] = useLexicalComposerContext();

  useEffect(() => editor.registerNodeTransform(TableNode, $unwrapSingleCellTable), [editor]);

  return null;
};

export const Editor = (props: TextEditorProps) => {
  const editable = props.editable ?? true;
  const editorContainerRef = useRef<HTMLDivElement>(null);
  const fallbackPopover = useFallbackPopover();
  const showFallbackInput = fallbackPopover.isOpen;
  const setShowFallbackInput = fallbackPopover.setOpen;
  const [recallItems, setRecallItems] = useState<TSurveyRecallItem[]>([]);
  const [fallbacks, setFallbacks] = useState<{ [id: string]: string }>(props.fallbacks || {});
  const [addFallbackFunction, setAddFallbackFunction] = useState<(() => void) | null>(null);
  const [showRecallItemSelect, setShowRecallItemSelect] = useState(false);
  const [showLinkEditor, setShowLinkEditor] = useState(false);
  // A click on a link opens its popover wherever the toolbar's link button edits links.
  const isLinkEditingOffered =
    (props.isExternalUrlsAllowed || props.linkTargets !== undefined) &&
    !props.excludedToolbarItems?.includes("link");
  const openLinkEditor = useCallback(() => setShowLinkEditor(true), []);
  const { localSurvey, elementId, selectedLanguageCode, recallSource: givenRecallSource } = props;
  const characterCountId = useId();
  const { characterLimit } = props;
  const ariaDescribedBy =
    characterLimit === undefined
      ? props.ariaDescribedBy
      : [props.ariaDescribedBy, characterCountId].filter(Boolean).join(" ");
  const recallSource = useMemo(() => {
    if (givenRecallSource) return givenRecallSource;
    if (localSurvey && elementId && selectedLanguageCode) {
      return createSurveyRecallSource(localSurvey, elementId, selectedLanguageCode);
    }
    return null;
  }, [givenRecallSource, localSurvey, elementId, selectedLanguageCode]);

  return (
    <>
      <div
        className={cn(
          "editor rounded-md",
          editable ? "cursor-text" : "cursor-not-allowed",
          // A link a click opens the popover of shows the pointer (styles-editor.css).
          editable && isLinkEditingOffered && "editor-links-clickable"
        )}>
        <LexicalComposer initialConfig={{ ...editorConfig, editable }}>
          <SyncEditablePlugin editable={editable} />
          {editable && props.unwrapSingleCellTables && <SingleCellTablePlugin />}
          <div
            ref={editorContainerRef}
            className={cn(
              "editor-container rounded-md p-0",
              // Defined in styles-editor.css — see the comment there for why this state can't be
              // expressed as Tailwind utilities.
              !editable && "editor-container-disabled",
              props.isInvalid && "border! border-red-500!"
            )}>
            <ToolbarPlugin
              getText={props.getText}
              setText={props.setText}
              editable={editable}
              excludedToolbarItems={props.excludedToolbarItems}
              variables={props.variables}
              updateTemplate={props.updateTemplate}
              firstRender={props.firstRender}
              setFirstRender={props.setFirstRender}
              localSurvey={props.localSurvey}
              elementId={props.elementId}
              selectedLanguageCode={props.selectedLanguageCode}
              setShowRecallItemSelect={setShowRecallItemSelect}
              recallItemsCount={recallItems.length}
              setShowFallbackInput={setShowFallbackInput}
              setShowLinkEditor={setShowLinkEditor}
              isExternalUrlsAllowed={props.isExternalUrlsAllowed}
              keepEscapedText={props.keepEscapedText}
              linkTargets={props.linkTargets}
            />
            {props.onEmptyChange ? <EditorContentChecker onEmptyChange={props.onEmptyChange} /> : null}
            <div className="editor-inner scroll-bar" style={{ height: props.height }}>
              <RichTextPlugin
                contentEditable={
                  <ContentEditable
                    style={{ height: props.height }}
                    className="editor-input"
                    aria-labelledby={props.id}
                    aria-invalid={props.isInvalid ? true : undefined}
                    aria-describedby={ariaDescribedBy}
                    dir="auto"
                  />
                }
                placeholder={
                  // Overlay the (empty-state-only) placeholder on the contentEditable instead of
                  // flowing after it — a static sibling would render below the input, which shows
                  // once the input's min-height exceeds one line. pointer-events-none keeps clicks
                  // on the placeholder text focusing the editor. Padding/leading mirror .editor-input.
                  <div
                    className="pointer-events-none absolute top-0 left-0 px-2.5 pt-[5px] text-sm leading-6 text-slate-400"
                    dir="auto">
                    {props.placeholder ?? ""}
                  </div>
                }
                ErrorBoundary={LexicalErrorBoundary}
              />
              <ListPlugin />
              <ListTabIndentationPlugin />
              {(props.isExternalUrlsAllowed || props.linkTargets) && <LinkPlugin />}
              {props.isExternalUrlsAllowed && <AutoLinkPlugin />}
              {props.focusOnMount && <AutoFocusPlugin />}
              {recallSource && editable && <ChipClickPlugin onChipClick={fallbackPopover.openForChip} />}
              {/* Never follows a link, read-only too; a click on one opens its popover where links are edited. */}
              <LinkClickPlugin onLinkClick={isLinkEditingOffered ? openLinkEditor : undefined} />
              {recallSource && (
                <RecallPlugin
                  recallSource={recallSource}
                  recallItems={recallItems}
                  setRecallItems={setRecallItems}
                  fallbacks={fallbacks}
                  setFallbacks={setFallbacks}
                  onShowFallbackInput={() => setShowFallbackInput(true)}
                  setAddFallbackFunction={setAddFallbackFunction}
                  setShowRecallItemSelect={setShowRecallItemSelect}
                  showRecallItemSelect={showRecallItemSelect}
                />
              )}
              <LinkEditor
                open={showLinkEditor}
                setOpen={setShowLinkEditor}
                isWebAddressAllowed={props.isExternalUrlsAllowed ?? false}
                linkTargets={props.linkTargets}
                allowLinkButtons={props.allowLinkButtons}
              />
              <MarkdownShortcutPlugin
                transformers={
                  props.disableLists
                    ? TRANSFORMERS.filter((value, index) => {
                        if (index !== 3 && index !== 4) return value;
                      }).filter((t) => (props.isExternalUrlsAllowed ? true : t !== LINK))
                    : TRANSFORMERS.filter((t) => (props.isExternalUrlsAllowed ? true : t !== LINK))
                }
              />
            </div>
            {characterLimit !== undefined && (
              <CharacterLimitFooter
                max={characterLimit}
                countId={characterCountId}
                onCountChange={props.onCharacterCountChange}
              />
            )}
          </div>
        </LexicalComposer>
      </div>
      {recallItems.length > 0 && (
        <FallbackInput
          filteredRecallItems={recallItems}
          fallbacks={fallbacks}
          setFallbacks={setFallbacks}
          addFallback={addFallbackFunction || props.addFallback || (() => {})}
          open={showFallbackInput}
          setOpen={setShowFallbackInput}
          focusItemId={fallbackPopover.focusItemId}
          isOptional={recallSource?.isFallbackOptional}
        />
      )}
    </>
  );
};
