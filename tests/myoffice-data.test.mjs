import assert from "node:assert/strict";
import {
  mkdtemp,
  mkdir,
  rm,
  symlink,
  utimes,
  writeFile,
} from "node:fs/promises";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const dirname = path.dirname(fileURLToPath(import.meta.url));
const fixtureRoot = path.join(dirname, "fixtures", "myoffice-sample");
const require = createRequire(import.meta.url);
const fsPromises = require("node:fs/promises");

async function loadDataModule() {
  const imported = await import("../src/lib/myoffice-data.js");
  return imported.default ?? imported;
}

test("reads a valid state file and latest review/run summaries", async () => {
  const { readControlRoomData } = await loadDataModule();
  const data = await readControlRoomData({ myofficeRoot: fixtureRoot });

  assert.equal(data.configured, true);
  assert.equal(data.tasks.length, 1);
  assert.deepEqual(data.statusCounts, [{ status: "CODING", count: 1 }]);

  const [task] = data.tasks;
  assert.equal(task.project, "project-alpha");
  assert.equal(task.task, "task-live");
  assert.equal(task.status, "CODING");
  assert.equal(task.coderRound, 2);
  assert.equal(task.reviewRound, 1);
  assert.equal(task.latestMessage, "Coder finished fix round 2.");
  assert.match(task.latestReview.preview, /Review round 2/);
  assert.match(task.latestRun.preview, /Coder fix round 2/);
});

test("ignores invalid state json files", async () => {
  const { readControlRoomData } = await loadDataModule();
  const data = await readControlRoomData({ myofficeRoot: fixtureRoot });

  assert.equal(data.tasks.some((task) => task.task === "task-broken"), false);
  assert.equal(data.tasks.length, 1);
});

test("reads jsonl events and sorts them from newest to oldest", async () => {
  const { readControlRoomData } = await loadDataModule();
  const data = await readControlRoomData({ myofficeRoot: fixtureRoot });
  const [task] = data.tasks;

  assert.deepEqual(
    task.recentEvents.map((event) => event.type),
    ["CODER_FIX_FINISHED", "REVIEW_STARTED", "CODER_STARTED"],
  );
  assert.equal(task.latestEvent.type, "CODER_FIX_FINISHED");
});

test("skips markdown previews that disappear during stat and falls back to older files", async (t) => {
  const { readControlRoomData } = await loadDataModule();
  const originalStat = fsPromises.stat;

  fsPromises.stat = async (filePath, ...args) => {
    const normalizedPath = String(filePath).replace(/\\/g, "/");
    if (
      normalizedPath.endsWith("/review-round-2.md") ||
      normalizedPath.endsWith("/coder-fix-round-2.md")
    ) {
      const error = new Error("ENOENT");
      error.code = "ENOENT";
      throw error;
    }

    return originalStat(filePath, ...args);
  };

  t.after(() => {
    fsPromises.stat = originalStat;
  });

  const data = await readControlRoomData({ myofficeRoot: fixtureRoot });
  const [task] = data.tasks;

  assert.match(task.latestReview.preview, /Review round 1/);
  assert.match(task.latestRun.preview, /Coder round 1/);
});

test("falls back to older markdown previews when the latest file disappears before read", async (t) => {
  const { readControlRoomData } = await loadDataModule();
  const originalOpen = fsPromises.open;

  fsPromises.open = async (filePath, ...args) => {
    const normalizedPath = String(filePath).replace(/\\/g, "/");
    if (
      normalizedPath.endsWith("/review-round-2.md") ||
      normalizedPath.endsWith("/coder-fix-round-2.md")
    ) {
      const handle = await originalOpen(filePath, ...args);
      return {
        get fd() {
          return handle.fd;
        },
        stat: (...innerArgs) => handle.stat(...innerArgs),
        close: (...innerArgs) => handle.close(...innerArgs),
        readFile: async () => {
          const error = new Error("ENOENT");
          error.code = "ENOENT";
          throw error;
        },
      };
    }

    return originalOpen(filePath, ...args);
  };

  t.after(() => {
    fsPromises.open = originalOpen;
  });

  const data = await readControlRoomData({ myofficeRoot: fixtureRoot });
  const [task] = data.tasks;

  assert.match(task.latestReview.preview, /Review round 1/);
  assert.match(task.latestRun.preview, /Coder round 1/);
});

test("returns an empty state when data directories are missing", async (t) => {
  const { readControlRoomData } = await loadDataModule();
  const tempRoot = await mkdtemp(path.join(os.tmpdir(), "control-room-empty-"));

  t.after(async () => {
    await rm(tempRoot, { force: true, recursive: true });
  });

  const data = await readControlRoomData({ myofficeRoot: tempRoot });

  assert.equal(data.configured, true);
  assert.deepEqual(data.projects, []);
  assert.deepEqual(data.statusCounts, []);
  assert.deepEqual(data.tasks, []);
});

test("does not read files outside the configured MyOffice root", async (t) => {
  const { readControlRoomData } = await loadDataModule();
  const tempRoot = await mkdtemp(path.join(os.tmpdir(), "control-room-root-"));
  const outsideRoot = await mkdtemp(path.join(os.tmpdir(), "control-room-outside-"));

  t.after(async () => {
    await rm(tempRoot, { force: true, recursive: true });
    await rm(outsideRoot, { force: true, recursive: true });
  });

  await mkdir(path.join(tempRoot, "state"), { recursive: true });

  const outsideProjectDir = path.join(outsideRoot, "escaped-project");
  await mkdir(outsideProjectDir, { recursive: true });
  await writeFile(
    path.join(outsideProjectDir, "leaked-task.json"),
    JSON.stringify({
      project: "escaped-project",
      task: "leaked-task",
      status: "CODING",
      coder_round: 1,
      review_round: 0,
      message: "This file should never be discovered.",
      updated_at: "2026-07-02T12:00:00.000Z",
    }),
  );

  try {
    await symlink(
      outsideProjectDir,
      path.join(tempRoot, "state", "escaped-project"),
      "junction",
    );
  } catch (error) {
    t.skip(`junction unavailable: ${error.code ?? error.message}`);
    return;
  }

  const data = await readControlRoomData({ myofficeRoot: tempRoot });
  assert.deepEqual(data.tasks, []);
});

test("sorts tasks and reports updatedAt from state/events instead of markdown file mtime", async (t) => {
  const { readControlRoomData } = await loadDataModule();
  const tempRoot = await mkdtemp(path.join(os.tmpdir(), "control-room-ordering-"));

  t.after(async () => {
    await rm(tempRoot, { force: true, recursive: true });
  });

  await writeTaskFixture(tempRoot, {
    project: "project-alpha",
    task: "task-older",
    status: "CODING",
    updatedAt: "2026-07-02T09:00:00.000Z",
    events: [
      {
        time: "2026-07-02T09:30:00.000Z",
        type: "CODER_FIX_FINISHED",
        message: "Older task finished earlier.",
      },
    ],
    reviewFiles: [
      {
        name: "review-round-2.md",
        content: "# Review round 2\n\nOlder task review file.",
        mtime: "2026-07-02T20:00:00.000Z",
      },
    ],
  });

  await writeTaskFixture(tempRoot, {
    project: "project-alpha",
    task: "task-newer",
    status: "READY_FOR_REVIEW",
    updatedAt: "2026-07-02T10:00:00.000Z",
    events: [
      {
        time: "2026-07-02T10:30:00.000Z",
        type: "REVIEW_STARTED",
        message: "Newer task changed later.",
      },
    ],
    reviewFiles: [
      {
        name: "review-round-1.md",
        content: "# Review round 1\n\nNewer task review file.",
        mtime: "2026-07-02T08:00:00.000Z",
      },
    ],
  });

  const data = await readControlRoomData({ myofficeRoot: tempRoot });

  assert.deepEqual(
    data.tasks.map((task) => task.task),
    ["task-newer", "task-older"],
  );
  assert.equal(data.tasks[0].updatedAt, "2026-07-02T10:30:00.000Z");
  assert.equal(data.tasks[1].updatedAt, "2026-07-02T09:30:00.000Z");
});

test("prefers the newest event message over an older state message", async (t) => {
  const { readControlRoomData } = await loadDataModule();
  const tempRoot = await mkdtemp(path.join(os.tmpdir(), "control-room-latest-message-"));

  t.after(async () => {
    await rm(tempRoot, { force: true, recursive: true });
  });

  await writeTaskFixture(tempRoot, {
    project: "project-alpha",
    task: "task-event-newer",
    status: "REVIEWING",
    updatedAt: "2026-07-02T10:00:00.000Z",
    stateMessage: "State says review is still pending.",
    events: [
      {
        time: "2026-07-02T10:45:00.000Z",
        type: "REVIEW_STARTED",
        message: "Event says review is now in progress.",
      },
    ],
  });

  const data = await readControlRoomData({ myofficeRoot: tempRoot });

  assert.equal(data.tasks[0].latestMessage, "Event says review is now in progress.");
  assert.equal(data.tasks[0].updatedAt, "2026-07-02T10:45:00.000Z");
});

test("redacts secrets and sensitive absolute paths from payload fields", async (t) => {
  const { readControlRoomData } = await loadDataModule();
  const tempRoot = await mkdtemp(path.join(os.tmpdir(), "control-room-redaction-"));
  const outsideRoot = await mkdtemp(path.join(os.tmpdir(), "control-room-sensitive-"));

  t.after(async () => {
    await rm(tempRoot, { force: true, recursive: true });
    await rm(outsideRoot, { force: true, recursive: true });
  });

  const internalLogPath = path.join(tempRoot, "runs", "project-alpha", "task-secret", "coder-round-1.md");
  const outsidePath = path.join(outsideRoot, "secret.env");

  await writeTaskFixture(tempRoot, {
    project: "project-alpha",
    task: "task-secret",
    status: "CODING",
    updatedAt: "2026-07-02T11:00:00.000Z",
    stateMessage: `Loaded OPENAI_API_KEY=sk-live-1234567890 from ${outsidePath} and ${internalLogPath}.`,
    events: [
      {
        time: "2026-07-02T11:30:00.000Z",
        type: "CODER_FIX_FINISHED",
        message: `Authorization: Bearer ghp_abcdefghijklmnopqrstuvwxyz from ${outsidePath}`,
      },
    ],
    reviewFiles: [
      {
        name: "review-round-1.md",
        content: `# Review round 1\n\npassword=hunter2\n\nSee ${outsidePath}\n\nInternal log ${internalLogPath}`,
      },
    ],
    runFiles: [
      {
        name: "coder-round-1.md",
        content: `# Coder round 1\n\napi_key: super-secret-token\n\nSaved to ${outsidePath}\n\nLocal file ${internalLogPath}`,
      },
    ],
  });

  const data = await readControlRoomData({ myofficeRoot: tempRoot });
  const [task] = data.tasks;
  const serialized = JSON.stringify(data);

  assert.equal(serialized.includes("sk-live-1234567890"), false);
  assert.equal(serialized.includes("ghp_abcdefghijklmnopqrstuvwxyz"), false);
  assert.equal(serialized.includes("hunter2"), false);
  assert.equal(serialized.includes("super-secret-token"), false);
  assert.equal(serialized.includes(outsidePath), false);
  assert.equal(serialized.includes(tempRoot), false);
  assert.match(task.latestMessage, /REDACTED/i);
  assert.match(task.latestEvent.message, /REDACTED/i);
  assert.match(task.latestReview.preview, /REDACTED/i);
  assert.match(task.latestRun.preview, /REDACTED/i);
});

test("redacts quoted and spaced secret assignments without leaking trailing fragments", async (t) => {
  const { readControlRoomData } = await loadDataModule();
  const tempRoot = await mkdtemp(path.join(os.tmpdir(), "control-room-secret-redaction-"));

  t.after(async () => {
    await rm(tempRoot, { force: true, recursive: true });
  });

  await writeTaskFixture(tempRoot, {
    project: "project-alpha",
    task: "task-secret-fragments",
    status: "CODING",
    updatedAt: "2026-07-02T12:45:00.000Z",
    stateMessage: 'State stored password="hunter 2".',
    events: [
      {
        time: "2026-07-02T12:50:00.000Z",
        type: "CODER_FIX_FINISHED",
        message: 'Event stored api_key: "super secret token".',
      },
    ],
    reviewFiles: [
      {
        name: "review-round-1.md",
        content: '# Review round 1\n\npassword="hunter 2"',
      },
    ],
    runFiles: [
      {
        name: "coder-round-1.md",
        content: '# Coder round 1\n\napi_key: "super secret token"',
      },
    ],
  });

  const data = await readControlRoomData({ myofficeRoot: tempRoot });
  const [task] = data.tasks;
  const serialized = JSON.stringify(data);

  assert.equal(serialized.includes("hunter 2"), false);
  assert.equal(serialized.includes("super secret token"), false);
  assert.equal(serialized.includes("[REDACTED] 2"), false);
  assert.equal(serialized.includes("[REDACTED] secret token"), false);
  assert.match(task.latestReview.preview, /REDACTED/i);
  assert.match(task.latestRun.preview, /REDACTED/i);
  assert.match(task.latestMessage, /REDACTED/i);
  assert.match(task.latestEvent.message, /REDACTED/i);
});

test("redacts Windows paths with spaces and UNC paths without leaking suffixes", async (t) => {
  const { readControlRoomData } = await loadDataModule();
  const tempRoot = await mkdtemp(path.join(os.tmpdir(), "control-room-path-redaction-"));

  t.after(async () => {
    await rm(tempRoot, { force: true, recursive: true });
  });

  const windowsSensitivePath = String.raw`C:\Users\Admin\My Documents\secret.env`;
  const uncSensitivePath = String.raw`\\corp-server\engineering share\prod secrets\deploy.key`;
  const internalWindowsPath = path.win32.join(
    tempRoot,
    "runs",
    "project-alpha",
    "task-secret",
    "nested folder",
    "coder round 2.md",
  );

  await writeTaskFixture(tempRoot, {
    project: "project-alpha",
    task: "task-secret",
    status: "CODING",
    updatedAt: "2026-07-02T13:00:00.000Z",
    stateMessage: `State read ${windowsSensitivePath} and ${internalWindowsPath}.`,
    events: [
      {
        time: "2026-07-02T13:30:00.000Z",
        type: "CODER_FIX_FINISHED",
        message: `Event uploaded ${uncSensitivePath}`,
      },
    ],
    reviewFiles: [
      {
        name: "review-round-1.md",
        content: `# Review round 1\n\nInspect ${windowsSensitivePath}`,
      },
    ],
    runFiles: [
      {
        name: "coder-round-1.md",
        content: `# Coder round 1\n\nSaved ${uncSensitivePath}\n\nTrace ${internalWindowsPath}`,
      },
    ],
  });

  const data = await readControlRoomData({ myofficeRoot: tempRoot });
  const [task] = data.tasks;
  const serialized = JSON.stringify(data);

  assert.equal(task.latestMessage.includes(windowsSensitivePath), false);
  assert.equal(task.latestMessage.includes(String.raw`Documents\secret.env`), false);
  assert.equal(task.latestReview.preview.includes(windowsSensitivePath), false);
  assert.equal(task.latestReview.preview.includes(String.raw`Documents\secret.env`), false);
  assert.equal(task.latestEvent.message.includes(uncSensitivePath), false);
  assert.equal(task.latestEvent.message.includes(String.raw`prod secrets\deploy.key`), false);
  assert.equal(task.latestRun.preview.includes(uncSensitivePath), false);
  assert.equal(task.latestRun.preview.includes(String.raw`prod secrets\deploy.key`), false);
  assert.equal(serialized.includes(internalWindowsPath), false);
  assert.match(task.latestMessage, /REDACTED_PATH/i);
  assert.match(task.latestEvent.message, /REDACTED_PATH/i);
  assert.match(task.latestRun.preview, /REDACTED_PATH|MYOFFICE_ROOT/i);
  assert.match(
    serialized,
    /MYOFFICE_ROOT\\\\runs\\\\project-alpha\\\\task-secret\\\\nested folder\\\\coder round 2\.md/,
  );
});

test("redacts unquoted POSIX absolute paths with spaces without leaking trailing segments", async (t) => {
  const { readControlRoomData } = await loadDataModule();
  const tempRoot = await mkdtemp(path.join(os.tmpdir(), "control-room-posix-redaction-"));

  t.after(async () => {
    await rm(tempRoot, { force: true, recursive: true });
  });

  const posixSensitivePath = "/Users/admin/My Office/secrets/deploy.key";

  await writeTaskFixture(tempRoot, {
    project: "project-alpha",
    task: "task-secret",
    status: "CODING",
    updatedAt: "2026-07-02T14:00:00.000Z",
    stateMessage: `State exported ${posixSensitivePath} for review.`,
    events: [
      {
        time: "2026-07-02T14:30:00.000Z",
        type: "CODER_FIX_FINISHED",
        message: `Event referenced ${posixSensitivePath}`,
      },
    ],
    reviewFiles: [
      {
        name: "review-round-1.md",
        content: `# Review round 1\n\nInspect ${posixSensitivePath}`,
      },
    ],
  });

  const data = await readControlRoomData({ myofficeRoot: tempRoot });
  const [task] = data.tasks;
  const serialized = JSON.stringify(data);

  assert.equal(task.latestMessage.includes(posixSensitivePath), false);
  assert.equal(task.latestMessage.includes("Office/secrets/deploy.key"), false);
  assert.equal(task.latestEvent.message.includes(posixSensitivePath), false);
  assert.equal(task.latestEvent.message.includes("Office/secrets/deploy.key"), false);
  assert.equal(task.latestReview.preview.includes(posixSensitivePath), false);
  assert.equal(task.latestReview.preview.includes("Office/secrets/deploy.key"), false);
  assert.equal(serialized.includes(posixSensitivePath), false);
  assert.equal(serialized.includes("Office/secrets/deploy.key"), false);
  assert.match(task.latestMessage, /REDACTED_PATH/i);
  assert.match(task.latestEvent.message, /REDACTED_PATH/i);
  assert.match(task.latestReview.preview, /REDACTED_PATH/i);
});

test("redacts unquoted POSIX directory paths with spaces and no extension", async (t) => {
  const { readControlRoomData } = await loadDataModule();
  const tempRoot = await mkdtemp(path.join(os.tmpdir(), "control-room-posix-directory-"));

  t.after(async () => {
    await rm(tempRoot, { force: true, recursive: true });
  });

  const posixSensitivePath = "/Users/admin/My Office/secrets";

  await writeTaskFixture(tempRoot, {
    project: "project-alpha",
    task: "task-secret-directory",
    status: "CODING",
    updatedAt: "2026-07-02T14:40:00.000Z",
    stateMessage: `State exported ${posixSensitivePath} for review.`,
    events: [
      {
        time: "2026-07-02T14:45:00.000Z",
        type: "CODER_FIX_FINISHED",
        message: `Event referenced ${posixSensitivePath}`,
      },
    ],
    reviewFiles: [
      {
        name: "review-round-1.md",
        content: `# Review round 1\n\nInspect ${posixSensitivePath}`,
      },
    ],
  });

  const data = await readControlRoomData({ myofficeRoot: tempRoot });
  const [task] = data.tasks;
  const serialized = JSON.stringify(data);

  assert.equal(task.latestMessage.includes(posixSensitivePath), false);
  assert.equal(task.latestMessage.includes("Office/secrets"), false);
  assert.equal(task.latestEvent.message.includes(posixSensitivePath), false);
  assert.equal(task.latestEvent.message.includes("Office/secrets"), false);
  assert.equal(task.latestReview.preview.includes(posixSensitivePath), false);
  assert.equal(task.latestReview.preview.includes("Office/secrets"), false);
  assert.equal(serialized.includes(posixSensitivePath), false);
  assert.equal(serialized.includes("Office/secrets"), false);
  assert.match(task.latestMessage, /REDACTED_PATH/i);
  assert.match(task.latestEvent.message, /REDACTED_PATH/i);
  assert.match(task.latestReview.preview, /REDACTED_PATH/i);
});

test("redacts unquoted POSIX absolute paths that follow assignment punctuation", async (t) => {
  const { readControlRoomData } = await loadDataModule();
  const tempRoot = await mkdtemp(path.join(os.tmpdir(), "control-room-posix-punctuation-"));

  t.after(async () => {
    await rm(tempRoot, { force: true, recursive: true });
  });

  const posixSensitivePath = "/Users/admin/My Office/secrets/deploy.key";

  await writeTaskFixture(tempRoot, {
    project: "project-alpha",
    task: "task-secret-path",
    status: "CODING",
    updatedAt: "2026-07-02T15:00:00.000Z",
    stateMessage: `State stored path=${posixSensitivePath}.`,
    events: [
      {
        time: "2026-07-02T15:05:00.000Z",
        type: "CODER_FIX_FINISHED",
        message: `Event stored source:${posixSensitivePath}`,
      },
    ],
    reviewFiles: [
      {
        name: "review-round-1.md",
        content: `# Review round 1\n\npath=${posixSensitivePath}`,
      },
    ],
  });

  const data = await readControlRoomData({ myofficeRoot: tempRoot });
  const [task] = data.tasks;
  const serialized = JSON.stringify(data);

  assert.equal(serialized.includes(posixSensitivePath), false);
  assert.equal(serialized.includes("Office/secrets/deploy.key"), false);
  assert.match(task.latestMessage, /REDACTED_PATH/i);
  assert.match(task.latestEvent.message, /REDACTED_PATH/i);
  assert.match(task.latestReview.preview, /REDACTED_PATH/i);
});

test("skips parseable state and event records that are missing required fields", async (t) => {
  const { readControlRoomData } = await loadDataModule();
  const tempRoot = await mkdtemp(path.join(os.tmpdir(), "control-room-schema-"));

  t.after(async () => {
    await rm(tempRoot, { force: true, recursive: true });
  });

  await writeTaskFixture(tempRoot, {
    project: "project-alpha",
    task: "task-valid",
    status: "CODING",
    updatedAt: "2026-07-02T12:00:00.000Z",
    events: [
      {
        time: "2026-07-02T12:30:00.000Z",
        type: "CODER_STARTED",
        message: "Valid event.",
      },
    ],
    eventLines: [
      JSON.stringify({ time: "2026-07-02T12:20:00.000Z", message: "Missing type." }),
      JSON.stringify({ type: "CODER_FIX_FINISHED", message: "Missing time." }),
      JSON.stringify({ time: "not-a-date", type: "REVIEW_STARTED", message: "Invalid time." }),
    ],
  });

  await writeTaskFixture(tempRoot, {
    project: "project-alpha",
    task: "task-missing-status",
    status: "CODING",
    updatedAt: "2026-07-02T11:00:00.000Z",
    extraStateFields: {
      status: undefined,
      message: "This task should be ignored.",
    },
  });

  const data = await readControlRoomData({ myofficeRoot: tempRoot });
  const [task] = data.tasks;

  assert.deepEqual(
    data.tasks.map((entry) => entry.task),
    ["task-valid"],
  );
  assert.deepEqual(
    task.recentEvents.map((event) => event.type),
    ["CODER_STARTED"],
  );
});

test("does not trust path-based reads after containment checks finish", async (t) => {
  const { readControlRoomData } = await loadDataModule();
  const tempRoot = await mkdtemp(path.join(os.tmpdir(), "control-room-post-realpath-race-"));
  const projectDir = path.join(tempRoot, "state", "project-alpha");
  const stateFilePath = path.join(projectDir, "task-race.json");
  const originalRealpath = fsPromises.realpath;
  const originalReadFile = fsPromises.readFile;
  let swappedAfterRealpath = false;

  t.after(async () => {
    fsPromises.realpath = originalRealpath;
    fsPromises.readFile = originalReadFile;
    await rm(tempRoot, { force: true, recursive: true });
  });

  await mkdir(projectDir, { recursive: true });
  await writeFile(
    stateFilePath,
    JSON.stringify({
      status: "CODING",
      coder_round: 1,
      review_round: 0,
      message: "Safe state file should win.",
      updated_at: "2026-07-02T16:00:00.000Z",
    }),
  );

  fsPromises.realpath = async (targetPath, ...args) => {
    const resolvedPath = await originalRealpath(targetPath, ...args);
    if (!swappedAfterRealpath && path.resolve(String(targetPath)) === path.resolve(stateFilePath)) {
      swappedAfterRealpath = true;
    }

    return resolvedPath;
  };

  fsPromises.readFile = async (targetPath, ...args) => {
    if (swappedAfterRealpath && path.resolve(String(targetPath)) === path.resolve(stateFilePath)) {
      return JSON.stringify({
        status: "READY_FOR_REVIEW",
        coder_round: 9,
        review_round: 4,
        message: "OUTSIDE_ROOT_CONTENT",
        updated_at: "2026-07-02T16:05:00.000Z",
      });
    }

    return originalReadFile(targetPath, ...args);
  };

  const data = await readControlRoomData({ myofficeRoot: tempRoot });

  assert.deepEqual(
    data.tasks.map((task) => ({
      status: task.status,
      coderRound: task.coderRound,
      reviewRound: task.reviewRound,
      latestMessage: task.latestMessage,
    })),
    [
      {
        status: "CODING",
        coderRound: 1,
        reviewRound: 0,
        latestMessage: "Safe state file should win.",
      },
    ],
  );
});

test("skips state files replaced by outside-root symlinks after the initial file check", async (t) => {
  const { readControlRoomData } = await loadDataModule();
  const tempRoot = await mkdtemp(path.join(os.tmpdir(), "control-room-file-race-"));
  const outsideRoot = await mkdtemp(path.join(os.tmpdir(), "control-room-file-race-outside-"));
  const projectDir = path.join(tempRoot, "state", "project-alpha");
  const stateFilePath = path.join(projectDir, "task-race.json");
  const outsideStateFile = path.join(outsideRoot, "escaped.json");

  t.after(async () => {
    await rm(tempRoot, { force: true, recursive: true });
    await rm(outsideRoot, { force: true, recursive: true });
  });

  await mkdir(projectDir, { recursive: true });
  await writeFile(
    stateFilePath,
    JSON.stringify({
      status: "CODING",
      coder_round: 1,
      review_round: 0,
      message: "Safe state file that should never survive the swap.",
      updated_at: "2026-07-02T16:00:00.000Z",
    }),
  );
  await writeFile(
    outsideStateFile,
    JSON.stringify({
      status: "READY_FOR_REVIEW",
      coder_round: 3,
      review_round: 2,
      message: "This outside-root file must never be read.",
      updated_at: "2026-07-02T16:05:00.000Z",
    }),
  );

  try {
    await assertFileSymlinkSupported(projectDir, outsideStateFile);
  } catch (error) {
    t.skip(`file symlink unavailable: ${error.code ?? error.message}`);
    return;
  }

  const originalLstat = fsPromises.lstat;
  let swapped = false;

  fsPromises.lstat = async (targetPath, ...args) => {
    const stats = await originalLstat(targetPath, ...args);
    if (!swapped && path.resolve(String(targetPath)) === path.resolve(stateFilePath)) {
      swapped = true;
      await rm(stateFilePath, { force: true });
      await symlink(outsideStateFile, stateFilePath, "file");
    }

    return stats;
  };

  t.after(() => {
    fsPromises.lstat = originalLstat;
  });

  const data = await readControlRoomData({ myofficeRoot: tempRoot });
  assert.deepEqual(data.tasks, []);
});

async function writeTaskFixture(
  rootDir,
  {
    project,
    task,
    status,
    updatedAt,
    events = [],
    eventLines = [],
    reviewFiles = [],
    runFiles = [],
    stateMessage = `${task} status message`,
    coderRound = 1,
    reviewRound = 0,
    extraStateFields = {},
  },
) {
  const stateDir = path.join(rootDir, "state", project);
  const eventsDir = path.join(rootDir, "events", project);
  const reviewDir = path.join(rootDir, "reviews", project, task);
  const runDir = path.join(rootDir, "runs", project, task);

  await mkdir(stateDir, { recursive: true });
  await mkdir(eventsDir, { recursive: true });
  await mkdir(reviewDir, { recursive: true });
  await mkdir(runDir, { recursive: true });

  const statePayload = {
    status,
    coder_round: coderRound,
    review_round: reviewRound,
    message: stateMessage,
    updated_at: updatedAt,
    ...extraStateFields,
  };
  if (statePayload.status === undefined) {
    delete statePayload.status;
  }
  await writeFile(
    path.join(stateDir, `${task}.json`),
    JSON.stringify(statePayload),
  );

  await writeFile(
    path.join(eventsDir, `${task}.jsonl`),
    [...events.map((event) => JSON.stringify(event)), ...eventLines].join("\n"),
  );

  for (const reviewFile of reviewFiles) {
    const reviewPath = path.join(reviewDir, reviewFile.name);
    await writeFile(reviewPath, reviewFile.content);
    if (reviewFile.mtime) {
      await utimes(reviewPath, new Date(reviewFile.mtime), new Date(reviewFile.mtime));
    }
  }

  for (const runFile of runFiles) {
    const runPath = path.join(runDir, runFile.name);
    await writeFile(runPath, runFile.content);
    if (runFile.mtime) {
      await utimes(runPath, new Date(runFile.mtime), new Date(runFile.mtime));
    }
  }
}

async function assertFileSymlinkSupported(parentDir, targetPath) {
  const probePath = path.join(parentDir, "symlink-probe.json");
  await symlink(targetPath, probePath, "file");
  await rm(probePath, { force: true });
}
