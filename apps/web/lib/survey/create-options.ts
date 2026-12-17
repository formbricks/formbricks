import type { TCustomCssStored } from "@formbricks/types/custom-css";
import type { TBaseFilters } from "@formbricks/types/segment";
import type { TSurveyActorContext } from "./visibility/actor-context";
import type { TSurveyCreationFacts } from "./visibility/creation";
import type { TSurveyWriteTransaction } from "./write-transaction";

export type TCreateSurveyOptions = Readonly<{
  importDraft?: boolean;
  /**
   * ENG-3282: visibility and owner, from `resolveSurveyCreationFacts` — never spread from the request
   * body. A create body can only ask for a visibility (ENG-7508); the facts decide the stored value.
   * Required so no creation path can forget it.
   */
  creationFacts: TSurveyCreationFacts;
  privateSegmentFilters?: TBaseFilters;
  /**
   * ENG-6870: who is creating the survey. Its targeting — `privateSegmentFilters`, or the segment the body
   * connects — may only read surveys this actor can see. Required so no creation path can forget it.
   */
  targetingActor: TSurveyActorContext;
  /**
   * ENG-2949: custom CSS already resolved by the shared custom CSS service (plan checked, processed).
   * `ZSurveyCreateInput` strips `customCss` from the body, so this is the only way a create stores it.
   */
  customCss?: TCustomCssStored | null;
  /**
   * ENG-7670: the brand kit the survey starts with, already checked usable in the workspace by the
   * caller (`assertCanUseBrandKit`). Omitted, the database gives it the Workspace default kit.
   */
  brandKitId?: string;
  /**
   * ENG-6845: a transaction the caller opened, for a create that must land together with the caller's
   * own writes (an import's References) or not at all. The writes, and the reads of the References the
   * caller may have created in it, go through it; the work this create runs after its commit waits for
   * the caller's — see {@link TSurveyWriteTransaction}.
   * Omitted, the create opens and commits its own transaction, as it always has.
   */
  transaction?: TSurveyWriteTransaction;
}>;
