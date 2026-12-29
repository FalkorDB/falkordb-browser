import { z } from "zod";
// Relative, extension-carrying paths: the schemas are unit-tested under plain
// node, which has no view of the bundler's `@/` alias.
import { UDF_CHAT_MAX_LIBRARIES, UDF_CHAT_MAX_FUNCTIONS_PER_LIBRARY, UDF_CHAT_MAX_NAME_LENGTH } from "../utils.ts";
import {
  VALUE_TYPES,
  VALUE_PATTERNS,
  VALUE_PLACEHOLDERS,
  CALENDAR_DATE_ERROR,
  isCalendarDate,
  type ValueType,
} from "../../lib/graphValues.ts";
import { parseTutorialDemoGraphTtl } from "../../lib/tutorialDemoGraphs.ts";

export const createUser = z.object({
  username: z
    .string({
      error: (issue) => issue.input === undefined ? "Username is required" : "Invalid Username",
    })
    .min(1, "Username cannot be empty"),
  password: z
    .string({
      error: (issue) => issue.input === undefined ? "Password is required" : "Invalid Password",
    })
    .min(1, "Password cannot be empty"),
  role: z
    .string({
      error: (issue) => issue.input === undefined ? "Role is required" : "Invalid Role",
    })
    .min(1, "Role cannot be empty"),
  keys: z
    .array(z.string().min(1, "Key cannot be empty"))
    .optional()
    .default(["*"]),
});

export const deleteUsers = z.object({
  users: z
    .array(
      z.object({
        username: z.string().min(1, "Username cannot be empty"),
      })
    )
    .min(1, "At least one user is required"),
});

export const updateUser = z.object({
  role: z
    .string({
      error: (issue) => issue.input === undefined ? "Role is required" : "Invalid Role",
    })
    .min(1, "Role cannot be empty"),
  keys: z
    .array(z.string().min(1, "Key cannot be empty"))
    .optional(),
  password: z
    .string()
    .refine((value) => value !== "undefined", "Password cannot be the literal undefined")
    .optional(),
});

// Graph schemas
export const renameGraph = z.object({
  sourceName: z
    .string({
      error: (issue) => issue.input === undefined ? "Source name is required" : "Invalid Source name",
    })
    .min(1, "Source name cannot be empty"),
});

export const duplicateGraph = z.object({
  sourceName: z
    .string({
      error: (issue) => issue.input === undefined ? "Source name is required" : "Invalid Source name",
    })
    .min(1, "Source name cannot be empty"),
});

export const expireTutorialGraph = z.object({
  ttl: z
    .number({
      error: (issue) => issue.input === undefined ? "TTL is required" : "Invalid TTL",
    })
    .refine((value) => parseTutorialDemoGraphTtl(value) !== null, "TTL must be a whole number of seconds between 60 and 86400"),
});

export const createGraphElement = z.object({
  type: z.boolean(),
  label: z.array(z.string()),
  attributes: z.array(
    z.tuple([
      z.string().min(1, "Attribute name cannot be empty"),
      z.union([
        z.string().min(1, "Attribute value cannot be empty"),
        z.number(),
        z.boolean(),
      ]),
    ])
  ),
  selectedNodes: z
    .array(
      z.object({
        id: z.number(),
      })
    )
    .optional(),
});

export const deleteGraphElement = z.object({
  type: z.boolean(),
});

export const addGraphElementLabel = z.object({
  label: z
    .string({
      error: (issue) => issue.input === undefined ? "Label is required" : "Invalid Label",
    })
    .min(1, "Label cannot be empty"),
});

export const removeGraphElementLabel = z.object({
  label: z
    .string({
      error: (issue) => issue.input === undefined ? "Label is required" : "Invalid Label",
    })
    .min(1, "Label cannot be empty"),
});

const propertyScalar = z.union([z.string(), z.number(), z.boolean()]);

/** An array of scalars, nested as deep as FalkorDB allows. */
type PropertyArray = (string | number | boolean | PropertyArray)[];

const propertyArray: z.ZodType<PropertyArray> = z.lazy(() =>
  z.array(z.union([propertyScalar, propertyArray])),
);

const attributeText = z.string().min(1, "Attribute value cannot be empty");
const geoPoint = z.object({ latitude: z.number(), longitude: z.number() });

const temporal = (type: keyof typeof VALUE_PATTERNS) =>
  z
    .string()
    .regex(VALUE_PATTERNS[type], `Expected the format ${VALUE_PLACEHOLDERS[type]}`)
    .refine((text) => isCalendarDate(type, text), CALENDAR_DATE_ERROR);

/**
 * What each type needs `value` to hold. The route hands `value` to the Cypher
 * function that builds the type, so a mismatch here is a mismatch the database
 * only finds out about — or, worse, silently stores as something else.
 */
const valueByType: Record<ValueType, z.ZodType> = {
  string: attributeText,
  integer: z.number().int("Value has to be a whole number"),
  float: z.number(),
  boolean: z.boolean(),
  array: propertyArray,
  vector: z.array(z.number()),
  point: geoPoint,
  date: temporal("date"),
  time: temporal("time"),
  datetime: temporal("datetime"),
  duration: temporal("duration"),
};

// Without a type the value is bound as a parameter untouched, so only what a
// parameter can carry on its own gets through — a map never can.
const parameterizedValue = z.union([attributeText, z.number(), z.boolean(), propertyArray]);

export const updateGraphElementAttribute = z
  .object({
    type: z.boolean(),
    // Absent for the primitive types, which need no help from Cypher to be built.
    valueType: z.enum(VALUE_TYPES).optional(),
    value: z.union([
      attributeText,
      z.number(),
      z.boolean(),
      propertyArray,
      geoPoint,
    ]),
  })
  .superRefine(({ value, valueType }, ctx) => {
    const result = (valueType ? valueByType[valueType] : parameterizedValue).safeParse(value);

    if (result.success) return;

    ctx.addIssue({
      code: "custom",
      path: ["value"],
      message: valueType
        ? `${result.error.issues[0].message} for valueType "${valueType}"`
        : result.error.issues[0].message,
    });
  });

export const deleteGraphElementAttribute = z.object({
  type: z.boolean({
    error: (issue) => issue.input === undefined ? "Type is required" : "Invalid Type",
  }),
});

// UDF schemas
export const loadUdf = z.object({
  code: z
    .string({
      error: (issue) => issue.input === undefined ? "Code is required" : "Invalid Code",
    })
    .min(1, "Code cannot be empty"),
  replace: z
    .boolean({
      error: "Invalid Replace value",
    })
    .optional()
    .default(false),
});

export const deleteUdf = z.object({
  name: z
    .string({
      error: (issue) => issue.input === undefined ? "Name is required" : "Invalid Name",
    })
    .min(1, "Name cannot be empty"),
});

// Graph config schemas
export const updateGraphConfig = z.object({
  value: z
    .string({
      error: (issue) => issue.input === undefined ? "Value is required" : "Invalid Value",
    })
    .min(1, "Value cannot be empty"),
});

// Chat schemas
const chatMessage = z.object({
  role: z.string().min(1),
  content: z.string(),
});

export const chatRequest = z.object({
  messages: z
    .array(chatMessage, {
      error: (issue) => issue.input === undefined ? "Messages are required" : "Invalid Messages",
    })
    .min(1, "Messages are required"),
  graphName: z
    .string({
      error: (issue) => issue.input === undefined ? "Graph name is required" : "Invalid Graph name",
    })
    .min(1, "Graph name cannot be empty"),
  key: z
    .string({
      error: "Invalid API key",
    })
    .optional()
    .default(""),
  model: z
    .string({
      error: (issue) => issue.input === undefined ? "Model is required" : "Invalid Model",
    })
    .min(1, "Model cannot be empty"),
  cypherOnly: z
    .boolean({
      error: "Invalid Cypher Only value",
    })
    .optional()
    .default(false),
  modelSource: z
    .enum(["api-key", "local"])
    .optional()
    .default("api-key"),
  localProvider: z
    .enum(["ollama", "lmstudio"])
    .optional()
    .default("ollama"),
  localEndpoint: z
    .string()
    .optional()
    .default(""),
  // Caller-supplied UDF catalog (from the already-discovered, capability-gated UDFContext). These
  // `.max(...)` limits are a hard server-side contract: an oversized/untrusted payload is rejected
  // (400) rather than inflating the prompt. The client clamps to the same limits (see app/utils.ts)
  // before sending, so a legitimately large catalog degrades to a bounded subset instead of 400-ing.
  // Names only — signatures/descriptions are intentionally not accepted from the client (prompt-injection surface).
  udfs: z
    .array(
      z.object({
        name: z.string().trim().min(1).max(UDF_CHAT_MAX_NAME_LENGTH).regex(/^[A-Za-z_][A-Za-z0-9_.]*$/, "Invalid UDF library name"),
        functions: z
          .array(
            z.object({
              name: z.string().trim().min(1).max(UDF_CHAT_MAX_NAME_LENGTH).regex(/^[A-Za-z_][A-Za-z0-9_.]*$/, "Invalid UDF function name"),
            }),
          )
          .max(UDF_CHAT_MAX_FUNCTIONS_PER_LIBRARY),
      }),
    )
    .max(UDF_CHAT_MAX_LIBRARIES)
    .optional(),
});

export const fixRequest = z.object({
  query: z
    .string({
      error: (issue) => issue.input === undefined ? "Query is required" : "Invalid Query",
    })
    .trim()
    .min(1, "Query cannot be empty")
    .max(8192, "Query is too long"),
  errorMessage: z
    .string({
      error: (issue) => issue.input === undefined ? "Error message is required" : "Invalid Error message",
    })
    .trim()
    .min(1, "Error message cannot be empty")
    .max(4096, "Error message is too long"),
  graphName: z
    .string({ error: "Invalid Graph name" })
    .trim()
    .max(255, "Graph name is too long")
    .optional(),
  hint: z
    .string()
    .max(1024, "Hint is too long")
    .optional(),
  key: z
    .string({ error: "Invalid API key" })
    .max(1024, "API key is too long")
    .optional()
    .default(""),
  model: z
    .string({
      error: (issue) => issue.input === undefined ? "Model is required" : "Invalid Model",
    })
    .trim()
    .min(1, "Model cannot be empty")
    .max(256, "Model is too long"),
  modelSource: z
    .enum(["api-key", "local"])
    .optional()
    .default("api-key"),
  localProvider: z
    .enum(["ollama", "lmstudio"])
    .optional()
    .default("ollama"),
  localEndpoint: z
    .string()
    .max(2048, "Local endpoint is too long")
    .optional()
    .default(""),
});

export const optimizeRequest = z.object({
  query: z.string().trim().min(1, "Query cannot be empty").max(8192, "Query is too long"),
  guidance: z.string().trim().max(2000, "Optimization guidance is too long").optional(),
  graphName: z.string().min(1, "Graph name is required").max(255, "Graph name is too long"),
  key: z.string().max(1024, "API key is too long").optional().default(""),
  model: z.string().trim().min(1, "Model cannot be empty").max(256, "Model is too long"),
  modelSource: z.enum(["api-key", "local"]).optional().default("api-key"),
  localProvider: z.enum(["ollama", "lmstudio"]).optional().default("ollama"),
  localEndpoint: z.string().max(2048, "Local endpoint is too long").optional(),
});

// Auth schemas
// Both mTLS fields carry base64 of a PEM file, produced by FileReader on the
// client, and are decoded again before they reach the TLS socket. Pinning the
// alphabet rejects anything else here, where the field can be named, rather
// than letting it decode to garbage and fail inside the handshake.
const BASE64_PEM = /^[A-Za-z0-9+/]+={0,2}$/;

// mTLS material is only usable as a PAIR, and only under TLS. A certificate without
// its key (or either with tls off) cannot open a connection, and without this it fails
// far away in the TLS handshake with an opaque error instead of here, naming the field.
const requireMtlsPair = (
  // tls arrives as a string on the login schema and as string | boolean on
  // addConnection, so both spellings of "on" have to count. url is only modelled
  // by the credentials provider; the route schemas leave it undefined.
  v: { tls?: string | boolean; cert?: string; key?: string; url?: string },
  ctx: z.RefinementCtx
) => {
  if (!!v.cert !== !!v.key) {
    ctx.addIssue({
      code: "custom",
      path: [v.cert ? "key" : "cert"],
      message: "Client certificate and client key must be provided together",
    });
  }
  if ((v.cert || v.key) && !(v.tls === "true" || v.tls === true)) {
    ctx.addIssue({
      code: "custom",
      path: ["tls"],
      message: "Client certificate authentication requires TLS to be enabled",
    });
  }
  // A URL login builds its socket options from the URL alone, so a certificate
  // handed alongside one would be dropped without a word.
  if ((v.cert || v.key) && v.url) {
    ctx.addIssue({
      code: "custom",
      path: ["url"],
      message:
        "Client certificate authentication is not supported with a connection URL",
    });
  }
};

// next-auth serialises an absent credential, so the literal "undefined" reaches
// authorize() as a value and has to count as absent.
const optionalCredential = (inner: z.ZodString) =>
  z.preprocess(
    (v) => (v === "" || v === "undefined" ? undefined : v),
    inner.optional()
  );

// Longest token lifetime allowed, shared by ttlSeconds and expiresAt: 366 days.
export const MAX_TOKEN_TTL_SECONDS = 31622400;

const isoDateTime = z.iso.datetime({ offset: true });

const hasValidCalendarDate = (value: string) => {
  const year = Number(value.slice(0, 4));
  const month = Number(value.slice(5, 7));
  const day = Number(value.slice(8, 10));
  const leapYear = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const daysInMonth = [
    31,
    leapYear ? 29 : 28,
    31,
    30,
    31,
    30,
    31,
    31,
    30,
    31,
    30,
    31,
  ][month - 1];

  return daysInMonth !== undefined && day <= daysInMonth;
};

const tokenExpirationDate = z
  .string({ error: "Invalid expiration date" })
  .superRefine((value, ctx) => {
    if (!hasValidCalendarDate(value) || !isoDateTime.safeParse(value).success) {
      ctx.addIssue({ code: "custom", message: "Invalid expiration date" });
      return;
    }

    if (Date.parse(value) > Date.now() + MAX_TOKEN_TTL_SECONDS * 1000) {
      ctx.addIssue({
        code: "custom",
        message: "Expiration date cannot be more than 1 year in the future",
      });
    }
  });

// signIn() posts straight to the Auth.js callback, so the credentials provider is
// the one connection entry point with no route schema in front of it. Validating
// here is what gives that path the same checks the route schemas below apply to
// every other way a certificate can arrive.
export const authCredentials = z
  .object({
    tls: z.union([z.string(), z.boolean()]).optional(),
    url: optionalCredential(z.string()),
    cert: optionalCredential(
      z.string().regex(BASE64_PEM, "Client certificate must be base64-encoded")
    ),
    key: optionalCredential(
      z.string().regex(BASE64_PEM, "Client key must be base64-encoded")
    ),
  })
  .superRefine(requireMtlsPair);

export const login = z.object({
  username: z
    .string({
      error: "Invalid Username",
    })
    .min(1, "Username cannot be empty")
    .optional(),
  password: z
    .string({
      error: "Invalid Password",
    })
    .min(1, "Password cannot be empty")
    .optional(),
  host: z
    .string({
      error: "Invalid Host",
    })
    .min(1, "Host cannot be empty")
    .default("localhost"),
  port: z
    .string({
      error: "Invalid Port",
    })
    .min(1, "Port cannot be empty")
    .default("6379"),
  tls: z
    .string({
      error: "Invalid TLS value",
    })
    .min(1, "TLS value cannot be empty")
    .default("false"),
  ca: z
    .string({
      error: "Invalid CA certificate",
    })
    .min(1, "CA certificate cannot be empty")
    .optional(),
  cert: z
    .string({
      error: "Invalid client certificate",
    })
    .min(1, "Client certificate cannot be empty")
    .regex(BASE64_PEM, "Client certificate must be base64-encoded")
    .optional(),
  key: z
    .string({
      error: "Invalid client key",
    })
    .min(1, "Client key cannot be empty")
    .regex(BASE64_PEM, "Client key must be base64-encoded")
    .optional(),
  name: z
    .string({
      error: "Invalid token name",
    })
    .optional(),
  expiresAt: tokenExpirationDate.nullable().optional(),
  ttlSeconds: z
    .number({
      error: "Invalid TTL value",
    })
    .optional(),
}).superRefine(requireMtlsPair);

export const revokeToken = z.object({
  token: z
    .string({
      error: (issue) => issue.input === undefined ? "Token is required" : "Invalid Token",
    })
    .min(1, "Token cannot be empty"),
});

// Validation helper function
export function validateBody<T extends z.ZodTypeAny>(
  schema: T,
  data: unknown
): { success: true; data: z.output<T> } | { success: false; error: string } {
  try {
    const result = schema.parse(data);
    return { success: true, data: result };
  } catch (error) {
    if (error instanceof z.ZodError) {
      const errorMessage = error.issues
        .map((err) => `${err.path.join(".")}: ${err.message}`)
        .join(", ");
      return { success: false, error: errorMessage };
    }
    return { success: false, error: "Validation failed" };
  }
}

// Connection schemas
export const addConnection = z.object({
  host: z
    .string({ error: "Invalid Host" })
    .optional(),
  port: z
    .union([z.string(), z.number()])
    .optional(),
  username: z
    .string({ error: "Invalid Username" })
    .optional(),
  password: z
    .string({ error: "Invalid Password" })
    .optional(),
  tls: z
    .union([z.boolean(), z.string()])
    .optional(),
  ca: z
    .string({ error: "Invalid CA certificate" })
    .optional(),
  cert: z
    .string({ error: "Invalid client certificate" })
    .regex(BASE64_PEM, "Client certificate must be base64-encoded")
    .optional(),
  key: z
    .string({ error: "Invalid client key" })
    .regex(BASE64_PEM, "Client key must be base64-encoded")
    .optional(),
}).superRefine(requireMtlsPair);

// Token creation schema
export const createToken = z.object({
  name: z
    .string({ error: "Invalid token name" })
    .min(1, "Token name cannot be empty")
    .default("API Token"),
  expiresAt: tokenExpirationDate.nullable().optional().default(null),
  ttlSeconds: z
    .number({ error: "Invalid TTL value" })
    .min(1, "TTL must be at least 1 second")
    .max(MAX_TOKEN_TTL_SECONDS, "TTL cannot exceed 1 year")
    .optional(),
});
