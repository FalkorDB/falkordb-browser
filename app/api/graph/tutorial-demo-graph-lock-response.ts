import { NextResponse } from "next/server.js";
import {
  TutorialDemoGraphLockConflictError,
  TutorialDemoGraphLockUnavailableError,
  tutorialDemoGraphLockConflictMessage,
} from "./tutorial-demo-graph-lock.ts";

export function tutorialDemoGraphLockErrorResponse(error: unknown, headers: HeadersInit): NextResponse | null {
  if (error instanceof TutorialDemoGraphLockConflictError) {
    return NextResponse.json({ message: tutorialDemoGraphLockConflictMessage(error) }, { status: 409, headers });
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
