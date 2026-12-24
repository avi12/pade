// The one name a person reads for a model wherever PADE shows it: the agent's
// own catalog name ("Gemini Neon", "GPT-6-Luna") when its catalog lists the
// model, the same name its model menu shows, else one read from the id.

import { modelName, withContextVariant } from "@/lib/model/model-label";
import { modelOption } from "@/lib/stores/model/modelOptions.svelte";

/** The name for `model` as `command`'s agent calls it, keeping a context
 *  variant (`[1m]`) the catalog entry doesn't carry. */
export function modelDisplayName({ command, model }: { command: string; model: string }) {
  const catalogName = modelOption({
    command,
    model
  })?.name;
  if (catalogName === undefined) {
    return modelName(model);
  }

  return withContextVariant({
    name: catalogName,
    model
  });
}
