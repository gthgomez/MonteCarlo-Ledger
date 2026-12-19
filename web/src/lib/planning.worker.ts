import { compareTiming, type Context, type Stress } from "./planning";
import { ContractError } from "../contract/money";

self.onmessage = (event: MessageEvent<{ context: Context; stress: Stress }>) => {
  try {
    self.postMessage({ result: compareTiming(event.data.context, event.data.stress) });
  } catch (error) {
    self.postMessage({
      error:
        error instanceof Error && !(error instanceof ContractError)
          ? error.message
          : "This plan could not be calculated. Check dates and amounts.",
    });
  }
};
