import { NextResponse } from "next/server";
import { BadRequestError, NotFoundError, UpstreamError } from "./bad-request";
import { UnauthenticatedError } from "./user";

/**
 * The answer for a failed API call. Database and library errors name files,
 * tables and queries, so the caller gets a plain sentence and the log the rest.
 */
export function apiError(error: unknown): NextResponse {
  if (error instanceof UnauthenticatedError) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (error instanceof BadRequestError) return NextResponse.json({ error: error.message }, { status: 400 });
  if (error instanceof NotFoundError) return NextResponse.json({ error: error.message }, { status: 404 });
  if (error instanceof UpstreamError) return NextResponse.json({ error: error.message, retryable: false }, { status: 502 });
  if (error instanceof SyntaxError) return NextResponse.json({ error: "The request is not valid JSON" }, { status: 400 });
  console.error("API error:", error);
  return NextResponse.json({ error: "Something went wrong on the server. Please try again." }, { status: 500 });
}

/** For calls to the AI service: when it is down or refuses, that is not this server failing. */
export function aiError(error: unknown): NextResponse {
  const known = error instanceof UnauthenticatedError || error instanceof BadRequestError || error instanceof NotFoundError || error instanceof SyntaxError;
  if (known) return apiError(error);
  console.error("AI service error:", error);
  return NextResponse.json({ error: "The AI service did not answer. Try again later, or check it in Settings." }, { status: 502 });
}
