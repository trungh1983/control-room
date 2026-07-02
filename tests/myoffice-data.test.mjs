import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const dirname = path.dirname(fileURLToPath(import.meta.url));
const fixtureRoot = path.join(dirname, "fixtures", "myoffice-sample");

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
