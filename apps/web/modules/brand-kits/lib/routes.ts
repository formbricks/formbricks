/** The full-page kit editor, outside the settings shell like the survey editor. */
export const brandKitEditorPath = (organizationId: string, brandKitId: string): string =>
  `/organizations/${organizationId}/brand-kits/${brandKitId}`;

/** Organization settings › Brand kits, where the editor's back link goes. */
export const brandKitsSettingsPath = (organizationId: string): string =>
  `/organizations/${organizationId}/settings/brand-kits`;
