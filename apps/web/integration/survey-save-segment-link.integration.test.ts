import {
  EMAIL_FILTER,
  ids,
  loadSurvey,
  member,
  seed,
  segmentIdOf,
} from "./__mocks__/survey-save-segment-link-integration-setup";
import { beforeEach, describe, expect, test } from "vitest";
import { prisma } from "@formbricks/database";
import { resetDb } from "@/integration/reset-db";
import { updateSurvey, updateSurveyInternal } from "@/lib/survey/service";

describe("a survey save changes only its own survey's targeting (ENG-6957)", () => {
  beforeEach(async () => {
    await resetDb();
    await seed();
  });

  test("another survey's id in segment.surveys does not re-point that survey (editor save)", async () => {
    const w = await loadSurvey(ids.W);

    await updateSurvey(
      { ...w, segment: { ...w.segment!, surveys: [ids.W, ids.R] } },
      { targetingActor: member() }
    );

    expect(await segmentIdOf(ids.R)).toBe(ids.segmentR);
    expect(await segmentIdOf(ids.W)).toBe(ids.segmentW);
  });

  test("another survey's id in segment.surveys does not re-point that survey (draft autosave)", async () => {
    const w = await loadSurvey(ids.W);

    await updateSurveyInternal({ ...w, segment: { ...w.segment!, surveys: [ids.R] } }, true, {
      targetingActor: member(),
    });

    expect(await segmentIdOf(ids.R)).toBe(ids.segmentR);
    expect(await segmentIdOf(ids.W)).toBe(ids.segmentW);
  });

  test("the save still writes the survey's own private segment", async () => {
    const w = await loadSurvey(ids.W);

    await updateSurvey(
      { ...w, segment: { ...w.segment!, filters: EMAIL_FILTER } as never },
      { targetingActor: member() }
    );

    expect(await segmentIdOf(ids.W)).toBe(ids.segmentW);
    const stored = await prisma.segment.findUniqueOrThrow({ where: { id: ids.segmentW } });
    expect(stored.filters).toEqual(EMAIL_FILTER);
  });

  // ENG-7269: R's owner writes R's private segment; nested in W's targeting, that save would change W's.
  test("a save that adds another survey's private segment as a nested filter is refused", async () => {
    const w = await loadSurvey(ids.W);
    const nestsR = [
      {
        id: "clfilter00000000000007269",
        connector: null,
        resource: {
          id: "clresrc000000000000007269",
          root: { type: "segment", segmentId: ids.segmentR },
          qualifier: { operator: "userIsIn" },
          value: ids.segmentR,
        },
      },
    ];

    await expect(
      updateSurvey(
        { ...w, segment: { ...w.segment!, filters: nestsR } as never },
        { targetingActor: member() }
      )
    ).rejects.toThrow("A segment filter can't use a survey's own targeting segment");
    expect((await prisma.segment.findUniqueOrThrow({ where: { id: ids.segmentW } })).filters).toEqual([]);

    // A draft autosave stores its tree unchecked: a malformed node naming a private segment still counts.
    const w2 = await loadSurvey(ids.W);
    await expect(
      updateSurveyInternal(
        {
          ...w2,
          segment: { ...w2.segment!, filters: [{ type: "segment", segmentId: ids.segmentR }] } as never,
        },
        true,
        { targetingActor: member() }
      )
    ).rejects.toThrow("A segment filter can't use a survey's own targeting segment");
    expect((await prisma.segment.findUniqueOrThrow({ where: { id: ids.segmentW } })).filters).toEqual([]);

    // A tree that already holds the reference (written before the rule) keeps saving.
    await prisma.segment.update({ where: { id: ids.segmentW }, data: { filters: nestsR } });
    const stored = await loadSurvey(ids.W);
    await updateSurvey(
      {
        ...stored,
        segment: {
          ...stored.segment!,
          filters: [...nestsR, ...EMAIL_FILTER].map((filter, index) =>
            index === 0 ? filter : { ...filter, connector: "and" }
          ),
        } as never,
      },
      { targetingActor: member() }
    );
    expect((await prisma.segment.findUniqueOrThrow({ where: { id: ids.segmentW } })).filters).toHaveLength(2);

    // R's segment, nested by W's: R's own save may not change it, or W's audience would change with it.
    const r = await loadSurvey(ids.R);
    await expect(
      updateSurvey(
        { ...r, segment: { ...r.segment!, filters: EMAIL_FILTER } as never },
        { targetingActor: member() }
      )
    ).rejects.toThrow("This survey's targeting is used inside another segment");
    expect((await prisma.segment.findUniqueOrThrow({ where: { id: ids.segmentR } })).filters).toEqual([]);
  });

  // The write requires the stored filters to equal the ones the save read: a second edit, read back
  // with non-empty filters, must still land.
  test("a second edit of the survey's own private segment lands", async () => {
    const first = await loadSurvey(ids.W);
    await updateSurvey(
      { ...first, segment: { ...first.segment!, filters: EMAIL_FILTER } as never },
      { targetingActor: member() }
    );
    const secondFilters = [
      { ...EMAIL_FILTER[0], resource: { ...EMAIL_FILTER[0].resource, value: "other@example.com" } },
    ];

    const second = await loadSurvey(ids.W);
    await updateSurvey(
      { ...second, segment: { ...second.segment!, filters: secondFilters } as never },
      { targetingActor: member() }
    );

    const stored = await prisma.segment.findUniqueOrThrow({ where: { id: ids.segmentW } });
    expect(stored.filters).toEqual(secondFilters);
  });

  test("a save that names its own survey still links it to another segment", async () => {
    const w = await loadSurvey(ids.W);
    const shared = await prisma.segment.findUniqueOrThrow({ where: { id: ids.shared } });

    await updateSurvey(
      {
        ...w,
        segment: {
          ...shared,
          description: shared.description ?? "",
          filters: [],
          surveys: [ids.W, ids.R],
        },
      },
      { targetingActor: member() }
    );

    expect(await segmentIdOf(ids.W)).toBe(ids.shared);
    expect(await segmentIdOf(ids.R)).toBe(ids.segmentR);
  });

  test("naming another survey's private segment does not write it", async () => {
    const w = await loadSurvey(ids.W);
    const segmentR = await prisma.segment.findUniqueOrThrow({ where: { id: ids.segmentR } });

    await updateSurvey(
      { ...w, segment: { ...segmentR, description: "", filters: EMAIL_FILTER, surveys: [] } as never },
      { targetingActor: member() }
    );

    expect((await prisma.segment.findUniqueOrThrow({ where: { id: ids.segmentR } })).filters).toEqual([]);
    expect(await segmentIdOf(ids.R)).toBe(ids.segmentR);
    expect(await segmentIdOf(ids.W)).toBe(ids.segmentW);
  });

  test("a survey cannot link itself to another survey's private segment", async () => {
    const w = await loadSurvey(ids.W);
    const segmentR = await prisma.segment.findUniqueOrThrow({ where: { id: ids.segmentR } });

    await expect(
      updateSurvey(
        { ...w, segment: { ...segmentR, description: "", filters: EMAIL_FILTER, surveys: [ids.W] } as never },
        { targetingActor: member() }
      )
    ).rejects.toMatchObject({ name: "InvalidInputError" });

    expect((await prisma.segment.findUniqueOrThrow({ where: { id: ids.segmentR } })).filters).toEqual([]);
    expect(await segmentIdOf(ids.W)).toBe(ids.segmentW);
  });

  test("leaving app targeting deletes the survey's own private segment, not the one the client names", async () => {
    const w = await loadSurvey(ids.W);
    const segmentR = await prisma.segment.findUniqueOrThrow({ where: { id: ids.segmentR } });

    await updateSurvey(
      { ...w, type: "link", segment: { ...segmentR, description: "", surveys: [] } },
      { targetingActor: member() }
    );

    expect(await segmentIdOf(ids.R)).toBe(ids.segmentR);
    expect(await segmentIdOf(ids.W)).toBeNull();
    expect(await prisma.segment.findUnique({ where: { id: ids.segmentW } })).toBeNull();
  });

  test("leaving app targeting keeps a shared segment for the surveys still on it", async () => {
    await prisma.survey.updateMany({
      where: { id: { in: [ids.W, ids.R] } },
      data: { segmentId: ids.shared },
    });
    const w = await loadSurvey(ids.W);

    await updateSurvey({ ...w, type: "link" }, { targetingActor: member() });

    expect(await segmentIdOf(ids.W)).toBeNull();
    expect(await segmentIdOf(ids.R)).toBe(ids.shared);
  });

  test("a save does not write the filters of a shared segment other surveys use", async () => {
    await prisma.survey.updateMany({
      where: { id: { in: [ids.W, ids.R] } },
      data: { segmentId: ids.shared },
    });
    const w = await loadSurvey(ids.W);

    await updateSurvey(
      { ...w, segment: { ...w.segment!, filters: EMAIL_FILTER } as never },
      { targetingActor: member() }
    );

    expect((await prisma.segment.findUniqueOrThrow({ where: { id: ids.shared } })).filters).toEqual([]);
    expect(await segmentIdOf(ids.R)).toBe(ids.shared);
  });
});
