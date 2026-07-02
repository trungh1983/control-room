const fs = require("node:fs/promises");
const path = require("node:path");

const REQUIRED_ENV = "MYOFFICE_ROOT";
const KNOWN_STATUSES = [
  "CODING",
  "READY_FOR_REVIEW",
  "REVIEWING",
  "NEEDS_CHANGES",
  "READY_FOR_MANUAL_MERGE",
  "WAITING_FOR_HUMAN_DECISION",
];
const PREVIEW_LIMIT = 1500;

async function readControlRoomData(options = {}) {
  const generatedAt = new Date().toISOString();
  const {
    myofficeRoot = process.env[REQUIRED_ENV],
    previewLength = PREVIEW_LIMIT,
  } = options;

  const resolvedRoot = await resolveMyOfficeRoot(myofficeRoot);
  if (!resolvedRoot.ok) {
    return createResult({
      configured: false,
      configurationCode: resolvedRoot.code,
      configurationMessage: resolvedRoot.message,
      generatedAt,
    });
  }

  const rootPath = resolvedRoot.path;
  const stateRoot = path.join(rootPath, "state");
  const eventsRoot = path.join(rootPath, "events");
  const reviewsRoot = path.join(rootPath, "reviews");
  const runsRoot = path.join(rootPath, "runs");

  const stateRecords = await readStateRecords(stateRoot);
  const tasks = [];

  for (const stateRecord of stateRecords) {
    const recentEvents = await readEvents(eventsRoot, stateRecord.project, stateRecord.task);
    const latestReview = await readLatestMarkdownPreview(
      reviewsRoot,
      stateRecord.project,
      stateRecord.task,
      previewLength,
    );
    const latestRun = await readLatestMarkdownPreview(
      runsRoot,
      stateRecord.project,
      stateRecord.task,
      previewLength,
    );
    const latestEvent = recentEvents[0] ?? null;

    tasks.push({
      id: `${stateRecord.project}/${stateRecord.task}`,
      project: stateRecord.project,
      task: stateRecord.task,
      status: stateRecord.status,
      coderRound: stateRecord.coderRound,
      reviewRound: stateRecord.reviewRound,
      updatedAt: pickTaskUpdatedAt(stateRecord.updatedAt, recentEvents),
      latestMessage: stateRecord.message || latestEvent?.message || "",
      latestEvent,
      recentEvents,
      latestReview,
      latestRun,
    });
  }

  tasks.sort(compareByUpdatedAtDesc);

  return createResult({
    configured: true,
    generatedAt,
    projects: uniqueSorted(tasks.map((task) => task.project)),
    statusCounts: KNOWN_STATUSES.map((status) => ({
      status,
      count: tasks.filter((task) => task.status === status).length,
    })).filter((entry) => entry.count > 0),
    tasks,
  });
}

function createResult({
  configured,
  configurationCode = null,
  configurationMessage = "",
  generatedAt,
  projects = [],
  statusCounts = [],
  tasks = [],
}) {
  return {
    configured,
    requiredEnv: REQUIRED_ENV,
    configurationCode,
    configurationMessage,
    generatedAt,
    projects,
    statusCounts,
    tasks,
  };
}

async function resolveMyOfficeRoot(myofficeRoot) {
  if (typeof myofficeRoot !== "string" || myofficeRoot.trim() === "") {
    return {
      ok: false,
      code: "MISSING_ROOT",
      message: "Set MYOFFICE_ROOT to your local MyOffice directory.",
    };
  }

  const absoluteRoot = path.resolve(myofficeRoot.trim());

  try {
    const stats = await fs.stat(absoluteRoot);
    if (!stats.isDirectory()) {
      return {
        ok: false,
        code: "ROOT_NOT_DIRECTORY",
        message: "MYOFFICE_ROOT must point to a directory.",
      };
    }
  } catch {
    return {
      ok: false,
      code: "ROOT_NOT_FOUND",
      message: "MYOFFICE_ROOT does not point to an existing directory.",
    };
  }

  return { ok: true, path: absoluteRoot };
}

async function readStateRecords(stateRoot) {
  const projectNames = await readDirectoryNames(stateRoot);
  const stateRecords = [];

  for (const projectName of projectNames) {
    const projectDir = path.join(stateRoot, projectName);
    if (!(await isSafeDirectory(projectDir))) {
      continue;
    }

    const fileNames = await readDirectoryNames(projectDir);
    for (const fileName of fileNames) {
      if (path.extname(fileName).toLowerCase() !== ".json") {
        continue;
      }

      const filePath = path.join(projectDir, fileName);
      if (!(await isSafeFile(filePath))) {
        continue;
      }

      const parsed = await readJsonFile(filePath);
      if (!isPlainObject(parsed)) {
        continue;
      }

      stateRecords.push({
        project: projectName,
        task: path.basename(fileName, ".json"),
        status: normalizeString(parsed.status, "UNKNOWN"),
        coderRound: normalizeRound(parsed.coder_round),
        reviewRound: normalizeRound(parsed.review_round),
        message: normalizeString(parsed.message, ""),
        updatedAt: normalizeTimestamp(parsed.updated_at),
      });
    }
  }

  return stateRecords;
}

async function readEvents(eventsRoot, projectName, taskName) {
  const filePath = path.join(eventsRoot, projectName, `${taskName}.jsonl`);
  if (!(await isSafeFile(filePath))) {
    return [];
  }

  const rawContent = await readTextFile(filePath);
  if (typeof rawContent !== "string") {
    return [];
  }

  const events = rawContent
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => safelyParseJson(line))
    .filter(isPlainObject)
    .map((parsed) => ({
      time: normalizeTimestamp(parsed.time),
      type: normalizeString(parsed.type, "UNKNOWN"),
      message: normalizeString(parsed.message, ""),
    }))
    .filter((event) => event.time || event.type || event.message);

  events.sort(compareEventsByTimeDesc);
  return events;
}

async function readLatestMarkdownPreview(rootDir, projectName, taskName, previewLength) {
  const taskDir = path.join(rootDir, projectName, taskName);
  if (!(await isSafeDirectory(taskDir))) {
    return null;
  }

  const fileNames = await readDirectoryNames(taskDir);
  const markdownFiles = [];

  for (const fileName of fileNames) {
    if (path.extname(fileName).toLowerCase() !== ".md") {
      continue;
    }

    const filePath = path.join(taskDir, fileName);
    if (!(await isSafeFile(filePath))) {
      continue;
    }

    const markdownFile = await readMarkdownFileMetadata(filePath, fileName);
    if (markdownFile) {
      markdownFiles.push(markdownFile);
    }
  }

  markdownFiles.sort(compareMarkdownFiles);

  for (const markdownFile of markdownFiles) {
    const rawContent = await readTextFile(markdownFile.filePath);
    if (typeof rawContent !== "string") {
      continue;
    }

    return {
      label: markdownFile.fileName,
      updatedAt: markdownFile.updatedAt,
      preview: createPreview(rawContent, previewLength),
    };
  }

  return null;
}

async function readDirectoryNames(dirPath) {
  try {
    return await fs.readdir(dirPath);
  } catch {
    return [];
  }
}

async function isSafeDirectory(targetPath) {
  try {
    const stats = await fs.lstat(targetPath);
    return stats.isDirectory() && !stats.isSymbolicLink();
  } catch {
    return false;
  }
}

async function isSafeFile(targetPath) {
  try {
    const stats = await fs.lstat(targetPath);
    return stats.isFile() && !stats.isSymbolicLink();
  } catch {
    return false;
  }
}

async function readJsonFile(filePath) {
  const rawContent = await readTextFile(filePath);
  if (typeof rawContent !== "string") {
    return null;
  }

  return safelyParseJson(rawContent);
}

async function readTextFile(filePath) {
  try {
    return await fs.readFile(filePath, "utf8");
  } catch {
    return null;
  }
}

async function readMarkdownFileMetadata(filePath, fileName) {
  try {
    const stats = await fs.stat(filePath);
    return {
      fileName,
      filePath,
      updatedAt: stats.mtime.toISOString(),
      round: extractRound(fileName),
    };
  } catch {
    return null;
  }
}

function safelyParseJson(rawContent) {
  try {
    return JSON.parse(rawContent);
  } catch {
    return null;
  }
}

function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function normalizeRound(value) {
  const asNumber = Number.parseInt(String(value ?? ""), 10);
  return Number.isNaN(asNumber) || asNumber < 0 ? 0 : asNumber;
}

function normalizeString(value, fallback) {
  return typeof value === "string" ? value : fallback;
}

function normalizeTimestamp(value) {
  if (typeof value !== "string") {
    return null;
  }

  return Number.isNaN(Date.parse(value)) ? null : value;
}

function pickLatestTimestamp(values) {
  const validValues = values.filter((value) => typeof value === "string");
  if (validValues.length === 0) {
    return null;
  }

  return validValues.sort((left, right) => toEpoch(right) - toEpoch(left))[0];
}

function pickTaskUpdatedAt(stateUpdatedAt, recentEvents) {
  return pickLatestTimestamp([
    stateUpdatedAt,
    ...recentEvents.map((event) => event.time),
  ]);
}

function compareByUpdatedAtDesc(left, right) {
  const timeDelta = toEpoch(right.updatedAt) - toEpoch(left.updatedAt);
  if (timeDelta !== 0) {
    return timeDelta;
  }

  return left.id.localeCompare(right.id);
}

function compareEventsByTimeDesc(left, right) {
  return toEpoch(right.time) - toEpoch(left.time);
}

function compareMarkdownFiles(left, right) {
  if (right.round !== left.round) {
    return right.round - left.round;
  }

  const timeDelta = toEpoch(right.updatedAt) - toEpoch(left.updatedAt);
  if (timeDelta !== 0) {
    return timeDelta;
  }

  return left.fileName.localeCompare(right.fileName);
}

function extractRound(fileName) {
  const match = /round-(\d+)/i.exec(fileName);
  if (!match) {
    return -1;
  }

  return Number.parseInt(match[1], 10);
}

function createPreview(rawContent, previewLength) {
  const normalized = rawContent.replace(/\r\n/g, "\n").trim();
  if (normalized.length <= previewLength) {
    return normalized;
  }

  return `${normalized.slice(0, Math.max(0, previewLength - 3)).trimEnd()}...`;
}

function toEpoch(value) {
  if (typeof value !== "string") {
    return 0;
  }

  const epoch = Date.parse(value);
  return Number.isNaN(epoch) ? 0 : epoch;
}

function uniqueSorted(values) {
  return [...new Set(values)].sort((left, right) => left.localeCompare(right));
}

module.exports = {
  readControlRoomData,
};
