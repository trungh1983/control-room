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
  assert.equal(task.latestMessage, "Coder is applying review feedback.");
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
  const originalReadFile = fsPromises.readFile;

  fsPromises.readFile = async (filePath, ...args) => {
    const normalizedPath = String(filePath).replace(/\\/g, "/");
    if (
      normalizedPath.endsWith("/review-round-2.md") ||
      normalizedPath.endsWith("/coder-fix-round-2.md")
    ) {
      const error = new Error("ENOENT");
      error.code = "ENOENT";
      throw error;
    }

    return originalReadFile(filePath, ...args);
  };

  t.after(() => {
    fsPromises.readFile = originalReadFile;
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

async function writeTaskFixture(
  rootDir,
  { project, task, status, updatedAt, events, reviewFiles = [] },
) {
  const stateDir = path.join(rootDir, "state", project);
  const eventsDir = path.join(rootDir, "events", project);
  const reviewDir = path.join(rootDir, "reviews", project, task);

  await mkdir(stateDir, { recursive: true });
  await mkdir(eventsDir, { recursive: true });
  await mkdir(reviewDir, { recursive: true });

  await writeFile(
    path.join(stateDir, `${task}.json`),
    JSON.stringify({
      status,
      coder_round: 1,
      review_round: 0,
      message: `${task} status message`,
      updated_at: updatedAt,
    }),
  );

  await writeFile(
    path.join(eventsDir, `${task}.jsonl`),
    events.map((event) => JSON.stringify(event)).join("\n"),
  );

  for (const reviewFile of reviewFiles) {
    const reviewPath = path.join(reviewDir, reviewFile.name);
    await writeFile(reviewPath, reviewFile.content);
    await utimes(reviewPath, new Date(reviewFile.mtime), new Date(reviewFile.mtime));
  }
}
