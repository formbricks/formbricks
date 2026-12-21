export const getResponseDialogText = ({
  currentIndex,
  loadedCount,
}: {
  currentIndex: number;
  loadedCount: number;
}) => ({
  title: "Survey Response Details",
  description: `Response ${currentIndex + 1} of ${loadedCount}`,
});
