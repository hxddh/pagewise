import { newReadBudget, tokenScaleOf, type ReadBudget } from "./reading";
import { compactToolSchemas } from "./compact-schema";
import { tellUnknownArguments } from "./unknown-args";
import { createReadTool } from "./tools/read";
import { createSearchTool } from "./tools/search";
import { createOutlineTool } from "./tools/outline";
import { createLookTool } from "./tools/look";
import { createShowTool } from "./tools/show";
import { createRecordTool } from "./tools/record";
import { createExportTool } from "./tools/export";

export {
  newReadBudget,
  compressPageRanges,
  DEFAULT_SEARCH_HITS,
  RUN_TOKEN_BUDGET,
  estimateTokens,
  type ReadBudget,
} from "./reading";
export { DEFAULT_READ_CHARS } from "./tools/read";

/** The assistant's seven tools (document-tool-names.ts), sharing one run budget. */
export function createDocumentTools(
  budget: ReadBudget = newReadBudget(),
  options?: { tokenBudget?: number },
) {
  if (options?.tokenBudget !== undefined) {
    budget.max = options.tokenBudget;
  }
  const chargeBudget = (runGen: number, tokens: number): void => {
    // Estimated tokens, scaled to what the provider has been counting this run.
    if (budget.gen === runGen) budget.used += tokens * tokenScaleOf(budget);
  };

  return compactToolSchemas(tellUnknownArguments({
    read: createReadTool(budget, chargeBudget),
    search: createSearchTool(budget, chargeBudget),
    outline: createOutlineTool(budget, chargeBudget),
    look: createLookTool(budget, chargeBudget),
    show: createShowTool(),
    record: createRecordTool(),
    export: createExportTool(budget),
  }));
}

export const createAgentTools = createDocumentTools;
