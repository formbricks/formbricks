"use client";

import { useMutation, useQuery } from "@tanstack/react-query";
import { emailEmbedKey, getEmailEmbed, sendEmailEmbedPreview } from "../lib/email-embed-api-client";

type TEmailEmbedTarget = { surveyId: string; distributionId: string };

/**
 * An Email embed's email, rendered afresh each time the editor opens: the code it copies must match the
 * survey as it is now, and the query cache outlives a trip to the survey editor.
 */
export const useEmailEmbed = (target: TEmailEmbedTarget) =>
  useQuery({
    queryKey: emailEmbedKey(target),
    queryFn: ({ signal }) => getEmailEmbed(target, signal),
    staleTime: 0,
    gcTime: 0,
  });

export const useSendEmailEmbedPreview = (target: TEmailEmbedTarget) =>
  useMutation({ mutationFn: () => sendEmailEmbedPreview(target) });
