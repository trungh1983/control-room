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
const SENSITIVE_QUOTED_ASSIGNMENT_PATTERN =
  /\b([A-Z0-9_]*(?:API[_-]?KEY|TOKEN|SECRET|PASSWORD|PASSWD|ACCESS[_-]?KEY|PRIVATE[_-]?KEY)[A-Z0-9_]*)\b(\s*[:=]\s*)(?:"[^"\r\n]*"|'[^'\r\n]*'|`[^`\r\n]*`)/gi;
const SENSITIVE_ASSIGNMENT_PATTERN =
  /\b([A-Z0-9_]*(?:API[_-]?KEY|TOKEN|SECRET|PASSWORD|PASSWD|ACCESS[_-]?KEY|PRIVATE[_-]?KEY)[A-Z0-9_]*)\b(\s*[:=]\s*)([^\s,;]+)/gi;
const AUTHORIZATION_BEARER_PATTERN =
  /\b(Authorization\s*:\s*Bearer\s+)([^\s,;]+)/gi;
const PRIVATE_KEY_BLOCK_PATTERN =
  /-----BEGIN [^-]*PRIVATE KEY-----[\s\S]*?-----END [^-]*PRIVATE KEY-----/g;
const WELL_KNOWN_SECRET_PATTERNS = [
  /\bsk-(?:live|proj|test|prod)?[A-Za-z0-9_-]{8,}\b/g,
  /\bgh[oprsu]_[A-Za-z0-9]{12,}\b/g,
  /\bgithub_pat_[A-Za-z0-9_]{20,}\b/g,
  /\bAKIA[0-9A-Z]{16}\b/g,
  /\bAIza[0-9A-Za-z\-_]{20,}\b/g,
];
const QUOTED_ABSOLUTE_PATH_PATTERN = /(["'`])((?:[A-Za-z]:[\\/]|\\\\|\/)[^"'`\r\n<>|]+?)\1/g;
const WINDOWS_FILE_PATH_WITH_SPACES_PATTERN =
  /[A-Za-z]:[\\/](?:[^\\/\r\n"'`<>|]+[\\/])*[^\\/\r\n"'`<>|]*\.[^\s\\/\r\n"'`<>|]+/g;
const UNC_FILE_PATH_WITH_SPACES_PATTERN =
  /\\\\[^\\/\r\n"'`<>|]+[\\/](?:[^\\/\r\n"'`<>|]+[\\/])*[^\\/\r\n"'`<>|]*\.[^\s\\/\r\n"'`<>|]+/g;
const WINDOWS_ABSOLUTE_PATH_PATTERN =
  /[A-Za-z]:[\\/](?:[^\\/\r\n"'`<>|]+[\\/])*[^\s\\/\r\n"'`<>|]+/g;
const UNC_ABSOLUTE_PATH_PATTERN =
  /\\\\[^\\/\r\n"'`<>|]+[\\/](?:[^\\/\r\n"'`<>|]+[\\/])*[^\s\\/\r\n"'`<>|]+/g;
const POSIX_PATH_SEGMENT_PATTERN = `[^/\\s"'\\\`<>|]+(?: [^/\\s"'\\\`<>|]+)*`;
const POSIX_ABSOLUTE_PATH_PATTERN = new RegExp(
  `(?:^|(?<=[\\s([{\\n:=]))(\\/(?:${POSIX_PATH_SEGMENT_PATTERN}\\/)*${POSIX_PATH_SEGMENT_PATTERN})`,
  "g",
);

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
  const sanitizeText = (value) => sanitizePayloadText(value, rootPath);
  const stateRoot = path.join(rootPath, "state");
  const eventsRoot = path.join(rootPath, "events");
  const reviewsRoot = path.join(rootPath, "reviews");
  const runsRoot = path.join(rootPath, "runs");

  const stateRecords = await readStateRecords(rootPath, stateRoot, sanitizeText);
  const tasks = [];

  for (const stateRecord of stateRecords) {
    const recentEvents = await readEvents(
      rootPath,
      eventsRoot,
      stateRecord.project,
      stateRecord.task,
      sanitizeText,
    );
    const latestReview = await readLatestMarkdownPreview(
      rootPath,
      reviewsRoot,
      stateRecord.project,
      stateRecord.task,
      previewLength,
      sanitizeText,
    );
    const latestRun = await readLatestMarkdownPreview(
      rootPath,
      runsRoot,
      stateRecord.project,
      stateRecord.task,
      previewLength,
      sanitizeText,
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
      latestMessage: pickTaskLatestMessage(stateRecord, latestEvent),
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

  try {
    return { ok: true, path: await fs.realpath(absoluteRoot) };
  } catch {
    return { ok: true, path: absoluteRoot };
  }
}

async function readStateRecords(rootPath, stateRoot, sanitizeText) {
  const projectNames = await readDirectoryNames(rootPath, stateRoot);
  const stateRecords = [];

  for (const projectName of projectNames) {
    const projectDir = path.join(stateRoot, projectName);
    if (!(await isSafeDirectory(rootPath, projectDir))) {
      continue;
    }

    const fileNames = await readDirectoryNames(rootPath, projectDir);
    for (const fileName of fileNames) {
      if (path.extname(fileName).toLowerCase() !== ".json") {
        continue;
      }

      const filePath = path.join(projectDir, fileName);
      if (!(await isSafeFile(rootPath, filePath))) {
        continue;
      }

      const normalizedRecord = normalizeStateRecord(
        await readJsonFile(rootPath, filePath),
        projectName,
        path.basename(fileName, ".json"),
        sanitizeText,
      );
      if (normalizedRecord) {
        stateRecords.push(normalizedRecord);
      }
    }
  }

  return stateRecords;
}

async function readEvents(rootPath, eventsRoot, projectName, taskName, sanitizeText) {
  const filePath = path.join(eventsRoot, projectName, `${taskName}.jsonl`);
  if (!(await isSafeFile(rootPath, filePath))) {
    return [];
  }

  const rawContent = await readTextFile(rootPath, filePath);
  if (typeof rawContent !== "string") {
    return [];
  }

  const events = rawContent
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => safelyParseJson(line))
    .map((parsed) => normalizeEventRecord(parsed, sanitizeText))
    .filter(Boolean);

  events.sort(compareEventsByTimeDesc);
  return events;
}

async function readLatestMarkdownPreview(
  rootPath,
  rootDir,
  projectName,
  taskName,
  previewLength,
  sanitizeText,
) {
  const taskDir = path.join(rootDir, projectName, taskName);
  if (!(await isSafeDirectory(rootPath, taskDir))) {
    return null;
  }

  const fileNames = await readDirectoryNames(rootPath, taskDir);
  const markdownFiles = [];

  for (const fileName of fileNames) {
    if (path.extname(fileName).toLowerCase() !== ".md") {
      continue;
    }

    const filePath = path.join(taskDir, fileName);
    if (!(await isSafeFile(rootPath, filePath))) {
      continue;
    }

    const markdownFile = await readMarkdownFileMetadata(
      rootPath,
      filePath,
      fileName,
    );
    if (markdownFile) {
      markdownFiles.push(markdownFile);
    }
  }

  markdownFiles.sort(compareMarkdownFiles);

  for (const markdownFile of markdownFiles) {
    const rawContent = await readTextFile(rootPath, markdownFile.filePath);
    if (typeof rawContent !== "string") {
      continue;
    }

    return {
      label: sanitizeText(markdownFile.fileName),
      updatedAt: markdownFile.updatedAt,
      preview: createPreview(sanitizeText(rawContent), previewLength),
    };
  }

  return null;
}

async function readDirectoryNames(rootPath, dirPath) {
  const openedDirectory = await openValidatedPathHandle(
    rootPath,
    dirPath,
    "directory",
  );
  if (!openedDirectory) {
    return [];
  }

  try {
    const fileNames = await fs.readdir(openedDirectory.path);
    const revalidatedDirectory = await validateHandleTargetPath(
      rootPath,
      openedDirectory.path,
      "directory",
      openedDirectory.stats,
    );
    return revalidatedDirectory ? fileNames : [];
  } catch {
    return [];
  } finally {
    await closeFileHandleQuietly(openedDirectory.handle);
  }
}

async function isSafeDirectory(rootPath, targetPath) {
  return Boolean(await inspectContainedPath(rootPath, targetPath, "directory"));
}

async function isSafeFile(rootPath, targetPath) {
  return Boolean(await inspectContainedPath(rootPath, targetPath, "file"));
}

async function readJsonFile(rootPath, filePath) {
  const rawContent = await readTextFile(rootPath, filePath);
  if (typeof rawContent !== "string") {
    return null;
  }

  return safelyParseJson(rawContent);
}

async function readTextFile(rootPath, filePath) {
  const openedFile = await openValidatedPathHandle(rootPath, filePath, "file");
  if (!openedFile) {
    return null;
  }

  try {
    return await openedFile.handle.readFile({ encoding: "utf8" });
  } catch {
    return null;
  } finally {
    await closeFileHandleQuietly(openedFile.handle);
  }
}

async function readMarkdownFileMetadata(rootPath, filePath, fileName) {
  const openedFile = await openValidatedPathHandle(rootPath, filePath, "file");
  if (!openedFile) {
    return null;
  }

  try {
    return {
      fileName,
      filePath,
      updatedAt: openedFile.stats.mtime.toISOString(),
      round: extractRound(fileName),
    };
  } catch {
    return null;
  } finally {
    await closeFileHandleQuietly(openedFile.handle);
  }
}

async function openValidatedPathHandle(rootPath, targetPath, expectedType) {
  const absoluteTarget = path.resolve(targetPath);
  if (!isPathWithinRoot(rootPath, absoluteTarget)) {
    return null;
  }

  let handle = null;
  let keepHandleOpen = false;

  try {
    handle = await fs.open(absoluteTarget, "r");
    const handleStats = await handle.stat();
    if (!matchesExpectedType(handleStats, expectedType)) {
      return null;
    }

    const validatedTarget = await validateHandleTargetPath(
      rootPath,
      absoluteTarget,
      expectedType,
      handleStats,
    );
    if (!validatedTarget) {
      return null;
    }

    keepHandleOpen = true;
    return {
      handle,
      path: absoluteTarget,
      realPath: validatedTarget.realPath,
      stats: handleStats,
    };
  } catch {
    return null;
  } finally {
    if (handle && handle.fd !== -1 && !keepHandleOpen) {
      await closeFileHandleQuietly(handle);
    }
  }
}

async function validateHandleTargetPath(rootPath, targetPath, expectedType, handleStats) {
  try {
    const realPath = await fs.realpath(targetPath);
    if (!isPathWithinRoot(rootPath, realPath)) {
      return null;
    }

    const currentStats = await fs.stat(targetPath);
    if (!matchesExpectedType(currentStats, expectedType)) {
      return null;
    }

    if (!hasSameFileIdentity(handleStats, currentStats)) {
      return null;
    }

    return {
      realPath,
      stats: currentStats,
    };
  } catch {
    return null;
  }
}

async function inspectContainedPath(rootPath, targetPath, expectedType) {
  const absoluteTarget = path.resolve(targetPath);
  if (!isPathWithinRoot(rootPath, absoluteTarget)) {
    return null;
  }

  try {
    const stats = await fs.lstat(absoluteTarget);
    if (stats.isSymbolicLink()) {
      return null;
    }

    if (!matchesExpectedType(stats, expectedType)) {
      return null;
    }

    const realPath = await fs.realpath(absoluteTarget);
    if (!isPathWithinRoot(rootPath, realPath)) {
      return null;
    }

    return {
      path: absoluteTarget,
      realPath,
    };
  } catch {
    return null;
  }
}

function matchesExpectedType(stats, expectedType) {
  if (expectedType === "directory") {
    return stats.isDirectory();
  }

  if (expectedType === "file") {
    return stats.isFile();
  }

  return false;
}

function isPathWithinRoot(rootPath, candidatePath) {
  const relativePath = path.relative(rootPath, candidatePath);
  return (
    relativePath === "" ||
    (!relativePath.startsWith("..") && !path.isAbsolute(relativePath))
  );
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

function normalizeStateRecord(parsed, projectName, taskName, sanitizeText) {
  if (!isPlainObject(parsed)) {
    return null;
  }

  const status = normalizeRequiredString(parsed.status);
  if (!status) {
    return null;
  }

  return {
    project: projectName,
    task: taskName,
    status,
    coderRound: normalizeRound(parsed.coder_round),
    reviewRound: normalizeRound(parsed.review_round),
    message: sanitizeText(normalizeString(parsed.message, "")),
    updatedAt: normalizeTimestamp(parsed.updated_at),
  };
}

function normalizeEventRecord(parsed, sanitizeText) {
  if (!isPlainObject(parsed)) {
    return null;
  }

  const time = normalizeTimestamp(parsed.time);
  const type = normalizeRequiredString(parsed.type);
  if (!time || !type) {
    return null;
  }

  return {
    time,
    type,
    message: sanitizeText(normalizeString(parsed.message, "")),
  };
}

function normalizeRound(value) {
  const asNumber = Number.parseInt(String(value ?? ""), 10);
  return Number.isNaN(asNumber) || asNumber < 0 ? 0 : asNumber;
}

function normalizeRequiredString(value) {
  if (typeof value !== "string") {
    return null;
  }

  const normalized = value.trim();
  return normalized === "" ? null : normalized;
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

function pickTaskLatestMessage(stateRecord, latestEvent) {
  if (!latestEvent) {
    return stateRecord.message || "";
  }

  if (toEpoch(latestEvent.time) > toEpoch(stateRecord.updatedAt)) {
    return latestEvent.message || stateRecord.message || "";
  }

  return stateRecord.message || latestEvent.message || "";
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

function sanitizePayloadText(value, rootPath) {
  if (typeof value !== "string" || value === "") {
    return "";
  }

  let sanitized = value;
  sanitized = sanitized.replace(
    PRIVATE_KEY_BLOCK_PATTERN,
    "[REDACTED_PRIVATE_KEY]",
  );
  sanitized = sanitized.replace(
    AUTHORIZATION_BEARER_PATTERN,
    "$1[REDACTED]",
  );
  sanitized = sanitized.replace(
    SENSITIVE_QUOTED_ASSIGNMENT_PATTERN,
    "$1$2[REDACTED]",
  );
  sanitized = sanitized.replace(
    SENSITIVE_ASSIGNMENT_PATTERN,
    "$1$2[REDACTED]",
  );

  for (const pattern of WELL_KNOWN_SECRET_PATTERNS) {
    sanitized = sanitized.replace(pattern, "[REDACTED]");
  }

  sanitized = sanitized.replace(
    QUOTED_ABSOLUTE_PATH_PATTERN,
    (match, quote, candidate) => {
      const replacement = toSanitizedPathLabel(candidate, rootPath);
      return replacement ? `${quote}${replacement}${quote}` : match;
    },
  );
  sanitized = sanitized.replace(
    WINDOWS_FILE_PATH_WITH_SPACES_PATTERN,
    (match) => sanitizeAbsolutePathMatch(match, rootPath),
  );
  sanitized = sanitized.replace(
    UNC_FILE_PATH_WITH_SPACES_PATTERN,
    (match) => sanitizeAbsolutePathMatch(match, rootPath),
  );
  sanitized = sanitized.replace(
    WINDOWS_ABSOLUTE_PATH_PATTERN,
    (match) => sanitizeAbsolutePathMatch(match, rootPath),
  );
  sanitized = sanitized.replace(
    UNC_ABSOLUTE_PATH_PATTERN,
    (match) => sanitizeAbsolutePathMatch(match, rootPath),
  );
  sanitized = sanitized.replace(
    POSIX_ABSOLUTE_PATH_PATTERN,
    (_, candidate) => sanitizeAbsolutePathMatch(candidate, rootPath),
  );

  return sanitized;
}

function sanitizeAbsolutePathMatch(candidate, rootPath) {
  const { value, trailing } = splitTrailingPunctuation(candidate);
  const replacement = toSanitizedPathLabel(value, rootPath);
  return replacement ? `${replacement}${trailing}` : candidate;
}

function splitTrailingPunctuation(value) {
  const trailingMatch = value.match(/[.,;!?)]*$/);
  const trailing = trailingMatch ? trailingMatch[0] : "";
  if (!trailing) {
    return { value, trailing: "" };
  }

  return {
    value: value.slice(0, -trailing.length),
    trailing,
  };
}

function toSanitizedPathLabel(candidate, rootPath) {
  const style = detectPathStyle(candidate);
  if (!style) {
    return null;
  }

  const pathApi = style === "win32" ? path.win32 : path.posix;
  const normalizedCandidate = normalizeAbsolutePath(candidate, style);
  const normalizedRoot = normalizeAbsolutePath(rootPath, style);
  if (!normalizedCandidate) {
    return null;
  }

  if (normalizedRoot) {
    const relativePath = pathApi.relative(normalizedRoot, normalizedCandidate);
    if (relativePath === "") {
      return "MYOFFICE_ROOT";
    }

    if (relativePath && !relativePath.startsWith("..") && !pathApi.isAbsolute(relativePath)) {
      const separator = style === "win32" ? "\\" : "/";
      return `MYOFFICE_ROOT${separator}${relativePath}`;
    }
  }

  return "[REDACTED_PATH]";
}

function detectPathStyle(value) {
  if (/^(?:[A-Za-z]:[\\/]|\\\\)/.test(value)) {
    return "win32";
  }

  if (value.startsWith("/")) {
    return "posix";
  }

  return null;
}

function normalizeAbsolutePath(value, style) {
  if (style === "win32") {
    if (!/^(?:[A-Za-z]:[\\/]|\\\\)/.test(value)) {
      return null;
    }

    return path.win32.normalize(value.replace(/\//g, "\\"));
  }

  if (!value.startsWith("/")) {
    return null;
  }

  return path.posix.normalize(value);
}

function hasSameFileIdentity(leftStats, rightStats) {
  const leftInode = normalizeComparableNumber(leftStats?.ino);
  const rightInode = normalizeComparableNumber(rightStats?.ino);
  if (leftInode !== null && rightInode !== null) {
    return leftInode === rightInode;
  }

  return (
    leftStats?.mode === rightStats?.mode &&
    leftStats?.size === rightStats?.size &&
    leftStats?.mtimeMs === rightStats?.mtimeMs &&
    leftStats?.ctimeMs === rightStats?.ctimeMs
  );
}

function normalizeComparableNumber(value) {
  if (typeof value === "bigint") {
    return value;
  }

  if (typeof value === "number" && Number.isSafeInteger(value) && value >= 0) {
    return BigInt(value);
  }

  return null;
}

async function closeFileHandleQuietly(handle) {
  try {
    await handle.close();
  } catch {
    // Ignore close failures while unwinding filesystem races.
  }
}

function uniqueSorted(values) {
  return [...new Set(values)].sort((left, right) => left.localeCompare(right));
}

module.exports = {
  readControlRoomData,
};
