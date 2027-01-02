import { useSyncExternalStore } from "react";
import { storeStates, subscribeStoreStates, type StoreState } from "../lib/store-health";

/** What is the matter with the files of the reader's own work (61.0), for as long as it is. */
export function useStoreStates(): readonly StoreState[] {
  return useSyncExternalStore(subscribeStoreStates, storeStates);
}
