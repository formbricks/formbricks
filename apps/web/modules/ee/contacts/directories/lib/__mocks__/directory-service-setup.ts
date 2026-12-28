import { beforeEach, vi } from "vitest";
import { Prisma } from "@formbricks/database/prisma";

vi.mock("server-only", () => ({}));

/**
 * One fake client serves as both `prisma` and the transaction client. It holds a tiny organization in
 * memory and answers the service's queries from it, so the tests read as "given these directories, this
 * happens". `log` records the order of locks and writes. The real queries (the targeted-survey filter,
 * the trigger) are covered by `directory-service.integration.test.ts`.
 */
const db = vi.hoisted(() => ({
  $transaction: vi.fn(),
  $queryRaw: vi.fn(),
  $executeRaw: vi.fn(),
  contactDirectory: { findMany: vi.fn(), findFirst: vi.fn(), create: vi.fn(), update: vi.fn() },
  contactAttributeKey: { createMany: vi.fn(), findMany: vi.fn(), updateMany: vi.fn() },
  workspace: { findMany: vi.fn(), findUnique: vi.fn(), updateMany: vi.fn() },
  contact: { groupBy: vi.fn(), findFirst: vi.fn(), updateMany: vi.fn() },
  segment: { findMany: vi.fn(), updateMany: vi.fn() },
  survey: { findMany: vi.fn(), updateManyAndReturn: vi.fn() },
}));

vi.mock("@formbricks/database", () => ({ prisma: db }));

export const ORG = "clorg000000000000000000000";
const CREATED_AT = new Date("2026-11-01T09:00:00.000Z");
export const UPDATED_AT = new Date("2026-11-02T10:30:00.000Z");
export const OTHER_ORG = "clorg999999999999999999999";

type TWorkspaceRow = { id: string; name: string; organizationId: string; contactDirectoryId: string | null };
type TDirectoryRow = {
  id: string;
  organizationId: string;
  name: string;
  matchingKey: "email" | "userId";
  isArchived: boolean;
  contacts?: number;
};
/**
 * `targeted`: whether the survey matches the targeted-survey filter (the real filter runs in Postgres).
 * The visibility versions default to a settled row; a pair that differs is one the graph does not hold yet.
 */
type TSurveyRow = {
  id: string;
  name: string;
  workspaceId: string;
  targeted: boolean;
  status: string;
  visibilityVersion?: number;
  visibilityProjectedVersion?: number;
};

let workspaces: TWorkspaceRow[];
export let directories: TDirectoryRow[];
export let surveys: TSurveyRow[];
export let log: string[];

export const statement = (args: unknown[]) => {
  const [strings, ...values] = args as [TemplateStringsArray, ...unknown[]];
  const sql = Prisma.sql(strings, ...values);
  return { text: sql.sql.replace(/\s+/g, " "), values: sql.values as string[] };
};

const inIds = (where: unknown): string[] => (where as { in: string[] }).in;

export const setup = ({
  ws,
  dirs,
  srv = [],
}: {
  ws: TWorkspaceRow[];
  dirs: TDirectoryRow[];
  srv?: TSurveyRow[];
}) => {
  workspaces = ws.map((w) => ({ ...w }));
  directories = dirs.map((d) => ({ ...d }));
  surveys = srv.map((s) => ({ ...s }));
  log = [];

  db.$transaction.mockImplementation(((fn: (client: typeof db) => unknown) => fn(db)) as never);

  db.$queryRaw.mockImplementation((...args: unknown[]) => {
    const { text, values } = statement(args);
    if (text.includes('FROM "Survey"')) {
      // The confirm step's capped list: the readable workspaces first (an administrator's predicate adds
      // no value), then the directory's workspaces, and last the per-workspace limit.
      const [readable, ...rest] = values as [string[], ...unknown[]];
      const workspaceIds = rest.slice(0, -1) as string[];
      const limit = Number(rest.at(-1));
      type TRow = {
        id: string | null;
        name: string | null;
        workspaceId: string;
        status: string;
        visible: boolean;
        totalCount: number;
        hiddenCount: number;
      };
      const rows = workspaceIds.flatMap((workspaceId): TRow[] => {
        const ofWorkspace = surveys
          .filter((s) => s.targeted && s.workspaceId === workspaceId)
          .sort((x, y) => x.name.localeCompare(y.name) || x.id.localeCompare(y.id));
        const visible = readable.includes(workspaceId);
        const counts = {
          totalCount: ofWorkspace.length,
          hiddenCount: visible ? 0 : ofWorkspace.length,
        };
        const versions = ({
          visibilityVersion = 1,
          visibilityProjectedVersion = visibilityVersion,
        }: TSurveyRow) => ({ visibilityVersion, visibilityProjectedVersion });
        if (!visible) {
          return ofWorkspace.slice(0, 1).map((row) => ({
            id: null,
            name: null,
            workspaceId,
            status: row.status,
            visible,
            ...versions(row),
            ...counts,
          }));
        }
        return ofWorkspace.slice(0, limit).map((row) => ({
          id: row.id,
          name: row.name,
          workspaceId,
          status: row.status,
          visible,
          ...versions(row),
          ...counts,
        }));
      });
      return Promise.resolve(rows);
    }
    const [organizationId, ...ids] = values;
    if (text.includes('FROM "Workspace"')) {
      log.push(`lock workspaces ${ids.join(",")}`);
      return Promise.resolve(
        workspaces
          .filter((w) => w.organizationId === organizationId && ids.includes(w.id))
          .map(({ id, contactDirectoryId }) => ({ id, contactDirectoryId }))
      );
    }
    if (text.includes('FROM "ContactDirectory"')) {
      log.push(`lock directory ${ids.join(",")}`);
      return Promise.resolve(
        directories
          .filter((d) => d.organizationId === organizationId && ids.includes(d.id))
          .map(({ id, name, isArchived }) => ({ id, name, isArchived, updatedAt: UPDATED_AT }))
      );
    }
    return Promise.reject(new Error(`Unexpected SQL: ${text}`));
  });

  const publicDirectory = ({ id, organizationId, name, matchingKey, isArchived }: TDirectoryRow) => ({
    id,
    organizationId,
    name,
    matchingKey,
    isArchived,
    createdAt: CREATED_AT,
    updatedAt: UPDATED_AT,
  });
  db.contactDirectory.findMany.mockImplementation(({ where }: { where: { organizationId: string } }) =>
    Promise.resolve(directories.filter((d) => d.organizationId === where.organizationId).map(publicDirectory))
  );
  db.contactDirectory.findFirst.mockImplementation(
    ({ where }: { where: { id?: string; organizationId: string; name?: unknown } }) => {
      // The case-insensitive name check: no clash in these tests.
      if (where.name) return Promise.resolve(null);
      const found = directories.find((d) => d.id === where.id && d.organizationId === where.organizationId);
      return Promise.resolve(found ? publicDirectory(found) : null);
    }
  );
  db.contactDirectory.create.mockImplementation(
    ({ data }: { data: Omit<TDirectoryRow, "id" | "isArchived"> }) => {
      log.push("create directory");
      const created = { id: "clnewdir00000000000000000", isArchived: false, ...data };
      directories.push(created);
      return Promise.resolve({ id: created.id });
    }
  );
  db.contactDirectory.update.mockImplementation(
    ({ where, data }: { where: { id: string }; data: { name: string; isArchived: boolean } }) => {
      log.push(`update directory ${where.id} ${JSON.stringify(data)}`);
      Object.assign(directories.find((d) => d.id === where.id)!, data);
      return Promise.resolve({ id: where.id });
    }
  );
  db.contactAttributeKey.createMany.mockResolvedValue({ count: 5 });
  // Rows a previous-release pod wrote for a workspace with no directory: none here (integration test).
  db.contactAttributeKey.findMany.mockResolvedValue([]);
  db.contactAttributeKey.updateMany.mockResolvedValue({ count: 0 });
  db.segment.findMany.mockResolvedValue([]);
  db.segment.updateMany.mockResolvedValue({ count: 0 });
  db.contact.updateMany.mockResolvedValue({ count: 0 });
  db.contact.findFirst.mockResolvedValue(null);
  db.contact.groupBy.mockImplementation(({ where }: { where: { directoryId: unknown } }) =>
    // `directoryId: null` asks for a joining workspace's directoryless contacts: none here (integration test).
    Promise.resolve(
      where.directoryId === null
        ? []
        : directories
            .filter((d) => inIds(where.directoryId).includes(d.id) && (d.contacts ?? 0) > 0)
            .map((d) => ({ directoryId: d.id, _count: { _all: d.contacts } }))
    )
  );

  db.workspace.findMany.mockImplementation(
    ({ where }: { where: { organizationId?: string; contactDirectoryId?: string } }) =>
      Promise.resolve(
        workspaces
          .filter((w) =>
            where.contactDirectoryId === undefined
              ? w.organizationId === where.organizationId
              : w.contactDirectoryId === where.contactDirectoryId
          )
          .map(({ id, name, contactDirectoryId }) => ({ id, name, contactDirectoryId }))
      )
  );
  db.workspace.updateMany.mockImplementation(
    ({
      where,
      data,
    }: {
      where: { id: unknown; contactDirectoryId: string | null };
      data: { contactDirectoryId: string | null };
    }) => {
      const matches = workspaces.filter(
        (w) => inIds(where.id).includes(w.id) && w.contactDirectoryId === where.contactDirectoryId
      );
      log.push(`set ${matches.map((w) => w.id).join(",")} to ${data.contactDirectoryId}`);
      for (const w of matches) w.contactDirectoryId = data.contactDirectoryId;
      return Promise.resolve({ count: matches.length });
    }
  );

  db.survey.findMany.mockImplementation(({ where }: { where: { workspaceId: unknown } }) =>
    Promise.resolve(
      surveys
        .filter((s) => s.targeted && inIds(where.workspaceId).includes(s.workspaceId))
        .map(({ id, name, workspaceId, status }) => ({ id, name, workspaceId, status }))
    )
  );
  db.survey.updateManyAndReturn.mockImplementation(
    ({ where, data }: { where: { workspaceId: unknown }; data: { status: string } }) => {
      const paused = surveys.filter(
        (s) => s.targeted && s.status !== "completed" && inIds(where.workspaceId).includes(s.workspaceId)
      );
      log.push(`pause ${paused.map(({ id }) => id).join(",")}`);
      for (const s of paused) s.status = data.status;
      return Promise.resolve(paused.map(({ id }) => ({ id })));
    }
  );
};

export const ws = (id: string, contactDirectoryId: string | null, organizationId = ORG): TWorkspaceRow => ({
  id,
  name: `Workspace ${id}`,
  organizationId,
  contactDirectoryId,
});

export const dir = (id: string, extra: Partial<TDirectoryRow> = {}): TDirectoryRow => ({
  id,
  organizationId: ORG,
  name: `Directory ${id}`,
  matchingKey: "email",
  isArchived: false,
  ...extra,
});

export const survey = (id: string, workspaceId: string, targeted = true): TSurveyRow => ({
  id,
  name: `Survey ${id}`,
  workspaceId,
  targeted,
  status: "inProgress",
});

export const directoryOf = (workspaceId: string) =>
  workspaces.find((w) => w.id === workspaceId)?.contactDirectoryId;

beforeEach(() => vi.clearAllMocks());

export { db };
