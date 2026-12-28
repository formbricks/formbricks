import type { TFunction } from "i18next";
import { describe, expect, test, vi } from "vitest";
import type { TSurveyQuota } from "@formbricks/types/quota";
import {
  TSurveyElementTypeEnum,
  type TSurveyFormField,
  type TSurveyFormFieldsElement,
} from "@formbricks/types/surveys/elements";
import type { TConditionGroup, TSingleCondition } from "@formbricks/types/surveys/logic";
import type { TSurvey } from "@formbricks/types/surveys/types";
import type { TValidationRule } from "@formbricks/types/surveys/validation-rules";
import { getElementPreset, takesRequiredSwitch } from "@/modules/survey/lib/element-presets";
import { addElementToBlock, duplicateBlock } from "./blocks";
import { getElementCodeIssues, getOptionCodeLists, setElementCode, setOptionCode } from "./element-codes";
import { findFormFieldRemovalBlocker, findTypeChangeBlocker } from "./embedded-field-removal";
import {
  addFormFieldRule,
  getInputTypeChange,
  getRuleTypesToAdd,
  moveFormField,
  moveFormFieldRule,
  setFormFields,
  updateFormField,
} from "./form-fields-editing";
import { createSharedConditionsFactory } from "./shared-conditions-factory";
import {
  getConditionOperatorOptions,
  getConditionValueOptions,
  getFormatLeftOperandValue,
  getMatchValueProps,
} from "./utils";
import { validateElement } from "./validation";

const t = ((key: string) => key) as unknown as TFunction;

const field = (id: string, overrides: Partial<TSurveyFormField> = {}): TSurveyFormField => ({
  id,
  label: { default: id },
  required: false,
  inputType: "text",
  ...overrides,
});

const form = (overrides: Partial<TSurveyFormFieldsElement> = {}): TSurveyFormFieldsElement => ({
  id: "form",
  type: TSurveyElementTypeEnum.FormFields,
  headline: { default: "Your account" },
  required: false,
  code: "q1",
  fields: [
    field("name", { code: "q1_1" }),
    field("email", { code: "q1_2", inputType: "email", required: true }),
    field("seats", { code: "q1_3", inputType: "number" }),
  ],
  ...overrides,
});

const survey = (overrides: Record<string, unknown> = {}): TSurvey =>
  ({
    id: "survey",
    welcomeCard: { enabled: false },
    endings: [],
    languages: [],
    hiddenFields: { enabled: true, fieldIds: [] },
    variables: [],
    embeddedFields: [],
    followUps: [],
    blocks: [{ id: "block", name: "Block 1", elements: [form()] }],
    ...overrides,
  }) as unknown as TSurvey;

const condition = (fieldId?: string, overrides: Partial<TSingleCondition> = {}): TSingleCondition => ({
  id: "condition",
  leftOperand: { type: "element", value: "form", ...(fieldId && { meta: { fieldId } }) },
  operator: "equals",
  ...overrides,
});

const group = (single: TSingleCondition): TConditionGroup => ({
  id: "group",
  connector: "and",
  conditions: [single],
});

const values = (options: { value: string | number }[]) => options.map(({ value }) => value);

describe("editing a form's fields", () => {
  test("a form added to a survey is not required, as none of its fields is", () => {
    const { fields } = getElementPreset(TSurveyElementTypeEnum.FormFields, t) as {
      fields: TSurveyFormField[];
    };
    expect(setFormFields(fields).required).toBe(false);
    expect(takesRequiredSwitch(TSurveyElementTypeEnum.FormFields)).toBe(false);
    expect(takesRequiredSwitch(TSurveyElementTypeEnum.OpenText)).toBe(true);
  });

  test("the question is required exactly while a field is", () => {
    const { fields } = form();
    expect(setFormFields(fields).required).toBe(true);
    expect(setFormFields(updateFormField(fields, "email", { required: false })).required).toBe(false);
  });

  test("a dragged field takes the place of the one it is dropped on", () => {
    const ids = (fields: TSurveyFormField[]) => fields.map(({ id }) => id);
    expect(ids(moveFormField(form().fields, "seats", "name"))).toEqual(["seats", "name", "email"]);
    expect(ids(moveFormField(form().fields, "name", "seats"))).toEqual(["email", "seats", "name"]);
    expect(ids(moveFormField(form().fields, "name", "gone"))).toEqual(["name", "email", "seats"]);
  });

  test("a new input type drops the long answer and the rules it has no use for", () => {
    const rules = [
      { id: "r1", type: "minLength", params: { min: 2 } },
      { id: "r2", type: "minValue", params: { min: 2 } },
    ] as TValidationRule[];
    const text = field("name", { longAnswer: true, validation: { rules, logic: "or" } });
    expect(getInputTypeChange(text, "number")).toEqual({
      inputType: "number",
      longAnswer: false,
      validation: { rules: [rules[1]], logic: "or" },
    });
  });
});

describe("field codes", () => {
  test("default field codes follow the question code; one the author typed stays", () => {
    const element = form({ fields: [field("a", { code: "q1_1" }), field("b", { code: "email" })] });
    const changed = setElementCode(element, "contact");
    expect(changed.code).toBe("contact");
    expect(changed.fields?.map(({ code }) => code)).toEqual(["contact_1", "email"]);
  });

  test("a field code is set on its field and a duplicate is marked", () => {
    const element = form();
    expect(getOptionCodeLists(element).map(({ key }) => key)).toEqual(["fields"]);
    const changed = { ...element, ...setOptionCode(element, "fields", "name", "q1_2") };
    const issues = getElementCodeIssues(
      survey({ blocks: [{ id: "block", name: "Block 1", elements: [changed] }] })
    );
    expect(issues.get("form")?.options.get("fields:email")?.kind).toBe("duplicate_field_code");
  });

  test("a copied form gets codes of its own", () => {
    const added = addElementToBlock(survey(), "block", { ...form({ code: undefined }), id: "other" });
    const duplicated = duplicateBlock(survey(), "block");
    expect(added.ok).toBe(true);
    if (!duplicated.ok) throw new Error("not duplicated");
    const copy = duplicated.data.blocks[1].elements[0] as TSurveyFormFieldsElement;
    expect(copy.code).toBe("q2");
    expect(copy.fields.map(({ code }) => code)).toEqual(["q2_1", "q2_2", "q2_3"]);
  });
});

describe("deleting a field", () => {
  const blockerOf = (testSurvey: TSurvey, quotas: TSurveyQuota[] = []) =>
    findFormFieldRemovalBlocker(testSurvey, quotas, "form", "email");

  test("a field nothing points at goes", () => {
    expect(blockerOf(survey())).toBeNull();
  });

  test("logic, a show-if, a recall, a quota and a follow-up on this field each keep it", () => {
    const withBlock = (block: Record<string, unknown>) =>
      survey({ blocks: [{ id: "block", name: "Block 1", elements: [form()], ...block }] });
    const rule = (fieldId: string) => [{ id: "rule", conditions: group(condition(fieldId)), actions: [] }];

    expect(blockerOf(withBlock({ logic: rule("email") }))).toEqual({ reason: "logic", elementIndex: 0 });
    expect(blockerOf(withBlock({ logic: rule("name") }))).toBeNull();
    expect(
      blockerOf(
        withBlock({
          elements: [form(), { ...form(), id: "later", showIf: group(condition("email")) }],
        })
      )
    ).toEqual({ reason: "showIf", elementIndex: 1 });
    expect(
      blockerOf(
        survey({
          endings: [
            { id: "end", type: "endScreen", headline: { default: "Hi #recall:form.email/fallback:you#" } },
          ],
        })
      )
    ).toEqual({ reason: "recallEnding" });
    expect(
      blockerOf(survey(), [
        { name: "Big teams", logic: group(condition("email")) } as unknown as TSurveyQuota,
      ])
    ).toEqual({ reason: "quota", quotaName: "Big teams" });
    expect(
      blockerOf(
        survey({ followUps: [{ id: "f", deleted: false, action: { properties: { to: "form.email" } } }] })
      )
    ).toEqual({ reason: "followUp" });
  });
});

describe("changing a form to another type", () => {
  const block = (overrides: Record<string, unknown>) =>
    survey({ blocks: [{ id: "block", name: "Block 1", elements: [form()], ...overrides }] });

  test("a field another question recalls keeps it a form", () => {
    const later = { ...form(), id: "later", headline: { default: "Hi #recall:form.email/fallback:you#" } };
    expect(findTypeChangeBlocker(block({ elements: [form(), later] }), [], form())).toMatchObject({
      blocker: { reason: "recall", elementIndex: 1 },
      field: { id: "email" },
      fieldIdx: 1,
    });
  });

  test("a field nothing else points at does not, the rules of its own block included", () => {
    const logic = [{ id: "rule", conditions: group(condition("email")), actions: [] }];
    expect(findTypeChangeBlocker(block({ logic }), [], form())).toBeNull();
  });
});

describe("conditions on a form", () => {
  test("the picker offers each field and the whole form", () => {
    const [questions] = getConditionValueOptions(survey(), t);
    const [fields, wholeForm] = questions.options[0].children ?? [];
    expect(values(fields.children ?? [])).toEqual(["form.name", "form.email", "form.seats"]);
    expect(wholeForm.value).toBe("form");
  });

  test("a field compares like a free text question of its input type", () => {
    const operators = (fieldId?: string) =>
      values(getConditionOperatorOptions(condition(fieldId), survey(), t));
    expect(operators("name")).toEqual(expect.arrayContaining(["contains", "isSkipped"]));
    expect(operators("email")).not.toContain("isSkipped");
    expect(operators("seats")).toEqual(expect.arrayContaining(["isGreaterThan"]));
    expect(operators("seats")).not.toContain("contains");
    expect(operators()).toEqual(["isSubmitted", "isSkipped"]);
    expect(operators("gone")).toEqual([]);
  });

  test("the value input follows the field's input type", () => {
    expect(getMatchValueProps(condition("seats"), survey(), t).inputType).toBe("number");
    expect(getMatchValueProps(condition("name"), survey(), t).inputType).toBe("text");
    expect(getFormatLeftOperandValue(condition("name"), survey())).toBe("form.name");
    expect(getFormatLeftOperandValue(condition(), survey())).toBe("form");
  });

  test("picking a field stores the question and the field, with an operator the field has", () => {
    const onConditionsChange = vi.fn();
    const { callbacks } = createSharedConditionsFactory(
      { survey: survey(), t, getDefaultOperator: () => "equals" },
      { onConditionsChange }
    );
    const pick = (value: string, operator: TSingleCondition["operator"]) => {
      onConditionsChange.mockClear();
      callbacks.onUpdateCondition("condition", { leftOperand: { type: "element", value }, operator });
      const update = onConditionsChange.mock.calls[0][0] as (conditions: TConditionGroup) => TConditionGroup;
      return update(group(condition("name", { rightOperand: { type: "static", value: "Ada" } })))
        .conditions[0] as TSingleCondition;
    };

    expect(pick("form.email", "contains")).toMatchObject({
      leftOperand: { type: "element", value: "form", meta: { fieldId: "email" } },
      operator: "contains",
      rightOperand: undefined,
    });
    expect(pick("form.seats", "contains").operator).toBe("equals");
    const whole = pick("form", "contains");
    expect(whole.leftOperand).toEqual({ type: "element", value: "form" });
    expect(whole.operator).toBe("isSubmitted");
  });
});

describe("checking a form before publishing", () => {
  const languages = [
    { default: true, enabled: true, language: { code: "en" } },
    { default: false, enabled: true, language: { code: "de" } },
  ] as TSurvey["languages"];
  const german = { headline: { default: "Account", de: "Konto" } };

  test("every label needs a text in every language; a placeholder only when it has one", () => {
    const translated = field("a", {
      label: { default: "Name", de: "Name" },
      placeholder: { default: "", de: "" },
    });
    expect(validateElement(form({ ...german, fields: [translated] }), languages)).toBe(true);
    expect(
      validateElement(
        form({ ...german, fields: [{ ...translated, label: { default: "Name", de: "" } }] }),
        languages
      )
    ).toBe(false);
    expect(
      validateElement(
        form({ ...german, fields: [{ ...translated, placeholder: { default: "Ada", de: "" } }] }),
        languages
      )
    ).toBe(false);
  });
});

describe("a form's validation rules", () => {
  const contains: TValidationRule = { id: "contains", type: "contains", params: { value: "Ada" } };
  const minLength: TValidationRule = { id: "min", type: "minLength", params: { min: 3 } };
  const rulesOf = (fields: TSurveyFormField[], id: string) =>
    fields.find((candidate) => candidate.id === id)?.validation?.rules;

  test("a new rule takes the first type its field has free, at the place asked for", () => {
    const fields = [field("name", { validation: { rules: [minLength, contains], logic: "or" } }), field("b")];
    const added = addFormFieldRule(fields, "name", 1);
    expect(rulesOf(added, "name")?.map(({ type }) => type)).toEqual(["minLength", "maxLength", "contains"]);
    expect(added[0].validation?.logic).toBe("or");
    expect(added[1]).toBe(fields[1]);
  });

  test("a field with every rule type takes no more", () => {
    let fields = [field("seats", { inputType: "number" })];
    while (getRuleTypesToAdd(fields[0]).length > 0) fields = addFormFieldRule(fields, "seats", 0);
    expect(addFormFieldRule(fields, "seats", 0)).toEqual(fields);
    const withText = [...fields, field("name", { validation: { rules: [contains], logic: "and" } })];
    expect(moveFormFieldRule(withText, "contains", "seats")).toEqual(withText);
  });

  test("a moved rule leaves its field and keeps its type and value", () => {
    const fields = [field("name", { validation: { rules: [minLength, contains], logic: "or" } }), field("b")];
    const moved = moveFormFieldRule(fields, "contains", "b");
    expect(rulesOf(moved, "name")).toEqual([minLength]);
    expect(moved[1].validation).toEqual({ rules: [contains], logic: "and" });
  });

  test("a type the new field cannot take, or already has, becomes its first free one", () => {
    const named = field("name", { validation: { rules: [minLength], logic: "and" } });
    const toNumber = moveFormFieldRule([named, field("seats", { inputType: "number" })], "min", "seats");
    expect(rulesOf(toNumber, "seats")).toMatchObject([{ id: "min", type: "minValue" }]);

    const taken = field("b", { validation: { rules: [{ ...minLength, id: "other" }], logic: "and" } });
    const toTaken = moveFormFieldRule([named, taken], "min", "b");
    expect(rulesOf(toTaken, "b")).toMatchObject([
      { id: "other", type: "minLength" },
      { id: "min", type: "maxLength" },
    ]);
  });
});
