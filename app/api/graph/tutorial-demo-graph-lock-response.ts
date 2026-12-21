import { NextResponse } from "next/server.js";
import {
  TutorialDemoGraphLockConflictError,
  TutorialDemoGraphLockUnavailableError,
} from "./tutorial-demo-graph-lock.ts";

export function tutorialDemoGraphLockErrorResponse(error: unknown, headers: HeadersInit): NextResponse | null {
  if (error instanceof TutorialDemoGraphLockConflictError) {
    const message = error.reason === "contended"
      ? "Another tutorial request is modifying this graph; retry shortly"
      : "Tutorial graph changed during this operation; retry";
    return NextResponse.json({ message }, { status: 409, headers });
  }
  if (error instanceof TutorialDemoGraphLockUnavailableError) {
    console.error("Tutorial graph lock commands failed:", error);
    return NextResponse.json(
      { message: "Tutorial graph operations are temporarily unavailable" },
      { status: 503, headers },
    );
  }
  return null;
}
