import * as z from "zod/v4";

export const AccountName = z
  .string()
  .regex(/^accounts\/pub-\d+$/, "Expected an account name like accounts/pub-1234567890123456")
  .optional()
  .describe("AdMob account, e.g. 'accounts/pub-1234567890123456'. Optional: omitted = your only account (an error lists the options if you have several).");

export const ResponseFormat = z.enum(["markdown", "json"]).default("markdown").describe("'markdown' for readable text, 'json' for structured data");

export type Format = "markdown" | "json";

export function result(format: Format, payload: object, markdown: string) {
  return format === "json"
    ? { content: [{ type: "text" as const, text: JSON.stringify(payload, null, 2) }], structuredContent: payload as Record<string, unknown> }
    : { content: [{ type: "text" as const, text: markdown }] };
}
