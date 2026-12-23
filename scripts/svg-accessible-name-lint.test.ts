import { fileURLToPath } from "node:url";
import { beforeAll, describe, expect, test } from "vitest";
import { type FixtureDiagnostic, lintFixtures } from "@formbricks/config-oxlint/testing";

/*
 * `formbricks/svg-accessible-name` (packages/config-oxlint/plugins/formbricks.mjs): an inline `<svg>` is
 * either named for assistive technology or hidden from it. jsx-a11y has no rule for `<svg>`, so a bare
 * one passed lint and surfaced only in SonarCloud (S1077). It runs in every tier that loads jsx-a11y.
 */

const dirOf = (path: string) => fileURLToPath(new URL(path, import.meta.url));
const RULE = "formbricks/svg-accessible-name";

const tiers = {
  next: dirOf("../apps/web/"),
  react: dirOf("../packages/survey-ui/"),
  "react-hooks": dirOf("../packages/surveys/"),
};

const component = (jsx: string) => `export const Example = () => ${jsx};\n`;
const withProps = (jsx: string) =>
  `export const Example = (props: Readonly<Record<string, string>>) => ${jsx};\n`;

const flagged: Record<string, string> = {
  "src/bare.tsx": component('<svg viewBox="0 0 24 24"><path d="M0 0h24v24H0z" /></svg>'),
  "src/self-closing.tsx": component('<svg viewBox="0 0 24 24" />'),
  "src/not-hidden.tsx": component('<svg aria-hidden="false"><path d="M0 0h24v24H0z" /></svg>'),
  "src/not-hidden-expression.tsx": component('<svg aria-hidden={false}><path d="M0 0h24v24H0z" /></svg>'),
  "src/empty-label.tsx": component('<svg aria-label=""><path d="M0 0h24v24H0z" /></svg>'),
  "src/blank-label.tsx": component('<svg aria-label=" "><path d="M0 0h24v24H0z" /></svg>'),
  "src/valueless-label.tsx": component('<svg aria-label><path d="M0 0h24v24H0z" /></svg>'),
  "src/null-hidden.tsx": component("<svg aria-hidden={null} />"),
  "src/null-label.tsx": component("<svg aria-label={null} />"),
  "src/null-labelledby.tsx": component("<svg aria-labelledby={null} />"),
  "src/undefined-label.tsx": component("<svg aria-label={undefined} />"),
  "src/empty-hidden.tsx": component('<svg aria-hidden="" />'),
  "src/empty-title.tsx": component('<svg><title></title><path d="M0 0h24v24H0z" /></svg>'),
  "src/blank-title.tsx": component("<svg><title> </title></svg>"),
  "src/comment-title.tsx": component("<svg><title>{/* logo */}</title></svg>"),
  "src/empty-expression-title.tsx": component('<svg><title>{""}</title></svg>'),
  "src/blank-template-title.tsx": component("<svg><title>{` `}</title></svg>"),
  "src/null-title.tsx": component("<svg><title>{null}</title></svg>"),
  "src/boolean-title.tsx": component("<svg><title>{false}</title></svg>"),
  // A `<title>` names the `<svg>` only as its own child.
  "src/nested-title.tsx": component("<svg><g><title>Logo</title></g></svg>"),
};

const allowed: Record<string, string> = {
  "src/hidden.tsx": component('<svg aria-hidden="true"><path d="M0 0h24v24H0z" /></svg>'),
  "src/hidden-shorthand.tsx": component('<svg aria-hidden><path d="M0 0h24v24H0z" /></svg>'),
  "src/hidden-expression.tsx": component('<svg aria-hidden={true}><path d="M0 0h24v24H0z" /></svg>'),
  "src/label.tsx": component('<svg role="img" aria-label="Formbricks"><path d="M0 0h24v24H0z" /></svg>'),
  "src/labelled-by.tsx": component('<svg aria-labelledby="logo-title"><path d="M0 0h24v24H0z" /></svg>'),
  "src/title.tsx": component('<svg><title>Formbricks</title><path d="M0 0h24v24H0z" /></svg>'),
  "src/computed-title.tsx": withProps("<svg><title>{/* logo */} {props.name}</title></svg>"),
  "src/computed-label.tsx": withProps("<svg aria-label={props.name} />"),
  "src/computed-hidden.tsx": withProps("<svg aria-hidden={props.hidden} />"),
  "src/number-title.tsx": component("<svg><title>{0}</title></svg>"),
  "src/fallback-title.tsx": component("<svg aria-label={null}><title>Logo</title></svg>"),
  // The caller decides through the props it passes.
  "src/spread.tsx": withProps('<svg {...props}><path d="M0 0h24v24H0z" /></svg>'),
  "src/not-svg.tsx": component("<div><span>Text</span></div>"),
  "src/example.test.tsx": component('<svg viewBox="0 0 24 24" />'),
};

describe.each(Object.entries(tiers))(`${RULE} in the %s tier`, (_tier, workspaceDir) => {
  let results: Record<string, FixtureDiagnostic[]>;
  const hits = (file: string) => results[file].filter((diagnostic) => diagnostic.ruleId === RULE);

  beforeAll(() => {
    results = lintFixtures(workspaceDir, { ...flagged, ...allowed });
  }, 120_000);

  test.each(Object.keys(flagged))("reports %s", (file) => {
    expect(hits(file)).toEqual([
      expect.objectContaining({ severity: "error", message: expect.stringContaining('aria-hidden="true"') }),
    ]);
  });

  test.each(Object.keys(allowed))("passes %s", (file) => {
    expect(hits(file)).toEqual([]);
  });
});
