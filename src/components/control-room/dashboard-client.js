"use client";

import { useEffect, useState } from "react";
import { getDashboardRenderState } from "./dashboard-state.mjs";
import styles from "./dashboard.module.css";

const STATUS_CLASS_NAMES = {
  CODING: "statusCoding",
  READY_FOR_REVIEW: "statusReady",
  REVIEWING: "statusReviewing",
  NEEDS_CHANGES: "statusChanges",
  READY_FOR_MANUAL_MERGE: "statusMerge",
  WAITING_FOR_HUMAN_DECISION: "statusWaiting",
};
function formatDateTime(value) {
  if (!value) {
    return "Chưa có";
  }

  const asDate = new Date(value);
  if (Number.isNaN(asDate.getTime())) {
    return "Chưa có";
  }

  return new Intl.DateTimeFormat("vi-VN", {
    dateStyle: "medium",
    timeStyle: "short",
  }).format(asDate);
}

function renderDetailPreview(payload) {
  if (!payload) {
    return (
      <div className={styles.detailEmpty}>
        <p>Chưa có dữ liệu.</p>
      </div>
    );
  }

  return (
    <div className={styles.previewBlock}>
      <div className={styles.previewMeta}>
        <span>{payload.label}</span>
        <span>{formatDateTime(payload.updatedAt)}</span>
      </div>
      <pre className={styles.previewText}>{payload.preview}</pre>
    </div>
  );
}

function getStatusClassName(status) {
  return STATUS_CLASS_NAMES[status] ?? "statusDefault";
}

export default function ControlRoomDashboard({ initialData = null }) {
  const [data, setData] = useState(initialData);
  const [selectedProject, setSelectedProject] = useState("all");
  const [selectedTaskId, setSelectedTaskId] = useState(initialData?.tasks[0]?.id ?? null);
  const [isInitialLoading, setIsInitialLoading] = useState(!initialData);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [refreshError, setRefreshError] = useState("");
  const {
    data: resolvedData,
    filteredTasks,
    selectedTask,
    showLoadingNotice,
    hasBlockingRequestError,
    showConfigurationNotice,
    showTaskPanels,
    showEmptyTaskList,
  } = getDashboardRenderState({
    data,
    selectedProject,
    selectedTaskId,
    isInitialLoading,
    requestError: refreshError,
  });

  async function handleRefresh() {
    setIsRefreshing(true);
    setRefreshError("");

    try {
      const response = await fetch("/api/control-room", {
        cache: "no-store",
      });

      if (!response.ok) {
        throw new Error(`Request failed with ${response.status}`);
      }

      const nextData = await response.json();
      setData(nextData);
      setSelectedProject((currentProject) =>
        currentProject !== "all" && !nextData.projects.includes(currentProject)
          ? "all"
          : currentProject,
      );
      setSelectedTaskId((currentTaskId) =>
        nextData.tasks.some((task) => task.id === currentTaskId)
          ? currentTaskId
          : nextData.tasks[0]?.id ?? null,
      );
    } catch {
      setRefreshError("Khong the tai du lieu moi tu Control Room API.");
    } finally {
      setIsRefreshing(false);
    }
  }

  useEffect(() => {
    if (initialData) {
      return undefined;
    }

    let isCancelled = false;

    async function loadInitialData() {
      try {
        const response = await fetch("/api/control-room", {
          cache: "no-store",
        });

        if (!response.ok) {
          throw new Error(`Request failed with ${response.status}`);
        }

        const nextData = await response.json();
        if (isCancelled) {
          return;
        }

        setData(nextData);
        setSelectedProject((currentProject) =>
          currentProject !== "all" && !nextData.projects.includes(currentProject)
            ? "all"
            : currentProject,
        );
        setSelectedTaskId((currentTaskId) =>
          nextData.tasks.some((task) => task.id === currentTaskId)
            ? currentTaskId
            : nextData.tasks[0]?.id ?? null,
        );
      } catch {
        if (!isCancelled) {
          setRefreshError("Khong the tai du lieu moi tu Control Room API.");
        }
      } finally {
        if (!isCancelled) {
          setIsInitialLoading(false);
        }
      }
    }

    void loadInitialData();

    return () => {
      isCancelled = true;
    };
  }, [initialData]);

  return (
    <div className={styles.shell}>
      <header className={styles.hero}>
        <div className={styles.heroCopy}>
          <p className={styles.eyebrow}>Local status board</p>
          <h1>MyOffice Control Room</h1>
          <p className={styles.heroText}>
            Theo dõi Coder, Reviewer và trạng thái task.
          </p>
        </div>
        <div className={styles.heroMeta}>
          <span className={styles.heroMetaLabel}>Dữ liệu lúc</span>
          <strong>{formatDateTime(resolvedData.generatedAt)}</strong>
        </div>
      </header>

      {showLoadingNotice ? (
        <section className={styles.notice} role="status">
          <p>Loading Control Room data...</p>
        </section>
      ) : null}

      {refreshError ? (
        <section className={styles.notice} role="status">
          <p>{refreshError}</p>
        </section>
      ) : null}

      {showConfigurationNotice ? (
        <section className={styles.notice} role="status">
          <h2>Cần cấu hình nguồn dữ liệu</h2>
          <p>
            {resolvedData.configurationMessage || "Dashboard chưa đọc được dữ liệu MyOffice."}
          </p>
          <p>
            Biến môi trường bắt buộc: <code>{resolvedData.requiredEnv}</code>
          </p>
        </section>
      ) : null}

      {resolvedData.statusCounts.length > 0 ? (
        <section className={styles.summarySection} aria-label="Tổng quan trạng thái">
          {resolvedData.statusCounts.map((entry) => (
            <article
              key={entry.status}
              className={`${styles.summaryCard} ${styles[getStatusClassName(entry.status)]}`}
            >
              <span className={styles.summaryCount}>{entry.count}</span>
              <span className={styles.summaryLabel}>{entry.status}</span>
            </article>
          ))}
        </section>
      ) : null}

      <section className={styles.workspace}>
        <div className={styles.panel}>
          <div className={styles.panelHeader}>
            <div>
              <h2>Danh sách task</h2>
              <p>Chọn task để xem timeline, review và coder run gần nhất.</p>
            </div>
            <div className={styles.controls}>
              <label className={styles.filterControl}>
                <span>Project</span>
                <select
                  value={selectedProject}
                  onChange={(event) => setSelectedProject(event.target.value)}
                  disabled={!resolvedData.configured || resolvedData.projects.length === 0}
                >
                  <option value="all">Tất cả project</option>
                  {resolvedData.projects.map((projectName) => (
                    <option key={projectName} value={projectName}>
                      {projectName}
                    </option>
                  ))}
                </select>
              </label>
              <button
                className={styles.refreshButton}
                type="button"
                onClick={handleRefresh}
                disabled={isRefreshing}
              >
                {isRefreshing ? "Đang làm mới..." : "Làm mới"}
              </button>
            </div>
          </div>

          {showTaskPanels && showEmptyTaskList ? (
            <div className={styles.emptyState}>
              <h3>Chưa có task để hiển thị</h3>
              <p>
                {resolvedData.tasks.length === 0
                  ? "Thư mục state chưa có dữ liệu hợp lệ."
                  : "Không có task nào khớp project đang lọc."}
              </p>
            </div>
          ) : showTaskPanels ? (
            <ul className={styles.taskList}>
              {filteredTasks.map((task) => {
                const isSelected = selectedTask?.id === task.id;

                return (
                  <li key={task.id}>
                    <button
                      type="button"
                      aria-pressed={isSelected}
                      className={`${styles.taskButton} ${isSelected ? styles.taskButtonActive : ""}`}
                      onClick={() => setSelectedTaskId(task.id)}
                    >
                      <div className={styles.taskTopRow}>
                        <div>
                          <p className={styles.taskProject}>{task.project}</p>
                          <h3 className={styles.taskName}>{task.task}</h3>
                        </div>
                        <span
                          className={`${styles.statusBadge} ${styles[getStatusClassName(task.status)]}`}
                        >
                          {task.status}
                        </span>
                      </div>

                      <dl className={styles.taskStats}>
                        <div>
                          <dt>Coder</dt>
                          <dd>{task.coderRound}</dd>
                        </div>
                        <div>
                          <dt>Review</dt>
                          <dd>{task.reviewRound}</dd>
                        </div>
                        <div>
                          <dt>Cập nhật</dt>
                          <dd>{formatDateTime(task.updatedAt)}</dd>
                        </div>
                      </dl>

                      <p className={styles.taskMessage}>
                        {task.latestMessage || "Chưa có thông điệp trạng thái."}
                      </p>
                    </button>
                  </li>
                );
              })}
            </ul>
          ) : (
            <div className={styles.emptyState}>
              <h3>
                {hasBlockingRequestError
                  ? "Chưa tải được dữ liệu"
                  : showLoadingNotice
                    ? "Đang tải dữ liệu"
                    : "Cần cấu hình MYOFFICE_ROOT"}
              </h3>
              <p>
                {hasBlockingRequestError
                  ? "Control Room API chưa trả về dữ liệu hợp lệ."
                  : showLoadingNotice
                    ? "Danh sách task sẽ hiện ra sau khi request đầu tiên hoàn tất."
                    : "Thiết lập MYOFFICE_ROOT để bắt đầu đọc state, events, reviews và runs."}
              </p>
            </div>
          )}
        </div>

        <aside className={styles.panel}>
          <div className={styles.panelHeader}>
            <div>
              <h2>Chi tiết task</h2>
              <p>Xem nhanh trạng thái, timeline và nội dung rút gọn.</p>
            </div>
          </div>

          {showTaskPanels && selectedTask ? (
            <div className={styles.detailLayout}>
              <div className={styles.detailSummary}>
                <p className={styles.detailProject}>{selectedTask.project}</p>
                <h3 className={styles.detailTitle}>{selectedTask.task}</h3>
                <span
                  className={`${styles.statusBadge} ${styles[getStatusClassName(selectedTask.status)]}`}
                >
                  {selectedTask.status}
                </span>
              </div>

              <dl className={styles.detailFacts}>
                <div>
                  <dt>Coder round</dt>
                  <dd>{selectedTask.coderRound}</dd>
                </div>
                <div>
                  <dt>Review round</dt>
                  <dd>{selectedTask.reviewRound}</dd>
                </div>
                <div>
                  <dt>Cập nhật gần nhất</dt>
                  <dd>{formatDateTime(selectedTask.updatedAt)}</dd>
                </div>
                <div>
                  <dt>Thông điệp</dt>
                  <dd>{selectedTask.latestMessage || "Chưa có"}</dd>
                </div>
              </dl>

              <section className={styles.detailSection}>
                <h4>Timeline mới nhất</h4>
                {selectedTask.recentEvents.length > 0 ? (
                  <ol className={styles.timelineList}>
                    {selectedTask.recentEvents.map((event) => (
                      <li key={`${selectedTask.id}-${event.time}-${event.type}`}>
                        <div className={styles.timelineHeader}>
                          <strong>{event.type}</strong>
                          <span>{formatDateTime(event.time)}</span>
                        </div>
                        <p>{event.message || "Không có mô tả."}</p>
                      </li>
                    ))}
                  </ol>
                ) : (
                  <div className={styles.detailEmpty}>
                    <p>Chưa có event timeline.</p>
                  </div>
                )}
              </section>

              <section className={styles.detailSection}>
                <h4>Review mới nhất</h4>
                {renderDetailPreview(selectedTask.latestReview)}
              </section>

              <section className={styles.detailSection}>
                <h4>Coder run mới nhất</h4>
                {renderDetailPreview(selectedTask.latestRun)}
              </section>
            </div>
          ) : (
            <div className={styles.emptyState}>
              <h3>
                {hasBlockingRequestError
                  ? "Chưa thể hiển thị chi tiết"
                  : showLoadingNotice
                    ? "Đang chờ dữ liệu task"
                    : "Chưa có task được chọn"}
              </h3>
              <p>
                {hasBlockingRequestError
                  ? "Tải lại để nhận payload mới từ Control Room API."
                  : showLoadingNotice
                    ? "Khung chi tiết sẽ hiện sau khi request đầu tiên trả dữ liệu."
                    : showConfigurationNotice
                      ? "Danh sách sẽ xuất hiện khi Control Room đọc được dữ liệu MyOffice."
                      : "Chọn một task từ danh sách bên trái để xem chi tiết."}
              </p>
            </div>
          )}
        </aside>
      </section>
    </div>
  );
}
