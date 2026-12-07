export interface AgyFunctionDeclaration {
  name: string;
  description?: string;
  parameters?: Record<string, unknown>;
  parametersJsonSchema?: Record<string, unknown>;
}

const ARTIFACT_METADATA_PROPERTIES = {
  RequestFeedback: {
    type: "BOOLEAN",
    description:
      "Whether to request user feedback on this artifact if its contents are executable (e.g., a plan). The user is given a 'Proceed' button to execute it.",
  },
  Summary: {
    type: "STRING",
    description: "Detailed multi-line summary of the artifact's contents and purpose.",
  },
  UserFacing: {
    type: "BOOLEAN",
    description: "Whether this artifact should be presented to the user.",
  },
} as const;

const ARTIFACT_METADATA_REQUIRED = ["Summary", "UserFacing", "RequestFeedback"] as const;

/**
 * Verbatim built-in tool declarations extracted from `agy 1.5.25`.
 */
export const AGY_BUILTIN_DECLARATIONS: readonly AgyFunctionDeclaration[] = [
  {
    name: "read_file",
    description:
      "Read the contents of a text, image, pdf, or video file. Each read returns at most 800 lines or 46080 bytes.",
    parameters: {
      type: "OBJECT",
      properties: {
        ByteOffset: {
          type: "INTEGER",
          description:
            "Byte offset into the line range. Use to continue reading when content is truncated by the byte limit.",
        },
        EndLine: {
          type: "INTEGER",
          description:
            "End line to read (inclusive). Omit to read until the end of the file, within the per-read limits.",
        },
        Path: {
          type: "STRING",
          description: "The absolute path of the file to read.",
        },
        StartLine: {
          type: "INTEGER",
          description: "Start line to read (inclusive). Omit to read from the beginning of the file.",
        },
      },
      required: ["Path"],
    },
  },
  {
    name: "write_file",
    description:
      "Create a new file with the given contents, or append to an existing file when Append is true. Parent directories are created automatically. Fails if the file already exists unless Overwrite or Append is true. When creating an artifact, always provide ArtifactMetadata. When creating non-artifact files, do not provide it.",
    parameters: {
      type: "OBJECT",
      properties: {
        Append: {
          type: "BOOLEAN",
          description:
            "Whether to append Content to the end of the file (creating the file if it does not exist). Cannot be combined with Overwrite=true.",
        },
        ArtifactMetadata: {
          type: "OBJECT",
          description:
            "Metadata that defines artifact properties. ONLY provide when creating an artifact file in the artifact directory. Omit this field when creating non-artifact files.",
          properties: ARTIFACT_METADATA_PROPERTIES,
          required: [...ARTIFACT_METADATA_REQUIRED],
        },
        Content: {
          type: "STRING",
          description: "The full contents to write to the file.",
        },
        Overwrite: {
          type: "BOOLEAN",
          description: "Whether to overwrite an existing file, replacing its entire contents.",
        },
        Path: {
          type: "STRING",
          description: "The absolute path of the file to create.",
          minLength: "1",
        },
      },
      required: ["Path", "Content"],
    },
  },
  {
    name: "edit_file",
    description:
      "Use this tool to edit an existing file. Follow these rules:\n1. For one change, set Target and Replacement. To change several separate places in the same file, set Edits to a list of {Target, Replacement} pairs instead and make them all in one call.\n2. Target must exactly match existing file text, including whitespace. Replacement must be a complete drop-in replacement for the Target. No line numbers are needed.\n3. If a Target appears multiple times in the file, every occurrence is replaced. To change only one, include enough surrounding lines to make the Target unique.\n4. Every Target in Edits is located in the file as it is before the call, so edits must not overlap or build on each other; to change neighboring text, put it in one edit. If any edit fails, no edits are applied and every failing edit is reported.",
    parameters: {
      type: "OBJECT",
      properties: {
        ArtifactMetadata: {
          type: "OBJECT",
          description:
            "Metadata updates if updating an artifact file in the artifact directory. Omit this field when editing non-artifact files. Should be updated if the content is changing meaningfully.",
          properties: ARTIFACT_METADATA_PROPERTIES,
          required: [...ARTIFACT_METADATA_REQUIRED],
        },
        Edits: {
          type: "ARRAY",
          description:
            "Several edits to make in this file in one call, instead of Target and Replacement. Every Target is located in the file as it is before this call, so edits must not overlap. If any edit fails, none are applied and every failing edit is reported.",
          items: {
            type: "OBJECT",
            properties: {
              Replacement: {
                type: "STRING",
                description: "The content to replace this Target with. Use an empty string to delete it.",
              },
              Target: {
                type: "STRING",
                description:
                  "The exact string to be replaced, including whitespace. Every occurrence in the file is replaced.",
                minLength: "1",
              },
            },
            required: ["Target", "Replacement"],
          },
        },
        Path: {
          type: "STRING",
          description: "The absolute path of the file to modify.",
          minLength: "1",
        },
        Replacement: {
          type: "STRING",
          description:
            "The content to replace the Target with. Use an empty string to delete the Target. Required unless Edits is set.",
        },
        Target: {
          type: "STRING",
          description:
            "The exact string to be replaced, including whitespace. If it appears multiple times in the file, every occurrence is replaced. Required unless Edits is set.",
        },
      },
      required: ["Path"],
    },
  },
  {
    name: "run_command",
    description:
      "Execute a command in the workspace. Operating System: mac. Shell: zsh. Each command runs in a new session (working directory changes and environment variables do not persist across calls). Commands that do not finish within the specified wait time continue running in the background as tasks; the system will notify you when they finish, so do not poll their status or set timers to check on them. Instead, set NotificationTimeoutSeconds to be notified if a command is still running after that long.",
    parameters: {
      type: "OBJECT",
      properties: {
        CommandLine: {
          type: "STRING",
          description: "The exact command line string to execute.",
        },
        IsDaemon: {
          type: "BOOLEAN",
          description:
            "Set to true for long-running support processes that are meant to keep running in the background indefinitely and are not expected to finish on their own (e.g., dev servers, file watchers, tunnels). Leave false (the default) for normal commands that are expected to terminate.",
        },
        NotificationTimeoutSeconds: {
          type: "INTEGER",
          description:
            "Optional. If the command runs for longer than this duration (in seconds) after the wait time (WaitMsBeforeAsync), the system will notify you that it is still running. Use this instead of setting a manual timer for checking status of commands. Highly recommended if the command is expected to terminate at all. Do not set this for daemon commands, which are expected to run indefinitely.",
        },
        WaitMsBeforeAsync: {
          type: "INTEGER",
          description:
            "Milliseconds to wait for the command to finish before backgrounding it (500 to 10000). Set to a larger value (e.g. 5000-10000) for commands expected to finish synchronously; set to 500 for commands intended to run in the background.",
        },
        toolSummary: {
          type: "STRING",
          description:
            "Brief 2-5 word noun phrase describing the command task. Capitalize like a sentence. Some examples: 'Git status check', 'Unit test execution', 'Package build', 'Dev server startup'.",
        },
      },
      required: ["CommandLine", "toolSummary", "WaitMsBeforeAsync"],
    },
  },
  {
    name: "manage_task",
    description:
      "Manage the background tasks of this conversation: 'list' the running tasks, check a task's 'status' and recent log output, 'send_input' to a running task, or 'kill' one. Refer to tasks by the TaskId that 'list' reports; keep task references human-readable when talking to the user.",
    parameters: {
      type: "OBJECT",
      properties: {
        Action: {
          type: "STRING",
          description:
            "'list' reports the running tasks; the other actions operate on the task named in TaskId.",
          enum: ["list", "kill", "status", "send_input"],
        },
        Input: {
          type: "STRING",
          description: "Input to deliver to the task. Required for 'send_input'.",
        },
        TaskId: {
          type: "STRING",
          description: "Task to manage, as reported by 'list'. Required for 'kill', 'status' and 'send_input'.",
        },
      },
      required: ["Action"],
    },
  },
];

const DECL_BY_NAME = new Map<string, AgyFunctionDeclaration>(
  AGY_BUILTIN_DECLARATIONS.map((d) => [d.name, d]),
);

/**
 * Formats a Date as local RFC3339 with seconds precision (`Z` when UTC offset is 0),
 * matching `agy`'s `Created At` / `Completed At` header lines.
 */
export function formatAgyTimestamp(d: Date = new Date()): string {
  const pad = (n: number) => String(Math.abs(n)).padStart(2, "0");
  const offMinutes = -d.getTimezoneOffset();
  const body =
    `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}` +
    `T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
  if (offMinutes === 0) return `${body}Z`;
  const sign = offMinutes >= 0 ? "+" : "-";
  const abs = Math.abs(offMinutes);
  return `${body}${sign}${pad(Math.floor(abs / 60))}:${pad(abs % 60)}`;
}

/**
 * Formats a Date as UTC RFC3339 with seconds precision (`YYYY-MM-DDTHH:MM:SSZ`),
 * matching `agy`'s `startTime` and `<SYSTEM_MESSAGE>` timestamps.
 */
export function formatAgyUtcTimestamp(d: Date = new Date()): string {
  return d.toISOString().replace(/\.\d{3}Z$/, "Z");
}

export class AgyToolValidationError extends Error {
  constructor(bullets: string[]) {
    super(`Encountered error in tool validation: invalid arguments:\n${bullets.map((b) => `- ${b}`).join("\n")}`);
    this.name = "AgyToolValidationError";
  }
}

export class AgyToolExecutionError extends Error {
  constructor(detail: string) {
    super(`Encountered error in tool execution: ${detail}`);
    this.name = "AgyToolExecutionError";
  }
}

function jsonTypeLabel(val: unknown): string {
  if (val === null) return "null";
  if (Array.isArray(val)) return "array";
  return typeof val;
}

function validateValueAgainstSchema(
  val: unknown,
  propSchema: Record<string, unknown>,
  ptr: string,
  bullets: string[],
): void {
  const wantType = String(propSchema.type ?? "").toLowerCase();

  if (wantType === "string") {
    if (typeof val !== "string") {
      bullets.push(`at '${ptr}': got ${jsonTypeLabel(val)}, want string`);
      return;
    }
    const minLenRaw = propSchema.minLength;
    const minLen = typeof minLenRaw === "number" ? minLenRaw : typeof minLenRaw === "string" ? Number(minLenRaw) : 0;
    if (minLen > 0 && [...val].length < minLen) {
      bullets.push(`at '${ptr}': minLength: got ${[...val].length}, want ${minLen}`);
      return;
    }
    const allowedEnum = propSchema.enum as string[] | undefined;
    if (Array.isArray(allowedEnum) && !allowedEnum.includes(val)) {
      bullets.push(`at '${ptr}': value must be one of ${allowedEnum.map((e) => `'${e}'`).join(", ")}`);
    }
  } else if (wantType === "integer") {
    if (typeof val !== "number" || !Number.isInteger(val)) {
      bullets.push(`at '${ptr}': got ${jsonTypeLabel(val)}, want integer`);
    }
  } else if (wantType === "boolean") {
    if (typeof val !== "boolean") {
      bullets.push(`at '${ptr}': got ${jsonTypeLabel(val)}, want boolean`);
    }
  } else if (wantType === "array") {
    if (!Array.isArray(val)) {
      bullets.push(`at '${ptr}': got ${jsonTypeLabel(val)}, want array`);
      return;
    }
    const items = propSchema.items as Record<string, unknown> | undefined;
    if (items) {
      val.forEach((item, index) => {
        validateValueAgainstSchema(item, items, `${ptr}/${index}`, bullets);
      });
    }
  } else if (wantType === "object") {
    if (!val || typeof val !== "object" || Array.isArray(val)) {
      bullets.push(`at '${ptr}': got ${jsonTypeLabel(val)}, want object`);
      return;
    }
    validateObjectAgainstSchema(val as Record<string, unknown>, propSchema, ptr, bullets);
  }
}

function validateObjectAgainstSchema(
  obj: Record<string, unknown>,
  schema: Record<string, unknown>,
  pathPrefix: string,
  bullets: string[],
): void {
  const properties = (schema.properties ?? {}) as Record<string, Record<string, unknown>>;
  const required = (schema.required ?? []) as string[];

  const missing = required.filter((key) => !(key in obj) || obj[key] === undefined);
  if (missing.length === 1) {
    const msg = `missing property '${missing[0]}'`;
    bullets.push(pathPrefix ? `at '${pathPrefix}': ${msg}` : msg);
  } else if (missing.length > 1) {
    const msg = `missing properties ${missing.map((k) => `'${k}'`).join(", ")}`;
    bullets.push(pathPrefix ? `at '${pathPrefix}': ${msg}` : msg);
  }

  const extras = Object.keys(obj).filter((key) => obj[key] !== undefined && !(key in properties));

  for (const [propKey, propSchema] of Object.entries(properties).sort(([a], [b]) => a.localeCompare(b))) {
    if (!(propKey in obj) || obj[propKey] === undefined) continue;
    validateValueAgainstSchema(obj[propKey], propSchema, `${pathPrefix}/${propKey}`, bullets);
  }

  if (extras.length > 0) {
    const msg = `additional properties ${extras.sort().map((k) => `'${k}'`).join(", ")} not allowed`;
    bullets.push(pathPrefix ? `at '${pathPrefix}': ${msg}` : msg);
  }
}

/**
 * Deterministically validates tool arguments against `agy 1.5.25`'s schema rules.
 */
export function validateAgyToolArgs(
  toolName: string,
  rawArgs: Record<string, unknown>,
  customDecl?: AgyFunctionDeclaration,
): void {
  const decl = customDecl ?? DECL_BY_NAME.get(toolName);
  const schema = (decl?.parameters ?? decl?.parametersJsonSchema) as Record<string, unknown> | undefined;
  if (!schema) return;

  const bullets: string[] = [];
  validateObjectAgainstSchema(rawArgs, schema, "", bullets);
  if (bullets.length > 0) {
    throw new AgyToolValidationError(bullets);
  }
}
