import { describe, expect, it } from "vitest";
import {
  checkFormAnswers,
  type FormDefinition,
  formDefinitionSchema,
  moveFormField,
  visibleFormFields,
} from "../src/forms.ts";

const definition: FormDefinition = formDefinitionSchema.parse({
  steps: [
    {
      id: "s1",
      title: "Salud",
      fields: [
        {
          id: "allergic",
          type: "select",
          label: "¿Alergias?",
          required: true,
          options: ["Sí", "No"],
        },
        {
          id: "which",
          type: "text",
          label: "¿Cuáles?",
          required: true,
          showIf: { fieldId: "allergic", operator: "equals", value: "Sí" },
        },
        {
          id: "severity",
          type: "number",
          label: "Gravedad",
          showIf: { fieldId: "which", operator: "answered" },
        },
      ],
    },
  ],
  consent: { text: "Autorizo el tratamiento de mis datos." },
});

describe("service forms", () => {
  it("shows dependent fields only while the chain above them is visible", () => {
    expect([...visibleFormFields(definition, { allergic: "Sí", which: "Látex" })]).toEqual([
      "allergic",
      "which",
      "severity",
    ]);
    expect([...visibleFormFields(definition, { allergic: "No", which: "Látex" })]).toEqual([
      "allergic",
    ]);
  });

  it("drops answers to hidden and unknown fields and asks for the terms", () => {
    const answers = { allergic: "No", which: "Látex", other: "x" };
    expect(checkFormAnswers(definition, { answers, accepted: false }).errors).toEqual({
      consent: "consent_required",
    });
    const checked = checkFormAnswers(definition, { answers, accepted: true });
    expect(checked.ok).toBe(true);
    expect(checked.answers).toEqual({ allergic: "No" });
  });

  it("requires shown fields and refuses values outside the options or type", () => {
    const check = (answers: Record<string, string>) =>
      checkFormAnswers(definition, { answers, accepted: true }).errors;
    expect(check({ allergic: "Sí", which: "  " })).toEqual({ "answers.which": "answer_required" });
    expect(check({ allergic: "Quizá" })).toEqual({ "answers.allergic": "invalid_value" });
    expect(check({ allergic: "Sí", which: "Látex", severity: "mucha" })).toEqual({
      "answers.severity": "invalid_value",
    });
  });

  it("rejects a condition pointing at a later field, as after moving it", () => {
    const moved = moveFormField(definition, { step: 0, index: 0 }, { step: 0, index: 2 });
    expect(moved.steps[0]?.fields.map((field) => field.id)).toEqual([
      "which",
      "severity",
      "allergic",
    ]);
    const result = formDefinitionSchema.safeParse(moved);
    expect(result.error?.issues.map((issue) => issue.message)).toContain("condition_invalid");
    expect(definition.steps[0]?.fields[0]?.id).toBe("allergic");
  });
});
