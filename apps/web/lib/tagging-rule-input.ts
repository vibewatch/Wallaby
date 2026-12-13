import { z } from "zod";

import { validateTaggingRule } from "@/lib/rules";
import { parseTags } from "@/lib/text";

/** A rule and the tags it applies; the expression is checked by the same validator as the settings page. */
export const taggingRuleInput = z.object({
  rule: z.string().trim().min(1).max(2_000).superRefine((rule, context) => {
    try { validateTaggingRule(rule); }
    catch (error) { context.addIssue({ code: "custom", message: error instanceof Error ? error.message : "Invalid tagging rule" }); }
  }),
  tags: z.union([z.array(z.string().max(120)).max(50), z.string().max(6_000)])
    .transform((tags) => parseTags(tags).map((tag) => tag.toLowerCase()))
    .refine((tags) => tags.length > 0, "At least one tag is required"),
}).strict();
