import { surveyId } from "@/modules/survey/lib/__mocks__/surveys-setup";
import { beforeEach, vi } from "vitest";
import { prisma } from "@formbricks/database";
import { TSurveyElementTypeEnum } from "@formbricks/types/surveys/elements";
import { TSurvey } from "@formbricks/types/surveys/types";
import { getSurvey } from "@/lib/survey/service";
import { drainDeletionCleanups } from "@/modules/deletion-cleanup/lib/drain";
import { enqueueSurveyDeletionCleanups } from "@/modules/deletion-cleanup/lib/enqueue";
import { findLinkedCreatives, unlinkSurveyCreatives } from "@/modules/ee/creatives/lib/linked-creatives";
import { requestEmailAuditErasureRequired } from "@/modules/email/lib/email-audit-maintenance";
import {
  deleteSurveyInvitesInBatches,
  deleteSurveyRowsInBatches,
  markSurveyDeleting,
  markSurveyPurging,
} from "@/modules/survey/archive/lib/purge-survey-data";

const workspaceId = "clq5n7p1q0000m7z0h5p6g3r3";
const segmentId = "clq5n7p1q0000m7z0h5p6g3r4";
const actionClassId1 = "clq5n7p1q0000m7z0h5p6g3r5";
const actionClassId2 = "clq5n7p1q0000m7z0h5p6g3r6";

const mockDeletedSurveyAppPrivateSegment = {
  id: surveyId,
  workspaceId,
  type: "app",
  segment: { id: segmentId, isPrivate: true },
  triggers: [{ actionClass: { id: actionClassId1 } }, { actionClass: { id: actionClassId2 } }],
};

const mockDeletedSurveyLink = {
  id: surveyId,
  workspaceId,
  type: "link",
  segment: null,
  triggers: [],
};

const fileUploadElementId = "clq5n7p1q0000m7z0h5p6g3r7";
const organizationId = "clq5n7p1q0000m7z0h5p6g3ra";
const cutoff = new Date("2026-07-01T00:00:00.000Z");

// getSurvey is typed TSurvey, but the scan reads only these fields, so the fixtures stop there.
const surveyWithFileUpload = {
  workspaceId,
  questions: [],
  blocks: [
    {
      id: "clq5n7p1q0000m7z0h5p6g3r8",
      name: "Block 1",
      elements: [
        {
          id: fileUploadElementId,
          type: TSurveyElementTypeEnum.FileUpload,
          headline: { default: "Upload a file" },
          required: false,
          allowMultipleFiles: true,
        },
      ],
    },
  ],
} as unknown as TSurvey;

// A current upload, keyed under this survey's folder, and a pre-#8044 upload with a flat key.
const fileUrl = (name: string) =>
  `/storage/${workspaceId}/private/surveys/${surveyId}/elements/${fileUploadElementId}/${name}`;
const flatFileUrl = (name: string) => `/storage/${workspaceId}/private/${name}`;
const otherSurveyFileUrl = (name: string) =>
  `/storage/${workspaceId}/private/surveys/clq5n7p1q0000m7z0h5p6g3r9/elements/${fileUploadElementId}/${name}`;

/** The responses that landed after the batches, which the transaction deletes, returning their `data`. */
const lateResponses = [
  {
    data: { [fileUploadElementId]: [fileUrl("a.png"), flatFileUrl("b.pdf"), otherSurveyFileUrl("c.png")] },
  },
  { data: { other: "not a file" } },
];
const isResponseDelete = (strings: TemplateStringsArray) =>
  strings.join("?").includes(`DELETE FROM "Response"`);

/**
 * A transaction whose lock finds the survey (or not), whose purge re-check finds the mark (`marked`),
 * and whose response delete returns `lateResponses`.
 */
const mockTransaction = ({
  deleted = mockDeletedSurveyLink,
  locked = true,
  marked = true,
}: { deleted?: object; locked?: boolean; marked?: boolean } = {}) => {
  const tx = {
    $queryRaw: vi.fn((strings: TemplateStringsArray) => {
      const lockedRows = locked ? [{ workspaceId, organizationId }] : [];
      return Promise.resolve(isResponseDelete(strings) ? lateResponses : lockedRows);
    }),
    survey: {
      findFirst: vi.fn().mockResolvedValue(marked ? { id: surveyId } : null),
      delete: vi.fn().mockResolvedValue(deleted),
    },
    response: { findFirst: vi.fn().mockResolvedValue(null) },
    segment: { delete: vi.fn() },
    $executeRaw: vi.fn().mockResolvedValue(1),
  };
  vi.mocked(prisma.$transaction).mockImplementation(async (callback) => callback(tx as never));
  return tx;
};

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(requestEmailAuditErasureRequired).mockResolvedValue(undefined);
  vi.mocked(getSurvey).mockResolvedValue(surveyWithFileUpload);
  vi.mocked(enqueueSurveyDeletionCleanups).mockResolvedValue({ drainNowIds: ["cleanup-1"] });
  vi.mocked(drainDeletionCleanups).mockResolvedValue({ done: 1, again: 0, failed: 0 });
  vi.mocked(findLinkedCreatives).mockResolvedValue([]);
  vi.mocked(unlinkSurveyCreatives).mockResolvedValue([]);
  vi.mocked(markSurveyPurging).mockResolvedValue(undefined);
  vi.mocked(markSurveyDeleting).mockResolvedValue(undefined);
  vi.mocked(deleteSurveyRowsInBatches).mockResolvedValue({ responses: 0, displays: 0 });
  vi.mocked(deleteSurveyInvitesInBatches).mockResolvedValue(0);
});

export {
  workspaceId,
  segmentId,
  mockDeletedSurveyAppPrivateSegment,
  mockDeletedSurveyLink,
  organizationId,
  cutoff,
  surveyWithFileUpload,
  flatFileUrl,
  lateResponses,
  isResponseDelete,
  mockTransaction,
};
