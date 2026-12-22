import { closeAuthzedClient } from "../client";
import { configMocks, envMock, retryMocks, sdkMocks } from "./client-dependencies";

export const resetClientMocks = () => {
  closeAuthzedClient();
  sdkMocks.close.mockReset();
  sdkMocks.checkPermission.mockReset();
  sdkMocks.checkBulkPermissions.mockReset();
  sdkMocks.deadlineInterceptor.mockClear();
  sdkMocks.deleteRelationships.mockReset();
  sdkMocks.diffSchema.mockReset();
  sdkMocks.lookupResources.mockReset();
  sdkMocks.newClient.mockReset();
  sdkMocks.readRelationships.mockReset();
  sdkMocks.readSchema.mockReset();
  sdkMocks.writeRelationships.mockReset();
  sdkMocks.writeSchema.mockReset();
  configMocks.isAuthzedEnabled.mockReset();
  retryMocks.execute.mockClear();
  envMock.AUTHZED_CONSISTENCY = undefined;
  envMock.AUTHZED_ENDPOINT = "spicedb:50051";
  envMock.AUTHZED_INSECURE = "true";
  envMock.AUTHZED_SYSTEM_KEY = "formbricks";
  envMock.AUTHZED_TOKEN = "private-token";
  sdkMocks.newClient.mockReturnValue({
    close: sdkMocks.close,
    promises: {
      checkBulkPermissions: sdkMocks.checkBulkPermissions,
      checkPermission: sdkMocks.checkPermission,
      deleteRelationships: sdkMocks.deleteRelationships,
      diffSchema: sdkMocks.diffSchema,
      lookupResources: sdkMocks.lookupResources,
      readRelationships: sdkMocks.readRelationships,
      readSchema: sdkMocks.readSchema,
      writeRelationships: sdkMocks.writeRelationships,
      writeSchema: sdkMocks.writeSchema,
    },
  });
  configMocks.isAuthzedEnabled.mockReturnValue(true);
};
