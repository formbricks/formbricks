"use client";

import { TopicsSubtopicsContainer } from "../components/topics-subtopics-container";

interface TopicsSubtopicsPageProps {
  workspaceId: string;
  datasetId: string;
  datasetName: string;
  organizationId: string;
  canManageDatasets: boolean;
  knowledgeGraph: { id: string; name: string } | null;
  canCompute: boolean;
  canWrite: boolean;
  canStartOver: boolean;
}

/** Reads through the workspace layout's `ApiQueryClientProvider`, so the house retry rule applies. */
export const TopicsSubtopicsPage = ({
  workspaceId,
  datasetId,
  datasetName,
  organizationId,
  canManageDatasets,
  knowledgeGraph,
  canCompute,
  canWrite,
  canStartOver,
}: Readonly<TopicsSubtopicsPageProps>) => (
  <TopicsSubtopicsContainer
    workspaceId={workspaceId}
    datasetId={datasetId}
    datasetName={datasetName}
    organizationId={organizationId}
    canManageDatasets={canManageDatasets}
    knowledgeGraph={knowledgeGraph}
    canCompute={canCompute}
    canWrite={canWrite}
    canStartOver={canStartOver}
  />
);
