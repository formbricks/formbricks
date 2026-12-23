import "fake-indexeddb/auto";
import { beforeEach, describe, expect, test, vi } from "vitest";
import {
  type SurveyProgressEntry,
  addPendingResponse,
  clearPendingResponses,
  clearSurveyProgress,
  countPendingResponses,
  getPendingResponses,
  getSurveyProgress,
  patchSurveyProgressSnapshot,
  removePendingResponse,
  saveSurveyProgress,
} from "./offline-storage";

describe("offline-storage (IndexedDB)", () => {
  beforeEach(async () => {
    // Clear all data between tests by deleting the database
    // This also triggers onversionchange on any open connection, resetting the cached dbInstance
    await new Promise<void>((resolve, reject) => {
      const req = indexedDB.deleteDatabase("formbricks-offline");
      req.onsuccess = () => resolve();
      req.onerror = () => reject(req.error);
    });
  });

  const makeSurveyStateSnapshot = (overrides = {}) => ({
    responseId: null,
    displayId: null,
    surveyId: "survey-1",
    singleUseId: null,
    userId: null,
    contactId: null,
    responseAcc: { finished: false, data: {}, ttc: {}, variables: {} },
    ...overrides,
  });

  const makeResponseUpdate = (data: Record<string, string> = { q1: "answer1" }, finished = false) => ({
    finished,
    data,
    ttc: {},
    variables: {},
  });

  describe("pendingResponses", () => {
    test("addPendingResponse and getPendingResponses round-trip", async () => {
      const id = await addPendingResponse({
        surveyId: "survey-1",
        responseUpdate: makeResponseUpdate(),
        surveyStateSnapshot: makeSurveyStateSnapshot(),
        createdAt: Date.now(),
      });

      expect(id).toBeGreaterThan(0);

      const results = await getPendingResponses("survey-1");
      expect(results).toHaveLength(1);
      expect(results[0].surveyId).toBe("survey-1");
      expect(results[0].responseUpdate.data).toEqual({ q1: "answer1" });
    });

    test("returns entries sorted by createdAt", async () => {
      await addPendingResponse({
        surveyId: "survey-1",
        responseUpdate: makeResponseUpdate({ q1: "second" }),
        surveyStateSnapshot: makeSurveyStateSnapshot(),
        createdAt: 2000,
      });

      await addPendingResponse({
        surveyId: "survey-1",
        responseUpdate: makeResponseUpdate({ q1: "first" }),
        surveyStateSnapshot: makeSurveyStateSnapshot(),
        createdAt: 1000,
      });

      const results = await getPendingResponses("survey-1");
      expect(results).toHaveLength(2);
      expect(results[0].responseUpdate.data.q1).toBe("first");
      expect(results[1].responseUpdate.data.q1).toBe("second");
    });

    test("getPendingResponses only returns entries for the given surveyId", async () => {
      await addPendingResponse({
        surveyId: "survey-1",
        responseUpdate: makeResponseUpdate({ q1: "s1" }),
        surveyStateSnapshot: makeSurveyStateSnapshot(),
        createdAt: Date.now(),
      });

      await addPendingResponse({
        surveyId: "survey-2",
        responseUpdate: makeResponseUpdate({ q1: "s2" }),
        surveyStateSnapshot: makeSurveyStateSnapshot({ surveyId: "survey-2" }),
        createdAt: Date.now(),
      });

      const results = await getPendingResponses("survey-1");
      expect(results).toHaveLength(1);
      expect(results[0].surveyId).toBe("survey-1");
    });

    test("removePendingResponse removes the correct entry", async () => {
      await addPendingResponse({
        surveyId: "survey-1",
        responseUpdate: makeResponseUpdate({ q1: "keep" }),
        surveyStateSnapshot: makeSurveyStateSnapshot(),
        createdAt: 1000,
      });

      const id2 = await addPendingResponse({
        surveyId: "survey-1",
        responseUpdate: makeResponseUpdate({ q1: "remove" }),
        surveyStateSnapshot: makeSurveyStateSnapshot(),
        createdAt: 2000,
      });

      await removePendingResponse(id2);

      const results = await getPendingResponses("survey-1");
      expect(results).toHaveLength(1);
      expect(results[0].responseUpdate.data.q1).toBe("keep");
    });

    test("countPendingResponses returns correct count", async () => {
      expect(await countPendingResponses("survey-1")).toBe(0);

      await addPendingResponse({
        surveyId: "survey-1",
        responseUpdate: makeResponseUpdate(),
        surveyStateSnapshot: makeSurveyStateSnapshot(),
        createdAt: Date.now(),
      });

      await addPendingResponse({
        surveyId: "survey-1",
        responseUpdate: makeResponseUpdate({ q2: "a2" }),
        surveyStateSnapshot: makeSurveyStateSnapshot(),
        createdAt: Date.now(),
      });

      await addPendingResponse({
        surveyId: "survey-other",
        responseUpdate: makeResponseUpdate(),
        surveyStateSnapshot: makeSurveyStateSnapshot({ surveyId: "survey-other" }),
        createdAt: Date.now(),
      });

      expect(await countPendingResponses("survey-1")).toBe(2);
      expect(await countPendingResponses("survey-other")).toBe(1);
      expect(await countPendingResponses("non-existent")).toBe(0);
    });

    test("clearPendingResponses removes all entries for a surveyId", async () => {
      await addPendingResponse({
        surveyId: "survey-1",
        responseUpdate: makeResponseUpdate(),
        surveyStateSnapshot: makeSurveyStateSnapshot(),
        createdAt: Date.now(),
      });

      await addPendingResponse({
        surveyId: "survey-1",
        responseUpdate: makeResponseUpdate({ q2: "answer2" }),
        surveyStateSnapshot: makeSurveyStateSnapshot(),
        createdAt: Date.now(),
      });

      await addPendingResponse({
        surveyId: "survey-other",
        responseUpdate: makeResponseUpdate({ q3: "other" }),
        surveyStateSnapshot: makeSurveyStateSnapshot({ surveyId: "survey-other" }),
        createdAt: Date.now(),
      });

      await clearPendingResponses("survey-1");

      const s1Results = await getPendingResponses("survey-1");
      expect(s1Results).toHaveLength(0);

      const otherResults = await getPendingResponses("survey-other");
      expect(otherResults).toHaveLength(1);
    });
  });

  describe("surveyProgress", () => {
    const makeProgress = (overrides = {}): Omit<SurveyProgressEntry, "surveyId"> => ({
      blockId: "block-1",
      responseData: { q1: "answer" },
      ttc: { q1: 1500 },
      currentVariables: { var1: "val1" },
      history: ["start"],
      selectedLanguage: "en",
      surveyStateSnapshot: makeSurveyStateSnapshot(),
      updatedAt: Date.now(),
      ...overrides,
    });

    test("saveSurveyProgress and getSurveyProgress round-trip", async () => {
      await saveSurveyProgress({ surveyId: "survey-1", ...makeProgress() });

      const result = await getSurveyProgress("survey-1");
      expect(result).toBeDefined();
      expect(result?.blockId).toBe("block-1");
      expect(result?.responseData).toEqual({ q1: "answer" });
      expect(result?.history).toEqual(["start"]);
    });

    test("round-trips the frozen browser context so a resumed response keeps its display meta", async () => {
      // The offline counterpart of the freeze AC: a reload rebuilds the in-memory snapshot from the
      // page it lands on, so without persisting it the second write to the SAME response would report
      // a different url/referrer/viewport than the first.
      const webSurveyMeta = {
        url: "https://app.test/s/abc?suToken=tok",
        pagePath: "/s/abc",
        pageReferrer: "https://news.test/",
        viewportWidth: 390,
        viewportHeight: 844,
        timezone: "Europe/Berlin",
      };

      await saveSurveyProgress({ surveyId: "survey-1", ...makeProgress({ webSurveyMeta }) });

      const result = await getSurveyProgress("survey-1");
      expect(result?.webSurveyMeta).toEqual(webSurveyMeta);
    });

    test("an entry written before the context was persisted still restores", async () => {
      // Back-compat for entries already in a respondent's IndexedDB: the field is optional, and its
      // absence means "measure afresh", which is what those sessions did before.
      await saveSurveyProgress({ surveyId: "survey-1", ...makeProgress() });

      const result = await getSurveyProgress("survey-1");
      expect(result).toBeDefined();
      expect(result?.webSurveyMeta).toBeUndefined();
    });

    test("saveSurveyProgress overwrites previous entry for same surveyId", async () => {
      await saveSurveyProgress({ surveyId: "survey-1", ...makeProgress({ blockId: "block-1" }) });
      await saveSurveyProgress({ surveyId: "survey-1", ...makeProgress({ blockId: "block-2" }) });

      const result = await getSurveyProgress("survey-1");
      expect(result?.blockId).toBe("block-2");
    });

    test("patchSurveyProgressSnapshot updates only the saved snapshot anchors", async () => {
      await saveSurveyProgress({
        surveyId: "survey-1",
        ...makeProgress({
          surveyStateSnapshot: makeSurveyStateSnapshot({
            responseId: null,
            displayId: "display-1",
            responseAcc: { finished: false, data: { q1: "answer" }, ttc: { q1: 1500 }, variables: {} },
          }),
        }),
      });

      await patchSurveyProgressSnapshot("survey-1", makeSurveyStateSnapshot(), { responseId: "response-1" });

      const result = await getSurveyProgress("survey-1");
      expect(result?.blockId).toBe("block-1");
      expect(result?.responseData).toEqual({ q1: "answer" });
      expect(result?.surveyStateSnapshot.responseId).toBe("response-1");
      expect(result?.surveyStateSnapshot.displayId).toBe("display-1");
    });

    describe("patchSurveyProgressSnapshot with the creating run's display (ENG-6864)", () => {
      const saveRun = async (displayId: string | null, responseId: string | null = null) =>
        saveSurveyProgress({
          surveyId: "survey-1",
          ...makeProgress({ surveyStateSnapshot: makeSurveyStateSnapshot({ responseId, displayId }) }),
        });

      test("records the ID when the saved progress is that run's", async () => {
        await saveRun("display-1");

        await patchSurveyProgressSnapshot(
          "survey-1",
          makeSurveyStateSnapshot(),
          { responseId: "response-1" },
          { displayId: "display-1" }
        );

        const snapshot = (await getSurveyProgress("survey-1"))?.surveyStateSnapshot;
        expect(snapshot?.responseId).toBe("response-1");
        expect(snapshot?.ownerUnproven).toBeUndefined();
      });

      test("leaves another run's saved progress alone", async () => {
        await saveRun("display-2");

        await patchSurveyProgressSnapshot(
          "survey-1",
          makeSurveyStateSnapshot(),
          { responseId: "response-1" },
          { displayId: "display-1" }
        );

        expect((await getSurveyProgress("survey-1"))?.surveyStateSnapshot.responseId).toBeNull();
      });

      test("never replaces a response ID the saved progress already has", async () => {
        await saveRun("display-1", "response-2");

        await patchSurveyProgressSnapshot(
          "survey-1",
          makeSurveyStateSnapshot(),
          { responseId: "response-1" },
          { displayId: "display-1" }
        );

        expect((await getSurveyProgress("survey-1"))?.surveyStateSnapshot.responseId).toBe("response-2");
      });

      test("marks the ID unproven when neither run has a display to tell them apart", async () => {
        await saveRun(null);

        await patchSurveyProgressSnapshot(
          "survey-1",
          makeSurveyStateSnapshot(),
          { responseId: "response-1" },
          { displayId: null }
        );

        const snapshot = (await getSurveyProgress("survey-1"))?.surveyStateSnapshot;
        expect(snapshot?.responseId).toBe("response-1");
        expect(snapshot?.ownerUnproven).toBe(true);
      });

      test("a new display claims only progress that has none and holds the run's own response ID, marking it unproven", async () => {
        await saveRun(null, "response-1");

        await patchSurveyProgressSnapshot(
          "survey-1",
          makeSurveyStateSnapshot(),
          { displayId: "display-1" },
          { displayId: null, responseId: "response-1" }
        );

        const snapshot = (await getSurveyProgress("survey-1"))?.surveyStateSnapshot;
        expect(snapshot?.displayId).toBe("display-1");
        // Nothing proves the progress was this run's before the display: another run's answers may be on it.
        expect(snapshot?.ownerUnproven).toBe(true);
      });

      test("a response ID saved after a display claim stays unproven", async () => {
        await saveRun(null);

        await patchSurveyProgressSnapshot(
          "survey-1",
          makeSurveyStateSnapshot(),
          { displayId: "display-1" },
          { displayId: null, responseId: null }
        );
        await patchSurveyProgressSnapshot(
          "survey-1",
          makeSurveyStateSnapshot(),
          { responseId: "response-1" },
          { displayId: "display-1" }
        );

        const snapshot = (await getSurveyProgress("survey-1"))?.surveyStateSnapshot;
        expect(snapshot?.responseId).toBe("response-1");
        expect(snapshot?.ownerUnproven).toBe(true);
      });

      test("a new display never lands on progress that holds another run's response ID", async () => {
        await saveRun(null, "response-2");

        await patchSurveyProgressSnapshot(
          "survey-1",
          makeSurveyStateSnapshot(),
          { displayId: "display-1" },
          { displayId: null, responseId: null }
        );

        expect((await getSurveyProgress("survey-1"))?.surveyStateSnapshot.displayId).toBeNull();
      });

      test("a new display never replaces another run's display", async () => {
        await saveRun("display-2");

        await patchSurveyProgressSnapshot(
          "survey-1",
          makeSurveyStateSnapshot(),
          { displayId: "display-1" },
          { displayId: null, responseId: null }
        );

        expect((await getSurveyProgress("survey-1"))?.surveyStateSnapshot.displayId).toBe("display-2");
      });
    });

    test.each([
      { saved: "another single-use link", progress: { surveyStateSnapshot: { singleUseId: "first" } } },
      { saved: "an older bundle without a snapshot", progress: { surveyStateSnapshot: undefined } },
    ])("patchSurveyProgressSnapshot leaves the progress of $saved alone", async ({ progress }) => {
      const entry = { surveyId: "survey-1", ...makeProgress(progress) };
      await saveSurveyProgress(entry);

      await patchSurveyProgressSnapshot("survey-1", makeSurveyStateSnapshot({ singleUseId: "second" }), {
        responseId: "response-1",
      });

      expect(await getSurveyProgress("survey-1")).toEqual(entry);
    });

    test("patchSurveyProgressSnapshot is a no-op when survey progress does not exist", async () => {
      await expect(
        patchSurveyProgressSnapshot("missing-survey", makeSurveyStateSnapshot(), { responseId: "response-1" })
      ).resolves.toBe(undefined);
      expect(await getSurveyProgress("missing-survey")).toBeUndefined();
    });

    test("getSurveyProgress returns undefined for non-existent surveyId", async () => {
      const result = await getSurveyProgress("non-existent");
      expect(result).toBeUndefined();
    });

    test("conditional cleanup preserves active progress and removes finished progress", async () => {
      const clearFinished = () => clearSurveyProgress("survey-1", (progress) => progress.blockId === "end");
      const active = { surveyId: "survey-1", ...makeProgress() };
      await saveSurveyProgress(active);
      await clearFinished();
      expect(await getSurveyProgress("survey-1")).toEqual(active);

      await saveSurveyProgress({ ...active, blockId: "end" });
      await clearFinished();
      expect(await getSurveyProgress("survey-1")).toBeUndefined();
    });

    test("clearSurveyProgress removes the entry", async () => {
      await saveSurveyProgress({ surveyId: "survey-1", ...makeProgress() });
      await clearSurveyProgress("survey-1");

      const result = await getSurveyProgress("survey-1");
      expect(result).toBeUndefined();
    });
  });
});

describe("offline-storage graceful degradation", () => {
  beforeEach(async () => {
    // Reset the cached dbInstance by deleting the database
    // (triggers onversionchange → close → dbInstance = null)
    await new Promise<void>((resolve, reject) => {
      const req = indexedDB.deleteDatabase("formbricks-offline");
      req.onsuccess = () => resolve();
      req.onerror = () => reject(req.error);
    });
  });

  test("addPendingResponse returns -1 when IndexedDB is unavailable", async () => {
    const originalIndexedDB = globalThis.indexedDB;
    // @ts-expect-error -- intentionally removing indexedDB for test
    delete globalThis.indexedDB;

    const consoleSpy = vi.spyOn(console, "warn").mockImplementation(() => {});

    const id = await addPendingResponse({
      surveyId: "survey-1",
      responseUpdate: { finished: false, data: {}, ttc: {}, variables: {} },
      surveyStateSnapshot: {
        responseId: null,
        displayId: null,
        surveyId: "survey-1",
        singleUseId: null,
        userId: null,
        contactId: null,
        responseAcc: { finished: false, data: {}, ttc: {}, variables: {} },
      },
      createdAt: Date.now(),
    });

    expect(id).toBe(-1);

    consoleSpy.mockRestore();
    globalThis.indexedDB = originalIndexedDB;
  });

  test("getPendingResponses returns empty array when IndexedDB is unavailable", async () => {
    const originalIndexedDB = globalThis.indexedDB;
    // @ts-expect-error -- intentionally removing indexedDB for test
    delete globalThis.indexedDB;

    const consoleSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const results = await getPendingResponses("survey-1");
    expect(results).toEqual([]);

    consoleSpy.mockRestore();
    globalThis.indexedDB = originalIndexedDB;
  });

  test("countPendingResponses returns 0 when IndexedDB is unavailable", async () => {
    const originalIndexedDB = globalThis.indexedDB;
    // @ts-expect-error -- intentionally removing indexedDB for test
    delete globalThis.indexedDB;

    const consoleSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const count = await countPendingResponses("survey-1");
    expect(count).toBe(0);

    consoleSpy.mockRestore();
    globalThis.indexedDB = originalIndexedDB;
  });

  test("getSurveyProgress returns undefined when IndexedDB is unavailable", async () => {
    const originalIndexedDB = globalThis.indexedDB;
    // @ts-expect-error -- intentionally removing indexedDB for test
    delete globalThis.indexedDB;

    const consoleSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const result = await getSurveyProgress("survey-1");
    expect(result).toBeUndefined();

    consoleSpy.mockRestore();
    globalThis.indexedDB = originalIndexedDB;
  });
});
