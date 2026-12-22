import type { TSurveyBlockLogic } from "@formbricks/types/surveys/blocks";
import type {
  TSurveyDateElement,
  TSurveyOpenTextElementInputType,
  TSurveyRatingElement,
} from "@formbricks/types/surveys/elements";
import type { TSurveyImportPipelineIssue } from "./report";

/*
 * The draft document every import lane builds (ENG-3654, ENG-6846), as types only: the stream's event
 * types and the dialog import them, so this module must hold no runtime code and import nothing but
 * types.
 */

/** The fields a contact info element asks for. */
export type TSurveyImportContactField = "firstName" | "lastName" | "email" | "phone" | "company";

/** The fields an address element asks for. */
export type TSurveyImportAddressField =
  | "addressLine1"
  | "addressLine2"
  | "city"
  | "state"
  | "zip"
  | "country";

/** Text keyed by language code, default language first. */
export type TSurveyImportLocaleText = Record<string, string>;

export interface TDraftElementBase {
  id: string;
  headline: TSurveyImportLocaleText;
  required: boolean;
  isDraft: true;
  /** The question code, set by `applyImportCodes` (ADR 0106). */
  code?: string;
}

export interface TDraftChoice {
  id: string;
  label: TSurveyImportLocaleText;
  /** The answer code, set by `applyImportCodes` (ADR 0106). */
  code?: string;
}

export interface TDraftToggleInput {
  show: boolean;
  required: boolean;
  placeholder: TSurveyImportLocaleText;
}

/** One form field of a Form fields element. Its code is set by `applyImportCodes`, with the question's. */
export interface TDraftFormField {
  id: string;
  label: TSurveyImportLocaleText;
  required: boolean;
  inputType: TSurveyOpenTextElementInputType;
  code?: string;
}

export type TSurveyImportDraftElement = TDraftElementBase &
  (
    | {
        type: "openText";
        inputType: TSurveyOpenTextElementInputType;
        longAnswer: boolean;
        charLimit: { enabled: false };
      }
    | {
        type: "multipleChoiceSingle" | "multipleChoiceMulti";
        choices: TDraftChoice[];
        shuffleOption: "none" | "all" | "exceptLast";
        displayType: "list" | "dropdown";
      }
    | { type: "ranking"; choices: TDraftChoice[]; shuffleOption: "none" | "all" }
    | { type: "matrix"; rows: TDraftChoice[]; columns: TDraftChoice[]; shuffleOption: "none" }
    | { type: "nps"; isColorCodingEnabled: false }
    | {
        type: "rating" | "csat" | "ces";
        scale: TSurveyRatingElement["scale"];
        range: number;
        isColorCodingEnabled: false;
        /** The scale's end labels, when the file names them (a document import's). */
        lowerLabel?: TSurveyImportLocaleText;
        upperLabel?: TSurveyImportLocaleText;
      }
    | { type: "date"; format: TSurveyDateElement["format"] }
    | { type: "fileUpload"; allowMultipleFiles: false }
    | { type: "signature"; allowTypedSignature: true }
    | ({ type: "contactInfo" } & Record<TSurveyImportContactField, TDraftToggleInput>)
    | ({ type: "address" } & Record<TSurveyImportAddressField, TDraftToggleInput>)
    | { type: "formFields"; fields: TDraftFormField[] }
    | { type: "consent"; label: TSurveyImportLocaleText }
    | { type: "cta"; buttonExternal: false }
  );

export type TSurveyImportDraftEnding =
  | { id: string; type: "endScreen"; headline: TSurveyImportLocaleText; subheader?: TSurveyImportLocaleText }
  | { id: string; type: "redirectToUrl"; url: string; label: string };

/**
 * A block of the draft. Only a document import writes logic (ENG-6852): its routing, turned into jumps
 * whose conditions name elements and choices by the draft's own ids.
 */
export interface TSurveyImportDraftBlock {
  id: string;
  name: string;
  elements: TSurveyImportDraftElement[];
  logic?: TSurveyBlockLogic[];
  logicFallback?: string;
}

/**
 * The create document the import builds: what the stream's `done` event carries, and what the dialog
 * sends back to `POST /api/internal/surveys/imports` (without its `workspaceId`), which creates it with
 * the v3 create. It is the request body before parsing — locale-keyed
 * texts, no defaults filled in — so not the parsed `TV3CreateSurveyBody`; and typed here because the
 * schema's own input type, `TV3CreateSurveyRequestBody`, is `unknown`.
 */
export interface TSurveyImportDraft {
  workspaceId: string;
  name: string;
  type: "link";
  status: "draft";
  defaultLanguage: string;
  languages: { code: string; default: boolean; enabled: boolean }[];
  blocks: TSurveyImportDraftBlock[];
  endings: TSurveyImportDraftEnding[];
  /** The welcome card, when the file has one (a document import's welcome text). */
  welcomeCard?: { enabled: true; headline: TSurveyImportLocaleText; subheader?: TSurveyImportLocaleText };
  hiddenFields: { enabled: boolean; fieldIds: string[] };
  /**
   * Set, both true, on a draft in more than one language: an imported multi-language survey shows its
   * respondents a language menu and opens in the browser's language, as a Qualtrics survey does
   * (#9508's fields). Left out on a one-language draft, v3's default. See `withLanguageSettings`.
   */
  showLanguageSwitch?: true;
  autoSelectLanguage?: true;
}

/**
 * A draft a lane copies from the file rather than assembling it: a Formbricks file's survey (ENG-6850),
 * as the create request body takes it — locale-keyed texts, any element type, app surveys with their
 * triggers and targeting. Only what the import itself sets is typed; the rest is the file's, held to
 * the create's own checks before the dialog sees it.
 */
export type TSurveyImportFileDraft = Record<string, unknown> & {
  workspaceId: string;
  name: string;
  status: "draft";
  blocks: ReadonlyArray<{ elements: ReadonlyArray<unknown> }>;
};

/** What an import lane hands the dialog to review and create: assembled, or copied from the file. */
export type TSurveyImportPayload = TSurveyImportDraft | TSurveyImportFileDraft;

/** A lane's assembled draft, with the report lines assembly wrote. */
export interface TSurveyImportAssembly {
  document: TSurveyImportDraft;
  issues: TSurveyImportPipelineIssue[];
  /**
   * The source question (the lane's own id) behind each element, by block and element index, to map a
   * problem with an element back to the question.
   */
  elementRefs: string[][];
  /**
   * The source questions each logic rule was written for, by rule id: a rule whose questions are all
   * cut to fit the draft goes with them, as its report lines do. A lane that writes no logic has none.
   */
  ruleOwners?: ReadonlyMap<string, readonly string[]>;
}
