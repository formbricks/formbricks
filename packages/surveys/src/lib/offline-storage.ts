import {
  type TResponseChoiceIds,
  TResponseData,
  TResponseTtc,
  TResponseUpdate,
  TResponseVariables,
} from "@formbricks/types/responses";
import { type TWebSurveyMeta } from "./browser-context";
import { type TNotShownStep } from "./not-shown-record";
import { type TPreselectionState } from "./preselection-state";
import { type TRespondent, isSameRespondent } from "./survey-state";

const DB_NAME = "formbricks-offline";
const DB_VERSION = 1;

const STORE_PENDING_RESPONSES = "pendingResponses";
const STORE_SURVEY_PROGRESS = "surveyProgress";

export interface SerializedSurveyState {
  responseId: string | null;
  displayId: string | null;
  surveyId: string;
  singleUseId: string | null;
  userId: string | null;
  contactId: string | null;
  responseAcc: TResponseUpdate;
  /**
   * Set on a page whose response id an earlier page created during a replay that nothing tied to the
   * live display (ENG-6864): that id proves nothing about who owns the page.
   */
  ownerUnproven?: boolean;
  /**
   * Written by a renderer that records `ownerUnproven` (ENG-6864). A response ID in a snapshot
   * without it came from an older renderer, which never checked ownership, so it stays unproven.
   */
  ownerTracked?: true;
}

export interface PendingResponseEntry {
  id?: number;
  surveyId: string;
  responseUpdate: TResponseUpdate;
  surveyStateSnapshot: SerializedSurveyState;
  createdAt: number;
}

export interface SurveyProgressEntry {
  surveyId: string;
  blockId: string;
  responseData: TResponseData;
  /** Optional for entries written by an older survey bundle, whose choice identity is unknown. */
  choiceIds?: TResponseChoiceIds;
  ttc: TResponseTtc;
  currentVariables: TResponseVariables;
  history: string[];
  /**
   * The not-shown steps next to `history` (ENG-6936), so a resumed session keeps sending the whole
   * record. Optional: entries written before it restore with none, as the bundle that wrote them sent.
   */
  notShownSteps?: TNotShownStep[];
  /**
   * A write already carried the Low quality flag (ENG-6933, P42), so a resumed session doesn't send
   * it again. Optional: entries written before it restore without it.
   */
  lowQualitySent?: boolean;
  /**
   * Pre-selections not shown yet, applied and undoable (ENG-7437), so a resumed session still opens a
   * later page with what a rule pre-selected. Optional: entries written before it restore with none.
   */
  preselections?: TPreselectionState;
  selectedLanguage: string;
  surveyStateSnapshot: SerializedSurveyState;
  /**
   * The frozen browser-runtime context (ENG-1841), persisted for the same reason `responseId` is: a
   * resumed offline session keeps writing to the response it already created, so the meta it reports
   * must keep describing the display that created it. Without this, a reload rebuilds the snapshot
   * from the *new* page — a different URL, referrer or viewport — and the second write overwrites the
   * first one's answer to "where was this survey shown".
   *
   * Optional because entries written before this field existed must still restore; those resume with
   * the freshly measured snapshot, which is the behaviour they already had.
   */
  webSurveyMeta?: TWebSurveyMeta;
  updatedAt: number;
}

let dbInstance: IDBDatabase | null = null;
let dbPromise: Promise<IDBDatabase> | null = null;

const isIndexedDBAvailable = (): boolean => {
  try {
    return typeof indexedDB !== "undefined" && indexedDB !== null;
  } catch {
    return false;
  }
};

const openDb = (): Promise<IDBDatabase> => {
  if (dbInstance) return Promise.resolve(dbInstance);
  if (dbPromise) return dbPromise;

  dbPromise = new Promise((resolve, reject) => {
    if (!isIndexedDBAvailable()) {
      reject(new Error("IndexedDB is not available"));
      return;
    }

    const request = indexedDB.open(DB_NAME, DB_VERSION);

    request.onupgradeneeded = () => {
      const db = request.result;

      if (!db.objectStoreNames.contains(STORE_PENDING_RESPONSES)) {
        const store = db.createObjectStore(STORE_PENDING_RESPONSES, {
          keyPath: "id",
          autoIncrement: true,
        });
        store.createIndex("surveyId", "surveyId", { unique: false });
      }

      if (!db.objectStoreNames.contains(STORE_SURVEY_PROGRESS)) {
        db.createObjectStore(STORE_SURVEY_PROGRESS, { keyPath: "surveyId" });
      }
    };

    request.onsuccess = () => {
      dbInstance = request.result;
      dbPromise = null;

      dbInstance.onclose = () => {
        dbInstance = null;
      };

      dbInstance.onerror = () => {
        dbInstance = null;
      };

      dbInstance.onversionchange = () => {
        dbInstance?.close();
        dbInstance = null;
      };

      resolve(dbInstance);
    };

    request.onblocked = () => {
      console.warn("Formbricks: IndexedDB open blocked by another connection");
    };

    request.onerror = () => {
      dbPromise = null;
      reject(request.error ?? new Error("IndexedDB open failed"));
    };
  });

  return dbPromise;
};

export const addPendingResponse = async (entry: Omit<PendingResponseEntry, "id">): Promise<number> => {
  try {
    const db = await openDb();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_PENDING_RESPONSES, "readwrite");
      const store = tx.objectStore(STORE_PENDING_RESPONSES);
      const request = store.add(entry);

      request.onsuccess = () => resolve(request.result as number);
      request.onerror = () => reject(request.error ?? new Error("IndexedDB request failed"));
    });
  } catch (e) {
    console.warn("Formbricks: Failed to persist response to IndexedDB", e);
    return -1;
  }
};

export const getPendingResponsesStrict = async (surveyId: string): Promise<PendingResponseEntry[]> => {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_PENDING_RESPONSES, "readonly");
    const store = tx.objectStore(STORE_PENDING_RESPONSES);
    const index = store.index("surveyId");
    const request = index.getAll(surveyId);

    request.onsuccess = () => {
      const results = (request.result as PendingResponseEntry[]).sort((a, b) => a.createdAt - b.createdAt);
      resolve(results);
    };
    request.onerror = () => reject(request.error ?? new Error("IndexedDB request failed"));
  });
};

export const getPendingResponses = async (surveyId: string): Promise<PendingResponseEntry[]> => {
  try {
    return await getPendingResponsesStrict(surveyId);
  } catch (e) {
    console.warn("Formbricks: Failed to read pending responses from IndexedDB", e);
    return [];
  }
};

export interface NextReplayPage {
  id: number;
  responseId: string;
  /** The response id came from a replay whose owner was unproven; the next page inherits that. */
  ownerUnproven?: boolean;
}

// Commit both changes together so a retry can never see the first page removed without its
// response id on the next page. Read the row again to avoid restoring one another tab removed.
export const removePendingResponseStrict = async (id: number, nextPage?: NextReplayPage): Promise<void> => {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_PENDING_RESPONSES, "readwrite");
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error ?? new Error("IndexedDB transaction aborted"));

    const store = tx.objectStore(STORE_PENDING_RESPONSES);
    store.delete(id);
    if (!nextPage) return;

    const request = store.get(nextPage.id);
    request.onsuccess = () => {
      const pending = request.result as PendingResponseEntry | undefined;
      if (!pending || pending.surveyStateSnapshot.responseId) return;
      pending.surveyStateSnapshot.responseId = nextPage.responseId;
      if (nextPage.ownerUnproven) pending.surveyStateSnapshot.ownerUnproven = true;
      store.put(pending);
    };
  });
};

export const removePendingResponse = async (id: number): Promise<void> => {
  try {
    return await removePendingResponseStrict(id);
  } catch (e) {
    console.warn("Formbricks: Failed to remove pending response from IndexedDB", e);
  }
};

export const countPendingResponsesStrict = async (surveyId: string): Promise<number> => {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_PENDING_RESPONSES, "readonly");
    const index = tx.objectStore(STORE_PENDING_RESPONSES).index("surveyId");
    const request = index.count(IDBKeyRange.only(surveyId));

    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error("IndexedDB request failed"));
  });
};

export const countPendingResponses = async (surveyId: string): Promise<number> => {
  try {
    return await countPendingResponsesStrict(surveyId);
  } catch (e) {
    console.warn("Formbricks: Failed to count pending responses from IndexedDB", e);
    return 0;
  }
};

export const clearPendingResponses = async (surveyId: string): Promise<void> => {
  try {
    const db = await openDb();
    const tx = db.transaction(STORE_PENDING_RESPONSES, "readwrite");
    const store = tx.objectStore(STORE_PENDING_RESPONSES);
    const index = store.index("surveyId");
    const cursorRequest = index.openCursor(IDBKeyRange.only(surveyId));

    return new Promise((resolve, reject) => {
      cursorRequest.onsuccess = () => {
        const cursor = cursorRequest.result;
        if (cursor) {
          cursor.delete();
          cursor.continue();
        }
      };
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error ?? new Error("IndexedDB transaction failed"));
    });
  } catch (e) {
    console.warn("Formbricks: Failed to clear pending responses from IndexedDB", e);
  }
};

export const saveSurveyProgress = async (progress: SurveyProgressEntry): Promise<void> => {
  try {
    const db = await openDb();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_SURVEY_PROGRESS, "readwrite");
      const store = tx.objectStore(STORE_SURVEY_PROGRESS);
      const request = store.put(progress);

      request.onsuccess = () => resolve();
      request.onerror = () => reject(request.error ?? new Error("IndexedDB request failed"));
    });
  } catch (e) {
    console.warn("Formbricks: Failed to save survey progress to IndexedDB", e);
  }
};

export const getSurveyProgress = async (surveyId: string): Promise<SurveyProgressEntry | undefined> => {
  try {
    const db = await openDb();
    return await new Promise<SurveyProgressEntry | undefined>((resolve, reject) => {
      const tx = db.transaction(STORE_SURVEY_PROGRESS, "readonly");
      const store = tx.objectStore(STORE_SURVEY_PROGRESS);
      const request = store.get(surveyId);

      request.onsuccess = () => resolve(request.result as SurveyProgressEntry | undefined);
      request.onerror = () => reject(request.error ?? new Error("IndexedDB request failed"));
    });
  } catch (e) {
    console.warn("Formbricks: Failed to read survey progress from IndexedDB", e);
    return undefined;
  }
};

/**
 * The run a progress patch belongs to (ENG-6864): the display it holds and, when given, the response
 * ID it holds. Without a response ID, the patch's own response ID is expected.
 */
export interface ProgressOwner {
  displayId: string | null;
  responseId?: string | null;
}

/**
 * Progress is kept per survey, so two runs in one browser share it. With `owner` (the run that made
 * the patch, ENG-6864), the patch lands only on that run's progress, never replaces a response ID it
 * already has, and marks a new response ID unproven when no display tells the runs apart.
 */
const patchFor = (
  existing: SerializedSurveyState,
  snapshotPatch: Partial<SerializedSurveyState>,
  owner?: ProgressOwner
): Partial<SerializedSurveyState> | null => {
  if (!owner) return snapshotPatch;
  if (existing.displayId !== owner.displayId) return null;
  const expectedResponseId = owner.responseId === undefined ? snapshotPatch.responseId : owner.responseId;
  if (existing.responseId && existing.responseId !== expectedResponseId) return null;
  // A run with no display yet cannot tell its progress from another run's: a response ID or a
  // display it adds proves nothing, and the marker stays for every later patch.
  const unproven =
    owner.displayId === null && (Boolean(snapshotPatch.responseId) || Boolean(snapshotPatch.displayId));
  return unproven ? { ...snapshotPatch, ownerUnproven: true } : snapshotPatch;
};

/**
 * Updates the saved progress of `respondent`. Progress saved for someone else stays as it is, and with
 * `owner` so does progress of another run of this respondent (ENG-6864).
 */
export const patchSurveyProgressSnapshot = async (
  surveyId: string,
  respondent: TRespondent,
  snapshotPatch: Partial<SerializedSurveyState>,
  owner?: ProgressOwner
): Promise<void> => {
  try {
    const db = await openDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_SURVEY_PROGRESS, "readwrite");
      const store = tx.objectStore(STORE_SURVEY_PROGRESS);
      const getRequest = store.get(surveyId);

      getRequest.onsuccess = () => {
        const existing = getRequest.result as SurveyProgressEntry | undefined;
        const patch =
          existing &&
          isSameRespondent(existing.surveyStateSnapshot, respondent) &&
          patchFor(existing.surveyStateSnapshot, snapshotPatch, owner);
        if (!existing || !patch) {
          resolve();
          return;
        }

        const putRequest = store.put({
          ...existing,
          surveyStateSnapshot: {
            ...existing.surveyStateSnapshot,
            ...patch,
          },
          updatedAt: Date.now(),
        });

        putRequest.onsuccess = () => resolve();
        putRequest.onerror = () => reject(putRequest.error ?? new Error("IndexedDB request failed"));
      };

      getRequest.onerror = () => reject(getRequest.error ?? new Error("IndexedDB request failed"));
    });
  } catch (e) {
    console.warn("Formbricks: Failed to patch survey progress snapshot in IndexedDB", e);
  }
};

export const clearSurveyProgress = async (
  surveyId: string,
  shouldClear: (progress: SurveyProgressEntry) => boolean = () => true
): Promise<void> => {
  try {
    const db = await openDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_SURVEY_PROGRESS, "readwrite");
      const store = tx.objectStore(STORE_SURVEY_PROGRESS);
      // Check the current entry and delete it in one transaction so a newer save cannot slip between.
      const request = store.openCursor(surveyId);
      request.onsuccess = () => {
        const cursor = request.result;
        if (cursor && shouldClear(cursor.value as SurveyProgressEntry)) cursor.delete();
      };
      tx.oncomplete = () => resolve();
      tx.onabort = () => reject(tx.error ?? new Error("IndexedDB transaction aborted"));
    });
  } catch (e) {
    console.warn("Formbricks: Failed to clear survey progress from IndexedDB", e);
  }
};
