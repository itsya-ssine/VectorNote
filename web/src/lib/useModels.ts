import { useCallback, useEffect, useState } from "react";
import { getModels } from "./api";
import { loadModel, storeModel } from "./storage";
import type { ModelsInfo } from "./types";

/** Ollama lists "llama3" as "llama3:latest". */
function installedName(name: string, installed: string[]): string | undefined {
  return installed.find((n) => n === name || n === `${name}:latest`);
}

/** The installed models and the one that was picked, which is remembered on this device. */
export function useModels() {
  const [models, setModels] = useState<ModelsInfo | null>(null);
  const [picked, setPicked] = useState<string | null>(loadModel);

  const refresh = useCallback(async () => {
    try {
      setModels(await getModels());
    } catch {
      setModels(null); // the backend itself is down, which the document list reports
    }
  }, []);

  // Ollama is often started, or a model pulled, in another window.
  useEffect(() => {
    void refresh();
    const onFocus = () => void refresh();
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [refresh]);

  const pick = useCallback((name: string) => {
    setPicked(name);
    storeModel(name);
  }, []);

  const installed = models?.installed ?? [];
  const fallback = models ? (installedName(models.default, installed) ?? models.default) : "";
  // A picked model that was removed since then is ignored.
  const current = picked && installed.includes(picked) ? picked : fallback;
  return { models, current, pick, refresh };
}
