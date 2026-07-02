export const EMPTY_CONTROL_ROOM_DATA = Object.freeze({
  configured: false,
  requiredEnv: "MYOFFICE_ROOT",
  configurationCode: null,
  configurationMessage: "",
  generatedAt: null,
  projects: [],
  statusCounts: [],
  tasks: [],
});

export function getDashboardRenderState({
  data,
  selectedProject,
  selectedTaskId,
  isInitialLoading,
  requestError,
}) {
  const resolvedData = data ?? EMPTY_CONTROL_ROOM_DATA;
  const filteredTasks =
    selectedProject === "all"
      ? resolvedData.tasks
      : resolvedData.tasks.filter((task) => task.project === selectedProject);
  const selectedTask =
    filteredTasks.find((task) => task.id === selectedTaskId) ?? filteredTasks[0] ?? null;
  const hasBlockingRequestError = Boolean(requestError) && data === null;
  const showLoadingNotice = isInitialLoading;
  const showConfigurationNotice =
    !showLoadingNotice && !hasBlockingRequestError && !resolvedData.configured;
  const showTaskPanels =
    !showLoadingNotice && !hasBlockingRequestError && resolvedData.configured;
  const showEmptyTaskList = showTaskPanels && filteredTasks.length === 0;

  return {
    data: resolvedData,
    filteredTasks,
    selectedTask,
    showLoadingNotice,
    hasBlockingRequestError,
    showConfigurationNotice,
    showTaskPanels,
    showEmptyTaskList,
  };
}
