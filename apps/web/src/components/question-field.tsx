import { type BookingQuestion, MAX_ANSWER } from "@openturnly/core";
import { useTranslation } from "react-i18next";
import { cn } from "../lib/cn.ts";
import { Field, Input, Select, Textarea } from "./ui.tsx";

/** One of the business's own questions: free text, a longer text, or a choice. */
export function QuestionField({
  question,
  value,
  onChange,
  error,
  optional = !question.required,
}: {
  question: BookingQuestion;
  value: string;
  onChange: (value: string) => void;
  error?: string;
  /** Whether it can be left empty; by default, what the business chose for its customers. */
  optional?: boolean;
}) {
  const { t } = useTranslation();
  return (
    <Field label={question.label} optional={optional} error={error} className="sm:col-span-2">
      {(props) =>
        question.type === "textarea" ? (
          <Textarea
            {...props}
            rows={3}
            maxLength={MAX_ANSWER}
            placeholder={question.placeholder}
            value={value}
            onChange={(event) => onChange(event.target.value)}
          />
        ) : question.type === "select" && question.options.length > 4 ? (
          <Select {...props} value={value} onChange={(event) => onChange(event.target.value)}>
            <option value="">{t("booking.chooseOption")}</option>
            {question.options.map((option) => (
              <option key={option} value={option}>
                {option}
              </option>
            ))}
          </Select>
        ) : question.type === "select" ? (
          <div id={props.id} className="flex flex-wrap gap-2">
            {question.options.map((option) => (
              <button
                key={option}
                type="button"
                aria-pressed={value === option}
                aria-describedby={props["aria-describedby"]}
                onClick={() => onChange(value === option ? "" : option)}
                className={cn(
                  "h-9 rounded-lg border px-3.5 text-sm font-medium transition-colors",
                  value === option
                    ? "border-brand-600 bg-brand-600 text-on-brand"
                    : "border-zinc-200 bg-white text-zinc-700 hover:border-brand-300",
                )}
              >
                {option}
              </button>
            ))}
          </div>
        ) : (
          <Input
            {...props}
            maxLength={MAX_ANSWER}
            placeholder={question.placeholder}
            value={value}
            onChange={(event) => onChange(event.target.value)}
          />
        )
      }
    </Field>
  );
}
