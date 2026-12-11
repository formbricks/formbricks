"use client";

import { TopicsSubtopicsContainer } from "../components/topics-subtopics-container";

interface TopicsSubtopicsPageProps {
  workspaceId: string;
  directoryMap: Record<string, string>;
  canCompute: boolean;
  canWrite: boolean;
  canStartOver: boolean;
}

/** Reads through the workspace layout's `ApiQueryClientProvider`, so the house retry rule applies. */
export const TopicsSubtopicsPage = ({
  workspaceId,
  directoryMap,
  canCompute,
  canWrite,
  canStartOver,
}: Readonly<TopicsSubtopicsPageProps>) => (
  <TopicsSubtopicsContainer
    workspaceId={workspaceId}
    directoryMap={directoryMap}
    canCompute={canCompute}
    canWrite={canWrite}
    canStartOver={canStartOver}
  />
);
