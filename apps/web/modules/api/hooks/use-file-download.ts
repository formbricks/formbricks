"use client";

import { useMutation } from "@tanstack/react-query";
import { useEffect, useRef } from "react";
import { saveBlobAsFile } from "@/lib/utils/file-download";
import type { TApiFile } from "../lib/api-file";

/**
 * Download a file: fetched with `fetchFile`, then saved only once the server has answered 200, so a refusal
 * reaches the caller as an error to show instead of a file holding problem JSON. Resolves with the name it
 * was saved under. Leaving the page, or starting another download, aborts the request in flight.
 */
export const useFileDownload = <TInput>(
  fetchFile: (input: TInput, signal: AbortSignal) => Promise<TApiFile>
) => {
  const inFlight = useRef<AbortController | null>(null);
  useEffect(() => () => inFlight.current?.abort(), []);

  return useMutation({
    mutationFn: async (input: TInput) => {
      inFlight.current?.abort();
      const controller = new AbortController();
      inFlight.current = controller;
      const { blob, fileName } = await fetchFile(input, controller.signal);
      if (!controller.signal.aborted) saveBlobAsFile(blob, fileName);
      return { fileName };
    },
  });
};
