import { beforeEach, describe, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import { TFollowUpEmailToUser } from "@/modules/survey/editor/types/survey-follow-up";
import { getFollowUpTeamMemberDetails, getTeamMemberDetails } from "./team";

vi.mock("@formbricks/database", () => ({
  prisma: {
    teamUser: {
      findMany: vi.fn(),
    },
    user: {
      findMany: vi.fn(),
    },
  },
}));

// The query selects only email and name; the mock's signature models the whole user row, which a
// partial mock cannot narrow, so the fixture goes in as `never` like the repo's other select mocks.
const mockUsers = (users: TFollowUpEmailToUser[]) =>
  vi.mocked(prisma.user.findMany).mockResolvedValue(users as never);

describe("getTeamMemberDetails", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  test("returns an empty array without querying when there are no teams", async () => {
    const result = await getTeamMemberDetails([]);
    expect(result).toEqual([]);
    expect(prisma.teamUser.findMany).not.toHaveBeenCalled();
    expect(prisma.user.findMany).not.toHaveBeenCalled();
  });

  test("loads the members of every team in one query, however many teams there are", async () => {
    const teamIds = Array.from({ length: 20 }, (_, i) => `team${i}`);
    mockUsers([
      { email: "user1@example.com", name: "User One" },
      { email: "user2@example.com", name: "User Two" },
    ]);

    const result = await getTeamMemberDetails(teamIds);

    expect(prisma.user.findMany).toHaveBeenCalledTimes(1);
    expect(prisma.user.findMany).toHaveBeenCalledWith({
      where: { teamUsers: { some: { teamId: { in: teamIds } } } },
      select: { email: true, name: true },
    });
    expect(prisma.teamUser.findMany).not.toHaveBeenCalled();
    expect(result).toEqual([
      { email: "user1@example.com", name: "User One" },
      { email: "user2@example.com", name: "User Two" },
    ]);
  });

  test("returns each email once", async () => {
    mockUsers([
      { email: "user1@example.com", name: "User One" },
      { email: "user1@example.com", name: "User One" },
      { email: "user2@example.com", name: "User Two" },
    ]);

    const result = await getTeamMemberDetails(["team1", "team2"]);

    expect(result).toEqual([
      { email: "user1@example.com", name: "User One" },
      { email: "user2@example.com", name: "User Two" },
    ]);
  });

  test("returns an empty array when the teams have no members", async () => {
    mockUsers([]);
    expect(await getTeamMemberDetails(["teamWithNoUsers"])).toEqual([]);
  });

  test("keeps users without a name", async () => {
    // A user without a name, which the follow-up type does not allow but the database can hold
    vi.mocked(prisma.user.findMany).mockResolvedValue([{ email: "user1@example.com", name: null }] as never);

    const result = await getTeamMemberDetails(["team1"]);
    expect(result).toEqual([{ email: "user1@example.com", name: null }]);
  });
});

describe("getFollowUpTeamMemberDetails", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  test("skips the query when the Follow-ups tab is hidden", async () => {
    const result = await getFollowUpTeamMemberDetails({
      teamIds: ["team1"],
      followUpCount: 0,
      isSurveyFollowUpsAllowed: true,
      isWorkflowsAllowed: true,
      followUpsAccess: "on",
    });

    expect(result).toEqual([]);
    expect(prisma.user.findMany).not.toHaveBeenCalled();
    expect(prisma.teamUser.findMany).not.toHaveBeenCalled();
  });

  test("loads the members when the survey still has follow-ups", async () => {
    mockUsers([{ email: "user1@example.com", name: "User One" }]);

    const result = await getFollowUpTeamMemberDetails({
      teamIds: ["team1"],
      followUpCount: 1,
      isSurveyFollowUpsAllowed: false,
      isWorkflowsAllowed: true,
      followUpsAccess: "on",
    });

    expect(result).toEqual([{ email: "user1@example.com", name: "User One" }]);
    expect(prisma.user.findMany).toHaveBeenCalledTimes(1);
  });

  test("loads the members when follow-ups are allowed and Workflows are not", async () => {
    mockUsers([{ email: "user1@example.com", name: "User One" }]);

    const result = await getFollowUpTeamMemberDetails({
      teamIds: ["team1"],
      followUpCount: 0,
      isSurveyFollowUpsAllowed: true,
      isWorkflowsAllowed: false,
      followUpsAccess: "on",
    });

    expect(result).toEqual([{ email: "user1@example.com", name: "User One" }]);
  });
});
