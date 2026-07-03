import assert from "node:assert/strict";
import test from "node:test";

async function loadDashboardStateModule() {
  return import("../src/components/control-room/dashboard-state.mjs");
}

test("keeps configured-empty panels hidden while the first request is still loading", async () => {
  const { getDashboardRenderState } = await loadDashboardStateModule();

  const state = getDashboardRenderState({
    data: null,
    selectedProject: "all",
    selectedTaskId: null,
    isInitialLoading: true,
    requestError: "",
  });

  assert.equal(state.showLoadingNotice, true);
  assert.equal(state.hasBlockingRequestError, false);
  assert.equal(state.showConfigurationNotice, false);
  assert.equal(state.showTaskPanels, false);
  assert.equal(state.showEmptyTaskList, false);
  assert.equal(state.selectedTask, null);
});

test("keeps configured-empty panels hidden when the initial request fails", async () => {
  const { getDashboardRenderState } = await loadDashboardStateModule();

  const state = getDashboardRenderState({
    data: null,
    selectedProject: "all",
    selectedTaskId: null,
    isInitialLoading: false,
    requestError: "Khong the tai du lieu moi tu Control Room API.",
  });

  assert.equal(state.showLoadingNotice, false);
  assert.equal(state.hasBlockingRequestError, true);
  assert.equal(state.showConfigurationNotice, false);
  assert.equal(state.showTaskPanels, false);
  assert.equal(state.showEmptyTaskList, false);
  assert.equal(state.selectedTask, null);
});

test("shows configured-empty state after a successful empty load", async () => {
  const { getDashboardRenderState } = await loadDashboardStateModule();

  const state = getDashboardRenderState({
    data: {
      configured: true,
      requiredEnv: "MYOFFICE_ROOT",
      configurationCode: null,
      configurationMessage: "",
      generatedAt: null,
      projects: [],
      statusCounts: [],
      tasks: [],
    },
    selectedProject: "all",
    selectedTaskId: null,
    isInitialLoading: false,
    requestError: "",
  });

  assert.equal(state.hasBlockingRequestError, false);
  assert.equal(state.showConfigurationNotice, false);
  assert.equal(state.showTaskPanels, true);
  assert.equal(state.showEmptyTaskList, true);
  assert.equal(state.selectedTask, null);
});
