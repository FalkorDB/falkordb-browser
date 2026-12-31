// Complete Swagger specification for FalkorDB Browser API
const swaggerSpec = {
  openapi: "3.0.0",
  info: {
    title: "FalkorDB Browser API",
    version: "1.4.6",
    description: "REST API for FalkorDB Browser - Graph Database Management Interface.\n\nThe former `/api/app-links` and `/api/app-download/android` endpoints have been removed. App installers are available through GitHub release notes.\n\nFor a signed-in session or an existing token, an endpoint that uses a database connection answers 503 when that database cannot be reached or the caller's role in it cannot be checked. The session or token stays valid; try again. An endpoint that answers with Server-Sent Events may already have started its 200 response; it then sends this status in an `error` event.\n\nA request body may be up to 10 MB for a Cypher query (`POST /api/graph/{graph}` and `/api/graph/{graph}/profile`), 64 KB for `/api/chat/fix` and `/api/chat/optimize`, and 1 MB for other requests; a larger one is answered with 413. File uploads have their own limits.\n\nWhen API tokens are stored in FalkorDB, the graph name that holds them (`PAT_FALKORDB_GRAPH_NAME`, default `token_management`) is reserved on every connection: it is not listed, and every `/api/graph/{graph}` route answers 404 `{\"message\":\"Graph not found\"}` for it.",
  },
  components: {
    securitySchemes: {
      bearerAuth: {
        type: "http",
        scheme: "bearer",
        bearerFormat: "JWT",
        description: "JWT token obtained from the login endpoint",
      },
      sessionCookie: {
        type: "apiKey",
        in: "cookie",
        name: "authjs.session-token",
        description: "Browser session cookie on HTTP deployments",
      },
      sessionCookieSecure: {
        type: "apiKey",
        in: "cookie",
        name: "__Secure-authjs.session-token",
        description: "Browser session cookie on HTTPS deployments",
      },
    },
    schemas: {
      SessionConnection: {
        type: "object",
        required: ["id", "role", "host", "port", "tls"],
        properties: {
          id: { type: "string" },
          username: { type: "string" },
          role: { type: "string", enum: ["Admin", "Read-Write", "Read-Only"] },
          host: { type: "string" },
          port: { type: "integer" },
          tls: { type: "boolean" },
          ca: { type: "string" },
          cert: { type: "string" },
        },
      },
      AddConnectionError: {
        type: "object",
        required: ["message", "code"],
        properties: {
          code: {
            type: "string",
            enum: ["credentials_required", "invalid_credentials", "connection_failed"],
          },
          message: {
            type: "string",
            enum: [
              "This database requires credentials. Please enter your username and password.",
              "Invalid credentials. Please check your username and password.",
              "Could not connect to the database. Please check your connection settings and server logs.",
            ],
          },
        },
      },
    },
  },
  security: [
    {
      bearerAuth: [],
    },
  ],
  tags: [
    {
      name: "Authentication",
      description: "Authentication and authorization endpoints",
    },
    {
      name: "Graph",
      description: "Graph management and query endpoints",
    },
    {
      name: "AI Assistance",
      description: "AI-assisted Cypher query analysis and repair",
    },
    // {
    //   name: "Schema",
    //   description: "Schema management endpoints",
    // },
    {
      name: "Configurations",
      description: "Database configuration management endpoints",
    },
    {
      name: "Users",
      description: "User management endpoints",
    },
    {
      name: "Status",
      description: "Health check and status endpoints",
    }
  ],
  paths: {
    "/api/auth/migrate-session": {
      post: {
        tags: ["Authentication"],
        summary: "Validate the session's stored active connection",
        description: "Compatibility endpoint: returns an existing usable connection owned by this session. Never recreates a missing or revoked connection and never connects to the user's database. Cookie requests require a trusted Origin or same-origin Fetch Metadata.",
        security: [{ sessionCookie: [] }, { sessionCookieSecure: [] }],
        responses: {
          "200": {
            description: "The stored connection remains usable",
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  required: ["connection"],
                  properties: { connection: { $ref: "#/components/schemas/SessionConnection" } },
                },
              },
            },
          },
          "401": {
            description: "No usable stored active connection; sign in again",
            headers: {
              "X-Session-Invalid": { schema: { type: "string", enum: ["1"] } },
            },
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  required: ["message", "code"],
                  properties: {
                    message: { type: "string", enum: ["No active connection. Please sign in again."] },
                    code: { type: "string", enum: ["SESSION_INVALID"] },
                  },
                },
              },
            },
          },
          "400": { description: "Untrusted request origin" },
          "500": { description: "Stored connection validation failed" },
        },
      },
    },
    "/api/connections": {
      get: {
        tags: ["Authentication"],
        summary: "List the current session's connections",
        security: [{ sessionCookie: [] }, { sessionCookieSecure: [] }],
        responses: {
          "200": {
            description: "Stored connections",
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  required: ["connections"],
                  properties: {
                    connections: { type: "array", items: { $ref: "#/components/schemas/SessionConnection" } },
                  },
                },
              },
            },
          },
          "401": { description: "Not authenticated" },
          "400": { description: "Untrusted request origin" },
          "500": { description: "Internal server error" },
        },
      },
      post: {
        tags: ["Authentication"],
        summary: "Add a connection to the current session",
        description: "Connect with another ACL user. Cookie requests require a trusted Origin or same-origin Fetch Metadata. Classified failures return safe messages, not raw database errors.",
        security: [{ sessionCookie: [] }, { sessionCookieSecure: [] }],
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: {
                type: "object",
                properties: {
                  host: { type: "string", description: "Defaults to the session's host" },
                  port: { oneOf: [{ type: "string" }, { type: "number" }] },
                  username: { type: "string" },
                  password: { type: "string", format: "password" },
                  tls: { oneOf: [{ type: "boolean" }, { type: "string" }] },
                  ca: { type: "string" },
                  cert: { type: "string" },
                  key: { type: "string", format: "password" },
                },
              },
            },
          },
        },
        responses: {
          "201": {
            description: "Connection added",
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  required: ["connection"],
                  properties: { connection: { $ref: "#/components/schemas/SessionConnection" } },
                },
              },
            },
          },
          "400": {
            description: "Untrusted origin, invalid JSON or fields (message only), or classified credentials_required, invalid_credentials, or connection_failed error",
            content: {
              "application/json": {
                schema: {
                  anyOf: [
                    { $ref: "#/components/schemas/AddConnectionError" },
                    { type: "object", required: ["message"], properties: { message: { type: "string" } } },
                  ],
                },
              },
            },
          },
          "401": { description: "Not authenticated" },
          "503": {
            description: "connection_failed: connection refused or connection establishment timed out",
            content: { "application/json": { schema: { $ref: "#/components/schemas/AddConnectionError" } } },
          },
          "500": {
            description: "connection_failed: unexpected failure without a diagnostic message",
            content: { "application/json": { schema: { $ref: "#/components/schemas/AddConnectionError" } } },
          },
        },
      },
    },
    "/api/auth/tokens/credentials": {
      post: {
        tags: ["Authentication"],
  summary: "Generate JWT Token with Credentials",
  description: "Authenticate with direct credentials and generate a JWT Personal Access Token (PAT) for external API access, CLI tools, or programmatic access. This endpoint does NOT require an existing session.\n\n**Note:** Optional fields: `name`, `expiresAt`, `ttlSeconds`, `host`, `port`, `tls`, `ca`. `expiresAt` must be a valid ISO 8601 date-time no more than 366 days after creation. If `expiresAt` is absent or `null`, `ttlSeconds` determines expiration when provided; a token is non-expiring when `expiresAt` is absent or `null` and `ttlSeconds` is omitted.",
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: {
                type: "object",
                properties: {
                  username: {
                    type: "string",
                    description: "Username for database connection",
                    example: "default"
                  },
                  password: {
                    type: "string",
                    description: "Password for database connection. Omit it only when using the `default` user on localhost; otherwise a non-empty password is required. An empty string is rejected (400).",
                    example: ""
                  },
                  name: {
                    type: "string",
                    description: "Token name",
                    example: "API Token"
                  },
                  expiresAt: {
                    type: "string",
                    format: "date-time",
                    nullable: true,
                    description: "Valid ISO 8601 date-time, at most 366 days after creation. When omitted or null, `ttlSeconds` determines expiration if provided; otherwise the token does not expire.",
                    example: null
                  },
                  ttlSeconds: {
                    type: "integer",
                    description: "Time-to-live in seconds (max: 31622400)",
                    example: 31622400
                  },
                  host: {
                    type: "string",
                    description: "FalkorDB host",
                    example: "localhost"
                  },
                  port: {
                    type: "string",
                    description: "FalkorDB port",
                    example: "6379"
                  },
                  tls: {
                    type: "string",
                    description: "Enable TLS connection",
                    example: "false",
                    enum: ["true", "false"]
                  }
                },
                required: ["username", "host", "port", "tls"]
              }
            }
          }
        },
        responses: {
          "200": {
            description: "Token generated successfully",
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  properties: {
                    message: {
                      type: "string",
                      example: "Token created successfully"
                    },
                    token: {
                      type: "string",
                      description: "JWT authentication token (Personal Access Token)",
                      example: "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9..."
                    }
                  }
                }
              }
            }
          },
          "400": {
            description: "Bad request - Invalid JSON, validation error, expiration date in the past or more than 366 days in the future, or invalid TTL value",
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  properties: {
                    message: {
                      type: "string",
                      example: "Expiration date must be in the future"
                    }
                  }
                }
              }
            }
          },
          "401": {
            description: "Authentication failed - Invalid credentials or connection failed",
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  properties: {
                    message: {
                      type: "string",
                      example: "Invalid credentials or connection failed"
                    }
                  }
                }
              }
            }
          },
          "500": {
            description: "Server configuration error - Missing AUTH_SECRET",
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  properties: {
                    message: {
                      type: "string",
                      example: "Server configuration error: AUTH_SECRET not set"
                    }
                  }
                }
              }
            }
          }
        }
      }
    },
    "/api/auth/tokens": {
      get: {
        tags: ["Authentication"],
        summary: "List JWT tokens",
        description: "Get active JWT tokens for the authenticated database endpoint. Admins see all users at that endpoint; regular users see only their own tokens. Host matching is case-insensitive.",
        security: [{ bearerAuth: [] }],
        responses: {
          "200": {
            description: "List of tokens retrieved successfully",
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  properties: {
                    tokens: {
                      type: "array",
                      items: {
                        type: "object",
                        properties: {
                          user_id: {
                            type: "string",
                            description: "Hashed user identifier",
                            example: "7262bcaecc2b06ff66e28ede90e6dce39c218685af9272d7a3fbd63ae08d17c2"
                          },
                          token_id: {
                            type: "string",
                            description: "Unique token identifier",
                            example: "1761055513181-215c579b-c6e1-4f10-9b07-aacbf89cda21"
                          },
                          created_at: {
                            type: "string",
                            format: "date-time",
                            description: "Token creation timestamp",
                            example: "2025-10-21T14:05:13.182Z"
                          },
                          expires_at: {
                            type: "string",
                            format: "date-time",
                            description: "Token expiration timestamp",
                            example: "2026-10-21T14:05:13.182Z"
                          },
                          last_used: {
                            type: "string",
                            format: "date-time",
                            nullable: true,
                            description: "Last time the token was used",
                            example: null
                          },
                          name: {
                            type: "string",
                            description: "Token name/description",
                            example: "API Token"
                          },
                          permissions: {
                            type: "array",
                            items: {
                              type: "string"
                            },
                            description: "User permissions/role",
                            example: ["Admin"]
                          },
                          username: {
                            type: "string",
                            description: "Username associated with the token",
                            example: "adminuser"
                          }
                        }
                      }
                    },
                    count: {
                      type: "number",
                      description: "Total number of tokens returned",
                      example: 8
                    }
                  }
                }
              }
            }
          },
          "401": {
            description: "Authentication failed - invalid or missing token"
          },
          "500": {
            description: "Internal server error"
          }
        }
      }
    },
    "/api/auth/tokens/{tokenId}": {
      get: {
        tags: ["Authentication"],
        summary: "Get token metadata",
        description: "Get metadata for a JWT token at the authenticated database endpoint. Admins can view any user at that endpoint; regular users can only view their own tokens.",
        security: [{ bearerAuth: [] }],
        parameters: [
          {
            in: "path",
            name: "tokenId",
            required: true,
            schema: {
              type: "string"
            },
            description: "Token ID to retrieve",
            example: "1761053108078-554350d7-c965-4ed7-8d32-679b7f705e81"
          }
        ],
        responses: {
          "200": {
            description: "Token metadata retrieved successfully",
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  properties: {
                    token: {
                      type: "object",
                      properties: {
                        user_id: {
                          type: "string",
                          description: "Hashed user identifier",
                          example: "e5d09e7d2141f77f80008ff73f04104b9484f59baa8e19a4ea758495d289fd0f"
                        },
                        token_id: {
                          type: "string",
                          description: "Unique token identifier",
                          example: "1761053108078-554350d7-c965-4ed7-8d32-679b7f705e81"
                        },
                        created_at: {
                          type: "string",
                          format: "date-time",
                          description: "Token creation timestamp",
                          example: "2025-10-21T13:25:08.085Z"
                        },
                        expires_at: {
                          type: "string",
                          format: "date-time",
                          description: "Token expiration timestamp",
                          example: "2026-10-21T13:25:08.085Z"
                        },
                        last_used: {
                          type: "string",
                          format: "date-time",
                          nullable: true,
                          description: "Last time the token was used",
                          example: null
                        },
                        name: {
                          type: "string",
                          description: "Token name/description",
                          example: "API Token"
                        },
                        permissions: {
                          type: "array",
                          items: {
                            type: "string"
                          },
                          description: "User permissions/role",
                          example: ["Read-Only"]
                        },
                        username: {
                          type: "string",
                          description: "Username associated with the token",
                          example: "readonlyuser"
                        }
                      }
                    }
                  }
                }
              }
            }
          },
          "401": {
            description: "Authentication failed - invalid or missing token"
          },
          "403": {
            description: "Forbidden - Token must belong to your connection; non-admins must also own it",
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  properties: {
                    message: {
                      type: "string",
                      example: "Forbidden: You can only view tokens for your connection"
                    }
                  }
                }
              }
            }
          },
          "404": {
            description: "Token not found",
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  properties: {
                    message: {
                      type: "string",
                      example: "Token not found"
                    }
                  }
                }
              }
            }
          },
          "500": {
            description: "Internal server error"
          }
        }
      },
      delete: {
        tags: ["Authentication"],
        summary: "Revoke token by ID",
        description: "Revoke a JWT token at the authenticated database endpoint. Once revoked, it cannot authenticate. Admins can revoke any user at that endpoint; regular users can only revoke their own tokens.",
        security: [{ bearerAuth: [] }],
        parameters: [
          {
            in: "path",
            name: "tokenId",
            required: true,
            schema: {
              type: "string"
            },
            description: "Token ID to revoke",
            example: "1761053108078-554350d7-c965-4ed7-8d32-679b7f705e81"
          }
        ],
        responses: {
          "200": {
            description: "Token revoked successfully",
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  properties: {
                    message: {
                      type: "string",
                      example: "Token revoked successfully"
                    },
                    tokenId: {
                      type: "string",
                      description: "ID of the revoked token",
                      example: "1761053108078-554350d7-c965-4ed7-8d32-679b7f705e81"
                    }
                  }
                }
              }
            }
          },
          "400": {
            description: "Bad request - Token is already revoked",
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  properties: {
                    message: {
                      type: "string",
                      example: "Token is already revoked"
                    }
                  }
                }
              }
            }
          },
          "401": {
            description: "Authentication failed - invalid or missing token"
          },
          "403": {
            description: "Forbidden - Token must belong to your connection; non-admins must also own it",
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  properties: {
                    message: {
                      type: "string",
                      example: "Forbidden: You can only revoke tokens for your connection"
                    }
                  }
                }
              }
            }
          },
          "404": {
            description: "Token not found",
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  properties: {
                    message: {
                      type: "string",
                      example: "Token not found"
                    }
                  }
                }
              }
            }
          },
          "500": {
            description: "Internal server error"
          }
        }
      }
    },
    "/api/status": {
      get: {
        tags: ["Status"],
        summary: "Check FalkorDB connection status",
        description: "Returns the current connection status to the FalkorDB database",
        security: [{ bearerAuth: [] }],
        responses: {
          "200": {
            description: "Database is online and accessible",
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  properties: {
                    status: {
                      type: "string",
                      example: "online"
                    }
                  }
                }
              }
            }
          },
          "404": {
            description: "Database is offline or not accessible"
          },
          "500": {
            description: "Internal server error"
          }
        }
      }
    },
    "/api/upload": {
      post: {
        tags: ["Graph"],
        summary: "Stage a file for upload",
        description: "Stages one file for the authenticated user. Non-dump files are limited to 5 MiB; dump restore is currently disabled.",
        security: [{ bearerAuth: [] }, { sessionCookie: [] }, { sessionCookieSecure: [] }],
        requestBody: {
          required: true,
          content: {
            "multipart/form-data": {
              schema: {
                type: "object",
                required: ["file"],
                properties: { file: { type: "string", format: "binary" } },
              },
            },
          },
        },
        responses: {
          "200": {
            description: "File staged successfully",
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  required: ["id", "path", "status"],
                  properties: {
                    id: { type: "string" },
                    path: { type: "string" },
                    status: { type: "integer", example: 200 },
                  },
                },
              },
            },
          },
          "400": { description: "Invalid multipart request or file" },
          "401": { description: "Authentication failed" },
          "403": { description: "Read-only access or dump restore disabled" },
          "413": {
            description: "The file exceeds the upload size limit, or the user's files that were not imported yet exceed their storage limit",
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  required: ["error"],
                  properties: { error: { type: "string", example: "File is too large." } },
                },
              },
            },
          },
          "500": { description: "Failed to store or validate the upload" },
          "507": { description: "The server's storage for uploaded files is full" },
        },
      },
    },
    "/api/upload/{filename}": {
      parameters: [
        { in: "path", name: "filename", required: true, schema: { type: "string" }, description: "Owner-scoped staged upload ID" },
      ],
      get: {
        tags: ["Graph"],
        summary: "Download a staged upload",
        security: [{ bearerAuth: [] }, { sessionCookie: [] }, { sessionCookieSecure: [] }],
        responses: {
          "200": { description: "Staged file downloaded" },
          "401": { description: "Authentication failed" },
          "404": { description: "Staged upload not found" },
          "413": { description: "File exceeds the download size limit" },
          "500": { description: "Failed to download the staged upload" },
        },
      },
      delete: {
        tags: ["Graph"],
        summary: "Delete an abandoned staged upload",
        description: "Deletes a staged upload owned by the authenticated user.",
        security: [{ bearerAuth: [] }, { sessionCookie: [] }, { sessionCookieSecure: [] }],
        responses: {
          "204": { description: "Staged upload deleted" },
          "401": { description: "Authentication failed" },
          "404": { description: "Staged upload not found" },
          "500": { description: "Failed to delete the staged upload" },
        },
      },
    },
    "/api/graph": {
      get: {
        tags: ["Graph"],
        summary: "List all graphs",
        description: "Get a list of all graphs in the FalkorDB instance, except legacy `*_schema` graphs and, when API tokens are stored in FalkorDB, the token graph (its name is reserved on every connection)",
        security: [{ bearerAuth: [] }],
        responses: {
          "200": {
            description: "List of graphs retrieved successfully",
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  properties: {
                    opts: {
                      type: "array",
                      items: {
                        type: "string"
                      },
                      description: "Array of graph names"
                    }
                  }
                }
              }
            }
          },
          "400": {
            description: "Bad request"
          },
          "500": {
            description: "Internal server error"
          }
        }
      }
    },
    "/api/graph/stubs": {
      get: {
        tags: ["Graph"],
        summary: "List offloaded graphs",
        description: "Get the graphs currently offloaded from memory. Requires an enterprise deployment (the `falkordbe` module) — community deployments reject `GRAPH.STUBS` as an unknown command.",
        security: [{ bearerAuth: [] }],
        responses: {
          "200": {
            description: "Offloaded graphs retrieved successfully",
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  properties: {
                    stubs: {
                      type: "array",
                      items: {
                        type: "string"
                      },
                      description: "Array of offloaded graph names"
                    }
                  }
                }
              }
            }
          },
          "400": {
            description: "Bad request"
          },
          "401": {
            description: "Unauthorized"
          },
          "500": {
            description: "Internal server error"
          }
        }
      }
    },
    "/api/graph/{graph}": {
      get: {
        tags: ["Graph"],
        summary: "Execute a read-only graph query",
        description: "Execute a read-only Cypher query on the specified graph (Server-Sent Events)",
        security: [{ bearerAuth: [] }],
        parameters: [
          {
            in: "path",
            name: "graph",
            required: true,
            schema: {
              type: "string"
            },
            description: "Graph name to query",
            example: "social_network"
          },
          {
            in: "query",
            name: "query",
            required: true,
            schema: {
              type: "string"
            },
            description: "Cypher query to execute",
            example: "MATCH (n) RETURN n LIMIT 10"
          },
          {
            in: "query",
            name: "timeout",
            required: false,
            schema: {
              type: "number"
            },
            description: "Query timeout in seconds",
            example: 30
          }
        ],
        responses: {
          "200": {
            description: "Query executed successfully (Server-Sent Events stream). Errors arrive as an `error` event with a status; a read-only session's LOAD CSV query (a Read-Only user, or any user with `readOnly=true`) is refused this way with status 403 before it runs."
          }
        }
      },
      post: {
        tags: ["Graph"],
        summary: "Execute a query or verify a graph",
        description: "Execute a Cypher query using a JSON body, or verify graph access when no query body is supplied. An empty or whitespace-only body is accepted even with Content-Type: application/json; malformed nonempty JSON returns 400.",
        security: [{ bearerAuth: [] }],
        parameters: [
          {
            in: "path",
            name: "graph",
            required: true,
            schema: {
              type: "string"
            },
            description: "Graph name to create or verify"
          }
        ],
        requestBody: {
          required: false,
          content: {
            "application/json": {
              schema: {
                type: "object",
                required: ["query"],
                properties: {
                  query: { type: "string", description: "Cypher query to execute" },
                  timeout: { type: "number", description: "Query timeout in seconds" },
                  ttl: {
                    type: "integer",
                    minimum: 60,
                    maximum: 86400,
                    description: "Tutorial demo graphs only (names like tutorial-social-demo-<id>): seconds after which the graph expires, set once the query succeeds. Only a graph this request creates gets an expiry; an existing graph keeps whatever it has. Any other graph name, or a ttl without a query, returns 400."
                  }
                }
              }
            }
          }
        },
        responses: {
          "200": {
            description: "Query returns a Server-Sent Events stream; graph checks return JSON",
            content: {
              "text/event-stream": {
                schema: { type: "string", description: "Query errors use an error event with {message,status}." },
                example: 'event: result\ndata: {"data":[{"value":1}]}\n\n'
              },
              "application/json": {
                schema: {
                  type: "object",
                  required: ["message"],
                  properties: { message: { type: "string", example: "Graph created successfully" } }
                }
              }
            }
          },
          "400": {
            description: "Bad request"
          },
          "403": {
            description: "A read-only session (a Read-Only user, or any user with `readOnly=true`) sent a query with LOAD CSV, refused before it runs: FalkorDB runs LOAD CSV in read-only mode, where it could read the database's import folder or fetch URLs"
          },
          "500": {
            description: "Internal server error"
          }
        }
      },
      patch: {
        tags: ["Graph"],
        summary: "Rename/change graph name",
        description: "Rename an existing graph to a new name",
        security: [{ bearerAuth: [] }],
        parameters: [
          {
            in: "path",
            name: "graph",
            required: true,
            schema: {
              type: "string"
            },
            description: "New graph name"
          },
          {
            in: "query",
            name: "sourceName",
            required: true,
            schema: {
              type: "string"
            },
            description: "Current graph name to rename"
          }
        ],
        responses: {
          "200": {
            description: "Graph renamed successfully",
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  properties: {
                    data: {
                      description: "Rename operation result"
                    }
                  }
                }
              }
            }
          },
          "400": {
            description: "Bad request - graph already exists, missing sourceName, the source is a detected non-graph key, or the source is a tutorial demo graph that still has an expiry and the new name is not a tutorial demo name (duplicate the graph instead)"
          },
          "404": {
            description: "The source or the new name is the API token graph (when tokens are stored in FalkorDB)"
          },
          "500": {
            description: "Internal server error"
          }
        }
      },
      delete: {
        tags: ["Graph"],
        summary: "Delete a graph",
        description: "Delete a graph from the FalkorDB instance",
        security: [{ bearerAuth: [] }],
        parameters: [
          {
            in: "path",
            name: "graph",
            required: true,
            schema: {
              type: "string"
            },
            description: "Graph name to delete"
          }
        ],
        responses: {
          "200": {
            description: "Graph deleted successfully",
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  properties: {
                    message: {
                      type: "string",
                      example: "graph_name graph deleted"
                    }
                  }
                }
              }
            }
          },
          "400": {
            description: "Bad request"
          },
          "500": {
            description: "Internal server error"
          }
        }
      }
    },
    "/api/chat/models": {
      get: {
        tags: ["AI Assistance"],
        summary: "List known AI models",
        description: "List the models the server's AI library knows, for all providers or for one.",
        security: [{ bearerAuth: [] }],
        parameters: [
          { in: "query", name: "provider", required: false, schema: { type: "string" }, description: "Only this provider's models" },
        ],
        responses: {
          "200": { description: "`{ models }`" },
          "401": { description: "Authentication failed" },
          "500": { description: "Internal server error" },
        },
      },
      post: {
        tags: ["AI Assistance"],
        summary: "Load live models from a provider or a local LLM server",
        description: "With `source: local`, the endpoint must be a loopback address and its redirects are never followed.",
        security: [{ bearerAuth: [] }],
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: {
                type: "object",
                properties: {
                  source: { type: "string", enum: ["api-key", "local"], default: "api-key" },
                  key: { type: "string", writeOnly: true, description: "Provider API key; required unless `source` is `local`" },
                  localProvider: { type: "string", enum: ["ollama", "lmstudio"], default: "ollama" },
                  endpoint: { type: "string", description: "Local LLM server address" },
                },
              },
            },
          },
        },
        responses: {
          "200": { description: "`{ models }`, plus `providerName` for a local server" },
          "400": { description: "The API key is missing or the provider rejected it" },
          "401": { description: "Authentication failed" },
          "429": { description: "The provider is rate limiting requests" },
          "500": { description: "Internal server error, or the local endpoint is not allowed or answered with an error" },
          "502": { description: "The provider failed, or the local LLM endpoint tried to redirect; the server refuses to follow it" },
          "503": { description: "Could not connect to the local LLM server, or to the caller's database" },
          "504": { description: "The provider or local LLM server timed out" },
        },
      },
    },
    "/api/chat/fix": {
      post: {
        tags: ["AI Assistance"],
        summary: "Suggest a fix for a Cypher query",
        description: "Analyze a failed Cypher query and return an explanation and optional corrected query. The query is not executed.",
        security: [{ bearerAuth: [] }],
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: {
                type: "object",
                required: ["query", "errorMessage", "model"],
                properties: {
                  query: { type: "string", minLength: 1, maxLength: 8192 },
                  errorMessage: { type: "string", minLength: 1, maxLength: 4096 },
                  graphName: { type: "string", maxLength: 255 },
                  hint: { type: "string", maxLength: 1024 },
                  key: { type: "string", maxLength: 1024, writeOnly: true, default: "" },
                  model: { type: "string", minLength: 1, maxLength: 256 },
                  modelSource: { type: "string", enum: ["api-key", "local"], default: "api-key" },
                  localProvider: { type: "string", enum: ["ollama", "lmstudio"], default: "ollama" },
                  localEndpoint: { type: "string", maxLength: 2048, default: "" },
                },
              },
            },
          },
        },
        responses: {
          "200": {
            description: "Explanation and optional corrected query",
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  required: ["explanation"],
                  properties: {
                    explanation: { type: "string" },
                    correctedQuery: { type: "string" },
                  },
                },
              },
            },
          },
          "400": { description: "Invalid request or unsupported provider" },
          "401": { description: "Authentication failed or the provider rejected its API key" },
          "413": { description: "Request body is too large" },
          "422": { description: "The provider could not complete the request" },
          "500": { description: "Internal server error" },
          "502": { description: "The local LLM endpoint tried to redirect; the server refuses to follow it" },
        },
      },
    },
    "/api/chat/optimize": {
      post: {
        tags: ["AI Assistance"],
        summary: "Analyze a Cypher query for optimization opportunities",
        description: "Analyze the query, its EXPLAIN plan, and available indexes without executing the query.",
        security: [{ bearerAuth: [] }],
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: {
                type: "object",
                required: ["query", "graphName", "model"],
                properties: {
                  query: { type: "string", minLength: 1, maxLength: 8192 },
                  guidance: { type: "string", maxLength: 2000 },
                  graphName: { type: "string", minLength: 1, maxLength: 255 },
                  key: { type: "string", maxLength: 1024, writeOnly: true, default: "" },
                  model: { type: "string", minLength: 1, maxLength: 256 },
                  modelSource: { type: "string", enum: ["api-key", "local"], default: "api-key" },
                  localProvider: { type: "string", enum: ["ollama", "lmstudio"], default: "ollama" },
                  localEndpoint: { type: "string", maxLength: 2048 },
                },
              },
            },
          },
        },
        responses: {
          "200": {
            description: "Query analysis and original execution plan",
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  required: ["explanation", "suggestions", "executionPlan"],
                  properties: {
                    explanation: { type: "string" },
                    suggestions: { type: "array", items: { type: "string" } },
                    optimizedQuery: { type: "string" },
                    executionPlan: { type: "array", items: { type: "string" } },
                    indexWarning: { type: "string" },
                  },
                },
              },
            },
          },
          "400": { description: "Invalid request or unable to read the query plan" },
          "401": { description: "Authentication failed or the provider rejected its API key" },
          "404": { description: "`graphName` is the API token graph (when tokens are stored in FalkorDB)" },
          "413": { description: "Request body is too large" },
          "422": { description: "The provider could not complete the request" },
          "500": { description: "Internal server error" },
          "502": { description: "The local LLM endpoint tried to redirect; the server refuses to follow it" },
        },
      },
    },
    "/api/graph/{graph}/explain": {
      get: {
        tags: ["Graph"],
        summary: "Get query execution plan",
        description: "Get the execution plan for a Cypher query without executing it",
        security: [{ bearerAuth: [] }],
        parameters: [
          {
            in: "path",
            name: "graph",
            required: true,
            schema: {
              type: "string"
            },
            description: "Graph name"
          },
          {
            in: "query",
            name: "query",
            required: true,
            schema: {
              type: "string"
            },
            description: "Cypher query to explain"
          }
        ],
        responses: {
          "200": {
            description: "Query execution plan returned successfully"
          }
        }
      }
    },
    "/api/graph/{graph}/profile": {
      post: {
        tags: ["Graph"],
        summary: "Profile query execution",
        description: "Get detailed profiling information for a valid read-only Cypher query. Update clauses and CALL procedures, including read-only procedures, are not supported. Requires a writable user and connection; read-only mode returns 403.",
        security: [{ bearerAuth: [] }],
        parameters: [
          {
            in: "path",
            name: "graph",
            required: true,
            schema: {
              type: "string"
            },
            description: "Graph name"
          },
        ],
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: {
                type: "object",
                required: ["query"],
                properties: {
                  query: { type: "string", description: "Cypher query to profile" }
                }
              }
            }
          }
        },
        responses: {
          "200": {
            description: "Query profiling information returned successfully"
          },
          "400": { description: "Invalid JSON, missing, invalid or unsupported query, or query profiling failed. Profiling accepts only read-only Cypher without CALL procedures." },
          "401": { description: "Authentication or an active connection is required" },
          "403": { description: "Profiling is unavailable in read-only mode" },
          "415": { description: "Content-Type must be application/json" },
          "500": { description: "Internal server error" }
        }
      }
    },
    "/api/graph/{graph}/info": {
      get: {
        tags: ["Graph"],
        summary: "Get graph information",
        description: "Get specific information about a graph (functions, property keys, labels, or relationship types)",
        security: [{ bearerAuth: [] }],
        parameters: [
          {
            in: "path",
            name: "graph",
            required: true,
            schema: {
              type: "string"
            },
            description: "Graph name"
          },
          {
            in: "query",
            name: "type",
            required: true,
            schema: {
              type: "string",
              enum: ["(function)", "(property key)", "(label)", "(relationship type)"]
            },
            description: "Type of information to retrieve",
            example: "(label)"
          }
        ],
        responses: {
          "200": {
            description: "Graph information retrieved successfully",
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  properties: {
                    result: {
                      description: "Query result containing the requested information in data rows with an info field"
                    }
                  }
                }
              }
            }
          },
          "400": {
            description: "Bad request - missing or invalid type parameter"
          }
        }
      }
    },
    "/api/graph/{graph}/count": {
      get: {
        tags: ["Graph"],
        summary: "Get graph element counts",
        description: "Get the count of nodes and relationships in a graph as Server-Sent Events. The counts always run read-only, so a missing graph yields an `error` event instead of being created",
        security: [{ bearerAuth: [] }],
        parameters: [
          {
            in: "path",
            name: "graph",
            required: true,
            schema: {
              type: "string"
            },
            description: "Graph name"
          }
        ],
        responses: {
          "200": {
            description: "Element counts retrieved successfully"
          }
        }
      }
    },
    "/api/graph/{graph}/load-csv": {
      post: {
        tags: ["Graph"],
        summary: "Import an uploaded CSV",
        description: "Runs LOAD CSV using an owner-scoped temporary upload. Successful imports delete the temporary file; query failures retain it for retry.",
        security: [{ bearerAuth: [] }, { sessionCookie: [] }, { sessionCookieSecure: [] }],
        parameters: [
          { in: "path", name: "graph", required: true, schema: { type: "string" }, description: "Graph name" }
        ],
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: {
                type: "object",
                required: ["key", "body"],
                properties: {
                  key: { type: "string", description: "Temporary CSV upload key" },
                  withHeaders: { type: "boolean" },
                  body: { type: "string", description: "Cypher following the LOAD CSV clause" }
                }
              }
            }
          }
        },
        responses: {
          "200": {
            description: "Streamed JSON result. Query errors have an error object with status 422; inaccessible CSV sources report a storage configuration error.",
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  properties: {
                    message: { type: "string" },
                    result: { type: "object" },
                    error: {
                      type: "object",
                      properties: { message: { type: "string" }, status: { type: "integer" } }
                    }
                  }
                }
              }
            }
          },
          "400": { description: "Invalid request" },
          "401": { description: "Authentication required" },
          "403": { description: "Upload disabled or connection is read-only" },
          "404": { description: "Temporary upload not found" },
          "422": { description: "CSV storage URL or file validation failed" },
          "500": { description: "Failed to start the import" }
        }
      }
    },
    "/api/graph/{graph}/upload": {
      post: {
        tags: ["Graph"],
        summary: "Execute a staged Cypher batch",
        description: "Executes a staged .txt or .cypher file against the graph and removes the staged file afterward.",
        security: [{ bearerAuth: [] }, { sessionCookie: [] }, { sessionCookieSecure: [] }],
        parameters: [
          { in: "path", name: "graph", required: true, schema: { type: "string" }, description: "Graph name" }
        ],
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: {
                type: "object",
                required: ["fileId"],
                properties: { fileId: { type: "string", description: "ID of a staged upload owned by the current user" } }
              }
            }
          }
        },
        responses: {
          "200": { description: "Cypher batch executed" },
          "400": { description: "Invalid request or unsupported file extension" },
          "401": { description: "Authentication required" },
          "403": { description: "Connection is read-only" },
          "404": { description: "Staged upload not found. If the file was already submitted (its batch may still be running) or has expired, the response has code STAGED_UPLOAD_MISSING; check the graph before uploading again." },
          "422": { description: "Cypher batch execution failed" },
          "500": { description: "Failed to process the upload" }
        }
      }
    },
    "/api/graph/{graph}/export": {
      get: {
        tags: ["Graph"],
        summary: "Export graph data",
        description: "Export graph data in various formats",
        security: [{ bearerAuth: [] }],
        parameters: [
          {
            in: "path",
            name: "graph",
            required: true,
            schema: {
              type: "string"
            },
            description: "Graph name"
          }
        ],
        responses: {
          "200": {
            description: "Graph data exported successfully"
          }
        }
      }
    },
    "/api/graph/{graph}/duplicate": {
      patch: {
        tags: ["Graph"],
        summary: "Duplicate a graph",
        description: "Create a copy of an existing graph with a new name",
        security: [{ bearerAuth: [] }],
        parameters: [
          {
            in: "path",
            name: "graph",
            required: true,
            schema: {
              type: "string"
            },
            description: "New graph name for the duplicate"
          },
          {
            in: "query",
            name: "sourceName",
            required: true,
            schema: {
              type: "string"
            },
            description: "Source graph name to duplicate from"
          }
        ],
        responses: {
          "200": {
            description: "Graph duplicated successfully",
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  properties: {
                    result: {
                      type: "string",
                      description: "Name of the new graph",
                      example: "social (copy)"
                    }
                  }
                }
              }
            }
          },
          "400": {
            description: "Bad request - missing sourceName parameter"
          },
          "404": {
            description: "The source or the destination is the API token graph (when tokens are stored in FalkorDB)"
          },
          "500": {
            description: "Internal server error"
          }
        }
      }
    },
    "/api/graph/{graph}/expire": {
      post: {
        tags: ["Graph"],
        summary: "Set a tutorial demo graph's expiry",
        description: "Renews the expiry of a tutorial demo graph that is still counting down, so graphs left behind by a closed tab expire on their own while an open tutorial keeps its own alive. Only tutorial demo graph names (tutorial-social-demo-<id> and tutorial-social-test-<id>) are accepted, and a graph without an expiry is never made to expire by this route.",
        security: [{ bearerAuth: [] }],
        parameters: [
          {
            in: "path",
            name: "graph",
            required: true,
            schema: {
              type: "string"
            },
            description: "Tutorial demo graph name"
          }
        ],
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: {
                type: "object",
                required: ["ttl"],
                properties: {
                  ttl: { type: "integer", minimum: 60, maximum: 86400, description: "Seconds until the graph expires" }
                }
              }
            }
          }
        },
        responses: {
          "200": {
            description: "Expiry updated",
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  required: ["message"],
                  properties: { message: { type: "string", example: "tutorial-social-demo-1a2b graph expiry updated" } }
                }
              }
            }
          },
          "400": {
            description: "Bad request - malformed body, invalid ttl, the name is not a tutorial demo graph, or the server refused the PEXPIRE command"
          },
          "403": {
            description: "Read-only users cannot change a graph's expiry"
          },
          "404": {
            description: "The graph does not exist (for example it already expired)"
          },
          "409": {
            description: "The graph has no expiry to renew.",
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  required: ["message"],
                  properties: { message: { type: "string" } }
                },
                examples: {
                  noExpiry: {
                    summary: "Graph has no expiry",
                    value: { message: "tutorial-social-demo-1a2b graph has no expiry to renew" }
                  }
                }
              }
            }
          },
          "500": {
            description: "Internal server error, including a lost connection to the database"
          }
        }
      }
    },
    "/api/graph/{graph}/{element}": {
      get: {
        tags: ["Graph"],
        summary: "Get node information",
        description: "Get detailed information about a specific node",
        security: [{ bearerAuth: [] }],
        parameters: [
          {
            in: "path",
            name: "graph",
            required: true,
            schema: {
              type: "string"
            },
            description: "Graph name"
          },
          {
            in: "path",
            name: "element",
            required: true,
            schema: {
              type: "string"
            },
            description: "Element ID"
          },
          {
            in: "query",
            name: "expansionLimit",
            required: false,
            schema: {
              type: "integer",
              minimum: 0,
              maximum: 9007199254740990,
              default: 300
            },
            description: "Maximum neighbor rows added during node expansion. Defaults to 300; zero disables the browser-added limit. The database RESULTSET_SIZE may still cap results."
          }
        ],
        responses: {
          "200": {
            description: "Node information retrieved successfully",
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  properties: {
                    result: {
                      description: "Query result with node neighbors and relationships"
                    },
                    completeness: {
                      type: "string",
                      enum: ["complete", "truncated", "possibly-truncated", "unknown"],
                      description: "Whether the returned expansion is known complete under matching RESULTSET_SIZE readings (including -1 for unlimited), confirmed truncated, may have hit the server cap, or could not be verified (including missing GRAPH.CONFIG permission or an unidentified query node in a cluster). Unknown completeness does not rule out truncation."
                    }
                  }
                }
              }
            }
          },
          "400": {
            description: "Bad request"
          },
          "500": {
            description: "Internal server error"
          }
        }
      },
      post: {
        tags: ["Graph"],
        summary: "Create a node or relationship",
        description: "Create a graph element. The element path parameter is required but is not used for creation.",
        security: [{ bearerAuth: [] }],
        parameters: [
          { in: "path", name: "graph", required: true, schema: { type: "string" }, description: "Graph name" },
          { in: "path", name: "element", required: true, schema: { type: "string" }, description: "Unused for creation" }
        ],
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: {
                type: "object",
                required: ["type", "label", "attributes"],
                properties: {
                  type: { type: "boolean", description: "true creates a node; false creates a relationship" },
                  label: { type: "array", items: { type: "string" } },
                  attributes: {
                    type: "array",
                    items: {
                      type: "array",
                      minItems: 2,
                      maxItems: 2,
                      description: "Attribute name and value, in that order. The name must be a non-empty string; the value may be a non-empty string, a number or a boolean. OpenAPI 3.0 cannot describe the two positions separately, so `items` lists the types of both.",
                      items: { oneOf: [{ type: "string", minLength: 1 }, { type: "number" }, { type: "boolean" }] }
                    }
                  },
                  selectedNodes: {
                    type: "array",
                    description: "Two endpoint nodes, required for relationships",
                    items: { type: "object", required: ["id"], properties: { id: { type: "number" } } }
                  }
                }
              }
            }
          }
        },
        responses: {
          "200": { description: "Graph element created" },
          "400": { description: "Invalid request or graph query failed" },
          "401": { description: "Authentication required" },
          "403": { description: "Connection is read-only" },
          "500": { description: "Internal server error" }
        }
      },
      delete: {
        tags: ["Graph"],
        summary: "Delete node or relationship",
        description: "Delete a node or relationship from the graph",
        security: [{ bearerAuth: [] }],
        parameters: [
          {
            in: "path",
            name: "graph",
            required: true,
            schema: {
              type: "string"
            },
            description: "Graph name"
          },
          {
            in: "path",
            name: "element",
            required: true,
            schema: {
              type: "string"
            },
            description: "Element ID (node or relationship)"
          }
        ],
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: {
                type: "object",
                properties: {
                  type: {
                    type: "boolean",
                    description: "true to delete a node, false to delete a relationship",
                    example: true
                  }
                },
                required: ["type"]
              }
            }
          }
        },
        responses: {
          "200": {
            description: "Node or relationship deleted successfully",
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  properties: {
                    message: {
                      type: "string",
                      example: "Node deleted successfully"
                    }
                  }
                }
              }
            }
          },
          "400": {
            description: "Bad request - missing type parameter"
          },
          "500": {
            description: "Internal server error"
          }
        }
      }
    },
    "/api/graph/{graph}/{element}/label": {
      post: {
        tags: ["Graph"],
        summary: "Add node label",
        description: "Add a label to a specific node",
        security: [{ bearerAuth: [] }],
        parameters: [
          {
            in: "path",
            name: "graph",
            required: true,
            schema: {
              type: "string"
            },
            description: "Graph name"
          },
          {
            in: "path",
            name: "element",
            required: true,
            schema: {
              type: "string"
            },
            description: "Element ID"
          }
        ],
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: {
                type: "object",
                properties: {
                  label: {
                    type: "string",
                    description: "Label to add",
                    example: "your_label"
                  }
                }
              }
            }
          }
        },
        responses: {
          "200": {
            description: "Label added successfully"
          }
        }
      },
      delete: {
        tags: ["Graph"],
        summary: "Remove node label",
        description: "Remove a label from a specific node",
        security: [{ bearerAuth: [] }],
        parameters: [
          {
            in: "path",
            name: "graph",
            required: true,
            schema: {
              type: "string"
            },
            description: "Graph name"
          },
          {
            in: "path",
            name: "element",
            required: true,
            schema: {
              type: "string"
            },
            description: "Element ID"
          }
        ],
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: {
                type: "object",
                properties: {
                  label: {
                    type: "string",
                    description: "Label to remove",
                    example: "your_label"
                  }
                }
              }
            }
          }
        },
        responses: {
          "200": {
            description: "Label removed successfully"
          }
        }
      }
    },
    "/api/graph/{graph}/{element}/{key}": {
      post: {
        tags: ["Graph"],
        summary: "Set node/relationship property",
        description: "Set a property value on a node or relationship. IMPORTANT - Use type=true for nodes, type=false for relationships. For an exact property name, use property as the key path segment and supply the name in the propertyKey query parameter.",
        security: [{ bearerAuth: [] }],
        parameters: [
          {
            in: "path",
            name: "graph",
            required: true,
            schema: {
              type: "string"
            },
            description: "Graph name"
          },
          {
            in: "path",
            name: "element",
            required: true,
            schema: {
              type: "string"
            },
            description: "Element ID (node or relationship)"
          },
          {
            in: "path",
            name: "key",
            required: true,
            schema: {
              type: "string"
            },
            description: "Property key name, or property when propertyKey is supplied. Must contain a non-whitespace character"
          },
          {
            in: "query",
            name: "propertyKey",
            required: false,
            schema: { type: "string", minLength: 1 },
            description: "Exact property name to set; overrides the key in the path. Empty or whitespace-only values are rejected with 400"
          }
        ],
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: {
                type: "object",
                properties: {
                  value: {
                    description: "Property value to set",
                    example: "your_property_value"
                  },
                  type: {
                    type: "boolean",
                    description: "REQUIRED: Set to true for nodes, false for relationships",
                    example: true
                  }
                },
                required: ["value", "type"]
              }
            }
          }
        },
        responses: {
          "200": {
            description: "Property set successfully"
          }
        }
      },
      delete: {
        tags: ["Graph"],
        summary: "Remove node/relationship property",
        description: "Remove a property from a node or relationship. IMPORTANT - Use type=true for nodes, type=false for relationships. For an exact property name, use property as the key path segment and supply the name in the propertyKey query parameter.",
        security: [{ bearerAuth: [] }],
        parameters: [
          {
            in: "path",
            name: "graph",
            required: true,
            schema: {
              type: "string"
            },
            description: "Graph name"
          },
          {
            in: "path",
            name: "element",
            required: true,
            schema: {
              type: "string"
            },
            description: "Element ID (node or relationship)"
          },
          {
            in: "path",
            name: "key",
            required: true,
            schema: {
              type: "string"
            },
            description: "Property key name, or property when propertyKey is supplied"
          },
          {
            in: "query",
            name: "propertyKey",
            required: false,
            schema: { type: "string", minLength: 1 },
            description: "Exact property name to remove; overrides the key in the path. An empty value is rejected with 400"
          }
        ],
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: {
                type: "object",
                properties: {
                  type: {
                    type: "boolean",
                    description: "REQUIRED: Set to true for nodes, false for relationships",
                    example: true
                  }
                },
                required: ["type"]
              }
            }
          }
        },
        responses: {
          "200": {
            description: "Property removed successfully"
          }
        }
      }
    },
    "/api/graph/config": {
      get: {
        tags: ["Configurations"],
        summary: "Get all configuration values",
        description: "Get all FalkorDB configuration parameters and their values",
        security: [{ bearerAuth: [] }],
        responses: {
          "200": {
            description: "Configuration values retrieved successfully",
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  properties: {
                    configs: {
                      type: "array",
                      description: "Configuration parameters and their values as [name, value] tuples",
                      items: {
                        type: "array",
                        minItems: 2,
                        maxItems: 2,
                        items: {
                          oneOf: [
                            { type: "string" },
                            { type: "number" }
                          ]
                        }
                      }
                    }
                  }
                }
              }
            }
          },
          "400": {
            description: "Bad request"
          },
          "500": {
            description: "Internal server error"
          }
        }
      }
    },
    "/api/graph/config/{config}": {
      get: {
        tags: ["Configurations"],
        summary: "Get specific configuration value",
        description: "Get the value of a specific configuration parameter",
        security: [{ bearerAuth: [] }],
        parameters: [
          {
            in: "path",
            name: "config",
            required: true,
            schema: {
              type: "string"
            },
            description: "Configuration parameter name",
            example: "MAX_INFO_QUERIES"
          }
        ],
        responses: {
          "200": {
            description: "Configuration value retrieved successfully",
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  properties: {
                    config: {
                      description: "Configuration parameter value"
                    }
                  }
                }
              }
            }
          },
          "400": {
            description: "Bad request"
          },
          "500": {
            description: "Internal server error"
          }
        }
      },
      post: {
        tags: ["Configurations"],
        summary: "Set configuration value",
        description: "Set the value of a specific configuration parameter",
        security: [{ bearerAuth: [] }],
        parameters: [
          {
            in: "path",
            name: "config",
            required: true,
            schema: {
              type: "string"
            },
            description: "Configuration parameter name",
            example: "MAX_INFO_QUERIES"
          },
          {
            in: "query",
            name: "value",
            required: true,
            schema: {
              type: "string"
            },
            description: "Configuration value to set (numeric values will be parsed as integers except for CMD_INFO)",
            example: "700"
          }
        ],
        responses: {
          "200": {
            description: "Configuration value set successfully",
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  properties: {
                    config: {
                      description: "Result of configuration update"
                    }
                  }
                }
              }
            }
          },
          "400": {
            description: "Bad request - missing value or invalid value"
          },
          "500": {
            description: "Internal server error"
          }
        }
      }
    },
    // "/api/schema": {
    //   get: {
    //     tags: ["Schema"],
    //     summary: "List all schemas",
    //     description: "Get a list of all schemas in the FalkorDB instance",
    //     security: [{ bearerAuth: [] }],
    //     responses: {
    //       "200": {
    //         description: "List of schemas retrieved successfully"
    //       }
    //     }
    //   }
    // },
    // "/api/schema/{schema}": {
    //   get: {
    //     tags: ["Schema"],
    //     summary: "Get schema information",
    //     description: "Get detailed information about a specific schema",
    //     security: [{ bearerAuth: [] }],
    //     parameters: [
    //       {
    //         in: "path",
    //         name: "schema",
    //         required: true,
    //         schema: {
    //           type: "string"
    //         },
    //         description: "Schema name"
    //       }
    //     ],
    //     responses: {
    //       "200": {
    //         description: "Schema information retrieved successfully"
    //       }
    //     }
    //   },
    //   post: {
    //     tags: ["Schema"],
    //     summary: "Create new schema",
    //     description: "Create a new schema with the specified name",
    //     security: [{ bearerAuth: [] }],
    //     parameters: [
    //       {
    //         in: "path",
    //         name: "schema",
    //         required: true,
    //         schema: {
    //           type: "string"
    //         },
    //         description: "Schema name to create"
    //       }
    //     ],
    //     responses: {
    //       "201": {
    //         description: "Schema created successfully"
    //       }
    //     }
    //   },
    //   delete: {
    //     tags: ["Schema"],
    //     summary: "Delete schema",
    //     description: "Delete a schema and all its data permanently",
    //     security: [{ bearerAuth: [] }],
    //     parameters: [
    //       {
    //         in: "path",
    //         name: "schema",
    //         required: true,
    //         schema: {
    //           type: "string"
    //         },
    //         description: "Schema name to delete"
    //       }
    //     ],
    //     responses: {
    //       "200": {
    //         description: "Schema deleted successfully"
    //       }
    //     }
    //   },
    //   patch: {
    //     tags: ["Schema"],
    //     summary: "Rename schema",
    //     description: "Rename an existing schema to a new name",
    //     security: [{ bearerAuth: [] }],
    //     parameters: [
    //       {
    //         in: "path",
    //         name: "schema",
    //         required: true,
    //         schema: {
    //           type: "string"
    //         },
    //         description: "New schema name"
    //       },
    //       {
    //         in: "query",
    //         name: "sourceName",
    //         required: true,
    //         schema: {
    //           type: "string"
    //         },
    //         description: "Current schema name to rename"
    //       }
    //     ],
    //     responses: {
    //       "200": {
    //         description: "Schema renamed successfully",
    //         content: {
    //           "application/json": {
    //             schema: {
    //               type: "object",
    //               properties: {
    //                 data: {
    //                   description: "Rename operation result"
    //                 }
    //               }
    //             }
    //           }
    //         }
    //       },
    //       "400": {
    //         description: "Bad request - schema already exists or missing sourceName"
    //       },
    //       "500": {
    //         description: "Internal server error"
    //       }
    //     }
    //   }
    // },
    // "/api/schema/{schema}/count": {
    //   get: {
    //     tags: ["Schema"],
    //     summary: "Get schema element counts",
    //     description: "Get the count of nodes and relationships in a schema",
    //     security: [{ bearerAuth: [] }],
    //     parameters: [
    //       {
    //         in: "path",
    //         name: "schema",
    //         required: true,
    //         schema: {
    //           type: "string"
    //         },
    //         description: "Schema name"
    //       }
    //     ],
    //     responses: {
    //       "200": {
    //         description: "Schema element counts retrieved successfully"
    //       }
    //     }
    //   }
    // },
    // "/api/schema/{schema}/duplicate": {
    //   patch: {
    //     tags: ["Schema"],
    //     summary: "Duplicate schema",
    //     description: "Create a copy of an existing schema with a new name, preserving all data and structure",
    //     security: [{ bearerAuth: [] }],
    //     parameters: [
    //       {
    //         in: "path",
    //         name: "schema",
    //         required: true,
    //         schema: {
    //           type: "string"
    //         },
    //         description: "New schema name for the duplicate"
    //       },
    //       {
    //         in: "query",
    //         name: "sourceName",
    //         required: true,
    //         schema: {
    //           type: "string"
    //         },
    //         description: "Source schema name to duplicate from"
    //       }
    //     ],
    //     responses: {
    //       "200": {
    //         description: "Schema duplicated successfully",
    //         content: {
    //           "application/json": {
    //             schema: {
    //               type: "object",
    //               properties: {
    //                 result: {
    //                   description: "Duplication operation result"
    //                 }
    //               }
    //             }
    //           }
    //         }
    //       },
    //       "400": {
    //         description: "Bad request - missing sourceName parameter"
    //       },
    //       "500": {
    //         description: "Internal server error"
    //       }
    //     }
    //   }
    // },
    // "/api/schema/{schema}/new": {
    //   post: {
    //     tags: ["Schema"],
    //     summary: "Create node or relationship in schema (Backend Endpoint)",
    //     description: "The actual backend endpoint for creating nodes and relationships. Use type=true for nodes, type=false for relationships. The label parameter is where you specify the labels to add to the node or relationship type.",
    //     security: [{ bearerAuth: [] }],
    //     parameters: [
    //       {
    //         in: "path",
    //         name: "schema",
    //         required: true,
    //         schema: {
    //           type: "string"
    //         },
    //         description: "Schema name"
    //       }
    //     ],
    //     requestBody: {
    //       required: true,
    //       content: {
    //         "application/json": {
    //           schema: {
    //             type: "object",
    //             properties: {
    //               type: {
    //                 type: "boolean",
    //                 description: "true for node creation, false for relationship creation",
    //                 example: true
    //               },
    //               label: {
    //                 type: "array",
    //                 items: {
    //                   type: "string"
    //                 },
    //                 description: "For nodes: Labels to add to the node (multiple labels supported, e.g., ['Person', 'User']). For relationships: Relationship type (only first label used, e.g., ['KNOWS']).",
    //                 example: ["Person", "User"]
    //               },
    //               attributes: {
    //                 type: "array",
    //                 items: {
    //                   type: "array",
    //                   items: {
    //                     anyOf: [
    //                       { type: "string" },
    //                       { 
    //                         type: "array",
    //                         items: { type: "string" }
    //                       }
    //                     ]
    //                   },
    //                   minItems: 2,
    //                   maxItems: 2
    //                 },
    //                 description: "Attribute definitions: [[key, [type, default, unique, required]], ...]. Example: [[\"name\", [\"STRING\", \"\", \"false\", \"true\"]], [\"age\", [\"INTEGER\", \"0\", \"false\", \"false\"]]]",
    //                 example: [
    //                   ["name", ["STRING", "", "false", "true"]],
    //                   ["age", ["INTEGER", "0", "false", "false"]]
    //                 ]
    //               },
    //               selectedNodes: {
    //                 type: "array",
    //                 items: {
    //                   type: "object",
    //                   properties: {
    //                     id: { type: "number" }
    //                   }
    //                 },
    //                 minItems: 2,
    //                 maxItems: 2,
    //                 description: "Required for relationship creation only. Source and target nodes for the relationship.",
    //                 example: [{"id": 1}, {"id": 2}]
    //               }
    //             },
    //             required: ["type", "label", "attributes"]
    //           }
    //         }
    //       }
    //     },
    //     responses: {
    //       "200": {
    //         description: "Node or relationship created successfully"
    //       }
    //     }
    //   }
    // },
    // "/api/schema/{schema}/nodes": {
    //   post: {
    //     tags: ["Schema"],
    //     summary: "Create node in schema",
    //     description: "Create a new node in the specified schema. Multiple labels are supported and will be joined with colons (e.g., :Person:User). This endpoint actually maps to /api/schema/{schema}/new in the backend with type=true.",
    //     security: [{ bearerAuth: [] }],
    //     parameters: [
    //       {
    //         in: "path",
    //         name: "schema",
    //         required: true,
    //         schema: {
    //           type: "string"
    //         },
    //         description: "Schema name"
    //       }
    //     ],
    //     requestBody: {
    //       required: true,
    //       content: {
    //         "application/json": {
    //           schema: {
    //             type: "object",
    //             properties: {
    //               type: {
    //                 type: "boolean",
    //                 enum: [true],
    //                 description: "Must be true for node creation",
    //                 example: true
    //               },
    //               label: {
    //                 type: "array",
    //                 items: {
    //                   type: "string"
    //                 },
    //                 description: "Labels for the node (multiple labels supported)",
    //                 example: ["Person", "User"]
    //               },
    //               attributes: {
    //                 type: "array",
    //                 items: {
    //                   type: "array",
    //                   items: {
    //                     anyOf: [
    //                       { type: "string" },
    //                       { 
    //                         type: "array",
    //                         items: { type: "string" }
    //                       }
    //                     ]
    //                   },
    //                   minItems: 2,
    //                   maxItems: 2
    //                 },
    //                 description: "Attribute definitions: [[key, [type, default, unique, required]], ...]. Example: [[\"name\", [\"STRING\", \"\", \"false\", \"true\"]], [\"age\", [\"INTEGER\", \"0\", \"false\", \"false\"]]]",
    //                 example: [
    //                   ["name", ["STRING", "", "false", "true"]],
    //                   ["age", ["INTEGER", "0", "false", "false"]]
    //                 ]
    //               }
    //             },
    //             required: ["type", "label", "attributes"]
    //           }
    //         }
    //       }
    //     },
    //     responses: {
    //       "200": {
    //         description: "Node created successfully"
    //       }
    //     }
    //   }
    // },
    // "/api/schema/{schema}/relationships": {
    //   post: {
    //     tags: ["Schema"],
    //     summary: "Create relationship in schema",
    //     description: "Create a new relationship between two nodes in the specified schema. Only the first label in the array is used as the relationship type. This endpoint actually maps to /api/schema/{schema}/new in the backend with type=false.",
    //     security: [{ bearerAuth: [] }],
    //     parameters: [
    //       {
    //         in: "path",
    //         name: "schema",
    //         required: true,
    //         schema: {
    //           type: "string"
    //         },
    //         description: "Schema name"
    //       }
    //     ],
    //     requestBody: {
    //       required: true,
    //       content: {
    //         "application/json": {
    //           schema: {
    //             type: "object",
    //             properties: {
    //               type: {
    //                 type: "boolean",
    //                 enum: [false],
    //                 description: "Must be false for relationship creation",
    //                 example: false
    //               },
    //               label: {
    //                 type: "array",
    //                 items: {
    //                   type: "string"
    //                 },
    //                 description: "Relationship type (only first label used)",
    //                 example: ["KNOWS"]
    //               },
    //               attributes: {
    //                 type: "array",
    //                 items: {
    //                   type: "array",
    //                   items: {
    //                     anyOf: [
    //                       { type: "string" },
    //                       { 
    //                         type: "array",
    //                         items: { type: "string" }
    //                       }
    //                     ]
    //                   },
    //                   minItems: 2,
    //                   maxItems: 2
    //                 },
    //                 description: "Attribute definitions: [[key, [type, default, unique, required]], ...]. Example: [[\"since\", [\"STRING\", \"2024\", \"false\", \"false\"]]]",
    //                 example: [
    //                   ["since", ["STRING", "2024", "false", "false"]]
    //                 ]
    //               },
    //               selectedNodes: {
    //                 type: "array",
    //                 items: {
    //                   type: "object",
    //                   properties: {
    //                     id: { type: "number" }
    //                   }
    //                 },
    //                 minItems: 2,
    //                 maxItems: 2,
    //                 description: "Source and target nodes for the relationship",
    //                 example: [{"id": 1}, {"id": 2}]
    //               }
    //             },
    //             required: ["type", "label", "attributes", "selectedNodes"]
    //           }
    //         }
    //       }
    //     },
    //     responses: {
    //       "200": {
    //         description: "Relationship created successfully"
    //       }
    //     }
    //   }
    // },
    // "/api/schema/{schema}/{element}": {
    //   delete: {
    //     tags: ["Schema"],
    //     summary: "Delete element from schema",
    //     description: "Delete a specific element from the schema by ID. Set type=true for node deletion.",
    //     security: [{ bearerAuth: [] }],
    //     parameters: [
    //       {
    //         in: "path",
    //         name: "schema",
    //         required: true,
    //         schema: {
    //           type: "string"
    //         },
    //         description: "Schema name"
    //       },
    //       {
    //         in: "path",
    //         name: "element",
    //         required: true,
    //         schema: {
    //           type: "string"
    //         },
    //         description: "Element ID to delete"
    //       }
    //     ],
    //     requestBody: {
    //       required: true,
    //       content: {
    //         "application/json": {
    //           schema: {
    //             type: "object",
    //             properties: {
    //               type: {
    //                 type: "boolean",
    //                 enum: [true],
    //                 description: "Must be true for node deletion",
    //                 example: true
    //               }
    //             },
    //             required: ["type"]
    //           }
    //         }
    //       }
    //     },
    //     responses: {
    //       "200": {
    //         description: "Element deleted successfully"
    //       }
    //     }
    //   }
    // },
    // "/api/schema/{schema}/{relationshipId}": {
    //   delete: {
    //     tags: ["Schema"],
    //     summary: "Delete relationship from schema",
    //     description: "Delete a specific relationship from the schema by ID. Set type=false for relationship deletion.",
    //     security: [{ bearerAuth: [] }],
    //     parameters: [
    //       {
    //         in: "path",
    //         name: "schema",
    //         required: true,
    //         schema: {
    //           type: "string"
    //         },
    //         description: "Schema name"
    //       },
    //       {
    //         in: "path",
    //         name: "relationshipId",
    //         required: true,
    //         schema: {
    //           type: "string"
    //         },
    //         description: "Relationship ID to delete"
    //       }
    //     ],
    //     requestBody: {
    //       required: true,
    //       content: {
    //         "application/json": {
    //           schema: {
    //             type: "object",
    //             properties: {
    //               type: {
    //                 type: "boolean",
    //                 enum: [false],
    //                 description: "Must be false for relationship deletion",
    //                 example: false
    //               }
    //             },
    //             required: ["type"]
    //           }
    //         }
    //       }
    //     },
    //     responses: {
    //       "200": {
    //         description: "Relationship deleted successfully"
    //       }
    //     }
    //   }
    // },
    // "/api/schema/{schema}/{element}/label": {
    //   post: {
    //     tags: ["Schema"],
    //     summary: "Add label to element",
    //     description: "Add a new label to an existing element in the schema",
    //     security: [{ bearerAuth: [] }],
    //     parameters: [
    //       {
    //         in: "path",
    //         name: "schema",
    //         required: true,
    //         schema: {
    //           type: "string"
    //         },
    //         description: "Schema name"
    //       },
    //       {
    //         in: "path",
    //         name: "element",
    //         required: true,
    //         schema: {
    //           type: "string"
    //         },
    //         description: "Element ID"
    //       }
    //     ],
    //     requestBody: {
    //       required: true,
    //       content: {
    //         "application/json": {
    //           schema: {
    //             type: "object",
    //             properties: {
    //               label: {
    //                 type: "string",
    //                 description: "Label to add to the element",
    //                 example: "your_label"
    //               }
    //             },
    //             required: ["label"]
    //           }
    //         }
    //       }
    //     },
    //     responses: {
    //       "200": {
    //         description: "Label added successfully"
    //       }
    //     }
    //   },
    //   delete: {
    //     tags: ["Schema"],
    //     summary: "Remove label from element",
    //     description: "Remove a specific label from an existing element in the schema",
    //     security: [{ bearerAuth: [] }],
    //     parameters: [
    //       {
    //         in: "path",
    //         name: "schema",
    //         required: true,
    //         schema: {
    //           type: "string"
    //         },
    //         description: "Schema name"
    //       },
    //       {
    //         in: "path",
    //         name: "element",
    //         required: true,
    //         schema: {
    //           type: "string"
    //         },
    //         description: "Element ID"
    //       }
    //     ],
    //     requestBody: {
    //       required: true,
    //       content: {
    //         "application/json": {
    //           schema: {
    //             type: "object",
    //             properties: {
    //               label: {
    //                 type: "string",
    //                 description: "Label to remove from the element",
    //                 example: "your_label"
    //               }
    //             },
    //             required: ["label"]
    //           }
    //         }
    //       }
    //     },
    //     responses: {
    //       "200": {
    //         description: "Label removed successfully"
    //       }
    //     }
    //   }
    // },
    // "/api/schema/{schema}/{element}/{key}": {
    //   patch: {
    //     tags: ["Schema"],
    //     summary: "Add/Update attribute on element",
    //     description: "Add a new attribute or update an existing attribute on an element in the schema",
    //     security: [{ bearerAuth: [] }],
    //     parameters: [
    //       {
    //         in: "path",
    //         name: "schema",
    //         required: true,
    //         schema: {
    //           type: "string"
    //         },
    //         description: "Schema name",
    //         example: "test"
    //       },
    //       {
    //         in: "path",
    //         name: "element",
    //         required: true,
    //         schema: {
    //           type: "string"
    //         },
    //         description: "Element ID",
    //         example: "2"
    //       },
    //       {
    //         in: "path",
    //         name: "key",
    //         required: true,
    //         schema: {
    //           type: "string"
    //         },
    //         description: "Attribute key to add/update",
    //         example: "attribute_key"
    //       }
    //     ],
    //     requestBody: {
    //       required: true,
    //       content: {
    //         "application/json": {
    //           schema: {
    //             type: "object",
    //             properties: {
    //               type: {
    //                 type: "boolean",
    //                 enum: [true],
    //                 description: "Must be true for node attributes",
    //                 example: true
    //               },
    //               attribute: {
    //                 type: "array",
    //                 items: {
    //                   type: "string"
    //                 },
    //                 description: "Attribute configuration [type, default, unique, required]",
    //                 example: ["STRING", "your_description", "false", "true"]
    //               }
    //             },
    //             required: ["type", "attribute"]
    //           }
    //         }
    //       }
    //     },
    //     responses: {
    //       "200": {
    //         description: "Attribute added/updated successfully"
    //       }
    //     }
    //   },
    //   delete: {
    //     tags: ["Schema"],
    //     summary: "Remove attribute from element",
    //     description: "Remove a specific attribute from an element in the schema",
    //     security: [{ bearerAuth: [] }],
    //     parameters: [
    //       {
    //         in: "path",
    //         name: "schema",
    //         required: true,
    //         schema: {
    //           type: "string"
    //         },
    //         description: "Schema name",
    //         example: "test"
    //       },
    //       {
    //         in: "path",
    //         name: "element",
    //         required: true,
    //         schema: {
    //           type: "string"
    //         },
    //         description: "Element ID",
    //         example: "2"
    //       },
    //       {
    //         in: "path",
    //         name: "key",
    //         required: true,
    //         schema: {
    //           type: "string"
    //         },
    //         description: "Attribute key to remove",
    //         example: "attribute_key"
    //       }
    //     ],
    //     requestBody: {
    //       required: true,
    //       content: {
    //         "application/json": {
    //           schema: {
    //             type: "object",
    //             properties: {
    //               type: {
    //                 type: "boolean",
    //                 enum: [true],
    //                 description: "Must be true for node attributes",
    //                 example: true
    //               }
    //             },
    //             required: ["type"]
    //           }
    //         }
    //       }
    //     },
    //     responses: {
    //       "200": {
    //         description: "Attribute removed successfully"
    //       }
    //     }
    //   }
    // },
    // "/api/schema/{schema}/{relationshipId}/{key}": {
    //   patch: {
    //     tags: ["Schema"],
    //     summary: "Add/Update attribute to relationship",
    //     description: "Add a new attribute or update an existing attribute on a relationship in the schema",
    //     security: [{ bearerAuth: [] }],
    //     parameters: [
    //       {
    //         in: "path",
    //         name: "schema",
    //         required: true,
    //         schema: {
    //           type: "string"
    //         },
    //         description: "Schema name",
    //         example: "test"
    //       },
    //       {
    //         in: "path",
    //         name: "relationshipId",
    //         required: true,
    //         schema: {
    //           type: "string"
    //         },
    //         description: "Relationship ID",
    //         example: "1"
    //       },
    //       {
    //         in: "path",
    //         name: "key",
    //         required: true,
    //         schema: {
    //           type: "string"
    //         },
    //         description: "Attribute key to add/update",
    //         example: "since"
    //       }
    //     ],
    //     requestBody: {
    //       required: true,
    //       content: {
    //         "application/json": {
    //           schema: {
    //             type: "object",
    //             properties: {
    //               type: {
    //                 type: "boolean",
    //                 enum: [false],
    //                 description: "Must be false for relationship attributes",
    //                 example: false
    //               },
    //               attribute: {
    //                 type: "array",
    //                 items: {
    //                   type: "string"
    //                 },
    //                 description: "Attribute configuration [type, default, unique, required]",
    //                 example: ["STRING", "2024", "false", "false"]
    //               }
    //             },
    //             required: ["type", "attribute"]
    //           }
    //         }
    //       }
    //     },
    //     responses: {
    //       "200": {
    //         description: "Attribute added/updated successfully"
    //       }
    //     }
    //   },
    //   delete: {
    //     tags: ["Schema"],
    //     summary: "Remove attribute from relationship",
    //     description: "Remove a specific attribute from a relationship in the schema",
    //     security: [{ bearerAuth: [] }],
    //     parameters: [
    //       {
    //         in: "path",
    //         name: "schema",
    //         required: true,
    //         schema: {
    //           type: "string"
    //         },
    //         description: "Schema name",
    //         example: "test"
    //       },
    //       {
    //         in: "path",
    //         name: "relationshipId",
    //         required: true,
    //         schema: {
    //           type: "string"
    //         },
    //         description: "Relationship ID",
    //         example: "1"
    //       },
    //       {
    //         in: "path",
    //         name: "key",
    //         required: true,
    //         schema: {
    //           type: "string"
    //         },
    //         description: "Attribute key to remove",
    //         example: "since"
    //       }
    //     ],
    //     requestBody: {
    //       required: true,
    //       content: {
    //         "application/json": {
    //           schema: {
    //             type: "object",
    //             properties: {
    //               type: {
    //                 type: "boolean",
    //                 enum: [false],
    //                 description: "Must be false for relationship attributes",
    //                 example: false
    //               }
    //             },
    //             required: ["type"]
    //           }
    //         }
    //       }
    //     },
    //     responses: {
    //       "200": {
    //         description: "Attribute removed successfully"
    //       }
    //     }
    //   }
    // },
    "/api/user": {
      get: {
        tags: ["Users"],
        summary: "List all users",
        description: "Get a list of all FalkorDB users",
        security: [{ bearerAuth: [] }],
        responses: {
          "200": {
            description: "List of users retrieved successfully",
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  properties: {
                    result: {
                      type: "array",
                      items: {
                        type: "object",
                        properties: {
                          username: {
                            type: "string",
                            example: "john_doe"
                          },
                          role: {
                            type: "string",
                            enum: ["Admin", "Read-Write", "Read-Only"],
                            example: "Read-Write"
                          },
                          selected: {
                            type: "boolean",
                            example: false
                          },
                          keys: {
                            type: "string",
                            description: "Key permissions pattern for accessible keys",
                            example: "*"
                          }
                        }
                      }
                    }
                  }
                }
              }
            }
          },
          "400": {
            description: "Bad request"
          },
          "500": {
            description: "Internal server error"
          }
        }
      },
      post: {
        tags: ["Users"],
        summary: "Create new user",
        description: "Create a new FalkorDB user with specified username, password, and role",
        security: [{ bearerAuth: [] }],
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: {
                type: "object",
                properties: {
                  username: {
                    type: "string",
                    description: "Username for the new user",
                    example: "new_user"
                  },
                  password: {
                    type: "string",
                    description: "Password for the new user",
                    example: "secure_password"
                  },
                  role: {
                    type: "string",
                    enum: ["Admin", "Read-Write", "Read-Only"],
                    description: "Role to assign to the user",
                    example: "Read-Write"
                  },
                  keys: {
                    type: "string",
                    description: "Key permissions pattern for accessible keys (defaults to * if omitted)",
                    example: "*"
                  }
                },
                required: ["username", "password", "role"]
              }
            }
          }
        },
        responses: {
          "201": {
            description: "User created successfully",
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  properties: {
                    message: {
                      type: "string",
                      example: "Success"
                    }
                  }
                }
              }
            },
            headers: {
              location: {
                description: "Location of the created user resource",
                schema: {
                  type: "string",
                  example: "/api/db/user/new_user"
                }
              }
            }
          },
          "400": {
            description: "Bad request - invalid request body, or the user could not be created",
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  properties: {
                    message: {
                      type: "string",
                      example: "Invalid role"
                    }
                  }
                }
              }
            }
          },
          "403": {
            description: "Forbidden - only Admin users can manage users, or users are managed by LDAP on this connection",
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  properties: {
                    message: {
                      type: "string",
                      example: "Forbidden: only Admin users can manage users"
                    }
                  }
                }
              }
            }
          },
          "409": {
            description: "User already exists",
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  properties: {
                    message: {
                      type: "string",
                      example: "User alice already exists"
                    }
                  }
                }
              }
            }
          },
          "500": {
            description: "Internal server error"
          }
        }
      },
      delete: {
        tags: ["Users"],
        summary: "Delete multiple users",
        description: "Delete multiple FalkorDB users by providing an array of usernames",
        security: [{ bearerAuth: [] }],
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: {
                type: "object",
                properties: {
                  users: {
                    type: "array",
                    items: {
                      type: "object",
                      properties: {
                        username: {
                          type: "string",
                          description: "Username of the user to delete"
                        }
                      }
                    },
                    description: "Array of user objects to delete",
                    example: [
                      { username: "user_1741261105156" },
                      { username: "another_user" }
                    ]
                  }
                },
                required: ["users"]
              }
            }
          }
        },
        responses: {
          "200": {
            description: "Users deleted successfully",
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  properties: {
                    message: {
                      type: "string",
                      example: "Users deleted"
                    }
                  }
                }
              }
            }
          },
          "400": {
            description: "Bad request"
          },
          "403": {
            description: "Forbidden - only Admin users can manage users, or users are managed by LDAP on this connection",
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  properties: {
                    message: {
                      type: "string",
                      example: "Forbidden: only Admin users can manage users"
                    }
                  }
                }
              }
            }
          },
          "500": {
            description: "Internal server error"
          }
        }
      }
    },
    "/api/user/save": {
      post: {
        tags: ["Users"],
        summary: "Save users to disk",
        description: "Persist the current ACL user configuration to disk using Redis ACL SAVE",
        security: [{ bearerAuth: [] }],
        responses: {
          "200": {
            description: "ACL saved to disk successfully",
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  properties: {
                    message: {
                      type: "string",
                      example: "ACL saved to disk"
                    }
                  }
                }
              }
            }
          },
          "400": {
            description: "Bad request"
          },
          "403": {
            description: "Forbidden - only Admin users can manage users, or users are managed by LDAP on this connection",
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  properties: {
                    message: {
                      type: "string",
                      example: "Forbidden: only Admin users can manage users"
                    }
                  }
                }
              }
            }
          },
          "500": {
            description: "Internal server error"
          }
        }
      }
    },
    "/api/user/{user}": {
      patch: {
        tags: ["Users"],
        summary: "Update user",
        description: "Update the role, key permissions, and optionally the password of a FalkorDB user",
        security: [{ bearerAuth: [] }],
        parameters: [
          {
            in: "path",
            name: "user",
            required: true,
            schema: {
              type: "string"
            },
            description: "Username to update"
          }
        ],
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: {
                type: "object",
                properties: {
                  role: {
                    type: "string",
                    enum: ["Admin", "Read-Write", "Read-Only"],
                    description: "New role for the user"
                  },
                  keys: {
                    type: "string",
                    description: "Key permissions pattern for accessible keys (defaults to * if omitted)",
                    example: "*"
                  },
                  password: {
                    type: "string",
                    description: "New password for the user (optional, omit to keep current password). Must be at least 8 characters with uppercase, lowercase, digit, and special character. The literal \"undefined\" is rejected as a missing-credential sentinel. A self-update is rejected if the password is already accepted by the user."
                  }
                },
                required: ["role"]
              }
            }
          }
        },
        responses: {
          "200": {
            description: "User updated successfully",
            headers: {
              "Set-Cookie": {
                schema: { type: "string" },
                description: "Set for a browser session with an active connection after its own password is changed. PAT self-updates do not set this five-minute HttpOnly handoff cookie."
              }
            },
            content: {
              "application/json": {
                schema: {
                  oneOf: [
                    {
                      type: "object",
                      properties: {
                        message: {
                          type: "string",
                          example: "User role updated"
                        },
                        requiresReauthentication: { type: "boolean", enum: [false] }
                      },
                      required: ["message", "requiresReauthentication"],
                      additionalProperties: false
                    },
                    {
                      type: "object",
                      properties: {
                        message: {
                          type: "string",
                          example: "User role updated"
                        },
                        requiresReauthentication: { type: "boolean", enum: [true] },
                        aclSaveStatus: {
                          type: "string",
                          enum: ["saved", "failed", "unknown"],
                          description: "When reauthentication is required, reports the ACL SAVE result: saved on success, failed on a database error reply, or unknown when the outcome could not be confirmed and the server may have completed the save"
                        },
                        reauthenticationConnection: {
                          type: "object",
                          description: "When reauthentication is required, the database connection to use for the next sign-in; the user must enter the new password. For a browser session, TLS material is retained server-side in a short-lived HttpOnly handoff (see Set-Cookie). A PAT self-update creates no handoff, so a caller whose connection needs a CA or client certificate must supply that material again.",
                          required: ["host", "port", "username", "tls"],
                          properties: {
                            host: { type: "string" },
                            port: { type: "integer" },
                            username: { type: "string" },
                            tls: { type: "boolean" }
                          }
                        }
                      },
                      required: [
                        "message",
                        "requiresReauthentication",
                        "aclSaveStatus",
                        "reauthenticationConnection"
                      ],
                      additionalProperties: false
                    }
                  ]
                }
              }
            }
          },
          "400": {
            description: "Bad request - validation error, invalid role, an already accepted password in a self-update, or an unconfirmed self-password change after a database connection error"
          },
          "403": {
            description: "Forbidden - only Admin users can manage users, or users are managed by LDAP on this connection",
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  properties: {
                    message: {
                      type: "string",
                      example: "Forbidden: only Admin users can manage users"
                    }
                  }
                }
              }
            }
          },
          "500": {
            description: "Internal server error"
          },
          "502": {
            description: "Unable to read LDAP configuration or verify the existing password; the user was not changed"
          }
        }
      }
    }
  }
};

export default swaggerSpec;
